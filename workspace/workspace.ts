import fs from "node:fs/promises";
import path from "node:path";
import type { IndexedFile, WorkspaceStats } from "./types";
import { isExcluded } from "./policy";

/** Generated or vendored directories that are never worth walking. */
const SKIPPED_DIRS = new Set([
    ".git",
    "node_modules",
    ".next",
    "dist",
    "build",
    ".turbo",
    ".venv",
    "coverage",
]);

export interface WalkResult {
    files: IndexedFile[];
    directories: number;
}

async function indexFile(absolute: string): Promise<IndexedFile | undefined> {
    try {
        const stat = await fs.stat(absolute);
        if (!stat.isFile()) return undefined;
        const name = path.basename(absolute);
        return { path: absolute, name, extension: path.extname(name), size: stat.size, modified: stat.mtimeMs };
    } catch {
        return undefined; // broken symlink, or removed meanwhile
    }
}

/** Files that Git tracks or would add, so that .gitignore is respected. Undefined outside a repository. */
async function listWithGit(root: string): Promise<string[] | undefined> {
    try {
        const git = Bun.spawn(
            // A repository's own config could name a program to run as its file monitor
            ["git", "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
            { cwd: root, stdout: "pipe", stderr: "ignore" },
        );
        const output = await new Response(git.stdout).text();
        if ((await git.exited) !== 0) return undefined;
        return [...new Set(output.split("\0").filter(Boolean))];
    } catch {
        return undefined; // git is not installed
    }
}

/**
 * Files below `root`. In a Git repository, ignored files are left out, unless
 * the folder holds nothing else: then the caller asked for an ignored folder.
 */
export async function walk(root: string, { gitignore = true } = {}): Promise<WalkResult> {
    const listed = gitignore ? await listWithGit(root) : undefined;
    if (!listed?.length) return walkDisk(root);

    const files: IndexedFile[] = [];
    const folders = new Set<string>();
    const nested: string[] = [];
    await Promise.all(
        listed.filter((rel) => !isExcluded(rel)).map(async (rel) => {
            const absolute = path.join(root, rel);
            const file = await indexFile(absolute);
            if (file) {
                files.push(file);
                for (let dir = path.dirname(rel); dir !== "."; dir = path.dirname(dir)) folders.add(dir);
            } else if (rel.endsWith("/") || (await fs.lstat(absolute).catch(() => undefined))?.isDirectory()) {
                nested.push(absolute); // a repository inside this one, or a submodule
            }
        }),
    );
    for (const dir of nested) {
        const inner = await walk(dir);
        files.push(...inner.files);
        folders.add(dir);
    }
    return { files, directories: folders.size };
}

/** Walk the disk. Directory symlinks are not followed. */
async function walkDisk(root: string): Promise<WalkResult> {
    const files: IndexedFile[] = [];
    let directories = 0;

    async function visit(dir: string): Promise<void> {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return; // unreadable, or removed while walking
        }

        const subdirs: string[] = [];
        await Promise.all(
            entries.map(async (entry) => {
                const absolute = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!SKIPPED_DIRS.has(entry.name)) subdirs.push(absolute);
                    return;
                }
                if (isExcluded(entry.name)) return;
                const file = await indexFile(absolute);
                if (file) files.push(file);
            }),
        );

        directories += subdirs.length;
        for (const subdir of subdirs) await visit(subdir);
    }

    await visit(root);
    return { files, directories };
}

/**
 * Match a glob against a path relative to the search root or the workspace
 * root. A pattern without a slash also matches on file name alone.
 */
export function createGlobMatcher(pattern: string): (...relPaths: string[]) => boolean {
    const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
    const glob = new Bun.Glob(normalized);
    const nameOnly = !normalized.includes("/");
    return (...relPaths) =>
        relPaths.some((relPath) => {
            const rel = relPath.split(path.sep).join("/").toLowerCase();
            return glob.match(rel) || (nameOnly && glob.match(path.posix.basename(rel)));
        });
}

/**
 * Index of file names and sizes, for the file picker and the project summary.
 * It holds no file contents: tools read the disk, so they cannot see stale text.
 */
export class Workspace {
    private files = new Map<string, IndexedFile>();

    private stats: WorkspaceStats = {
        totalFiles: 0,
        totalDirectories: 0,
        indexedAt: 0,
    };

    /** Rebuild the index from disk. */
    async refresh(root: string): Promise<WorkspaceStats> {
        const { files, directories } = await walk(root);
        this.files = new Map(files.map((file) => [file.path, file]));
        this.stats = {
            totalFiles: files.length,
            totalDirectories: directories,
            indexedAt: Date.now(),
        };
        return this.stats;
    }

    getStats() {
        return this.stats;
    }

    list(): IndexedFile[] {
        return [...this.files.values()];
    }
}
