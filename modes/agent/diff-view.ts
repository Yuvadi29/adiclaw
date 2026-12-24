import chalk from "chalk";
import { createTwoFilesPatch } from "diff";
import { stripControl } from "../../tui/text";
import type { FileChange } from "./tool-executor";

const MAX_LINES = 80;

/** Coloured diff of a change, cut to a readable length with the rest counted. */
export function formatChange(change: FileChange): string {
    const lines = createTwoFilesPatch(change.path, change.path, change.before ?? "", change.after ?? "", "", "", {
        context: 3,
    })
        .split("\n")
        .slice(4) // file headers, already shown in the title
        .map(stripControl);
    if (lines.at(-1) === "") lines.pop();

    const shown = lines.slice(0, MAX_LINES).map((line) => {
        if (line.startsWith("+")) return chalk.green(line);
        if (line.startsWith("-")) return chalk.red(line);
        return chalk.dim(line);
    });
    if (lines.length > MAX_LINES) shown.push(chalk.yellow(`… ${lines.length - MAX_LINES} more lines not shown`));
    return shown.join("\n");
}
