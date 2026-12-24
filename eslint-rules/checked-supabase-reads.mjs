/**
 * Supabase reports a failed query in `error` and leaves `data` empty, so reading
 * `data` alone shows a failure as "nothing there". This rule rejects that.
 * Read through mustRead (src/lib/supabase/read.ts), or take `error` and handle it.
 *
 * It sees destructuring (on its own or inside Promise.all) and a whole result
 * kept in a variable whose `data` is read and `error` never is. It does not see
 * `.then(({ data }) => ...)`.
 */

const NOT_SUPABASE = new Set(["Array", "Buffer", "Object", "DateTime", "Uint8Array"]);

/** True when the expression is a chain that calls .from(), .rpc() or .auth. */
function isSupabaseChain(node, scope, seen = new Set()) {
  let current = node;
  while (current) {
    if (current.type === "CallExpression") {
      const callee = current.callee;
      if (callee.type === "MemberExpression" && ["from", "rpc"].includes(callee.property.name)) {
        if (!(callee.object.type === "Identifier" && NOT_SUPABASE.has(callee.object.name))) return true;
      }
      current = callee;
    } else if (current.type === "MemberExpression") {
      if (current.property.name === "auth") return true;
      current = current.object;
    } else if (current.type === "TSNonNullExpression" || current.type === "TSAsExpression" || current.type === "ChainExpression") {
      current = current.expression;
    } else if (current.type === "ConditionalExpression") {
      return isSupabaseChain(current.consequent, scope, seen) || isSupabaseChain(current.alternate, scope, seen);
    } else if (current.type === "Identifier") {
      // A query built up in a variable: `let query = db.from(...)`.
      const variable = findVariable(scope, current.name);
      if (!variable || seen.has(variable)) return false;
      seen.add(variable);
      return variable.defs.some((def) => def.node.type === "VariableDeclarator" && def.node.init && def.node.init.type !== "AwaitExpression" && isSupabaseChain(def.node.init, scope, seen));
    } else {
      return false;
    }
  }
  return false;
}

function findVariable(scope, name) {
  for (let s = scope; s; s = s.upper) {
    const found = s.set.get(name);
    if (found) return found;
  }
  return null;
}

function takesDataWithoutError(pattern) {
  if (pattern.properties.some((p) => p.type === "RestElement")) return false;
  const names = pattern.properties.map((p) => p.key?.name);
  return names.includes("data") && !names.includes("error");
}

function readsDataWithoutError(context, declarator, name) {
  const variable = context.sourceCode.getDeclaredVariables(declarator).find((v) => v.name === name);
  if (!variable) return false;
  let data = false;
  for (const reference of variable.references) {
    const id = reference.identifier;
    const parent = id.parent;
    if (reference.init) continue;
    // Handed on whole: whoever takes it can read the error.
    if (!parent || parent.type !== "MemberExpression" || parent.object !== id) return false;
    if (parent.property.name === "error") return false;
    if (parent.property.name === "data") data = true;
  }
  return data;
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "A Supabase read must take `error` as well as `data`" },
    schema: [],
    messages: {
      unchecked: "This Supabase result reads `data` without `error`, so a failure looks like no data. Use mustRead, or take `error` and handle it.",
    },
  },
  create(context) {
    function check(declarator, pattern, call, scope) {
      if (!pattern || !call || !isSupabaseChain(call, scope)) return;
      const bad =
        (pattern.type === "ObjectPattern" && takesDataWithoutError(pattern)) ||
        (pattern.type === "Identifier" && readsDataWithoutError(context, declarator, pattern.name));
      if (bad) context.report({ node: pattern, messageId: "unchecked" });
    }

    return {
      VariableDeclarator(node) {
        if (node.init?.type !== "AwaitExpression") return;
        const scope = context.sourceCode.getScope(node);
        const awaited = node.init.argument;
        const isAll =
          awaited.type === "CallExpression" &&
          awaited.callee.type === "MemberExpression" &&
          awaited.callee.object.name === "Promise" &&
          awaited.arguments[0]?.type === "ArrayExpression";
        if (isAll && node.id.type === "ArrayPattern") {
          node.id.elements.forEach((pattern, i) => check(node, pattern, awaited.arguments[0].elements[i], scope));
          return;
        }
        check(node, node.id, awaited, scope);
      },
    };
  },
};

export default rule;
