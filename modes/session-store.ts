import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { settingsDir } from "../config/settings";

export interface SessionInfo {
    id: string;
    title: string;
    /** Milliseconds since 1970. */
    updatedAt: number;
}

type Line =
    | { type: "session"; id: string; root: string; createdAt: string }
    | { type: "messages"; messages: any[] }
    | { type: "replace"; messages: any[] };

const TITLE_CHARS = 70;

function titleOf(messages: any[]): string {
    const first = messages.find((m) => m.role === "user" && typeof m.content === "string");
    const text = (first?.content ?? "").replace(/\s+/g, " ").trim();
    return text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS)}…` : text || "(untitled)";
}

/**
 * Conversations of one project, one JSON Lines file each. Files only grow, so
 * a crash can cost at most the last line. They can hold source code and
 * command output, so only the user can read them.
 */
export class SessionStore {
    private readonly dir: string;

    constructor(private readonly root: string, base = path.join(settingsDir(), "sessions")) {
        const real = path.resolve(root);
        const name = path.basename(real).replace(/[^\w.-]/g, "_") || "root";
        this.dir = path.join(base, `${name}-${createHash("sha256").update(real).digest("hex").slice(0, 12)}`);
    }

    private file(id: string): string {
        if (!/^[\w-]+$/.test(id)) throw new Error(`Not a session ID: ${id}`);
        return path.join(this.dir, `${id}.jsonl`);
    }

    newId(): string {
        return randomUUID();
    }

    private write(id: string, line: Line) {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const file = this.file(id);
        const isNew = !fs.existsSync(file);
        const start: Line = { type: "session", id, root: this.root, createdAt: new Date().toISOString() };
        const lines = isNew ? [start, line] : [line];
        // A leading newline ends any line a crash cut short
        fs.appendFileSync(file, (isNew ? "" : "\n") + lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { mode: 0o600 });
    }

    append(id: string, messages: any[]) {
        if (messages.length > 0) this.write(id, { type: "messages", messages });
    }

    /** Record that the conversation was replaced, as compaction does. */
    replace(id: string, messages: any[]) {
        this.write(id, { type: "replace", messages });
    }

    load(id: string): any[] {
        let messages: any[] = [];
        for (const text of fs.readFileSync(this.file(id), "utf8").split("\n")) {
            if (!text.trim()) continue;
            let line: Line;
            try {
                line = JSON.parse(text);
            } catch {
                continue; // cut short by a crash
            }
            if (line.type === "messages") messages.push(...line.messages);
            else if (line.type === "replace") messages = line.messages;
        }
        return messages;
    }

    /** Newest first. */
    list(limit = 30): SessionInfo[] {
        let names: string[];
        try {
            names = fs.readdirSync(this.dir).filter((n) => n.endsWith(".jsonl"));
        } catch {
            return [];
        }
        return names
            .map((name) => ({ id: name.slice(0, -6), updatedAt: fs.statSync(path.join(this.dir, name)).mtimeMs }))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, limit)
            .map(({ id, updatedAt }) => ({ id, updatedAt, title: this.titleOfFile(id) }));
    }

    private titleOfFile(id: string): string {
        // The first message is on the second line. Later lines may be long, so stop there.
        const [, second = ""] = fs.readFileSync(this.file(id), "utf8").split("\n", 2);
        try {
            return titleOf(JSON.parse(second).messages ?? []);
        } catch {
            return "(untitled)";
        }
    }
}
