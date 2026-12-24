import chalk from "chalk";
import figlet from "figlet";
import { aiSession } from "../ai/session";
import { sessionTracker } from "../ai/session/session-tracker";
import { loadConfig } from "../config/config";
import { initMCP } from "../mcp";
import { memory } from "../memory";
import { getSession } from "../modes/session";
import { runREPL } from "./repl";

function banner(): string {
  try {
    return figlet.textSync("AdiClaw", { font: "ANSI Shadow" });
  } catch {
    return figlet.textSync("AdiClaw");
  }
}

/** Show the prompt at once. Everything slow happens behind it. */
export async function runWakeUp() {
  const config = loadConfig();
  aiSession.set({
    provider: config.provider,
    model: config.model,
    providerName: config.providerName,
    think: process.env.ADICLAW_THINK === "1",
  });
  sessionTracker.start(config.providerName, config.model);
  memory.initialize();

  console.log(chalk.hex("#A5B4FC")(banner().trimEnd()));
  console.log(chalk.dim(`  ${config.providerName} · ${config.model} · ${process.cwd()}\n`));

  // Neither may delay the prompt. If one fails, whatever needs it says so.
  initMCP().catch(() => {});
  getSession().prewarm().catch(() => {});

  await runREPL();
}
