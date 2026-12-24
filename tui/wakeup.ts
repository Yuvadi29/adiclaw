import chalk from "chalk";
import figlet from "figlet";
import { aiSession } from "../ai/session";
import { sessionTracker } from "../ai/session/session-tracker";
import { settings } from "../config/settings";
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
  const config = settings();
  aiSession.set({
    provider: config.provider,
    model: config.model,
    providerName: config.providerName,
    think: config.think,
  });
  sessionTracker.start(config.providerName, config.model);
  memory.initialize();

  console.log(chalk.hex("#A5B4FC")(banner().trimEnd()));
  console.log(chalk.dim(`  ${config.providerName} · ${config.model} · ${process.cwd()}\n`));

  for (const warning of config.warnings) console.log(chalk.yellow(`  ⚠ ${warning}`));
  if (!config.configured) console.log(chalk.dim("  First time here? Run `adiclaw setup` to choose a model and save your keys.\n"));
  if (config.provider === "openrouter" && !config.keys.openrouter) {
    console.log(chalk.yellow("  ⚠ No OpenRouter key found. Add one with: adiclaw setup\n"));
  }

  // Neither may delay the prompt. If one fails, whatever needs it says so.
  initMCP().catch(() => {});
  getSession().prewarm().catch(() => {});

  await runREPL();
}
