import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { settings } from "../../config/settings";
import { memory } from "../../memory";
import { isExcluded, resolveInside, type AccessKind } from "../../workspace/policy";
import { createGlobMatcher, walk } from "../../workspace/workspace";
import { sessionTracker } from "../../ai/session/session-tracker";
import { sandboxCommand } from "./sandbox";
import { run } from "./shell";

const MAX_READ_LINES = 2_000;
const MAX_READ_CHARS = 30_000;
const MAX_LINE_CHARS = 1_000;
const MAX_FILE_BYTES = 20_000_000;
const MAX_RESULTS = 200;
const MAX_CHECKPOINTS = 20;

/** A file change worked out against the disk, ready to be shown and applied. */
export interface FileChange {
    path: string;
    /** `null` when the file does not exist. */
    before: string | null;
    after: string | null;
}

interface FileCheckpoint {
    before: string | null;
    after: string | null;
}

export interface ShellOptions {
    timeoutSeconds?: number;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
}

export interface GrepOptions {
    path?: string;
    glob?: string;
    ignoreCase?: boolean;
    signal?: AbortSignal;
}

function clipLine(line: string): string {
    return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… [line cut]` : line;
}

function capped(lines: string[], empty: string): string {
    if (lines.length === 0) return empty;
    if (lines.length <= MAX_RESULTS) return lines.join("\n");
    return `${lines.slice(0, MAX_RESULTS).join("\n")}\n… ${lines.length - MAX_RESULTS} more. Narrow the search.`;
}

/** Runs the agent's tools directly on the workspace. */
export class ToolExecutor {
    /** Files changed in each turn, newest last, for `undo`. */
    private checkpoints: Map<string, FileCheckpoint>[] = [];

    constructor(readonly root: string) { }

    // --- Paths ---

    private toRel(abs: string): string {
        return path.relative(path.resolve(this.root), abs).split(path.sep).join("/") || ".";
    }

    /** Resolve a path and apply policy to its name and to what it points at. */
    private resolve(rel: string, op: string, kind: AccessKind = "read"): string {
        const { abs, realRel } = resolveInside(this.root, rel);
        if (isExcluded(this.toRel(abs), kind) || isExcluded(realRel, kind)) {
            throw new Error(`${op}: path is excluded by policy: ${rel}`);
        }
        return abs;
    }

    private async readText(abs: string, rel: string, op: string): Promise<string | null> {
        const stat = fs.statSync(abs, { throwIfNoEntry: false });
        if (!stat) return null;
        if (!stat.isFile()) throw new Error(`${op}: not a file: ${rel}`);
        if (stat.size > MAX_FILE_BYTES) throw new Error(`${op}: file is too large: ${rel}`);
        const bytes = await Bun.file(abs).bytes();
        try {
            // ignoreBOM keeps the byte-order mark, so an edit does not drop it
            const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
            if (!text.includes("\0")) return text;
        } catch {
            // not UTF-8
        }
        throw new Error(`${op}: not a UTF-8 text file: ${rel}`);
    }

    // --- Reading ---

    async readFile(rel: string, offset = 1, limit = MAX_READ_LINES): Promise<string> {
        const text = await this.readText(this.resolve(rel, "read_file"), rel, "read_file");
        if (text === null) throw new Error(`read_file: not found: ${rel}`);
        sessionTracker.incrementFilesRead();
        if (!text) return "(empty file)";

        const lines = text.split(/\r?\n/);
        if (lines.at(-1) === "") lines.pop();
        const first = Math.max(1, offset);
        if (first > lines.length) return `(the file has only ${lines.length} lines)`;

        const shown: string[] = [];
        let chars = 0;
        for (const line of lines.slice(first - 1, first - 1 + Math.min(limit, MAX_READ_LINES))) {
            const numbered = `${first + shown.length}\t${clipLine(line)}`;
            chars += numbered.length + 1;
            if (chars > MAX_READ_CHARS && shown.length > 0) break;
            shown.push(numbered);
        }
        const last = first + shown.length - 1;
        const more = last < lines.length
            ? `\n(lines ${first}-${last} of ${lines.length}; continue with offset ${last + 1})`
            : "";
        return shown.join("\n") + more;
    }

    /** Allowed files under a folder, relative to the workspace. */
    private async filesUnder(rel: string, op: string): Promise<{ base: string; files: string[] }> {
        const abs = this.resolve(rel, op);
        const stat = fs.statSync(abs, { throwIfNoEntry: false });
        if (!stat) throw new Error(`${op}: not found: ${rel}`);
        const base = this.toRel(abs);
        if (stat.isFile()) return { base: path.posix.dirname(base), files: [base] };
        const files = (await walk(abs)).files.map((f) => this.toRel(f.path));
        return { base, files: files.filter((f) => !isExcluded(f)).sort() };
    }

    async listFiles(rel = ".", recursive = false): Promise<string> {
        const { base, files } = await this.filesUnder(rel, "list_files");
        const entries = new Set<string>();
        for (const file of files) {
            const inside = path.posix.relative(base, file);
            const slash = inside.indexOf("/");
            entries.add(recursive || slash === -1 ? inside : inside.slice(0, slash + 1));
        }
        return capped([...entries].sort(), "(empty)");
    }

    async searchFiles(pattern: string, rel = "."): Promise<string> {
        const { base, files } = await this.filesUnder(rel, "search_files");
        const matches = createGlobMatcher(pattern);
        return capped(files.filter((f) => matches(f, path.posix.relative(base, f))), "(no matches)");
    }

    async grep(pattern: string, options: GrepOptions = {}): Promise<string> {
        const rel = options.path ?? ".";
        const abs = this.resolve(rel, "grep");
        if (!fs.existsSync(abs)) throw new Error(`grep: not found: ${rel}`);

        const rg = Bun.which("rg");
        const lines = rg
            ? await this.grepWithRipgrep(rg, pattern, abs, options)
            : await this.grepInProcess(pattern, rel, options);
        return capped(lines, "(no matches)");
    }

    private async grepWithRipgrep(rg: string, pattern: string, abs: string, options: GrepOptions): Promise<string[]> {
        const args = [
            "--no-config", "--no-heading", "--line-number", "--with-filename", "--null", "--color=never",
            "--hidden", "--max-count=100", "--max-filesize=2M", "--sort=path",
            ...(options.ignoreCase ? ["--ignore-case"] : []),
            ...(options.glob ? ["--glob", options.glob] : []),
            "--glob", "!.git", "--glob", "!node_modules",
            "--regexp", pattern, "--", abs,
        ];
        const result = await run(rg, args, { cwd: this.root, timeoutMs: 30_000, signal: options.signal });
        if (result.timedOut) throw new Error("grep: timed out; narrow the search");
        if (result.exitCode === 2 && !result.output.includes("\0")) throw new Error(`grep: ${result.output.trim()}`);

        const lines: string[] = [];
        for (const line of result.output.split("\n")) {
            const end = line.indexOf("\0");
            if (end === -1) continue;
            const file = this.toRel(line.slice(0, end));
            if (!isExcluded(file)) lines.push(clipLine(`${file}:${line.slice(end + 1)}`));
        }
        return lines;
    }

    /** Fallback for machines without ripgrep. */
    private async grepInProcess(pattern: string, rel: string, options: GrepOptions): Promise<string[]> {
        const regex = new RegExp(pattern, options.ignoreCase ? "i" : "");
        const { base, files } = await this.filesUnder(rel, "grep");
        const matches = options.glob ? createGlobMatcher(options.glob) : () => true;

        const lines: string[] = [];
        for (const file of files) {
            if (!matches(file, path.posix.relative(base, file))) continue;
            options.signal?.throwIfAborted();
            let text: string | null;
            try {
                const abs = this.resolve(file, "grep");
                if (fs.statSync(abs).size > 2_000_000) continue;
                text = await this.readText(abs, file, "grep");
            } catch {
                continue; // binary, unreadable, or a link that leaves the workspace
            }
            for (const [i, line] of (text ?? "").split(/\r?\n/).entries()) {
                if (regex.test(line)) lines.push(clipLine(`${file}:${i + 1}:${line}`));
            }
            if (lines.length > MAX_RESULTS) break;
        }
        return lines;
    }

    // --- Changing files: prepare, show, then apply ---

    async prepareWrite(rel: string, content: string): Promise<FileChange> {
        const abs = this.resolve(rel, "write_file", "write");
        return { path: this.toRel(abs), before: await this.readText(abs, rel, "write_file"), after: content };
    }

    async prepareEdit(rel: string, oldString: string, newString: string, replaceAll = false): Promise<FileChange> {
        const abs = this.resolve(rel, "edit_file", "write");
        const before = await this.readText(abs, rel, "edit_file");
        if (before === null) throw new Error(`edit_file: not found: ${rel}`);
        if (!oldString) throw new Error("edit_file: old_string is empty; use write_file to create or replace a file");
        if (oldString === newString) throw new Error("edit_file: old_string and new_string are the same");

        // Models write \n. Match the file's own line endings.
        let from = oldString;
        let to = newString;
        if (!before.includes(from) && before.includes("\r\n")) {
            from = from.replace(/\r?\n/g, "\r\n");
            to = to.replace(/\r?\n/g, "\r\n");
        }

        const parts = before.split(from);
        const count = parts.length - 1;
        if (count === 0) {
            throw new Error(`edit_file: old_string was not found in ${rel}. Read the file again and copy the text exactly, without line numbers.`);
        }
        if (count > 1 && !replaceAll) {
            throw new Error(`edit_file: old_string appears ${count} times in ${rel}. Add surrounding lines to make it unique, or set replace_all.`);
        }
        return { path: this.toRel(abs), before, after: parts.join(to) };
    }

    async prepareDelete(rel: string): Promise<FileChange> {
        const abs = this.resolve(rel, "delete_file", "write");
        const before = await this.readText(abs, rel, "delete_file");
        if (before === null) throw new Error(`delete_file: not found: ${rel}`);
        return { path: this.toRel(abs), before, after: null };
    }

    /** Apply a prepared change, unless the file changed since it was shown. */
    async apply(change: FileChange): Promise<string> {
        const abs = this.resolve(change.path, "apply", "write");
        if ((await this.readText(abs, change.path, "apply")) !== change.before) {
            throw new Error(`${change.path} changed on disk after this edit was prepared. Read it again and retry.`);
        }
        this.writeState(abs, change.after);
        this.remember(change);

        if (change.after === null) {
            sessionTracker.incrementFilesDeleted();
            return `Deleted ${change.path}`;
        }
        if (change.before === null) {
            sessionTracker.incrementFilesCreated();
            return `Created ${change.path}`;
        }
        sessionTracker.incrementFilesModified();
        return `Updated ${change.path}`;
    }

    private writeState(abs: string, content: string | null) {
        if (content === null) {
            fs.rmSync(abs, { force: true });
            return;
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
    }

    // --- Undo ---

    beginTurn() {
        if (this.checkpoints.at(-1)?.size !== 0) this.checkpoints.push(new Map());
        if (this.checkpoints.length > MAX_CHECKPOINTS) this.checkpoints.shift();
    }

    private remember(change: FileChange) {
        if (this.checkpoints.length === 0) this.checkpoints.push(new Map());
        const turn = this.checkpoints.at(-1)!;
        // Keep the state from before the turn's first change to this file
        const earlier = turn.get(change.path);
        turn.set(change.path, { before: earlier ? earlier.before : change.before, after: change.after });
    }

    /** Take in changes that a hook, such as a formatter, made to a file after the agent's edit. */
    async acceptCurrent(rel: string) {
        const abs = this.resolve(rel, "hook");
        const checkpoint = this.checkpoints.at(-1)?.get(this.toRel(abs));
        if (checkpoint) checkpoint.after = await this.readText(abs, rel, "hook");
    }

    /** Put back the files from the last turn that changed any. Shell effects are not covered. */
    async undo(): Promise<{ restored: string[]; skipped: string[] }> {
        let turn = this.checkpoints.pop();
        while (turn && turn.size === 0) turn = this.checkpoints.pop();

        const restored: string[] = [];
        const skipped: string[] = [];
        for (const [rel, checkpoint] of turn ?? []) {
            try {
                const abs = this.resolve(rel, "undo", "write");
                // Never overwrite an edit made after the agent's
                if ((await this.readText(abs, rel, "undo")) !== checkpoint.after) {
                    skipped.push(rel);
                    continue;
                }
                this.writeState(abs, checkpoint.before);
                restored.push(rel);
            } catch {
                skipped.push(rel);
            }
        }
        return { restored, skipped };
    }

    // --- Shell ---

    async shell(command: string, options: ShellOptions = {}): Promise<string> {
        sessionTracker.incrementShellCommands();
        const { sandbox } = settings();
        const { program, args } = sandbox ? sandboxCommand(command, this.root, sandbox) : { program: command, args: undefined };
        const { output, exitCode, timedOut } = await run(program, args, {
            cwd: this.root,
            timeoutMs: options.timeoutSeconds ? options.timeoutSeconds * 1000 : undefined,
            signal: options.signal,
            onOutput: options.onOutput,
        });
        const status = timedOut ? "timed out and was stopped" : `exit code ${exitCode ?? "none (killed)"}`;
        return `${status}\n${output.trimEnd() || "(no output)"}`;
    }

    // --- Skills ---

    private skillRoots(): string[] {
        return [
            ...settings().skillsDirs,
            path.join(homedir(), ".cursor/skills-cursor"),
            path.join(homedir(), ".claude/skills"),
        ];
    }

    async listSkills(): Promise<string> {
        const found: string[] = [];
        for (const root of this.skillRoots()) {
            if (!fs.existsSync(root)) continue;
            found.push(...(await walk(root, { gitignore: false })).files.filter((f) => f.name === "SKILL.md").map((f) => f.path));
        }
        return capped(found.sort(), "(none)");
    }

    async readSkill(skillPath: string): Promise<string> {
        const abs = path.resolve(this.root, skillPath);
        const root = this.skillRoots().find((r) => abs.startsWith(path.resolve(r) + path.sep));
        if (!root) throw new Error("read_skill: outside skill roots");
        return await Bun.file(abs).text();
    }

    // --- Obsidian ---

    static obsidianVault(): string | null {
        const vault = settings().obsidianVault;
        return vault && fs.existsSync(vault) ? vault : null;
    }

    private vault(): string {
        const vault = ToolExecutor.obsidianVault();
        if (!vault) throw new Error("Obsidian vault not found. Set it with: adiclaw setup");
        return vault;
    }

    async searchObsidian(query: string, signal?: AbortSignal): Promise<string> {
        // No shell, so nothing in `query` can run as a command
        const args = ["-rni", "--exclude-dir=.obsidian", "-e", query, "."];
        const { output } = await run("grep", args, { cwd: this.vault(), signal });
        return output.slice(0, 5000) || "(no matches)";
    }

    async readObsidian(noteRelPath: string): Promise<string> {
        const vault = this.vault();
        for (const candidate of [noteRelPath, `${noteRelPath}.md`]) {
            const { abs } = resolveInside(vault, candidate);
            if (fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return await Bun.file(abs).text();
        }
        throw new Error(`Note not found: ${noteRelPath}`);
    }

    // --- Memory ---

    searchMemory(query: string): string {
        return memory.search(query).map((m) => `• ${m.text}`).join("\n") || "(no matching memories found)";
    }

    saveMemory(text: string): string {
        memory.remember({ type: "preference", text });
        return `Memory saved: ${text}`;
    }
}
