/**
 * The browser journeys create users and posts, so they only ever run against
 * an app and a database on this machine.
 */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Returns the address unchanged, or throws if it is missing or not local. */
export function assertLocalUrl(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set, so the browser journeys cannot run.`);
  let hostname: string;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not a web address');
    hostname = url.hostname;
  } catch {
    throw new Error(`${name} is not a web address: ${value}`);
  }
  if (!LOCAL_HOSTNAMES.has(hostname)) {
    throw new Error(`Refusing to run: ${name} points at ${hostname}, which is not this machine.`);
  }
  return value;
}
