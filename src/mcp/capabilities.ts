// D-16 capability probe checklist. Executes live MCP calls against the smallest repo in the
// workspace and records the result as a CapabilityMatrix. Every probe is individually wrapped
// so one failure does not poison the others — we want a full matrix for debugging.

import { getBranches, getCommits, getFileOrDirectory, listRepos, listTools } from "./client.js";
import type { McpSession } from "./types.js";

export interface CapabilityMatrix {
  handshake: "OK" | "FAIL";
  transport_kind: "streamable-http" | "sse";
  sse_deprecation_warning_emitted: boolean;
  tools: {
    bitbucketRepository: "OK" | "MISSING";
    bitbucketRepoContent: "OK" | "MISSING";
    all_tools: string[];
  };
  max_depth_supported: "OK" | "FAIL" | "UNKNOWN";
  head_sha_location: "mainbranch.target.hash" | "branches_get_required" | "UNKNOWN";
  files_get_directory_listing: "OK" | "FAIL" | "UNKNOWN";
  commit_enumeration: "OK" | "SINGLE_ONLY" | "UNKNOWN";
  probe_repo_used: string | null;
  errors: string[];
}

export async function runCapabilityProbe(
  session: McpSession,
  opts: { workspace: string },
): Promise<CapabilityMatrix> {
  const errors: string[] = [];
  const matrix: CapabilityMatrix = {
    handshake: "OK",
    transport_kind: session.transportKind,
    sse_deprecation_warning_emitted: session.transportKind === "sse",
    tools: {
      bitbucketRepository: "MISSING",
      bitbucketRepoContent: "MISSING",
      all_tools: [],
    },
    max_depth_supported: "UNKNOWN",
    head_sha_location: "UNKNOWN",
    files_get_directory_listing: "UNKNOWN",
    commit_enumeration: "UNKNOWN",
    probe_repo_used: null,
    errors,
  };

  // Probe 1: tool enumeration
  try {
    const tools = await listTools(session);
    matrix.tools.all_tools = tools.map((t) => t.name);
    if (matrix.tools.all_tools.includes("bitbucketRepository")) {
      matrix.tools.bitbucketRepository = "OK";
    }
    if (matrix.tools.all_tools.includes("bitbucketRepoContent")) {
      matrix.tools.bitbucketRepoContent = "OK";
    }
  } catch (e) {
    errors.push(`tool enumeration: ${errorMessage(e)}`);
  }

  // Need a sample repo to run the remaining probes.
  let sampleSlug: string | null = null;
  let sampleHeadSha: string | null = null;
  try {
    const repos = await listRepos(session, opts.workspace);
    if (repos.length === 0) {
      errors.push("workspace has no repos — cannot probe further");
    } else {
      const sorted = [...repos].sort((a, b) => (a.size_bytes ?? 0) - (b.size_bytes ?? 0));
      const first = sorted[0];
      if (first) {
        sampleSlug = first.slug;
        sampleHeadSha = first.head_sha || null;
        matrix.probe_repo_used = sampleSlug;
        matrix.head_sha_location = sampleHeadSha ? "mainbranch.target.hash" : "UNKNOWN";
      }
    }
  } catch (e) {
    errors.push(`listRepos probe: ${errorMessage(e)}`);
  }

  if (sampleSlug && sampleHeadSha) {
    // Probe 2: max_depth acceptance + directory-listing shape
    try {
      const res = await getFileOrDirectory(session, {
        workspace: opts.workspace,
        repoSlug: sampleSlug,
        ref: sampleHeadSha,
        path: "/",
        maxDepth: 3,
      });
      if (res.kind === "directory") {
        matrix.files_get_directory_listing = "OK";
        const anyNested = res.entries.some((e) => e.path.split("/").length >= 3);
        matrix.max_depth_supported = anyNested ? "OK" : "FAIL";
      } else {
        matrix.files_get_directory_listing = "FAIL";
      }
    } catch (e) {
      const msg = errorMessage(e);
      if (/max_depth|depth|unknown param/i.test(msg)) {
        matrix.max_depth_supported = "FAIL";
        errors.push(`max_depth probe: ${msg}`);
      } else {
        errors.push(`files.get probe: ${msg}`);
      }
    }

    // Probe 3: head_sha fallback via branches.get when mainbranch.target.hash missing
    if (matrix.head_sha_location === "UNKNOWN") {
      try {
        const branches = await getBranches(session, {
          workspace: opts.workspace,
          repoSlug: sampleSlug,
        });
        const first = branches[0];
        if (first?.target_sha) {
          matrix.head_sha_location = "branches_get_required";
        }
      } catch (e) {
        errors.push(`branches probe: ${errorMessage(e)}`);
      }
    }

    // Probe 4: commit enumeration (limit=5)
    try {
      const commits = await getCommits(session, {
        workspace: opts.workspace,
        repoSlug: sampleSlug,
        limit: 5,
      });
      matrix.commit_enumeration = commits.length > 1 ? "OK" : "SINGLE_ONLY";
    } catch (e) {
      errors.push(`commits probe: ${errorMessage(e)}`);
      matrix.commit_enumeration = "UNKNOWN";
    }
  }

  return matrix;
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
