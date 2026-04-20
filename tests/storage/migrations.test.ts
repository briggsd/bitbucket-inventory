// T1-T4 — openDb runs migrations, sets WAL + foreign_keys + user_version, and is idempotent.

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { openDb } from "../../src/storage/db.js";

describe("migrations", () => {
  it("T1: fresh DB has user_version=0; after openDb has user_version=1 and all four tables", () => {
    // Pre-check: raw DB without migration runner
    const raw = new Database(":memory:");
    expect(raw.pragma("user_version", { simple: true })).toBe(0);
    raw.close();

    const db = openDb(":memory:");
    try {
      expect(db.pragma("user_version", { simple: true })).toBe(1);

      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as Array<{ name: string }>;
      const names = tables.map((t) => t.name);
      expect(names).toEqual(["mcp_capabilities", "repos", "scan_files", "scans"]);
    } finally {
      db.close();
    }
  });

  it("T2: openDb on already-migrated DB is idempotent (user_version stays 1)", () => {
    // Use a shared in-memory DB name pattern so two openings see the same DB
    // Actually better-sqlite3 :memory: gives separate DBs. Use a physical temp file.
    const path = `C:\\Users\\jedan\\AppData\\Local\\Temp\\bbr-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`;
    const db1 = openDb(path);
    expect(db1.pragma("user_version", { simple: true })).toBe(1);
    db1.close();

    const db2 = openDb(path);
    try {
      expect(db2.pragma("user_version", { simple: true })).toBe(1);
      // Sanity: tables still there after reopen
      const tables = db2
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as Array<{ name: string }>;
      expect(tables.map((t) => t.name)).toEqual([
        "mcp_capabilities",
        "repos",
        "scan_files",
        "scans",
      ]);
    } finally {
      db2.close();
      // Cleanup
      try {
        const fs = require("node:fs");
        fs.unlinkSync(path);
        fs.unlinkSync(`${path}-shm`);
        fs.unlinkSync(`${path}-wal`);
      } catch {
        /* cleanup best-effort */
      }
    }
  });

  it("T3: journal_mode is 'wal' and foreign_keys is on", () => {
    // WAL mode requires a file-backed DB; :memory: does not actually switch to WAL.
    // Use a physical temp file.
    const path = `C:\\Users\\jedan\\AppData\\Local\\Temp\\bbr-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`;
    const db = openDb(path);
    try {
      expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    } finally {
      db.close();
      try {
        const fs = require("node:fs");
        fs.unlinkSync(path);
        fs.unlinkSync(`${path}-shm`);
        fs.unlinkSync(`${path}-wal`);
      } catch {
        /* ignore */
      }
    }
  });

  it("T4: latest_complete_scan view exists and returns 0 rows on empty DB", () => {
    const db = openDb(":memory:");
    try {
      const rows = db.prepare(`SELECT * FROM latest_complete_scan`).all();
      expect(rows).toEqual([]);
    } finally {
      db.close();
    }
  });
});
