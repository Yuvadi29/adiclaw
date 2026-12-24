import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildFileContents } from "../../input/build-file-contents";
import { ActionTracker } from "./action-tracker";
import { ToolExecutor } from "./tool-executor";
import { defaultAgentConfig } from "./types";

let base: string;
let root: string;
let tracker: ActionTracker;
let executor: ToolExecutor;
const savedEnv = { ...process.env };

const at = (rel: string) => path.join(root, rel);
const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), content);
};
const settle = (status: "approved" | "rejected") => {
    for (const a of tracker.getPendingMutations()) tracker.updateStatus(a.id, status);
    const result = status === "approved" ? executor.applyApprovedFromTracker() : { errors: [] };
    executor.clearStaging();
    return result;
};

beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    root = path.join(base, "project");
    fs.mkdirSync(root);
    tracker = new ActionTracker();
    executor = new ToolExecutor(tracker, { ...defaultAgentConfig(), codebasePath: root });
});

afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(base, { recursive: true, force: true });
});

describe("reading", () => {
    test("sees changes and files made outside AdiClaw", async () => {
        write("a.txt", "one");
        expect(await executor.readFile("a.txt")).toBe("one");
        write("a.txt", "two");
        write("new.txt", "new");
        expect(await executor.readFile("a.txt")).toBe("two");
        expect(await executor.readFile("new.txt")).toBe("new");
    });

    test("shows a staged edit, then the disk again once it is rejected", async () => {
        write("a.txt", "original");
        await executor.modifyFile("a.txt", "proposal");
        expect(await executor.readFile("a.txt")).toBe("proposal");
        settle("rejected");
        expect(await executor.readFile("a.txt")).toBe("original");
    });

    test("a rejected delete or create leaves no trace", async () => {
        write("keep.txt", "keep");
        await executor.deleteFile("keep.txt");
        executor.createFile("ghost.txt", "ghost");
        expect(await executor.listFiles(".")).toBe("ghost.txt");
        settle("rejected");
        expect(await executor.listFiles(".")).toBe("keep.txt");
    });
});

describe("protected files", () => {
    test.each(["./.env", ".ENV", "pkg/.env.local", "client_secret_1.json", ".git/hooks/pre-commit"])(
        "%s cannot be read, searched or mentioned",
        async (file) => {
            write(file, "SECRET");
            await expect(executor.readFile(file)).rejects.toThrow("excluded by policy");
            expect(await executor.searchFiles(".", "**/*", "SECRET")).toBe("(no matches)");
            expect(await buildFileContents([file], root)).toBe("");
        },
    );

    test("a symlink does not get around the policy or the workspace boundary", async () => {
        write(".env", "SECRET");
        fs.writeFileSync(path.join(base, "outside.txt"), "SECRET");
        fs.symlinkSync(at(".env"), at("alias.txt"));
        fs.symlinkSync(path.join(base, "outside.txt"), at("escape.txt"));
        await expect(executor.readFile("alias.txt")).rejects.toThrow("excluded by policy");
        await expect(executor.readFile("escape.txt")).rejects.toThrow("escapes workspace");
        expect(await executor.searchFiles(".", "*", "SECRET")).toBe("(no matches)");
    });

    test("git config can be read but not written", async () => {
        write(".git/config", "[core]");
        expect(await executor.readFile(".git/config")).toBe("[core]");
        await expect(executor.modifyFile(".git/config", "x")).rejects.toThrow("excluded by policy");
    });

    test("similar names stay usable", async () => {
        write("distributed.ts", "ok");
        write(".env.example", "KEY=");
        expect(await executor.readFile("distributed.ts")).toBe("ok");
        expect(await executor.readFile(".env.example")).toBe("KEY=");
    });
});

describe("search and list", () => {
    beforeEach(() => {
        write("src/a.ts", "needle");
        write("src/deep/b.ts", "hay");
        write("src2/c.ts", "needle");
    });

    test("globs match paths relative to the project or the search folder", async () => {
        expect(await executor.searchFiles(".", "src/**/*.ts")).toBe("src/a.ts\nsrc/deep/b.ts");
        expect(await executor.searchFiles("src", "deep/*.ts")).toBe("src/deep/b.ts");
        expect(await executor.searchFiles(".", "*.ts", "needle")).toBe("src/a.ts\nsrc2/c.ts");
    });

    test("a folder does not include siblings that share its prefix", async () => {
        expect(await executor.listFiles("src")).toBe("a.ts\ndeep/");
        expect(await executor.listFiles("src", true)).toBe("a.ts\ndeep/b.ts");
    });

    test("a missing folder is an error, not an empty one", async () => {
        await expect(executor.listFiles("nope")).rejects.toThrow("not found");
    });
});

describe("applying approvals", () => {
    test("a command approved once runs once", () => {
        executor.queueShell("echo ran >> log.txt");
        settle("approved");
        executor.createFile("later.txt", "x");
        settle("approved");
        expect(fs.readFileSync(at("log.txt"), "utf8").trim()).toBe("ran");
    });

    test("an old write does not come back over your later edit", () => {
        executor.createFile("a.txt", "from agent");
        settle("approved");
        write("a.txt", "from me");
        executor.createFile("b.txt", "x");
        settle("approved");
        expect(fs.readFileSync(at("a.txt"), "utf8")).toBe("from me");
    });

    test("a failed command is reported and not retried", () => {
        executor.queueShell("echo ran >> log.txt; exit 3");
        expect(settle("approved").errors).toEqual(["shell exit 3: echo ran >> log.txt; exit 3"]);
        expect(settle("approved").errors).toEqual([]);
        expect(fs.readFileSync(at("log.txt"), "utf8").trim()).toBe("ran");
    });
});

describe("no command injection", () => {
    test("in an Obsidian query", () => {
        process.env.OBSIDIAN_VAULT = root;
        write("note.md", "costs $(five)");
        executor.searchObsidian(`$(touch ${at("pwned")})`);
        executor.searchObsidian("`touch pwned`");
        expect(fs.existsSync(at("pwned"))).toBe(false);
        expect(executor.searchObsidian("COSTS")).toContain("note.md:1:costs $(five)");
    });

    test("in a test target", () => {
        process.env.BUN_PATH = process.execPath;
        executor.runTests("$(touch pwned)");
        expect(fs.existsSync(at("pwned"))).toBe(false);
        expect(() => executor.runTests("--preload=./evil.ts")).toThrow("not a test path");
    });
});
