import chalk from "chalk";
import type { Command } from "./types";
import { getSession } from "../modes/session";

export const undoCommand: Command = {
    name: "undo",
    description: "Undo the agent's last file edits (not shell commands)",

    async execute() {
        const { restored, skipped } = await getSession().undo();
        for (const file of restored) console.log(chalk.green(`  ✔ Restored ${file}`));
        for (const file of skipped) console.log(chalk.yellow(`  ⚠ Left ${file} alone: it changed since the edit`));
        if (restored.length + skipped.length === 0) console.log(chalk.dim("  Nothing to undo."));
        console.log();
    }
};
