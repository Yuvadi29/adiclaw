import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

export const clearCommand: Command = {
    name: "clear",
    aliases: ["cls", "new"],
    description: "Start a new conversation",

    async execute(_args, context) {
        getSession().reset();
        context.clear();
        console.log(chalk.dim("  New conversation.\n"));
    }
};
