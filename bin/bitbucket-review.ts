#!/usr/bin/env node
import { Command } from "commander";
import { registerDoctorCommand } from "../src/cli/commands/doctor.js";
import { registerScanCommand } from "../src/cli/commands/scan.js";
import { EXIT_ABORTED, EXIT_USAGE } from "../src/cli/exit.js";

const program = new Command();
program
  .name("bitbucket-review")
  .description("Inventory Bitbucket Cloud repos via Rovo MCP")
  .version("0.1.0")
  .configureHelp({ sortSubcommands: false })
  .showHelpAfterError();

registerDoctorCommand(program);
registerScanCommand(program);

if (process.argv.length <= 2) {
  program.outputHelp();
  process.exit(EXIT_USAGE);
}

program.parseAsync(process.argv).catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`error: ${msg}\n`);
  process.exit(EXIT_ABORTED);
});
