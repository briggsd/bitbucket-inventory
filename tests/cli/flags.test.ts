import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveActiveDays,
  resolveDataDir,
  resolveMcpUrl,
  resolveWorkspace,
} from "../../src/cli/flags.js";

const ENV_KEYS = [
  "ROVO_MCP_URL",
  "ROVO_WORKSPACE",
  "BITBUCKET_REVIEW_ACTIVE_DAYS",
  "BITBUCKET_REVIEW_DATA_DIR",
];

describe("resolveMcpUrl", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("CLI value takes precedence over env var", () => {
    process.env.ROVO_MCP_URL = "https://env.example.com/mcp";
    const res = resolveMcpUrl("https://cli.example.com/mcp");
    expect(res).toEqual({ url: "https://cli.example.com/mcp" });
  });

  it("falls back to ROVO_MCP_URL env var when CLI value missing", () => {
    process.env.ROVO_MCP_URL = "https://env.example.com/mcp";
    const res = resolveMcpUrl(undefined);
    expect(res).toEqual({ url: "https://env.example.com/mcp" });
  });

  it("returns error when both CLI and env var are missing", () => {
    const res = resolveMcpUrl(undefined);
    expect(res).toEqual({
      error: "--mcp-url <url> or ROVO_MCP_URL env var is required",
    });
  });

  it("returns error for invalid URL", () => {
    const res = resolveMcpUrl("not-a-url");
    expect(res).toEqual({ error: "invalid --mcp-url: not-a-url" });
  });
});

describe("resolveWorkspace", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("accepts valid slugs", () => {
    expect(resolveWorkspace("acme-inc")).toEqual({ workspace: "acme-inc" });
    expect(resolveWorkspace("abc_123")).toEqual({ workspace: "abc_123" });
    expect(resolveWorkspace("A0")).toEqual({ workspace: "A0" });
  });

  it("rejects path traversal and invalid characters", () => {
    const r1 = resolveWorkspace("foo/../bar");
    expect(r1).toHaveProperty("error");
    const r2 = resolveWorkspace("foo bar");
    expect(r2).toHaveProperty("error");
    const r3 = resolveWorkspace("-leading-dash");
    expect(r3).toHaveProperty("error");
    const r4 = resolveWorkspace("");
    expect(r4).toHaveProperty("error");
  });

  it("returns error when both CLI and env var are missing", () => {
    const res = resolveWorkspace(undefined);
    expect(res).toEqual({
      error: "--workspace <slug> or ROVO_WORKSPACE env var is required",
    });
  });

  it("falls back to ROVO_WORKSPACE env var", () => {
    process.env.ROVO_WORKSPACE = "myworkspace";
    const res = resolveWorkspace(undefined);
    expect(res).toEqual({ workspace: "myworkspace" });
  });
});

describe("resolveActiveDays", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("defaults to 90", () => {
    expect(resolveActiveDays(undefined)).toBe(90);
  });

  it("reads BITBUCKET_REVIEW_ACTIVE_DAYS env var", () => {
    process.env.BITBUCKET_REVIEW_ACTIVE_DAYS = "30";
    expect(resolveActiveDays(undefined)).toBe(30);
  });

  it("CLI value overrides env var", () => {
    process.env.BITBUCKET_REVIEW_ACTIVE_DAYS = "30";
    expect(resolveActiveDays("60")).toBe(60);
  });

  it("throws on invalid value", () => {
    expect(() => resolveActiveDays("zero")).toThrow(/invalid active-days/);
    expect(() => resolveActiveDays("0")).toThrow(/invalid active-days/);
    expect(() => resolveActiveDays("-5")).toThrow(/invalid active-days/);
  });
});

describe("resolveDataDir", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("returns null when nothing set", () => {
    expect(resolveDataDir(undefined)).toBeNull();
  });

  it("reads BITBUCKET_REVIEW_DATA_DIR env var", () => {
    process.env.BITBUCKET_REVIEW_DATA_DIR = "/tmp/data";
    expect(resolveDataDir(undefined)).toBe("/tmp/data");
  });

  it("CLI value overrides env var", () => {
    process.env.BITBUCKET_REVIEW_DATA_DIR = "/tmp/data";
    expect(resolveDataDir("/custom")).toBe("/custom");
  });
});
