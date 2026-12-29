import path from "node:path";
import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

export const saveCommand: Command = {
    name: "save",
    description: "Save the conversation to a Markdown file: /save [name.md]",

    async execute(args) {
        const session = getSession();
        if (session.isEmpty) {
            console.log(chalk.dim("  Nothing to save yet.\n"));
            return;
        }
        const name = args.join(" ") || "conversation.md";
        const target = path.resolve(process.cwd(), name.endsWith(".md") ? name : `${name}.md`);
        if (await Bun.file(target).exists()) {
            console.log(chalk.yellow(`  ${target} already exists. Choose another name: /save name.md\n`));
            return;
        }
        await Bun.write(target, session.toMarkdown());
        console.log(chalk.green(`  ✔ Saved ${target}\n`));
    }
};
