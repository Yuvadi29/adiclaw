import chalk from "chalk";
import { tool } from "ai";
import { z } from "zod";
import { activity } from "../../tui/activity";
import { stripControl } from "../../tui/text";
import { formatChange } from "./diff-view";
import type { ToolPolicy } from "./permissions";
import { commandRule, isReadOnlyCommand, MAX_TIMEOUT_MS } from "./shell";
import { ToolExecutor, type FileChange } from "./tool-executor";

export interface ToolSet {
    tools: Record<string, any>;
    policies: Record<string, ToolPolicy>;
}

/** Tools that change nothing. */
export function createReadTools(executor: ToolExecutor): ToolSet {
    const tools: Record<string, any> = {
        read_file: tool({
            description: "Read a text file. Each line is prefixed with its number and a tab.",
            inputSchema: z.object({
                path: z.string().describe("Path relative to the project root"),
                offset: z.number().int().optional().describe("First line to read"),
                limit: z.number().int().optional().describe("Number of lines"),
            }),
            execute: async ({ path, offset, limit }) => executor.readFile(path, offset, limit),
        }),
        grep: tool({
            description: "Search file contents with a regular expression. Returns file:line:text.",
            inputSchema: z.object({
                pattern: z.string(),
                path: z.string().optional().describe("File or folder to search"),
                glob: z.string().optional().describe('File filter, e.g. "*.ts"'),
                ignore_case: z.boolean().optional(),
            }),
            execute: async ({ pattern, path, glob, ignore_case }, { abortSignal }) =>
                executor.grep(pattern, { path, glob, ignoreCase: ignore_case, signal: abortSignal }),
        }),
        search_files: tool({
            description: 'Find files by glob, e.g. "src/**/*.ts".',
            inputSchema: z.object({ pattern: z.string(), path: z.string().optional() }),
            execute: async ({ pattern, path }) => executor.searchFiles(pattern, path),
        }),
        list_files: tool({
            description: "List a folder.",
            inputSchema: z.object({ path: z.string().optional(), recursive: z.boolean().optional() }),
            execute: async ({ path, recursive }) => executor.listFiles(path, recursive),
        }),
        list_skills: tool({
            description: "List available SKILL.md instruction files.",
            inputSchema: z.object({}),
            execute: async () => executor.listSkills(),
        }),
        read_skill: tool({
            description: "Read a SKILL.md returned by list_skills.",
            inputSchema: z.object({ path: z.string() }),
            execute: async ({ path }) => executor.readSkill(path),
        }),
        search_memory: tool({
            description: "Search saved facts and preferences about the user.",
            inputSchema: z.object({ query: z.string() }),
            execute: async ({ query }) => executor.searchMemory(query),
        }),
    };

    if (ToolExecutor.obsidianVault()) {
        tools.obsidian_search = tool({
            description: "Search the user's Obsidian notes, which are outside the project.",
            inputSchema: z.object({ query: z.string() }),
            execute: async ({ query }, { abortSignal }) => executor.searchObsidian(query, abortSignal),
        });
        tools.obsidian_read = tool({
            description: "Read an Obsidian note.",
            inputSchema: z.object({ notePath: z.string().describe("Path inside the vault") }),
            execute: async ({ notePath }) => executor.readObsidian(notePath),
        });
    }

    return { tools, policies: Object.fromEntries(Object.keys(tools).map((name) => [name, "auto"])) };
}

/** Tools that change files or run commands. Each change is shown before it is made. */
export function createWriteTools(executor: ToolExecutor): ToolSet {
    // The gate prepares a change to show it. Applying that same change means
    // the user gets exactly what they approved.
    const prepared = new WeakMap<object, FileChange>();
    const fileTool = (prepare: (args: any) => Promise<FileChange>) => ({
        policy: (args: any) => async () => {
            const change = await prepare(args);
            prepared.set(args, change);
            const verb = change.after === null ? "Delete" : change.before === null ? "Create" : "Edit";
            const isDelete = change.after === null;
            return {
                key: isDelete ? "delete" : "edit",
                alwaysLabel: isDelete ? "all file deletions" : "all file edits",
                title: `${verb} ${stripControl(change.path)}`,
                detail: formatChange(change),
            };
        },
        execute: async (args: any) => executor.apply(prepared.get(args) ?? (await prepare(args))),
    });

    const edit = fileTool((a) => executor.prepareEdit(a.path, a.old_string, a.new_string, a.replace_all));
    const write = fileTool((a) => executor.prepareWrite(a.path, a.content));
    const remove = fileTool((a) => executor.prepareDelete(a.path));

    return {
        tools: {
            edit_file: tool({
                description: "Replace exact text in a file. Preferred for changing an existing file. old_string must match once, without line numbers.",
                inputSchema: z.object({
                    path: z.string(),
                    old_string: z.string(),
                    new_string: z.string(),
                    replace_all: z.boolean().optional(),
                }),
                execute: edit.execute,
            }),
            write_file: tool({
                description: "Create a file, or replace all of its contents.",
                inputSchema: z.object({ path: z.string(), content: z.string() }),
                execute: write.execute,
            }),
            delete_file: tool({
                description: "Delete a file.",
                inputSchema: z.object({ path: z.string() }),
                execute: remove.execute,
            }),
            execute_shell: tool({
                description: "Run a shell command in the project root and return its output and exit code. Use it for tests, builds and git.",
                inputSchema: z.object({
                    command: z.string(),
                    timeout_seconds: z.number().int().min(1).max(MAX_TIMEOUT_MS / 1000).optional().describe("Default 120"),
                }),
                execute: async ({ command, timeout_seconds }, { abortSignal }) => {
                    let recent = "";
                    return executor.shell(command, {
                        timeoutSeconds: timeout_seconds,
                        signal: abortSignal,
                        onOutput: (chunk) => {
                            recent = (recent + chunk).slice(-400);
                            activity.setTail(recent);
                        },
                    });
                },
            }),
            save_memory: tool({
                description: "Save a lasting fact or preference the user stated.",
                inputSchema: z.object({ text: z.string() }),
                execute: async ({ text }) => executor.saveMemory(text),
            }),
        },
        policies: {
            edit_file: edit.policy,
            write_file: write.policy,
            delete_file: remove.policy,
            execute_shell: ({ command }: { command: string }) => {
                if (isReadOnlyCommand(command)) return "auto";
                return () => {
                    const rule = commandRule(command);
                    return {
                        key: rule.key,
                        alwaysLabel: rule.label,
                        title: "Run command",
                        detail: chalk.cyan(stripControl(command)),
                    };
                };
            },
            save_memory: "auto",
        },
    };
}
