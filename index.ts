#!/usr/bin/env bun

import { Command } from "commander";
import { runWakeUp } from "./tui/wakeup";
import { setupShutdownHandlers, shutdown } from "./ai/session/shutdown";

setupShutdownHandlers();

const program = new Command();

program.name("adiclaw").description("AdiClaw CLI Tool").version("0.0.1");

program
  .command("new")
  .description("Create a new adiclaw project")
  .action(async () => {
    console.log("Creating new adiclaw project...");
  });

program
  .command("wakeup", { isDefault: true })
  .description("Start AdiClaw in this folder")
  .action(async () => {
    await runWakeUp();
  });

await program.parseAsync(process.argv);
shutdown("completed", 0);
