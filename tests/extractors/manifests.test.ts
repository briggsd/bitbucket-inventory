// T11-T15 — INV-04 manifest presence detection.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { detectManifests } from "../../src/extractors/manifests.js";
import type { CapabilityMatrix } from "../../src/mcp/capabilities.js";
import type { McpSession } from "../../src/mcp/types.js";

interface FakeCallRecorder {
  args: Array<Record<string, unknown>>;
}

async function makeSession(
  recorder: FakeCallRecorder,
  handler: (args: Record<string, unknown>) => {
    isError?: boolean;
    content: Array<{ type: "text"; text: string }>;
  },
): Promise<McpSession> {
  const server = new Server(
    { name: "fake-rovo", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: "bitbucketRepoContent", inputSchema: { type: "object" as const } }],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    recorder.args.push(args);
    return handler(args);
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "test", version: "0.0.1" }, { capabilities: {} });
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

function text(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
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

describe("detectManifests", () => {
  it("T11: package.json at depth 1 + src/foo.ts at depth 2 → has_package_json=true", async () => {
    const rec: FakeCallRecorder = { args: [] };
    const session = await makeSession(rec, () =>
      text({
        path: "/",
        commit: "abc",
        entries: [
          { path: "package.json", type: "file", size: 200 },
          { path: "src/foo.ts", type: "file", size: 100 },
        ],
      }),
    );
    try {
      const { flags } = await detectManifests({
        session,
        workspace: "acme",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(flags.has_package_json).toBe(true);
      expect(flags.has_pyproject_toml).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("T12: pyproject.toml at depth 1 → has_pyproject_toml=true", async () => {
    const rec: FakeCallRecorder = { args: [] };
    const session = await makeSession(rec, () =>
      text({
        path: "/",
        commit: "abc",
        entries: [{ path: "pyproject.toml", type: "file", size: 500 }],
      }),
    );
    try {
      const { flags } = await detectManifests({
        session,
        workspace: "a",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(flags.has_pyproject_toml).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("T13: MyApp.csproj suffix match → has_csproj=true", async () => {
    const rec: FakeCallRecorder = { args: [] };
    const session = await makeSession(rec, () =>
      text({
        path: "/",
        commit: "abc",
        entries: [
          { path: "MyApp.csproj", type: "file", size: 1000 },
          { path: "README.md", type: "file", size: 50 },
        ],
      }),
    );
    try {
      const { flags } = await detectManifests({
        session,
        workspace: "a",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(flags.has_csproj).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("T14: empty tree → all flags false, no crash", async () => {
    const rec: FakeCallRecorder = { args: [] };
    const session = await makeSession(rec, () => text({ path: "/", commit: "abc", entries: [] }));
    try {
      const { flags } = await detectManifests({
        session,
        workspace: "a",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps(),
      });
      expect(flags.has_package_json).toBe(false);
      expect(flags.has_pyproject_toml).toBe(false);
      expect(flags.has_requirements_txt).toBe(false);
      expect(flags.has_pipfile).toBe(false);
      expect(flags.has_pom_xml).toBe(false);
      expect(flags.has_go_mod).toBe(false);
      expect(flags.has_csproj).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("T15: max_depth_supported='FAIL' → calls getFileOrDirectory WITHOUT max_depth arg", async () => {
    const rec: FakeCallRecorder = { args: [] };
    const session = await makeSession(rec, () => text({ path: "/", commit: "abc", entries: [] }));
    try {
      await detectManifests({
        session,
        workspace: "a",
        repoSlug: "r",
        ref: "abc",
        capabilities: caps({ max_depth_supported: "FAIL" }),
      });
      // One call; args should NOT contain max_depth.
      expect(rec.args).toHaveLength(1);
      expect(rec.args[0]).not.toHaveProperty("max_depth");
    } finally {
      await session.close();
    }
  });
});
