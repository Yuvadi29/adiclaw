import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentConfig, ActionLog } from "./types";
import { ActionTracker } from "./action-tracker";
import { activityEvents } from "./activity-events";
import { sessionTracker } from "../../ai/session/session-tracker";
import { workspace } from "../../workspace";
import { createGlobMatcher, walk } from "../../workspace/workspace";
import { isExcluded, resolveInside, type AccessKind } from "../../workspace/policy";
import { buildWorkspaceSummary } from "../../workspace/summary";
import { memory } from "../../memory";

export class ToolExecutor {
    private overlay = new Map<string, string>();
    private deleted = new Set<string>();
    // Normalizing filePaths
    private readonly norm = (rel: string) => path.posix.normalize(rel.split(path.sep).join('/').replace(/^\.\//, ""));

    constructor(
        private readonly tracker: ActionTracker,
        private readonly config: AgentConfig,
    ) { }

    private runWithActivity<T>(
        message: string,
        fn: () => T,
        isSilent: boolean = false,
        toolName?: string,
        args?: any
    ): T {
        const start = Date.now();
        activityEvents.start({
            message,
            toolName,
            args,
            isSilent,
        });

        try {
            const result = fn();
            if (result instanceof Promise) {
                return (result as Promise<any>)
                    .then((val) => {
                        const durationMs = Date.now() - start;
                        if (toolName) {
                            sessionTracker.recordToolExecution(toolName, durationMs, true);
                        }
                        if (isSilent) {
                            activityEvents.silentFinish({ message, toolName, args, durationMs, isSilent: true });
                        } else {
                            activityEvents.finish({ message, toolName, args, durationMs, isSilent: false });
                        }
                        return val;
                    })
                    .catch((err) => {
                        const durationMs = Date.now() - start;
                        if (toolName) {
                            sessionTracker.recordToolExecution(toolName, durationMs, false);
                        }
                        activityEvents.fail({ message, toolName, args, durationMs, isSilent });
                        throw err;
                    }) as unknown as T;
            }

            const durationMs = Date.now() - start;
            if (toolName) {
                sessionTracker.recordToolExecution(toolName, durationMs, true);
            }
            if (isSilent) {
                activityEvents.silentFinish({ message, toolName, args, durationMs, isSilent: true });
            } else {
                activityEvents.finish({ message, toolName, args, durationMs, isSilent: false });
            }
            return result;
        } catch (err) {
            const durationMs = Date.now() - start;
            if (toolName) {
                sessionTracker.recordToolExecution(toolName, durationMs, false);
            }
            activityEvents.fail({ message, toolName, args, durationMs, isSilent });
            throw err;
        }
    }

    private resolveSafe(rel: string): string {
        return resolveInside(this.config.codebasePath, rel).abs;
    }

    // Security layer: checks the path as written and the file it really points to
    private assertNotExcluded(rel: string, op: string, kind: AccessKind = "read"): void {
        const { abs, realRel } = resolveInside(this.config.codebasePath, rel);
        const asWritten = path.relative(path.resolve(this.config.codebasePath), abs);
        if (
            isExcluded(asWritten, kind, this.config.excludePatterns) ||
            isExcluded(realRel, kind, this.config.excludePatterns)
        ) {
            throw new Error(`${op}: path is excluded by policy: ${rel}`);
        }
    }

    // Text of a file as the agent should see it: staged changes over the disk
    async getEffectiveText(rel: string): Promise<string | undefined> {
        const key = this.norm(rel);
        if (this.deleted.has(key)) return undefined;
        if (this.overlay.has(key)) return this.overlay.get(key);

        const abs = this.resolveSafe(rel);
        const stat = fs.statSync(abs, { throwIfNoEntry: false });
        if (!stat?.isFile()) return undefined;
        return await Bun.file(abs).text();
    }

    // Workspace-relative paths under a folder: staged changes over the disk
    private async effectiveFiles(rel: string, op: string): Promise<string[]> {
        const root = path.resolve(this.config.codebasePath);
        const abs = this.resolveSafe(rel);
        const base = this.norm(path.relative(root, abs)).replace(/^\.$/, "");
        const isUnder = (key: string) => !base || key === base || key.startsWith(base + "/");

        const stat = fs.statSync(abs, { throwIfNoEntry: false });
        const onDisk = stat?.isDirectory()
            ? (await walk(abs)).files.map((f) => this.norm(path.relative(root, f.path)))
            : stat?.isFile() ? [base] : [];
        const staged = [...this.overlay.keys()].filter(isUnder);
        if (!stat && staged.length === 0) throw new Error(`${op}: not found: ${rel}`);

        return [...new Set([...onDisk, ...staged])]
            .filter((key) => !this.deleted.has(key))
            .filter((key) => !isExcluded(key, "read", this.config.excludePatterns))
            .sort();
    }

    // Read File
    async readFile(rel: string) {
        return this.runWithActivity(
            `📖 Reading ${rel}`,
            async () => {
                this.assertNotExcluded(rel, "read_file");

                const text = await this.getEffectiveText(rel);
                if (text === undefined) {
                    throw new Error(`read_file: not found or not a file: ${rel}`);
                }
                if (Buffer.byteLength(text) > 250_000) {
                    throw new Error(`File too large: ${rel}`);
                }

                this.tracker.log({
                    type: "code_analysis",
                    path: this.norm(rel),
                    details: {
                        after: text,
                        toolName: "read_file",
                    },
                    status: "executed",
                });

                sessionTracker.incrementFilesRead();
                return text;
            }
        );
    }

    // Create File
    createFile(rel: string, content: string): string {
        return this.runWithActivity(
            `📄 Creating ${rel}`,
            () => {
                if (!this.config.tools.allowFileCreation) {
                    throw new Error("File Creation Disabled");
                }

                this.assertNotExcluded(rel, "create_file", "write");

                sessionTracker.incrementFilesCreated();


                const key = this.norm(rel);
                const abs = this.resolveSafe(rel);
                if (fs.existsSync(abs) && !this.deleted.has(key)) {
                    throw new Error(`create_file: already exists: ${rel}`);
                }
                this.deleted.delete(key);
                this.overlay.set(key, content);

                this.tracker.log({
                    type: "file_create",
                    path: key,
                    details: { after: content },
                    status: "pending",
                });
                return `Staged new file: ${key}`;
            },
        );
    }

    // Modify File
    async modifyFile(rel: string, content: string): Promise<string> {
        return this.runWithActivity(
            `✏️ Modifying ${rel}`,
            async () => {
                if (!this.config.tools.allowFileModification) {
                    throw new Error("File modification disabled");
                }

                this.assertNotExcluded(rel, "modify_file", "write");

                sessionTracker.incrementFilesModified();

                const before = await this.getEffectiveText(rel);
                if (before === undefined) {
                    throw new Error(`modify_file: file not found: ${rel}`);
                }
                const key = this.norm(rel);
                this.overlay.set(key, content);
                this.tracker.log({
                    type: "file_modify",
                    path: key,
                    details: { before, after: content },
                    status: "pending",
                });
                return `Staged updated: ${key}`;
            });
    }

    // Delete File
    async deleteFile(rel: string): Promise<string> {
        return this.runWithActivity(
            `🗑️ Deleting ${rel}`,
            async () => {
                if (!this.config.tools.allowFileModification) {
                    throw new Error("File Deletion Disabled");
                }
                this.assertNotExcluded(rel, "delete_file", "write");
                sessionTracker.incrementFilesDeleted();

                const before = await this.getEffectiveText(rel);
                if (before === undefined) {
                    throw new Error(`delete_file: file not found: ${rel}`);
                }
                const key = this.norm(rel);
                this.overlay.delete(key);
                this.deleted.add(key);
                this.tracker.log({
                    type: "file_delete",
                    path: key,
                    details: { before },
                    status: "pending",
                });
                return `Staged delete : ${key}`;
            });
    }

    // Create Directory
    createFolder(rel: string): string {
        return this.runWithActivity(
            `📁 Creating ${rel}`,
            () => {
                if (!this.config.tools.allowFolderCreation)
                    throw new Error("Folder creation disabled");
                this.assertNotExcluded(rel, "create_folder", "write");
                const key = this.norm(rel);
                this.tracker.log({
                    type: "folder_create",
                    path: key,
                    details: { after: key },
                    status: "pending",
                });
                return `Staged folder: ${key}`;
            });

    }

    // List Files
    async listFiles(rel: string, recursive = false): Promise<string> {
        return this.runWithActivity(
            `📂 Listing ${rel}`,
            async () => {
                this.assertNotExcluded(rel, "list_files");

                const root = path.resolve(this.config.codebasePath);
                const base = this.norm(path.relative(root, this.resolveSafe(rel)));
                const entries = new Set<string>();
                for (const file of await this.effectiveFiles(rel, "list_files")) {
                    const inside = path.posix.relative(base, file) || path.posix.basename(file);
                    const slash = inside.indexOf("/");
                    entries.add(recursive || slash === -1 ? inside : inside.slice(0, slash + 1));
                }
                const out = [...entries].sort().join("\n") || "(empty)";

                this.tracker.log({
                    type: "code_analysis",
                    path: this.norm(rel),
                    details: { after: out, toolName: "list_files" },
                    status: "executed",
                });
                return out;
            },
        );
    }

    // Search files
    async searchFiles(
        rootRel: string,
        globPattern: string,
        contentQuery?: string,
    ): Promise<string> {
        return this.runWithActivity(
            `🔍 Searching ${rootRel}`,
            async () => {
                this.assertNotExcluded(rootRel, "search_files");

                const root = path.resolve(this.config.codebasePath);
                const base = this.norm(path.relative(root, this.resolveSafe(rootRel)));
                const matches = createGlobMatcher(globPattern);
                let found = (await this.effectiveFiles(rootRel, "search_files")).filter((file) =>
                    matches(file, path.posix.relative(base, file)),
                );

                if (contentQuery) {
                    const hits: string[] = [];
                    for (const file of found) {
                        if (await this.fileContains(file, contentQuery)) hits.push(file);
                    }
                    found = hits;
                }

                const out = found.join("\n") || "(no matches)";
                this.tracker.log({
                    type: "code_analysis",
                    path: this.norm(rootRel),
                    details: { after: out, toolName: "search_files" },
                    status: "executed",
                });
                return out;
            },
        );
    }

    private async fileContains(rel: string, query: string): Promise<boolean> {
        try {
            // The name passed policy; a symlink's target has to pass as well
            this.assertNotExcluded(rel, "search_files");
            if (!this.overlay.has(rel) && fs.statSync(this.resolveSafe(rel)).size > 2_000_000) {
                return false;
            }
            return (await this.getEffectiveText(rel))?.includes(query) ?? false;
        } catch {
            return false; // unreadable, or a link that leaves the workspace
        }
    }

    // Analyse codebase
    async analyzeCodebase(rootRel: string): Promise<string> {
        return this.runWithActivity(
            `📊 Analyzing ${rootRel}`,
            async () => {
                await workspace.refresh(path.resolve(this.config.codebasePath));
                const summary = buildWorkspaceSummary();

                const output = [
                    `Files: ${summary.totalFiles}`,
                    "",
                    "Extensions:",
                    ...summary.extensions.map(([ext, count]) => `${ext}: ${count}`),
                    "",
                    "Entry Points:",
                    ...summary.entryPoints.map((f) => f.path),
                ].join("\n");

                this.tracker.log({
                    type: "code_analysis",
                    path: this.norm(rootRel),
                    details: { after: output, toolName: "analyze_codebase" },
                    status: "executed",
                });
                return output;
            },
        );
    }

    // QueueShell
    queueShell(command: string): string {
        return this.runWithActivity(
            `💻 Queuing ${command}`,
            () => {
                if (!this.config.tools.allowShellExecution)
                    throw new Error("Shell execution disabled");

                sessionTracker.incrementShellCommands();

                this.tracker.log({
                    type: "tool_execute",
                    path: "shell",
                    details: { command, toolName: "execute_shell" },
                    status: "pending",
                });
                return `Shell queued: ${command}`;
            });
    }

    // SKILL Directories
    skillRoots(): string[] {
        return this.runWithActivity(
            `🧠 Loading skills`,
            () => {
                const extra =
                    process.env.SKILLS_DIRS?.split(/[;]/)
                        .map((s) => s.trim())
                        .filter(Boolean) ?? [];
                return [
                    ...extra,
                    path.join(homedir(), ".cursor/skills-cursor"),
                    path.join(homedir(), ".claude/skills"),
                ];
            });
    }

    // List Skills
    listSkills(): string {
        return this.runWithActivity(
            `🧠 Loading skills`,
            () => {
                const lines: string[] = [];
                for (const root of this.skillRoots()) {
                    if (!fs.existsSync(root)) continue;
                    const walk = (dir: string) => {
                        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                            const full = path.join(dir, ent.name);
                            if (ent.isDirectory()) walk(full);
                            else if (ent.name === "SKILL.md") lines.push(full);
                        }
                    };
                    walk(root);
                }
                const out = lines.sort().join("\n");
                this.tracker.log({
                    type: "code_analysis",
                    path: "skills",
                    details: { after: out || "(none)", toolName: "list_skills" },
                    status: "executed",
                });
                return out || "(none)";
            }
        );
    }

    // Read Skills
    readSkill(skillPath: string): string {
        return this.runWithActivity(
            `🧠 Reading ${skillPath}`,
            () => {
                const abs = path.isAbsolute(skillPath)
                    ? path.normalize(skillPath)
                    : path.normalize(path.resolve(this.config.codebasePath, skillPath));
                const allowed = this.skillRoots().some((root) => {
                    const r = path.resolve(root);
                    return abs === r || abs.startsWith(r + path.sep);
                });
                if (!allowed) throw new Error("read_skill: outside skill roots");
                const text = fs.readFileSync(abs, "utf8");
                this.tracker.log({
                    type: "code_analysis",
                    path: abs,
                    details: { after: text, toolName: "read_skill" },
                    status: "executed",
                });
                return text;
            }
        );
    }

    // Apply approved actions. Each one is then marked executed or failed, so a
    // later turn that shares this tracker cannot apply it a second time.
    applyApprovedFromTracker(): { errors: string[] } {
        const errors: string[] = [];
        const approved = this.tracker.getActions().filter((a) => a.status === "approved");

        const run = (actions: ActionLog[], fn: () => void) => {
            try {
                fn();
                for (const a of actions) this.tracker.updateStatus(a.id, "executed");
            } catch (e) {
                errors.push(e instanceof Error ? e.message : String(e));
                for (const a of actions) this.tracker.updateStatus(a.id, "failed");
            }
        };

        for (const a of approved.filter((x) => x.type === "folder_create")) {
            run([a], () => fs.mkdirSync(this.resolveSafe(a.path), { recursive: true }));
        }

        // The tracker is append-only, so the last action for a path wins
        const byPath = new Map<string, ActionLog[]>();
        for (const a of approved) {
            if (a.type !== "file_create" && a.type !== "file_modify" && a.type !== "file_delete") continue;
            const key = this.norm(a.path);
            byPath.set(key, [...(byPath.get(key) ?? []), a]);
        }
        for (const [p, actions] of byPath) {
            run(actions, () => {
                const last = actions[actions.length - 1]!;
                const target = this.resolveSafe(p);
                if (last.type === "file_delete") {
                    fs.rmSync(target, { force: true });
                    return;
                }
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, last.details.after ?? "", "utf8");
            });
        }

        for (const a of approved.filter((x) => x.type === "tool_execute")) {
            const cmd = a.details.command;
            if (!cmd) continue;
            run([a], () => {
                const r = spawnSync(cmd, {
                    shell: true,
                    cwd: this.config.codebasePath,
                    encoding: "utf8",
                    maxBuffer: 16 * 1024 * 1024,
                });
                if (r.error) throw new Error(`shell failed: ${cmd}: ${r.error.message}`);
                if (r.status !== 0) {
                    throw new Error(`shell exit ${r.status ?? r.signal}: ${cmd}`);
                }
            });
        }

        return { errors };
    }

    // --- New Agent Skills ---

    // Run Tests
    runTests(target: string = ""): string {
        return this.runWithActivity(
            `🧪 Running Tests`,
            () => {
                // No shell, so nothing in `target` can run as a command. A leading
                // dash would be read as an option, and --preload can run any file.
                if (target.startsWith("-")) {
                    throw new Error(`run_tests: not a test path: ${target}`);
                }
                if (target) this.assertNotExcluded(target, "run_tests");

                sessionTracker.incrementShellCommands();
                const bunPath = process.env.BUN_PATH || `${homedir()}/.bun/bin/bun`;
                const r = spawnSync(bunPath, target ? ["test", target] : ["test"], {
                    cwd: this.config.codebasePath,
                    encoding: "utf8",
                    maxBuffer: 16 * 1024 * 1024,
                });
                if (r.error) throw new Error(`run_tests: ${r.error.message}`);
                const output = (r.stdout || "") + "\n" + (r.stderr || "");
                this.tracker.log({
                    type: "code_analysis",
                    path: target || "project",
                    details: { after: output, toolName: "run_tests" },
                    status: "executed",
                });
                return output || "(no output)";
            }
        );
    }

    // Search Obsidian
    searchObsidian(query: string): string {
        return this.runWithActivity(
            `📓 Searching Obsidian`,
            () => {
                const vaultPath = process.env.OBSIDIAN_VAULT || "/Users/adityatrivedi/Desktop/Obsidian/Adi's Doom";
                if (!fs.existsSync(vaultPath)) {
                    throw new Error(`Obsidian vault not found at: ${vaultPath}`);
                }
                // Use grep to search inside the vault
                // No shell, so nothing in `query` can run as a command
                const r = spawnSync("grep", ["-rni", "-e", query, "."], {
                    cwd: vaultPath,
                    encoding: "utf8",
                    maxBuffer: 16 * 1024 * 1024,
                });

                const output = r.stdout ? r.stdout.slice(0, 5000) : "(no matches)";

                this.tracker.log({
                    type: "code_analysis",
                    path: "obsidian",
                    details: { after: output, toolName: "search_obsidian" },
                    status: "executed",
                });
                return output;
            }
        );
    }

    // Read Obsidian Note
    readObsidian(noteRelPath: string): string {
        return this.runWithActivity(
            `📓 Reading Note`,
            () => {
                const vaultPath = process.env.OBSIDIAN_VAULT || "/Users/adityatrivedi/Desktop/Obsidian/Adi's Doom";
                let absPath = path.resolve(vaultPath, noteRelPath);

                // Allow reading .md implicitly if not specified
                if (!fs.existsSync(absPath) && fs.existsSync(absPath + ".md")) {
                    absPath += ".md";
                }

                if (!fs.existsSync(absPath)) {
                    throw new Error(`Note not found: ${noteRelPath}`);
                }

                // Security check to ensure it doesn't escape the vault
                if (!absPath.startsWith(path.resolve(vaultPath))) {
                    throw new Error("Cannot access files outside the Obsidian vault.");
                }

                const content = fs.readFileSync(absPath, "utf8");
                this.tracker.log({
                    type: "code_analysis",
                    path: absPath,
                    details: { after: content, toolName: "read_obsidian" },
                    status: "executed",
                });
                return content;
            }
        );
    }

    // Search Memory
    searchMemory(query: string): string {
        return this.runWithActivity(
            `🧠 Searching Memory`,
            () => {
                const results = memory.search(query);
                if (results.length === 0) return "(no matching memories found)";
                
                const out = results.map(m => `• ${m.text}`).join("\n");
                this.tracker.log({
                    type: "tool_execute",
                    path: "memory",
                    details: { after: out, toolName: "search_memory" },
                    status: "executed",
                });
                return out;
            }
        );
    }

    // Save Memory
    saveMemory(text: string): string {
        return this.runWithActivity(
            `🧠 Saving Memory`,
            () => {
                memory.remember({
                    type: "preference",
                    text
                });
                this.tracker.log({
                    type: "tool_execute",
                    path: "memory",
                    details: { after: `Saved: ${text}`, toolName: "save_memory" },
                    status: "executed",
                });
                return `Memory saved: ${text}`;
            }
        );
    }

    // Clear Staging 
    clearStaging(): void {
        this.overlay.clear()
        this.deleted.clear()
    }

}