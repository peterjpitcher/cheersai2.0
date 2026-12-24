#!/usr/bin/env node
/**
 * Compares the columns the code names with a checked-in list of production's
 * columns, so a column that does not exist fails CI instead of failing quietly
 * in production.
 *
 *   node scripts/check-live-columns.mjs                 check the code (what CI runs)
 *   node scripts/check-live-columns.mjs --from-json F   refresh the list from production
 *   node scripts/check-live-columns.mjs --from-repo     rebuild the list from the SQL files
 *
 * To refresh from production, run this read-only query in the Supabase SQL
 * editor, save the result rows as JSON and pass the file to --from-json:
 *
 *   select table_name, column_name from information_schema.columns
 *   where table_schema = 'public' order by table_name, ordinal_position;
 *
 * It checks literal names in from(...) chains: select lists (embedded tables
 * included), filters, ordering, and the keys of insert, update and upsert. It
 * cannot check names built at run time, or `.or()` strings.
 *
 * Names it already knows to be missing from the list are in
 * supabase/live-columns-exceptions.json. That list should only get shorter.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";

export const SNAPSHOT = "supabase/production-columns.json";
export const EXCEPTIONS = "supabase/live-columns-exceptions.json";

const FILTERS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in", "contains", "containedBy", "overlaps", "not", "filter", "order", "textSearch"]);
const WRITES = new Set(["insert", "update", "upsert"]);

// ---------------------------------------------------------------------------
// The list, from the repository's SQL
// ---------------------------------------------------------------------------

/** Split on commas that are not inside brackets or quotes. */
export function splitList(text) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

const NAME = String.raw`(?:"?public"?\.)?"?([a-z_0-9]+)"?`;
const NOT_A_COLUMN = /^(constraint|primary|foreign|unique|check|exclude|like)\b/i;

/** Apply one SQL file's create table, add column, drop column and rename to `tables`. */
export function applySql(tables, sql, pending = new Map()) {
  const text = sql.replace(/--.*$/gm, "");
  const create = new RegExp(String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?${NAME}\s*\(`, "gi");
  for (const match of text.matchAll(create)) {
    const table = match[1].toLowerCase();
    // Production keeps the table it already had: "create if not exists" skips it.
    if (tables.has(table)) continue;
    let depth = 1;
    let end = match.index + match[0].length;
    while (end < text.length && depth > 0) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")") depth -= 1;
      end += 1;
    }
    const body = text.slice(match.index + match[0].length, end - 1);
    const columns = splitList(body)
      .filter((part) => !NOT_A_COLUMN.test(part))
      .map((part) => part.match(/^"?([a-z_0-9]+)"?/i)?.[1]?.toLowerCase())
      .filter(Boolean);
    tables.set(table, new Set([...columns, ...(pending.get(table) ?? [])]));
  }

  const alter = new RegExp(String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}([^;]*);`, "gi");
  for (const match of text.matchAll(alter)) {
    const table = match[1].toLowerCase();
    // The baseline adds columns to tables that a migration creates.
    if (!tables.has(table) && !pending.has(table)) pending.set(table, new Set());
    const columns = tables.get(table) ?? pending.get(table);
    for (const added of match[2].matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?([a-z_0-9]+)"?/gi)) columns.add(added[1].toLowerCase());
    for (const dropped of match[2].matchAll(/drop\s+column\s+(?:if\s+exists\s+)?"?([a-z_0-9]+)"?/gi)) columns.delete(dropped[1].toLowerCase());
    for (const renamed of match[2].matchAll(/rename\s+column\s+"?([a-z_0-9]+)"?\s+to\s+"?([a-z_0-9]+)"?/gi)) {
      columns.delete(renamed[1].toLowerCase());
      columns.add(renamed[2].toLowerCase());
    }
  }
}

/**
 * The v1 baseline, then each migration in order. The reshaping migration is applied too: it does
 * nothing on production, and what it adds and drops on a rebuild is what production already has.
 */
export function tablesFromRepo(root = ".") {
  const tables = new Map();
  const pending = new Map();
  applySql(tables, readFileSync(join(root, "supabase/baseline/v1_baseline.sql"), "utf8"), pending);
  const dir = join(root, "supabase/migrations");
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".sql") || file.includes("v1_baseline")) continue;
    applySql(tables, readFileSync(join(dir, file), "utf8"), pending);
  }
  return tables;
}

/** Rows of the information_schema query (or the connector's wrapper round them). */
export function tablesFromRows(rows) {
  const tables = new Map();
  for (const row of rows) {
    if (!row.table_name || !row.column_name) throw new Error("Each row needs table_name and column_name");
    if (!tables.has(row.table_name)) tables.set(row.table_name, new Set());
    tables.get(row.table_name).add(row.column_name);
  }
  if (tables.size === 0) throw new Error("No rows: refusing to write an empty list");
  return tables;
}

// ---------------------------------------------------------------------------
// The names the code uses
// ---------------------------------------------------------------------------

/** `a, b:c, d->>e, rel(f, g)` against `table`, as [table, column] pairs. An embed's column is null. */
export function selectColumns(table, list) {
  const found = [];
  for (const raw of splitList(list)) {
    const embed = raw.match(/^(?:[a-z_0-9]+\s*:\s*)?([a-z_0-9]+)(?:\s*![a-z_0-9]+)*\s*\(([\s\S]*)\)$/i);
    if (embed) {
      found.push([embed[1], null], ...selectColumns(embed[1], embed[2]));
      continue;
    }
    const name = raw.replace(/^[a-z_0-9]+\s*:(?!:)\s*/i, "").split(/->|::|\./)[0].trim();
    if (name && name !== "*" && name !== "count") found.push([table, name]);
  }
  return found;
}

/** Every [table, column, line] the source names. A column of null means only the table is named. */
export function namesInSource(source, fileName = "file.ts") {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const constants = new Map();
  const found = [];

  const literal = (node) => {
    if (!node) return null;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) return constants.get(node.text) ?? null;
    if (ts.isAsExpression(node)) return literal(node.expression);
    return null;
  };

  const collectConstants = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteralLike(node.initializer)) {
      constants.set(node.name.text, node.initializer.text);
    }
    ts.forEachChild(node, collectConstants);
  };
  collectConstants(file);

  const keys = (node) => {
    if (!node) return [];
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(keys);
    if (ts.isAsExpression(node)) return keys(node.expression);
    if (!ts.isObjectLiteralExpression(node)) return [];
    return node.properties.flatMap((property) => {
      if (ts.isSpreadAssignment(property) || !property.name) return [];
      if (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) return [property.name.text];
      return [];
    });
  };

  const record = (table, call, method) => {
    const line = file.getLineAndCharacterOfPosition(call.getStart()).line + 1;
    const add = (t, column) => found.push({ table: t, column, line });
    const [first, second] = call.arguments;
    if (method === "select") {
      const list = literal(first);
      if (list !== null) for (const [t, column] of selectColumns(table, list)) add(t, column);
    } else if (FILTERS.has(method)) {
      const name = literal(first);
      // A dotted name filters an embedded table, which its select already names.
      if (name && !name.includes(".")) add(table, name.split(/->|::/)[0].trim());
    } else if (method === "match") {
      for (const name of keys(first)) add(table, name);
    } else if (WRITES.has(method)) {
      for (const name of keys(first)) add(table, name);
      if (second && ts.isObjectLiteralExpression(second)) {
        for (const property of second.properties) {
          if (ts.isPropertyAssignment(property) && property.name.getText() === "onConflict") {
            for (const name of (literal(property.initializer) ?? "").split(",")) if (name.trim()) add(table, name.trim());
          }
        }
      }
    }
  };

  /** Follow `.a().b()` outwards from a node, recording each call. Returns the whole chain. */
  const follow = (table, node) => {
    let current = node;
    while (current.parent && ts.isPropertyAccessExpression(current.parent) && ts.isCallExpression(current.parent.parent) && current.parent.parent.expression === current.parent) {
      const call = current.parent.parent;
      record(table, call, current.parent.name.text);
      current = call;
    }
    return current;
  };

  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "from") {
      const owner = node.expression.expression.getText();
      const table = literal(node.arguments[0]);
      if (table && !/(\.storage|^storage|^Array|^Buffer)$/.test(owner)) {
        found.push({ table, column: null, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
        const chain = follow(table, node);
        // `let query = db.from(t)...; query = query.eq(...)`
        const holder = chain.parent;
        if (holder && ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
          let scope = holder;
          while (scope.parent && !ts.isBlock(scope)) scope = scope.parent;
          const later = (child) => {
            if (ts.isIdentifier(child) && child.text === holder.name.text && child !== holder.name) follow(table, child);
            ts.forEachChild(child, later);
          };
          later(scope);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Names that are not in the list, as `table.column` or `table` mapped to the places that use them. */
export function unknownNames(tables, files) {
  const unknown = new Map();
  for (const path of files) {
    for (const { table, column, line } of namesInSource(readFileSync(path, "utf8"), path)) {
      const columns = tables.get(table);
      // An embed may be written as the foreign key column of the table it joins through.
      const known = columns ? column === null || columns.has(column) : [...tables.values()].some((set) => set.has(table));
      if (known) continue;
      const key = columns ? `${table}.${column}` : table;
      const places = unknown.get(key) ?? new Set();
      places.add(`${path}:${line}`);
      unknown.set(key, places);
    }
  }
  return unknown;
}

export const readSnapshot = () => new Map(Object.entries(JSON.parse(readFileSync(SNAPSHOT, "utf8")).tables).map(([table, columns]) => [table, new Set(columns)]));

function writeSnapshot(tables, source) {
  const sorted = Object.fromEntries([...tables].sort(([a], [b]) => a.localeCompare(b)).map(([table, columns]) => [table, [...columns].sort()]));
  writeFileSync(SNAPSHOT, `${JSON.stringify({ source, tables: sorted }, null, 2)}\n`);
}

export function check() {
  const unknown = unknownNames(readSnapshot(), [...sourceFiles("src"), ...sourceFiles("supabase/functions")]);
  const exceptions = JSON.parse(readFileSync(EXCEPTIONS, "utf8"));
  return {
    failures: [...unknown].filter(([key]) => !(key in exceptions)).map(([key, places]) => ({ name: key, places: [...places] })),
    stale: Object.keys(exceptions).filter((key) => !unknown.has(key)),
  };
}

function main(argv) {
  if (argv[0] === "--from-repo") {
    writeSnapshot(tablesFromRepo(), "Built from supabase/baseline and supabase/migrations, not read from production");
    console.log(JSON.stringify({ written: SNAPSHOT }));
    return 0;
  }
  if (argv[0] === "--from-json") {
    const parsed = JSON.parse(readFileSync(argv[1], "utf8"));
    writeSnapshot(tablesFromRows(Array.isArray(parsed) ? parsed : parsed.rows), `Read from production, ${new Date().toISOString().slice(0, 10)}`);
    console.log(JSON.stringify({ written: SNAPSHOT }));
    return 0;
  }
  const result = check();
  console.log(JSON.stringify(result));
  return result.failures.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
