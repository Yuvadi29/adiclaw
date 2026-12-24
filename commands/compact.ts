import chalk from "chalk";
import type { Command } from "./types";
import { describeError } from "../modes/run-turn";
import { getSession } from "../modes/session";
import { activity } from "../tui/activity";
import { listenForInterrupt } from "../tui/interrupt";

export const compactCommand: Command = {
    name: "compact",
    description: "Summarise the conversation to free context: /compact [what to focus on]",

    async execute(args) {
        const session = getSession();
        if (session.isEmpty) {
            console.log(chalk.dim("  Nothing to summarise yet.\n"));
            return;
        }
        const controller = new AbortController();
        const keyboard = listenForInterrupt(() => controller.abort());
        activity.start("Summarising");
        let message: string;
        try {
            const { before, after } = await session.compact(args.join(" ") || undefined, controller.signal);
            message = chalk.green(`  ✔ ${before.toLocaleString()} → ${after.toLocaleString()} tokens\n`);
        } catch (error) {
            message = controller.signal.aborted
                ? chalk.yellow("  Stopped. Nothing was changed.\n")
                : chalk.yellow(`  Not summarised: ${describeError(error)}\n`);
        } finally {
            keyboard.stop();
            activity.stop();
        }
        console.log(message);
    }
};
