/**
 * Loaded into the app's server while the browser journeys run
 * (node --import). Any connection to a host other than this machine fails, so
 * no AI, social network, email or queue service can be reached.
 */
import net from 'node:net';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function guardedConnect(...args) {
  const first = args[0];
  // connect(options), connect(port, host), connect(path) and Node's own
  // already-normalised [options, callback] form.
  const options = Array.isArray(first)
    ? first[0]
    : typeof first === 'object' && first !== null
      ? first
      : typeof first === 'string'
        ? { path: first }
        : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = options.host || 'localhost';

  if (!options.path && !LOCAL_HOSTS.has(host)) {
    process.stderr.write(`Blocked a connection to ${host}: the browser journeys stay on this machine.\n`);
    process.nextTick(() => this.destroy(new Error(`Blocked connection to ${host}`)));
    return this;
  }
  return connect.apply(this, args);
};
