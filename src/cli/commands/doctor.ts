// NOTE: This is a Task 1 stub. The full doctor implementation lands in Task 3.
// It exists here so bin/bitbucket-review.ts type-checks during Task 1.

import type { Command } from "commander";

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .description("Probe Rovo MCP capabilities (handshake, tools, max_depth) and cache results")
    .action(() => {
      process.stderr.write("error: doctor not yet implemented (Task 3)\n");
      process.exit(2);
    });
}
