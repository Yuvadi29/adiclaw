#!/usr/bin/env bun

import { Command } from "commander";
import { setupShutdownHandlers, shutdown } from "./ai/session/shutdown";

interface Options {
  continue?: boolean;
  resume?: string | true;
  print?: string;
  ask?: boolean;
  allow: string[];
}

const program = new Command();

program
  .name("adiclaw")
  .description("A terminal coding agent. Run it in the project you want to work on.")
  .version("0.1.0");

const start = program
  .command("wakeup", { isDefault: true })
  .description("Start AdiClaw in this folder")
  .option("-c, --continue", "carry on the last conversation in this folder")
  .option("-r, --resume [id]", "choose an earlier conversation, or give its ID")
  .option("-p, --print <prompt>", "do one task, print the answer and exit")
  .option("--ask", "with --print: read only")
  .option("--allow <rule>", 'with --print: allow a kind of change, such as edit or "shell:bun test" (repeatable)', (rule: string, all: string[]) => [...all, rule], [])
  .action(async (options: Options) => {
    if (options.print !== undefined) {
      const { runPrintMode } = await import("./tui/print-mode");
      process.exit(await runPrintMode(options.print, { allow: options.allow, ask: options.ask ?? false }));
    }
    setupShutdownHandlers();
    const { runWakeUp } = await import("./tui/wakeup");
    await runWakeUp({ resume: options.continue ? "last" : options.resume });
    shutdown("completed", 0);
  });

program
  .command("setup")
  .description("Choose a model and save your keys and settings")
  .action(async () => {
    const { runSetup } = await import("./commands/setup");
    await runSetup();
    process.exit(0);
  });

// These options belong to the default command, whose help is otherwise easy to miss
program.addHelpText("after", () => {
  const help = start.createHelp();
  const rows = help.visibleOptions(start).map((o) => `  ${help.optionTerm(o).padEnd(24)}${help.optionDescription(o)}`);
  return `\nWhen starting:\n${rows.join("\n")}`;
});

await program.parseAsync(process.argv);
