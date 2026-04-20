// Sole better-sqlite3 import site (storage layering rule).
// Opens DB with WAL + foreign_keys + synchronous=NORMAL, then runs migrations to latest version.
// Pitfall 3: if WAL rejection occurs (network FS, etc.), the error from pragma() is raised to
// the caller so doctor can surface it with actionable context.

import Database from "better-sqlite3";
import { runMigrations } from "./migrations/index.js";

export type Db = Database.Database;

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  runMigrations(db);
  return db;
}
