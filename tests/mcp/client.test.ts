// Client integration tests (T8-T13). Use the low-level Server + InMemoryTransport to round-trip
// real MCP messages. Transport fallback + auth gating (T14/T15) are in `client-fallback.test.ts`.
// We avoid the high-level `McpServer.tool()` wrapper because its callback arity confuses
// no-schema tools (pagination breaks when `args` is routed as `extra`).

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { getFileOrDirectory, listRepos, listTools } from "../../src/mcp/client.js";
import { McpToolError } from "../../src/mcp/errors.js";
import type { McpSession } from "../../src/mcp/types.js";

// ---- Test fixture helpers ---------------------------------------------------

interface ToolSpec {
  name: string;
  description?: string;
  handler: (args: Record<string, unknown>) => Promise<{
    isError?: boolean;
    content: Array<{ type: "text"; text: string }>;
  }>;
}

async function makeLinkedSession(tools: ToolSpec[]): Promise<McpSession> {
  const server = new Server(
    { name: "fake-rovo", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) =>
      t.description === undefined
        ? { name: t.name, inputSchema: { type: "object" as const } }
        : { name: t.name, description: t.description, inputSchema: { type: "object" as const } },
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${request.params.name}` }],
      };
    }
    return tool.handler((request.params.arguments ?? {}) as Record<string, unknown>);
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: "bitbucket-review", version: "0.1.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return {
    client,
    transportKind: "streamable-http",
    mcpUrl: "inmem://fixture",
    close: async () => {
      await client.close();
      // client.close() propagates through the linked pair and calls server-side onclose.
      // Calling server.close() again is harmless but guarantees the Protocol releases its
      // transport reference.
      await server.close().catch(() => undefined);
    },
  };
}

function textResult(payload: unknown, isError = false) {
  return {
    isError,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload),
      },
    ],
  };
}

// =============================================================================
// T8/T9/T13: listRepos
// =============================================================================
describe("listRepos", () => {
  it("T8: round-trips RepoRecord[] of length 2", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepository",
        handler: async () =>
          textResult({
            values: [
              {
                slug: "service-a",
                full_name: "acme/service-a",
                description: "A service",
                language: "TypeScript",
                size: 12345,
                mainbranch: {
                  name: "main",
                  target: { hash: "aaaa1111", date: "2026-04-01T00:00:00Z" },
                },
                links: { html: { href: "https://bitbucket.org/acme/service-a" } },
                created_on: "2024-01-01T00:00:00Z",
                updated_on: "2026-04-01T00:00:00Z",
              },
              {
                slug: "service-b",
                full_name: "acme/service-b",
                description: null,
                language: "Python",
                size: 9999,
                mainbranch: {
                  name: "main",
                  target: { hash: "bbbb2222", date: "2026-03-01T00:00:00Z" },
                },
                links: { html: { href: "https://bitbucket.org/acme/service-b" } },
                created_on: "2024-02-01T00:00:00Z",
                updated_on: "2026-03-01T00:00:00Z",
              },
            ],
          }),
      },
    ]);
    try {
      const repos = await listRepos(session, "acme");
      expect(repos).toHaveLength(2);
      expect(repos[0]).toMatchObject({
        slug: "service-a",
        workspace: "acme",
        head_sha: "aaaa1111",
        primary_language: "TypeScript",
        default_branch: "main",
      });
      expect(repos[1]!.slug).toBe("service-b");
    } finally {
      await session.close();
    }
  });

  it("T9: paginates via next_cursor", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepository",
        handler: async (args) => {
          if (!args.cursor) {
            return textResult({
              values: [
                {
                  slug: "r1",
                  mainbranch: {
                    name: "main",
                    target: { hash: "h1", date: "2026-01-01T00:00:00Z" },
                  },
                },
              ],
              next_cursor: "page2",
            });
          }
          return textResult({
            values: [
              {
                slug: "r2",
                mainbranch: {
                  name: "main",
                  target: { hash: "h2", date: "2026-01-02T00:00:00Z" },
                },
              },
            ],
          });
        },
      },
    ]);
    try {
      const repos = await listRepos(session, "acme");
      expect(repos).toHaveLength(2);
      expect(repos.map((r) => r.slug)).toEqual(["r1", "r2"]);
    } finally {
      await session.close();
    }
  });

  it("T13: result.isError=true throws McpToolError", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepository",
        handler: async () => textResult({ message: "workspace not found" }, true),
      },
    ]);
    try {
      await expect(listRepos(session, "missing")).rejects.toBeInstanceOf(McpToolError);
    } finally {
      await session.close();
    }
  });
});

// =============================================================================
// T10: listTools
// =============================================================================
describe("listTools", () => {
  it("T10: returns registered tool names", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepository",
        description: "repo list/get",
        handler: async () => textResult({ values: [] }),
      },
      {
        name: "bitbucketRepoContent",
        description: "file tree",
        handler: async () => textResult({ values: [] }),
      },
    ]);
    try {
      const tools = await listTools(session);
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual(["bitbucketRepoContent", "bitbucketRepository"]);
    } finally {
      await session.close();
    }
  });
});

// =============================================================================
// T11/T12: getFileOrDirectory polymorphism
// =============================================================================
describe("getFileOrDirectory", () => {
  it("T11: returns DirectoryListing when response has entries", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepoContent",
        handler: async () =>
          textResult({
            path: "/",
            commit: "abc",
            entries: [
              { path: "src/index.ts", type: "file", size: 100, commit: { hash: "abc" } },
              { path: "src", type: "commit_directory", size: null },
            ],
          }),
      },
    ]);
    try {
      const res = await getFileOrDirectory(session, {
        workspace: "acme",
        repoSlug: "repo",
        ref: "abc",
        path: "/",
        maxDepth: 3,
      });
      expect(res.kind).toBe("directory");
      if (res.kind === "directory") {
        expect(res.entries).toHaveLength(2);
        expect(res.entries[0]!.kind).toBe("file");
        expect(res.entries[1]!.kind).toBe("directory");
      }
    } finally {
      await session.close();
    }
  });

  it("T12: returns FileContent when response has bytes/content", async () => {
    const session = await makeLinkedSession([
      {
        name: "bitbucketRepoContent",
        handler: async () =>
          textResult({
            path: "src/index.ts",
            commit: "abc",
            content: Buffer.from("console.log(1);\n").toString("base64"),
            size: 16,
          }),
      },
    ]);
    try {
      const res = await getFileOrDirectory(session, {
        workspace: "acme",
        repoSlug: "repo",
        ref: "abc",
        path: "src/index.ts",
      });
      expect(res.kind).toBe("file");
      if (res.kind === "file") {
        expect(res.bytes.toString("utf8")).toContain("console.log");
        expect(res.size).toBe(16);
      }
    } finally {
      await session.close();
    }
  });
});
