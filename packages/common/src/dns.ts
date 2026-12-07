import dns from 'node:dns';
import net from 'node:net';
import { envInt } from './config';

/**
 * Non-blocking DNS lookup for inter-service calls.
 *
 * Node's default `dns.lookup` runs getaddrinfo on the libuv threadpool (4 threads).
 * When a container is stopped, Docker DNS takes ~5s to fail the lookup, so a few
 * concurrent calls to the dead service fill the threadpool and calls to HEALTHY
 * services queue behind them and time out: a cascading failure inside the process.
 *
 * This lookup uses the c-ares resolver (asynchronous, no threadpool), a short
 * DNS timeout, and a small positive cache. A dead dependency now only slows
 * down the calls made to that dependency.
 */
const resolver = new dns.promises.Resolver({
  timeout: envInt('DNS_TIMEOUT_MS', 500),
  tries: 2,
});

const CACHE_TTL_MS = envInt('DNS_CACHE_TTL_MS', 5000);
const cache = new Map<string, { address: string; expiresAt: number }>();

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

function reply(options: dns.LookupOptions, callback: LookupCallback, address: string): void {
  const family = net.isIPv6(address) ? 6 : 4;
  if (options.all) callback(null, [{ address, family }]);
  else callback(null, address, family);
}

export function serviceLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  // IP literals and localhost (tests, local runs) do not need DNS
  if (net.isIP(hostname)) return reply(options, callback, hostname);
  if (hostname === 'localhost') return dns.lookup(hostname, options, callback as never);

  const cached = cache.get(hostname);
  if (cached && cached.expiresAt > Date.now()) return reply(options, callback, cached.address);

  resolver.resolve4(hostname).then(
    (addresses) => {
      const address = addresses[0];
      if (!address) {
        callback(Object.assign(new Error(`No address for ${hostname}`), { code: 'ENOTFOUND' }), '');
        return;
      }
      cache.set(hostname, { address, expiresAt: Date.now() + CACHE_TTL_MS });
      reply(options, callback, address);
    },
    (error: NodeJS.ErrnoException) => {
      cache.delete(hostname);
      callback(error, '');
    },
  );
}
