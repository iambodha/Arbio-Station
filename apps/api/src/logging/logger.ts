import { redact, redactString } from './redact.js';

/** Structured JSON logs, one line per entry, always redacted (see redact.ts). */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const RANK: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(base: LogFields): Logger;
}

export type LogSink = (line: string) => void;

export interface LoggerOptions {
  readonly level?: LogLevel;
  readonly sink?: LogSink;
  readonly base?: LogFields;
  readonly now?: () => Date;
}

const stdoutSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

export const createLogger = (options: LoggerOptions = {}): Logger => {
  const level = options.level ?? 'info';
  const sink = options.sink ?? stdoutSink;
  const base = options.base ?? {};
  const now = options.now ?? (() => new Date());

  const write = (lvl: LogLevel, msg: string, fields?: LogFields): void => {
    if (RANK[lvl] < RANK[level]) return;
    const entry = redact({ ...base, ...fields });
    const record =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? entry : {};
    try {
      sink(
        JSON.stringify({
          level: lvl,
          time: now().toISOString(),
          msg: redactString(msg),
          ...record,
        }),
      );
    } catch {
      // Logging must never break a request.
    }
  };

  return {
    debug: (msg, fields) => write('debug', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
    child: (extra) => createLogger({ level, sink, now, base: { ...base, ...extra } }),
  };
};

/** Collects lines in memory (tests). */
export const memorySink = (): { readonly lines: string[]; readonly sink: LogSink } => {
  const lines: string[] = [];
  return { lines, sink: (line) => lines.push(line) };
};

/** A logger that drops everything. */
export const silentLogger: Logger = createLogger({ sink: () => {} });
