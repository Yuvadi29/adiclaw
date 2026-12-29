import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

export const agentCommand: Command = {
    name: "agent",
    aliases: ["a"],
    description: "Do a task, or switch to Agent mode: edits and commands, with your approval",

    async execute(args) {
        const session = getSession();
        session.mode = "agent";
        if (args.length > 0) await session.send(args.join(" "));
        else console.log(chalk.dim("  Agent mode. I ask before changing files or running commands.\n"));
    }
};
