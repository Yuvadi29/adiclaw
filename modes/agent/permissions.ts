import chalk from "chalk";
import { isCancel, select } from "@clack/prompts";
import { activity } from "../../tui/activity";
import { stripControl } from "../../tui/text";

export type PermissionAnswer = "once" | "always" | "deny";

export interface PermissionRequest {
    /** What "always" remembers for the rest of the session. */
    key: string;
    alwaysLabel: string;
    title: string;
    /** Command, diff or arguments, safe to print. */
    detail: string;
}

/**
 * How a tool is allowed to run. "auto" tools only read. Any other tool runs
 * alone and in the order the model called it, after its request is approved.
 */
export type ToolPolicy = "auto" | ((args: any) => "auto" | (() => PermissionRequest | Promise<PermissionRequest>));

export type AskPermission = (request: PermissionRequest) => Promise<PermissionAnswer>;

/** Arguments in full where possible, without anything that can drive the terminal. */
export function formatArgs(args: unknown, limit = 2000): string {
    const text = stripControl(JSON.stringify(args, null, 2) ?? "");
    return text.length > limit
        ? `${text.slice(0, limit)}\n… ${text.length - limit} more characters not shown`
        : text;
}

/** Takes the keyboard from the interrupt listener while a prompt is open. */
let pauseKeyboard: (() => () => void) | undefined;
export function setKeyboardOwner(pause: (() => () => void) | undefined) {
    pauseKeyboard = pause;
}

async function askUser(request: PermissionRequest): Promise<PermissionAnswer> {
    if (activity.silent || !process.stdin.isTTY) {
        console.error(`Not allowed: ${request.title}. Allow it with --allow ${JSON.stringify(request.key)}`);
        return "deny"; // nobody can answer
    }

    const resumeActivity = activity.pause();
    const resumeKeyboard = pauseKeyboard?.();
    try {
        console.log(`\n${chalk.yellow("●")} ${chalk.bold(request.title)}\n${request.detail}`);
        const answer = await select<PermissionAnswer>({
            message: "Allow this?",
            options: [
                { value: "once", label: "Yes" },
                { value: "always", label: `Yes, and allow ${request.alwaysLabel} for this session` },
                { value: "deny", label: "No" },
            ],
        });
        return isCancel(answer) ? "deny" : answer;
    } finally {
        resumeKeyboard?.();
        resumeActivity();
    }
}

export class PermissionGate {
    private readonly allowed = new Set<string>();
    private queue: Promise<unknown> = Promise.resolve();

    /** `preapproved` rules come from the user's settings and outlast a reset. */
    constructor(
        private readonly ask: AskPermission = askUser,
        private readonly preapproved: readonly string[] = [],
    ) { }

    /** Run `execute` after everything queued before it, if the request is allowed. */
    run<T>(
        request: () => PermissionRequest | Promise<PermissionRequest>,
        execute: () => Promise<T>,
        signal?: AbortSignal,
    ): Promise<T | string> {
        const result = this.queue.then(async () => {
            signal?.throwIfAborted();
            const details = await request();
            if (!this.allowed.has(details.key) && !this.preapproved.includes(details.key)) {
                const answer = await this.ask(details);
                signal?.throwIfAborted();
                if (answer === "deny") {
                    return "Permission denied by the user. Do not retry it; continue another way or ask them.";
                }
                if (answer === "always") this.allowed.add(details.key);
            }
            return await execute();
        });
        this.queue = result.catch(() => undefined);
        return result;
    }

    reset() {
        this.allowed.clear();
    }
}

/** Put every tool behind the gate. A tool without a policy always asks. */
export function guardTools<T extends Record<string, any>>(
    tools: T,
    policies: Record<string, ToolPolicy>,
    gate: PermissionGate,
): T {
    const guarded = Object.entries(tools).map(([name, tool]) => {
        const execute = async (args: any, options: any) => {
            const policy: ToolPolicy = Object.hasOwn(policies, name)
                ? policies[name]!
                : () => () => ({
                    key: `tool:${name}`,
                    alwaysLabel: name,
                    title: name,
                    detail: chalk.dim(formatArgs(args)),
                });
            const decision = policy === "auto" ? "auto" : policy(args);
            if (decision === "auto") return await tool.execute(args, options);
            return await gate.run(decision, async () => tool.execute(args, options), options?.abortSignal);
        };
        return [name, { ...tool, execute }];
    });
    return Object.fromEntries(guarded) as T;
}
