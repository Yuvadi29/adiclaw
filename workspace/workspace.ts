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

/** Walk the disk below `root`. Directory symlinks are not followed. */
export async function walk(root: string): Promise<WalkResult> {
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
                try {
                    const stat = await fs.stat(absolute);
                    if (!stat.isFile()) return;
                    files.push({
                        path: absolute,
                        name: entry.name,
                        extension: path.extname(entry.name),
                        size: stat.size,
                        modified: stat.mtimeMs,
                    });
                } catch {
                    // broken symlink, or removed while walking
                }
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
