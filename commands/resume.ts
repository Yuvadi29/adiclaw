import chalk from "chalk";
import { isCancel, select } from "@clack/prompts";
import type { Command } from "./types";
import { getSession } from "../modes/session";
import { stripControl } from "../tui/text";

function ago(time: number): string {
    const minutes = Math.floor((Date.now() - time) / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 60 / 24)}d ago`;
}

/** Load a conversation and show where it stopped. */
export function resumeSession(id: string) {
    const session = getSession();
    session.resume(id);
    console.log(chalk.dim("\n  Resumed. The last messages were:\n"));
    for (const { role, text } of session.recap()) {
        const line = stripControl(text).replace(/\s+/g, " ").slice(0, 200);
        console.log(`  ${role === "user" ? chalk.cyan("You:") : chalk.green("AdiClaw:")} ${line}`);
    }
    console.log();
}

/** Let the user choose a conversation of this project. Returns false if none was resumed. */
export async function pickSession(): Promise<boolean> {
    const saved = getSession().savedSessions();
    if (saved.length === 0) {
        console.log(chalk.dim("  No saved conversations for this folder.\n"));
        return false;
    }
    const choice = await select<string>({
        message: "Which conversation?",
        options: saved.map((s) => ({ value: s.id, label: stripControl(s.title), hint: ago(s.updatedAt) })),
        maxItems: 12,
    });
    if (isCancel(choice)) return false;
    resumeSession(choice);
    return true;
}

export const resumeCommand: Command = {
    name: "resume",
    description: "Carry on an earlier conversation in this folder",

    async execute() {
        await pickSession();
    }
};
