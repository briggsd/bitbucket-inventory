// Three-level logger (quiet/normal/verbose) per D-03.
// Plain text only — D-04 Pitfall 6: no ANSI color in default mode.
// Windows backslashes normalized to forward slashes for clickable paths.

export type LogLevel = "quiet" | "normal" | "verbose";
export type RepoLineSymbol = "→" | "✓" | "✗";

export interface Logger {
  level: LogLevel;
  info(msg: string): void;
  verbose(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  repoLine(symbol: RepoLineSymbol, slug: string, detail: string): void;
}

function normalizePath(msg: string): string {
  // Only convert Windows-style backslash sequences; do NOT strip legitimate escape sequences
  // in message text. Restrict to path-like patterns where we see a drive letter or leading \\.
  return msg.replace(/[A-Za-z]:\\[^\s"']*/g, (match) => match.replace(/\\/g, "/"));
}

export function createLogger(level: LogLevel): Logger {
  return {
    level,
    info(msg: string): void {
      if (level === "quiet") return;
      process.stdout.write(`${normalizePath(msg)}\n`);
    },
    verbose(msg: string): void {
      if (level !== "verbose") return;
      process.stdout.write(`${normalizePath(msg)}\n`);
    },
    warn(msg: string): void {
      process.stderr.write(`warn: ${normalizePath(msg)}\n`);
    },
    error(msg: string): void {
      process.stderr.write(`error: ${normalizePath(msg)}\n`);
    },
    repoLine(symbol: RepoLineSymbol, slug: string, detail: string): void {
      if (level === "quiet") return;
      process.stdout.write(`${symbol} ${slug} ${detail}\n`);
    },
  };
}
