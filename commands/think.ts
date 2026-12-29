import chalk from "chalk";
import type { Command } from "./types";
import { aiSession } from "../ai/session";

export const thinkCommand: Command = {
    name: "think",
    description: "Turn reasoning on or off for local thinking models (off is faster)",

    async execute(args) {
        const session = aiSession.get();
        const think = args[0] === "on" ? true : args[0] === "off" ? false : !session.think;
        aiSession.set({ ...session, think });
        console.log(chalk.dim(`  Thinking is ${think ? "on: slower, better on hard tasks" : "off"}.`));
        if (session.provider !== "ollama") console.log(chalk.dim("  This applies to Ollama models only."));
        console.log();
    }
};
