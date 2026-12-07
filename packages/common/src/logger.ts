import dgram from 'node:dgram';
import winston from 'winston';
import Transport from 'winston-transport';
import { POD_NAME, SERVICE_NAME, env, envBool, envInt } from './config';
import { getContext } from './context';
import { serviceLookup } from './dns';

/**
 * Structured JSON logging (Phase 6 - Pillar 1).
 *
 * Every entry contains: timestamp (ISO 8601), service, level, eventType,
 * correlationId and the relevant business context (orderId, customerId, ...).
 * Logs are written to stdout (docker logs) and shipped to Logstash over UDP.
 */

const MESSAGE = Symbol.for('message');
const MAX_UDP_PAYLOAD = 60_000;

export type LogMeta = Record<string, unknown>;

export function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const extra = error as Error & { code?: unknown; statusCode?: unknown; kind?: unknown; service?: unknown };
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      ...(extra.code !== undefined ? { code: String(extra.code) } : {}),
      ...(extra.statusCode !== undefined ? { statusCode: Number(extra.statusCode) } : {}),
      ...(extra.kind !== undefined ? { kind: String(extra.kind) } : {}),
      ...(extra.service !== undefined ? { targetService: String(extra.service) } : {}),
    };
  }
  return { name: 'NonError', message: String(error) };
}

/** Ships each JSON log line as one UDP datagram: fire-and-forget, never blocks or crashes the service. */
class LogstashUdpTransport extends Transport {
  // Non-blocking resolver (see dns.ts): when Logstash is unreachable, its name
  // takes ~5 s to fail with the default lookup, and one lookup per log line
  // would saturate the libuv threadpool, starving the database reconnections.
  private readonly socket = dgram.createSocket({
    type: 'udp4',
    lookup: (hostname, _options, callback) => serviceLookup(hostname, {}, callback as never),
  });

  constructor(
    private readonly host: string,
    private readonly port: number,
  ) {
    super();
    this.socket.on('error', () => undefined);
    this.socket.unref();
  }

  override log(info: Record<string | symbol, unknown>, callback: () => void): void {
    const line = info[MESSAGE];
    if (typeof line === 'string') {
      const payload = Buffer.from(line);
      if (payload.length <= MAX_UDP_PAYLOAD) {
        this.socket.send(payload, this.port, this.host, () => undefined);
      }
    }
    callback();
  }

  override close(): void {
    try {
      this.socket.close();
    } catch {
      // already closed
    }
  }
}

const enrich = winston.format((info) => {
  const context = getContext();
  info.level = info.level.toUpperCase();
  info.service = SERVICE_NAME;
  if (POD_NAME) info.pod = POD_NAME;
  info.correlationId = info.correlationId ?? context?.correlationId ?? 'system';
  if (context?.user && info.userId === undefined) {
    info.userId = context.user.id;
    info.userRole = context.user.role;
  }
  for (const [key, value] of Object.entries(info)) {
    if (value instanceof Error) info[key] = serializeError(value);
  }
  // `error` is always an object so Elasticsearch keeps a single mapping for it
  if (info.error !== undefined && (typeof info.error !== 'object' || info.error === null)) {
    info.error = serializeError(info.error);
  }
  return info;
});

const transports: Transport[] = [new winston.transports.Console()];
if (envBool('LOGSTASH_ENABLED', true)) {
  transports.push(new LogstashUdpTransport(env('LOGSTASH_HOST', 'logstash'), envInt('LOGSTASH_PORT', 5000)));
}

const baseLogger = winston.createLogger({
  level: env('LOG_LEVEL', 'info').toLowerCase(),
  format: winston.format.combine(
    winston.format.timestamp({ format: () => new Date().toISOString() }),
    enrich(),
    winston.format.json(),
  ),
  transports,
});

function write(level: 'error' | 'warn' | 'info' | 'debug', eventType: string, message: string, meta?: LogMeta): void {
  baseLogger.log({ level, message, eventType, ...meta });
}

export const logger = {
  error: (eventType: string, message: string, meta?: LogMeta) => write('error', eventType, message, meta),
  warn: (eventType: string, message: string, meta?: LogMeta) => write('warn', eventType, message, meta),
  info: (eventType: string, message: string, meta?: LogMeta) => write('info', eventType, message, meta),
  debug: (eventType: string, message: string, meta?: LogMeta) => write('debug', eventType, message, meta),
  isDebugEnabled: () => baseLogger.isDebugEnabled(),
  flush: () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
};

export type Logger = typeof logger;
