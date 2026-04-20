// T6-T10 — INV-03 CODEOWNERS probe order (Pitfall 4) + most-frequent-committer fallback.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { resolveOwner } from "../../src/extractors/codeowners.js";
import type { CapabilityMatrix } from "../../src/mcp/capabilities.js";
import type { McpSession } from "../../src/mcp/types.js";

interface CallRecord {
  tool: string;
  args: Record<string, unknown>;
}

async function makeSession(
  recorder: CallRecord[],
  router: (r: CallRecord) => {
    isError?: boolean;
    content: Array<{ type: "text"; text: string }>;
  },
): Promise<McpSession> {
  const server = new Server(
    { name: "fake-rovo", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: "bitbucketRepoContent", inputSchema: { type: "object" as const } },
      { name: "bitbucketRepository", inputSchema: { type: "object" as const } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const rec: CallRecord = {
      tool: request.params.name,
      args: (request.params.arguments ?? {}) as Record<string, unknown>,
    };
    recorder.push(rec);
    return router(rec);
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "t", version: "0.0.1" }, { capabilities: {} });
  await client.connect(clientT);
  return {
    client,
    transportKind: "streamable-http",
    mcpUrl: "inmem://fixture",
    close: async () => {
      await client.close();
      await server.close().catch(() => undefined);
    },
  };
}

function text(payload: unknown, isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
}

function fileResult(path: string, body: string) {
  return text({
    path,
    commit: "abc",
    content: Buffer.from(body, "utf8").toString("base64"),
    size: body.length,
  });
}

function caps(overrides: Partial<CapabilityMatrix> = {}): CapabilityMatrix {
  return {
    handshake: "OK",
    transport_kind: "streamable-http",
    sse_deprecation_warning_emitted: false,
    tools: { bitbucketRepository: "OK", bitbucketRepoContent: "OK", all_tools: [] },
    max_depth_supported: "OK",
    head_sha_location: "mainbranch.target.hash",
    files_get_directory_listing: "OK",
    commit_enumeration: "OK",
    probe_repo_used: null,
    errors: [],
    ...overrides,
  };
}

describe("resolveOwner", () => {
  it("T6: .bitbucket/CODEOWNERS with `* @alice\\n/src @bob\\n` → owner=@alice (last-match for /)", async () => {
    const rec: CallRecord[] = [];
    const session = await makeSession(rec, (r) => {
      if (r.tool === "bitbucketRepoContent" && r.args.action === "files.get") {
        if (r.args.path === ".bitbucket/CODEOWNERS") {
          return fileResult(".bitbucket/CODEOWNERS", "* @alice\n/src @bob\n");
        }
      }
      return text({ message: "not found" }, true);
    });
    try {
      const out = await resolveOwner({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(out.source).toBe("codeowners");
      // `*` is the last-listed pattern matching `/` after the reversed-order scan.
      expect(out.owner).toBe("@alice");
    } finally {
      await session.close();
    }
  });

  it("T7: first probe path 404, root-level CODEOWNERS hit → owner from there", async () => {
    const rec: CallRecord[] = [];
    const session = await makeSession(rec, (r) => {
      if (r.tool === "bitbucketRepoContent" && r.args.action === "files.get") {
        if (r.args.path === ".bitbucket/CODEOWNERS") return text({ message: "not found" }, true);
        if (r.args.path === "CODEOWNERS") return fileResult("CODEOWNERS", "* @team-root\n");
      }
      return text({ message: "not found" }, true);
    });
    try {
      const out = await resolveOwner({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(out.source).toBe("codeowners");
      expect(out.owner).toBe("@team-root");
    } finally {
      await session.close();
    }
  });

  it("T8: all 4 probes miss, getCommits returns 3 alice / 1 bob → most_frequent_committer=alice", async () => {
    const rec: CallRecord[] = [];
    const session = await makeSession(rec, (r) => {
      if (r.tool === "bitbucketRepoContent" && r.args.action === "files.get") {
        return text({ message: "not found" }, true);
      }
      if (r.tool === "bitbucketRepoContent" && r.args.action === "commit.get") {
        return text({
          values: [
            { hash: "1", author: { raw: "alice@x.com" }, date: "2026-01-01T00:00:00Z" },
            { hash: "2", author: { raw: "alice@x.com" }, date: "2026-01-02T00:00:00Z" },
            { hash: "3", author: { raw: "alice@x.com" }, date: "2026-01-03T00:00:00Z" },
            { hash: "4", author: { raw: "bob@x.com" }, date: "2026-01-04T00:00:00Z" },
          ],
        });
      }
      return text({ message: "unknown" }, true);
    });
    try {
      const out = await resolveOwner({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(out.source).toBe("most_frequent_committer");
      expect(out.owner).toBe("alice@x.com");
    } finally {
      await session.close();
    }
  });

  it("T9: all probes miss AND commit_enumeration=SINGLE_ONLY → owner=null, source=none, no hang", async () => {
    const rec: CallRecord[] = [];
    const session = await makeSession(rec, () => text({ message: "not found" }, true));
    try {
      const out = await resolveOwner({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps({ commit_enumeration: "SINGLE_ONLY" }),
      });
      expect(out.source).toBe("none");
      expect(out.owner).toBeNull();
      // Also ensure we did NOT call commit.get.
      expect(rec.find((c) => c.args.action === "commit.get")).toBeUndefined();
    } finally {
      await session.close();
    }
  });

  it("T10: probe order is exactly [.bitbucket/CODEOWNERS, CODEOWNERS, docs/CODEOWNERS, .github/CODEOWNERS]", async () => {
    const rec: CallRecord[] = [];
    const session = await makeSession(rec, (r) => {
      if (r.tool === "bitbucketRepoContent" && r.args.action === "files.get") {
        return text({ message: "not found" }, true);
      }
      if (r.tool === "bitbucketRepoContent" && r.args.action === "commit.get") {
        return text({ values: [] });
      }
      return text({ message: "unk" }, true);
    });
    try {
      await resolveOwner({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      const probedPaths = rec
        .filter((c) => c.args.action === "files.get")
        .map((c) => String(c.args.path));
      expect(probedPaths).toEqual([
        ".bitbucket/CODEOWNERS",
        "CODEOWNERS",
        "docs/CODEOWNERS",
        ".github/CODEOWNERS",
      ]);
    } finally {
      await session.close();
    }
  });
});
