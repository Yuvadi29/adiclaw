import chalk from "chalk";
import figlet from "figlet";
import { aiSession } from "../ai/session";
import { sessionTracker } from "../ai/session/session-tracker";
import { saveSettingsFile, setSettings, settings } from "../config/settings";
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
export async function runWakeUp({ resume }: { resume?: string | true } = {}) {
  if (!settings().configured && process.stdin.isTTY) {
    const { runSetup } = await import("../commands/setup");
    await runSetup();
    setSettings(); // read what was saved
    if (!settings().configured) {
      saveSettingsFile({}); // setup was cancelled: do not ask on every start
      setSettings();
    }
  }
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
  if (config.provider === "openrouter" && !config.keys.openrouter) {
    console.log(chalk.yellow("  ⚠ No OpenRouter key found. Add one with: adiclaw setup\n"));
  }

  // Neither may delay the prompt. If one fails, whatever needs it says so.
  initMCP().catch(() => {});
  getSession().prewarm().catch(() => {});

  if (resume) await resumeFrom(resume);
  await runREPL();
}

async function resumeFrom(which: string | true) {
  const { pickSession, resumeSession } = await import("../commands/resume");
  if (which === true) {
    await pickSession();
    return;
  }
  const id = which === "last" ? getSession().savedSessions()[0]?.id : which;
  try {
    if (id) resumeSession(id);
    else console.log(chalk.dim("  No earlier conversation in this folder. Starting a new one.\n"));
  } catch {
    console.log(chalk.yellow(`  No conversation ${id} in this folder. Starting a new one.\n`));
  }
}
