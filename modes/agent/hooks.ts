import chalk from "chalk";
import { activity } from "../../tui/activity";
import { stripControl } from "../../tui/text";
import { run } from "./shell";

export interface Hook {
    /** Tool name, or "*" for every tool. */
    tool: string;
    /** Shell command. It gets { tool, input, output } as JSON on standard input. */
    command: string;
}

export interface Hooks {
    /** Runs before the tool. Exit code 2 blocks the call, and the output tells the model why. */
    preToolUse: Hook[];
    /** Runs after the tool. If it fails, the model sees its output. */
    postToolUse: Hook[];
}

const TIMEOUT_MS = 60_000;
const BLOCK = 2;

interface HookCall {
    tool: string;
    input: unknown;
    output?: unknown;
}

async function runHooks(hooks: Hook[], call: HookCall, cwd: string, signal?: AbortSignal) {
    const results: { command: string; exitCode: number | null; output: string }[] = [];
    for (const { command } of hooks.filter((h) => h.tool === "*" || h.tool === call.tool)) {
        const { exitCode, output } = await run(command, undefined, {
            cwd,
            signal,
            timeoutMs: TIMEOUT_MS,
            input: JSON.stringify(call),
        });
        results.push({ command, exitCode, output: output.trim() });
    }
    return results;
}

/** Run hooks before a call, ahead of the permission prompt. */
export function withPreHooks<T extends Record<string, any>>(tools: T, hooks: Hook[], cwd: string): T {
    if (hooks.length === 0) return tools;
    return mapExecute(tools, (name, execute) => async (input, options) => {
        for (const { command, exitCode, output } of await runHooks(hooks, { tool: name, input }, cwd, options?.abortSignal)) {
            if (exitCode === BLOCK) return `Blocked by a hook: ${output || command}`;
            if (exitCode !== 0) {
                activity.print(chalk.yellow(`  Hook failed and was ignored: ${stripControl(command)}`));
            }
        }
        return await execute(input, options);
    });
}

/** Run hooks after a call that was allowed, before the next change starts. */
export function withPostHooks<T extends Record<string, any>>(
    tools: T,
    hooks: Hook[],
    cwd: string,
    afterHooks: (tool: string, input: any) => Promise<void>,
): T {
    if (hooks.length === 0) return tools;
    return mapExecute(tools, (name, execute) => async (input, options) => {
        const output = await execute(input, options);
        const failed = (await runHooks(hooks, { tool: name, input, output }, cwd, options?.abortSignal)).filter((r) => r.exitCode !== 0);
        await afterHooks(name, input);
        if (failed.length === 0 || typeof output !== "string") return output;
        return [output, ...failed.map((r) => `Hook \`${r.command}\` failed:\n${r.output}`)].join("\n\n");
    });
}

type Execute = (input: any, options: any) => Promise<any>;

function mapExecute<T extends Record<string, any>>(tools: T, wrap: (name: string, execute: Execute) => Execute): T {
    return Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [name, { ...tool, execute: wrap(name, tool.execute) }]),
    ) as T;
}
