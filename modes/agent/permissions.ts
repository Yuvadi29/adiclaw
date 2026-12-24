import chalk from "chalk";
import { isCancel, select } from "@clack/prompts";
import { activity } from "../../tui/activity";
import { mcpRegistry } from "../../mcp";

export type PermissionAnswer = "once" | "always" | "deny";
export type AskPermission = (toolName: string, args: unknown) => Promise<PermissionAnswer>;

/**
 * Built-in tools that run without a prompt: they only read, or they stage a
 * change that is reviewed before it is applied. Anything not listed asks.
 */
const AUTO_APPROVED = new Set([
    "read_file",
    "list_files",
    "search_files",
    "analyze_codebase",
    "list_skills",
    "read_skill",
    "obsidian_search",
    "obsidian_read",
    "search_memory",
    "save_memory",
    "manage_tasks",
    "web_search",
    "web_crawl",
    "fetch_url",
    // Staged until the approval step
    "create_file",
    "modify_file",
    "delete_file",
    "create_folder",
    "execute_shell",
]);

export function needsPermission(toolName: string): boolean {
    return !AUTO_APPROVED.has(toolName) && !mcpRegistry.isReadOnly(toolName);
}

/** Show arguments in full where possible, with terminal control characters removed. */
export function formatArgs(args: unknown, limit = 2000): string {
    const text = (JSON.stringify(args, null, 2) ?? "").replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "?");
    return text.length > limit
        ? `${text.slice(0, limit)}\n… ${text.length - limit} more characters not shown`
        : text;
}

async function askUser(toolName: string, args: unknown): Promise<PermissionAnswer> {
    if (!process.stdin.isTTY) return "deny"; // nobody can answer

    const resume = activity.pause();
    try {
        console.log(`\n${chalk.yellow("Permission needed:")} ${chalk.bold(toolName)}\n${chalk.dim(formatArgs(args))}`);
        const answer = await select<PermissionAnswer>({
            message: `Allow ${toolName}?`,
            options: [
                { value: "once", label: "Yes, once" },
                { value: "always", label: `Yes, and allow ${toolName} for this session` },
                { value: "deny", label: "No" },
            ],
            initialValue: "deny",
        });
        return isCancel(answer) ? "deny" : answer;
    } finally {
        resume();
    }
}

export class PermissionGate {
    private readonly allowed = new Set<string>();
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly ask: AskPermission = askUser) { }

    /** Resolves to whether the call may run. Prompts appear one at a time. */
    check(toolName: string, args: unknown): Promise<boolean> {
        if (!needsPermission(toolName)) return Promise.resolve(true);

        const turn = this.queue.then(async () => {
            if (this.allowed.has(toolName)) return true;
            const answer = await this.ask(toolName, args);
            if (answer === "always") this.allowed.add(toolName);
            return answer !== "deny";
        });
        this.queue = turn.catch(() => undefined);
        return turn;
    }
}

export const permissionGate = new PermissionGate();

/** Put every tool in a set behind the gate. */
export function guardTools<T extends Record<string, any>>(tools: T, gate: PermissionGate = permissionGate): T {
    return Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [
            name,
            {
                ...tool,
                execute: async (args: unknown, options: unknown) =>
                    (await gate.check(name, args))
                        ? tool.execute(args, options)
                        : `Permission denied: the user did not allow ${name}. Do not retry it; continue another way or ask them.`,
            },
        ]),
    ) as T;
}
