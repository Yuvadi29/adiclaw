import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

export const askCommand: Command = {
    name: "ask",
    description: "Ask one read-only question, or switch to read-only Ask mode",

    async execute(args) {
        const session = getSession();
        if (args.length > 0) {
            await session.send(args.join(" "), "ask");
            return;
        }
        session.mode = "ask";
        console.log(chalk.dim("  Ask mode. I can read but not change anything. /agent switches back.\n"));
    }
};
