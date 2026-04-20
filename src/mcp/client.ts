// SOLE @modelcontextprotocol/sdk import site for the runtime code path (FOUND-04).
// Extractors and storage layer receive plain TypeScript objects — never SDK types.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { AuthExpiredError, McpToolError, TransportError } from "./errors.js";
import { callToolWithRetry } from "./rate-limit.js";
import {
  type AnyClientTransport,
  createTransport,
  isAuthError,
  isStreamableUnsupported,
  type TransportKind,
} from "./transport.js";
import type {
  BranchRecord,
  CommitRecord,
  DirectoryEntry,
  DirectoryListing,
  FileContent,
  McpSession,
  RepoRecord,
  TreeResult,
} from "./types.js";

export interface ConnectOpts {
  url: string;
  onSseDeprecationWarning?: () => void;
  // Test seam: override transport factory for fallback testing.
  transportFactory?: (
    url: string,
    kind: TransportKind,
  ) => { transport: AnyClientTransport; kind: TransportKind };
}

export async function connect(opts: ConnectOpts): Promise<McpSession> {
  const factory = opts.transportFactory ?? ((url, kind) => createTransport({ url, kind }));

  // Attempt Streamable HTTP first. On fallback-eligible failure, SCRAP that client and build a
  // fresh one for the SSE attempt — the SDK's Protocol.connect() assigns `_transport` before
  // calling transport.start(), so a half-initialized client cannot be reused.
  const tryConnect = async (
    kind: TransportKind,
  ): Promise<{ client: Client; kind: TransportKind }> => {
    const made = factory(opts.url, kind);
    const client = new Client({ name: "bitbucket-review", version: "0.1.0" }, { capabilities: {} });
    await client.connect(made.transport as unknown as Transport);
    return { client, kind: made.kind };
  };

  let result: { client: Client; kind: TransportKind };
  try {
    result = await tryConnect("streamable-http");
  } catch (err) {
    if (isAuthError(err)) throw new AuthExpiredError();
    if (!isStreamableUnsupported(err)) {
      throw new TransportError("streamable-http", err);
    }
    // D-14: fall back to SSE with deprecation warning.
    opts.onSseDeprecationWarning?.();
    try {
      result = await tryConnect("sse");
    } catch (sseErr) {
      if (isAuthError(sseErr)) throw new AuthExpiredError();
      throw new TransportError("sse", sseErr);
    }
  }

  return {
    client: result.client,
    transportKind: result.kind,
    mcpUrl: opts.url,
    close: async () => {
      await result.client.close();
    },
  };
}

export async function listTools(
  session: McpSession,
): Promise<Array<{ name: string; description?: string }>> {
  const out: Array<{ name: string; description?: string }> = [];
  let cursor: string | undefined;
  do {
    const page = await session.client.listTools(cursor ? { cursor } : undefined);
    for (const t of page.tools) {
      out.push(
        t.description === undefined
          ? { name: t.name }
          : { name: t.name, description: t.description },
      );
    }
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export async function listRepos(session: McpSession, workspace: string): Promise<RepoRecord[]> {
  const all: RepoRecord[] = [];
  let cursor: string | undefined;
  do {
    const result = await callToolWithRetry(() =>
      session.client.callTool({
        name: "bitbucketRepository",
        arguments: {
          action: "list",
          workspace,
          ...(cursor !== undefined ? { cursor } : {}),
        },
      }),
    );
    if (result.isError) {
      throw new McpToolError("bitbucketRepository.list", firstTextContent(result));
    }
    const parsed = parseRepoListResult(result, workspace);
    all.push(...parsed.repos);
    cursor = parsed.nextCursor;
  } while (cursor);
  return all;
}

export async function getFileOrDirectory(
  session: McpSession,
  args: {
    workspace: string;
    repoSlug: string;
    ref: string;
    path: string;
    maxDepth?: number;
    onRetryAttempt?: () => void;
  },
): Promise<TreeResult> {
  const result = await callToolWithRetry(
    () =>
      session.client.callTool({
        name: "bitbucketRepoContent",
        arguments: {
          action: "files.get",
          workspace: args.workspace,
          repo_slug: args.repoSlug,
          commit: args.ref,
          path: args.path,
          ...(args.maxDepth !== undefined ? { max_depth: args.maxDepth } : {}),
        },
      }),
    args.onRetryAttempt ? { onRetryAttempt: args.onRetryAttempt } : {},
  );
  if (result.isError) {
    throw new McpToolError("bitbucketRepoContent.files.get", firstTextContent(result));
  }
  return parseTreeResult(result, args);
}

export async function getBranches(
  session: McpSession,
  args: { workspace: string; repoSlug: string },
): Promise<BranchRecord[]> {
  const result = await callToolWithRetry(() =>
    session.client.callTool({
      name: "bitbucketRepoContent",
      arguments: {
        action: "branch.get",
        workspace: args.workspace,
        repo_slug: args.repoSlug,
      },
    }),
  );
  if (result.isError) {
    throw new McpToolError("bitbucketRepoContent.branch.get", firstTextContent(result));
  }
  return parseBranchList(result);
}

export async function getCommits(
  session: McpSession,
  args: { workspace: string; repoSlug: string; ref?: string; limit?: number },
): Promise<CommitRecord[]> {
  const result = await callToolWithRetry(() =>
    session.client.callTool({
      name: "bitbucketRepoContent",
      arguments: {
        action: "commit.get",
        workspace: args.workspace,
        repo_slug: args.repoSlug,
        ...(args.ref !== undefined ? { ref: args.ref } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      },
    }),
  );
  if (result.isError) {
    throw new McpToolError("bitbucketRepoContent.commit.get", firstTextContent(result));
  }
  return parseCommitList(result);
}

// --- defensive parsers -------------------------------------------------------
// Response shapes are [ASSUMED] per Bitbucket REST conventions; validated at runtime.

function firstTextContent(result: unknown): string {
  const rec = asRecord(result);
  const content = rec?.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      const itemRec = asRecord(item);
      if (itemRec?.type === "text" && typeof itemRec.text === "string") {
        return itemRec.text.slice(0, 500);
      }
    }
  }
  if (typeof rec?.structuredContent === "object" && rec.structuredContent !== null) {
    try {
      return JSON.stringify(rec.structuredContent).slice(0, 500);
    } catch {
      // fall through
    }
  }
  return "<no text content>";
}

function parseRepoListResult(
  result: unknown,
  workspace: string,
): { repos: RepoRecord[]; nextCursor: string | undefined } {
  const payload = extractStructuredPayload(result);
  const repos: RepoRecord[] = [];
  const items = Array.isArray(payload?.values)
    ? payload.values
    : Array.isArray(payload?.repositories)
      ? payload.repositories
      : Array.isArray(payload)
        ? payload
        : [];

  for (const raw of items) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const slug = stringField(rec, "slug") ?? stringField(rec, "name");
    if (!slug) continue;
    const fullName = stringField(rec, "full_name") ?? `${workspace}/${slug}`;
    const mainBranch = asRecord(rec.mainbranch);
    const mainTarget = asRecord(mainBranch?.target);
    const links = asRecord(rec.links);
    const html = asRecord(links?.html);

    repos.push({
      slug,
      full_name: fullName,
      workspace,
      url: stringField(html, "href") ?? stringField(rec, "url") ?? "",
      description: stringField(rec, "description"),
      primary_language: stringField(rec, "language"),
      size_bytes: numberField(rec, "size"),
      default_branch:
        stringField(mainBranch, "name") ?? stringField(rec, "default_branch") ?? "main",
      head_sha: stringField(mainTarget, "hash") ?? stringField(rec, "head_sha") ?? "",
      // WR-04: leave last_commit_at as null when the upstream response has no date. isActive()
      // returns false for null rather than throwing, avoiding confusing "invalid ISO date: "
      // fetch_failed reports for empty/archived repos.
      last_commit_at:
        stringField(mainTarget, "date") ??
        stringField(rec, "updated_on") ??
        stringField(rec, "last_commit_at"),
      created_at: stringField(rec, "created_on") ?? stringField(rec, "created_at") ?? "",
    });
  }

  const nextCursor = stringField(payload, "next_cursor") ?? stringField(payload, "nextCursor");
  return { repos, nextCursor: nextCursor ?? undefined };
}

function parseTreeResult(result: unknown, args: { path: string; ref: string }): TreeResult {
  const payload = extractStructuredPayload(result);
  if (!payload) {
    throw new McpToolError("bitbucketRepoContent.files.get", "missing payload");
  }

  // Directory shape: { entries: [...] } or { values: [...] with kind/type markers }.
  const entries = Array.isArray(payload.entries)
    ? payload.entries
    : Array.isArray(payload.values)
      ? payload.values
      : null;
  if (entries) {
    const parsedEntries: DirectoryEntry[] = entries
      .map((e) => asRecord(e))
      .filter((e): e is Record<string, unknown> => e !== undefined)
      .map((e) => ({
        path: stringField(e, "path") ?? "",
        kind:
          stringField(e, "type") === "commit_directory" ||
          stringField(e, "kind") === "directory" ||
          stringField(e, "type") === "directory"
            ? ("directory" as const)
            : ("file" as const),
        size: numberField(e, "size"),
        commit_sha: stringField(asRecord(e.commit), "hash") ?? stringField(e, "commit_sha"),
      }));
    const listing: DirectoryListing = {
      path: stringField(payload, "path") ?? args.path,
      ref: stringField(payload, "commit") ?? args.ref,
      entries: parsedEntries,
      kind: "directory",
    };
    return listing;
  }

  // File shape: { bytes } or { content } (base64/string) or { data }
  const bytesField = payload.bytes ?? payload.content ?? payload.data;
  let buf: Buffer;
  if (Buffer.isBuffer(bytesField)) {
    buf = bytesField;
  } else if (typeof bytesField === "string") {
    // Heuristic: if looks like base64, decode; otherwise treat as UTF-8 text.
    buf =
      /^[A-Za-z0-9+/=\n\r]+$/.test(bytesField) && bytesField.length > 0
        ? Buffer.from(bytesField, "base64")
        : Buffer.from(bytesField, "utf8");
  } else {
    buf = Buffer.alloc(0);
  }
  const file: FileContent = {
    path: stringField(payload, "path") ?? args.path,
    ref: stringField(payload, "commit") ?? args.ref,
    bytes: buf,
    size: numberField(payload, "size") ?? buf.length,
    kind: "file",
  };
  return file;
}

function parseBranchList(result: unknown): BranchRecord[] {
  const payload = extractStructuredPayload(result);
  const items = Array.isArray(payload?.values)
    ? payload.values
    : Array.isArray(payload?.branches)
      ? payload.branches
      : Array.isArray(payload)
        ? payload
        : [];
  const out: BranchRecord[] = [];
  for (const raw of items) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const name = stringField(rec, "name");
    if (!name) continue;
    const target = asRecord(rec.target);
    out.push({
      name,
      target_sha: stringField(target, "hash") ?? stringField(rec, "target_sha") ?? "",
      target_date: stringField(target, "date") ?? stringField(rec, "target_date") ?? "",
    });
  }
  return out;
}

function parseCommitList(result: unknown): CommitRecord[] {
  const payload = extractStructuredPayload(result);
  const items = Array.isArray(payload?.values)
    ? payload.values
    : Array.isArray(payload?.commits)
      ? payload.commits
      : Array.isArray(payload)
        ? payload
        : [];
  const out: CommitRecord[] = [];
  for (const raw of items) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const sha = stringField(rec, "hash") ?? stringField(rec, "sha");
    if (!sha) continue;
    const author = asRecord(rec.author);
    const user = asRecord(author?.user);
    out.push({
      sha,
      author_email:
        stringField(author, "raw") ??
        stringField(user, "email") ??
        stringField(rec, "author_email"),
      author_name:
        stringField(user, "display_name") ??
        stringField(user, "nickname") ??
        stringField(rec, "author_name"),
      date: stringField(rec, "date") ?? "",
    });
  }
  return out;
}

// Pull the structured payload out of either structuredContent or the first JSON text block.
function extractStructuredPayload(result: unknown): Record<string, unknown> | null {
  const rec = asRecord(result);
  if (!rec) return null;
  if (rec.structuredContent && typeof rec.structuredContent === "object") {
    return rec.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(rec.content)) {
    for (const item of rec.content) {
      const itemRec = asRecord(item);
      if (itemRec?.type === "text" && typeof itemRec.text === "string") {
        try {
          const parsed = JSON.parse(itemRec.text);
          if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
        } catch {
          // Fall through — probably human-readable text, not JSON.
        }
      }
    }
  }
  return null;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function stringField(rec: Record<string, unknown> | undefined | null, key: string): string | null {
  if (!rec) return null;
  const v = rec[key];
  return typeof v === "string" ? v : null;
}

function numberField(rec: Record<string, unknown> | undefined | null, key: string): number | null {
  if (!rec) return null;
  const v = rec[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
