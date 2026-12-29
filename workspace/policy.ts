import fs from "node:fs";
import path from "node:path";

/**
 * Names the agent must never touch. Each pattern is matched against every
 * segment of a path, so `.env*` also covers `packages/api/.env.local`.
 */
export const DEFAULT_EXCLUDE_PATTERNS = [
    "node_modules",
    "dist",
    ".next",
    ".env*",
    "client_secret*.json",
    "*.log",
];

/** Templates that match `.env*` but hold no secrets. */
const SAFE_ENV_FILES = new Set([".env.example", ".env.sample", ".env.template"]);

/** The only git metadata that may be read. Nothing under .git may be written. */
const READABLE_GIT_FILES = new Set(["config", "head", "fetch_head", "orig_head"]);

export type AccessKind = "read" | "write";

function segmentMatches(segment: string, pattern: string): boolean {
    const source = pattern
        .toLowerCase()
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*+/g, ".*")
        .replace(/\?/g, ".");
    return new RegExp(`^${source}$`).test(segment);
}

/**
 * Whether policy blocks a workspace-relative path. Comparison ignores case
 * because `.ENV` and `.env` are the same file on a default macOS disk.
 */
export function isExcluded(
    relPath: string,
    kind: AccessKind = "read",
    patterns: readonly string[] = DEFAULT_EXCLUDE_PATTERNS,
): boolean {
    const segments = path.posix
        .normalize(relPath.replace(/\\/g, "/"))
        .toLowerCase()
        .split("/")
        .filter((s) => s && s !== ".");

    const git = segments.indexOf(".git");
    if (git !== -1) {
        const inside = segments.slice(git + 1);
        const readable = inside.length === 1 && READABLE_GIT_FILES.has(inside[0]!);
        if (kind === "write" || !readable) return true;
    }

    return segments.some(
        (segment) =>
            !SAFE_ENV_FILES.has(segment) &&
            patterns.some((pattern) => segmentMatches(segment, pattern)),
    );
}

function isInside(root: string, target: string): boolean {
    const rel = path.relative(root, target);
    return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

/** Resolve symlinks, allowing for a path whose last parts do not exist yet. */
function realPathOf(target: string): string {
    const missing: string[] = [];
    let current = target;
    while (true) {
        // lstat sees a dangling symlink, which realpath then rejects.
        if (fs.lstatSync(current, { throwIfNoEntry: false })) {
            return path.join(fs.realpathSync(current), ...missing);
        }
        const parent = path.dirname(current);
        if (parent === current) return target;
        missing.unshift(path.basename(current));
        current = parent;
    }
}

/**
 * Resolve `rel` inside `root`, refusing anything that leaves it, including
 * through a symlink. `realRel` is where the path really points, so policy can
 * be applied to the target and not only to the name of a link.
 */
export function resolveInside(root: string, rel: string): { abs: string; realRel: string } {
    const absRoot = path.resolve(root);
    const abs = path.resolve(absRoot, rel);
    if (!isInside(absRoot, abs)) throw new Error(`Path escapes workspace: ${rel}`);

    const realRoot = fs.realpathSync(absRoot);
    let real: string;
    try {
        real = realPathOf(abs);
    } catch {
        throw new Error(`Path cannot be resolved: ${rel}`);
    }
    if (!isInside(realRoot, real)) throw new Error(`Path escapes workspace: ${rel}`);
    return { abs, realRel: path.relative(realRoot, real) };
}
