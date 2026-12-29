import chalk from "chalk";
import { CommandRouter } from "../commands/router";
import { registry } from "../commands/index";
import type { CommandContext } from "../commands/types";
import { shutdown } from "../ai/session/shutdown";
import * as readline from "readline/promises";
import { select, isCancel } from "@clack/prompts";
import { autocomplete } from "@clack/prompts";
import { loadHistory, appendHistory } from "./history";
import { workspace } from "../workspace";
import { activity } from "./activity";
import { describeError } from "../modes/run-turn";
import { getSession } from "../modes/session";
import { ensureMarked } from "./terminal-md";
import path from "path";
import { aiSession } from "../ai/session";
import { sessionTracker } from "../ai/session/session-tracker";

function getSessionRibbon(): string {
    const sess = aiSession.get();
    const model = sess.model ? sess.model.split("/").pop() : "default";
    const ticker = sessionTracker.getTickerSummary();
    
    return `${chalk.dim("╭─")} ${chalk.hex("#818CF8").bold("🐾 AdiClaw")} ${chalk.dim("│")} ${chalk.cyan(`🤖 ${model}`)} ${chalk.dim("│")} ${getSession().mode === "ask" ? chalk.yellow("ask") : chalk.green("agent")} ${chalk.dim("│")} ${chalk.yellowBright(ticker)}`;
}

const PROMPT = `${chalk.dim("╰─")} ${chalk.hex("#A5B4FC").bold("adiclaw")} ${chalk.dim("> ")}`;

function completer(line: string) {
    const completions = registry.list().map(c => `/${c.name}`);
    const hits = completions.filter((c) => c.startsWith(line));
    return [hits.length ? hits : completions, line] as [string[], string];
}

export async function runREPL() {
    console.log(
        chalk.dim("  Ask a question or describe a task. / for commands, @ for files, Esc to interrupt.\n")
    );

    let prefilledInput = "";
    const globalHistory = loadHistory();
    
    // We recreate the readline interface in each loop iteration.
    // This is vital to ensure readline is COMPLETELY detached when @clack/prompts 
    // runs during commands, preventing keyboard duplication glitches!
    while (true) {
        if (!prefilledInput) {
            console.log(getSessionRibbon());
        }

        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
            history: globalHistory,
            completer: completer,
        });

        // Ctrl+C clears the line, or quits when it is empty
        rl.on("SIGINT", () => {
            if (rl.line) rl.write(null, { ctrl: true, name: "u" });
            else void context.exit();
        });
        let answered = false;
        rl.on("close", () => {
            if (!answered) shutdown("completed", 0); // Ctrl+D
        });

        if (prefilledInput) {
            rl.write(prefilledInput);
            prefilledInput = "";
        }

        const context: CommandContext = {
            async exit() {
                rl.close();
                shutdown("completed", 0);
            },
            clear() {
                console.clear();
            },
        };
        const router = new CommandRouter(registry, context);

        let slashIntercepted = false;
        let atIntercepted = false;

        const onKeypress = (str: string, key: any) => {
            // Intercept slash if it's the first character on the line
            if (rl.line === "/" && str === "/") {
                setTimeout(() => {
                    // If they kept typing (pasting/fast typing), abort the dropdown
                    if (rl.line !== "/") return;

                    process.stdout.write('\x1b[2K\r'); // clear line
                    slashIntercepted = true;
                    rl.write('\n'); // Force rl.question to resolve so we can safely exit the readline loop
                }, 10);
            }

            // Intercept @ symbol if it's preceded by space or at start of line
            if (str === "@") {
                const isAtStartOrSpace = rl.line === "@" || rl.line.endsWith(" @");
                if (isAtStartOrSpace) {
                    setTimeout(() => {
                        if (!rl.line.endsWith("@")) return;

                        process.stdout.write('\x1b[2K\r'); // clear line
                        atIntercepted = true;
                        rl.write('\n'); // Force rl.question to resolve
                    }, 10);
                }
            }
        };

        process.stdin.on("keypress", onKeypress);

        // Wait for user to press Enter or for our interceptor to force a newline
        const question = rl.question(PROMPT);
        setTimeout(ensureMarked, 50); // load the renderer while the user types
        const answer = await question;
        answered = true;
        
        process.stdin.removeListener("keypress", onKeypress);
        
        // Ensure rl is completely shut down before executing commands or launching clack
        rl.close();

        // If the user triggered the slash dropdown
        if (slashIntercepted) {
            const commands = registry.list().map(c => ({
                label: `/${c.name.padEnd(10)} - ${chalk.dim(c.description)}`,
                value: c.name,
            }));

            process.stdout.write('\x1b[s'); // Save cursor
            console.log(); // Give clack room to render

            const choice = await select({
                message: "Choose a command",
                options: commands,
            });

            process.stdout.write('\x1b[u\x1b[J'); // Restore cursor and erase menu

            if (!isCancel(choice)) {
                prefilledInput = `/${choice} `; // Pre-fill buffer for next loop
            } else {
                prefilledInput = "/"; 
            }
            continue; // Restart the loop (creates a fresh rl)
        }

        if (atIntercepted) {
            const cwd = process.cwd();
            await workspace.refresh(cwd); // include files created since startup
            const files = workspace.list().map(f => {
                const rel = path.relative(cwd, f.path);
                return {
                    label: rel,
                    value: rel,
                };
            });

            process.stdout.write('\x1b[s'); // Save cursor
            console.log(); // Give clack room to render

            const choice = await autocomplete({
                message: "Mention a file",
                options: files,
                placeholder: 'Type a filename...',
            });

            process.stdout.write('\x1b[u\x1b[J'); // Restore cursor and erase menu

            if (!isCancel(choice)) {
                prefilledInput = answer.substring(0, answer.length - 1) + `@${choice} `;
            } else {
                prefilledInput = answer; 
            }
            continue;
        }

        // If we reached here, the user actually pressed Enter on the rl prompt
        const input = answer.trim();
        if (!input) continue;
        
        // Don't add duplicate of previous command to history
        if (globalHistory[0] !== input) {
            globalHistory.unshift(input);
            appendHistory(input);
        }

        // Command executes with full terminal control (rl is dead)
        // An error ends the command, never the session
        try {
            const handled = await router.handle(input);

            if (!handled) {
                // Not a slash command — treat as a natural-language prompt
                await getSession().send(input);
            }
        } catch (error) {
            activity.stop();
            console.log(chalk.red(`\n✖ ${describeError(error)}\n`));
        }
    }
}
