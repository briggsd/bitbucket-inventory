// Migration runner: reads numbered *.sql files from this directory, sorts by filename,
// and applies each with version > current user_version inside a single transaction.
// Uses import.meta.url for NodeNext ESM-safe path resolution.
//
// WR-07: uses .immediate() so the transaction acquires a RESERVED lock up front. With the
// default BEGIN DEFERRED, two concurrent processes opening a fresh DB could both enter the
// migration transaction, both read user_version=0, and then race on the `PRAGMA user_version`
// write. Immediate mode forces the second process to wait (SQLITE_BUSY-with-retry via the
// better-sqlite3 busy timeout), making back-to-back `doctor` / `scan` invocations safe.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";

const MIGRATIONS_DIR = dirname(fileURLToPath(import.meta.url));

export function runMigrations(db: Database.Database): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const tx = db.transaction(() => {
    for (const file of files) {
      const version = Number.parseInt(file.slice(0, 4), 10);
      if (!Number.isFinite(version) || version <= current) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      db.exec(sql);
      db.pragma(`user_version = ${version}`);
    }
  });
  tx.immediate();
}
