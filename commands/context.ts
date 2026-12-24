import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

const WIDTH = 40;

export const contextCommand: Command = {
    name: "context",
    description: "Show how much of the model's context is in use",

    async execute() {
        const { fixed, conversation, window } = getSession().contextUse();
        const used = fixed + conversation;
        const cells = (tokens: number) => Math.min(WIDTH, Math.round((tokens / window) * WIDTH));
        const bar = chalk.cyan("█".repeat(cells(fixed))) + chalk.green("█".repeat(Math.min(cells(conversation), WIDTH - cells(fixed))));
        const free = Math.max(0, WIDTH - cells(fixed) - cells(conversation));

        console.log(`\n  ${bar}${chalk.dim("░".repeat(free))} ${Math.round((used / window) * 100)}% of ${window.toLocaleString()} tokens`);
        console.log(`  ${chalk.cyan("■")} Prompt and tools  ${fixed.toLocaleString()}`);
        console.log(`  ${chalk.green("■")} Conversation      ${conversation.toLocaleString()}`);
        console.log(chalk.dim("  Estimates. /compact summarises the conversation.\n"));
    }
};
