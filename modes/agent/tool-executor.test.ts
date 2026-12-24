import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildFileContents } from "../../input/build-file-contents";
import { ToolExecutor } from "./tool-executor";

let base: string;
let root: string;
let executor: ToolExecutor;
const savedVault = process.env.OBSIDIAN_VAULT;

const at = (rel: string) => path.join(root, rel);
const read = (rel: string) => fs.readFileSync(at(rel), "utf8");
const write = (rel: string, content: string | Uint8Array) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), content);
};

beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    root = path.join(base, "project");
    fs.mkdirSync(root);
    executor = new ToolExecutor(root);
});
afterEach(() => {
    if (savedVault === undefined) delete process.env.OBSIDIAN_VAULT;
    else process.env.OBSIDIAN_VAULT = savedVault;
    fs.rmSync(base, { recursive: true, force: true });
});

describe("reading", () => {
    test("numbers lines and sees changes made outside AdiClaw", async () => {
        write("a.txt", "one\ntwo\n");
        expect(await executor.readFile("a.txt")).toBe("1\tone\n2\ttwo");
        write("a.txt", "changed");
        expect(await executor.readFile("a.txt")).toBe("1\tchanged");
    });

    test("pages through a long file", async () => {
        write("long.txt", Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join("\n"));
        const first = await executor.readFile("long.txt");
        expect(first).toContain("(lines 1-");
        const next = Number(first.match(/offset (\d+)/)![1]);
        expect(await executor.readFile("long.txt", next, 1)).toStartWith(`${next}\tline ${next}\n`);
    });

    test("refuses binary files", async () => {
        write("image.bin", new Uint8Array([0xff, 0x00, 0x01]));
        await expect(executor.readFile("image.bin")).rejects.toThrow("not a UTF-8 text file");
    });
});

describe("editing", () => {
    test("replaces one exact match, literally", async () => {
        write("a.ts", "const a = 1;\nconst b = 2;\n");
        await executor.apply(await executor.prepareEdit("a.ts", "const a = 1;", "const a = '$&$1';"));
        expect(read("a.ts")).toBe("const a = '$&$1';\nconst b = 2;\n");
    });

    test("refuses a match that is missing or not unique", async () => {
        write("a.ts", "x\nx\n");
        await expect(executor.prepareEdit("a.ts", "y", "z")).rejects.toThrow("not found");
        await expect(executor.prepareEdit("a.ts", "x", "z")).rejects.toThrow("appears 2 times");
        await executor.apply(await executor.prepareEdit("a.ts", "x", "z", true));
        expect(read("a.ts")).toBe("z\nz\n");
    });

    test("keeps Windows line endings", async () => {
        write("a.txt", "one\r\ntwo\r\nthree\r\n");
        await executor.apply(await executor.prepareEdit("a.txt", "one\ntwo", "1\n2"));
        expect(read("a.txt")).toBe("1\r\n2\r\nthree\r\n");
    });

    test("does not overwrite a change made while the user was deciding", async () => {
        write("a.txt", "old");
        const change = await executor.prepareEdit("a.txt", "old", "agent");
        write("a.txt", "mine");
        await expect(executor.apply(change)).rejects.toThrow("changed on disk");
        expect(read("a.txt")).toBe("mine");
    });
});

describe("undo", () => {
    test("restores the last turn: edits, new files and deletions", async () => {
        write("edit.txt", "one");
        write("gone.txt", "bye");
        executor.beginTurn();
        await executor.apply(await executor.prepareEdit("edit.txt", "one", "two"));
        await executor.apply(await executor.prepareEdit("edit.txt", "two", "three"));
        await executor.apply(await executor.prepareWrite("new/file.txt", "a"));
        await executor.apply(await executor.prepareWrite("new/file.txt", "b"));
        await executor.apply(await executor.prepareDelete("gone.txt"));
        executor.beginTurn(); // a later turn that changed nothing

        expect((await executor.undo()).restored.sort()).toEqual(["edit.txt", "gone.txt", "new/file.txt"]);
        expect(read("edit.txt")).toBe("one");
        expect(read("gone.txt")).toBe("bye");
        expect(fs.existsSync(at("new/file.txt"))).toBe(false);
        expect(await executor.undo()).toEqual({ restored: [], skipped: [] });
    });

    test("leaves a file alone if you changed it afterwards", async () => {
        write("a.txt", "one");
        await executor.apply(await executor.prepareWrite("a.txt", "two"));
        write("a.txt", "mine");
        expect(await executor.undo()).toEqual({ restored: [], skipped: ["a.txt"] });
        expect(read("a.txt")).toBe("mine");
    });
});

describe("protected files", () => {
    test.each(["./.env", ".ENV", "pkg/.env.local", "client_secret_1.json", ".git/hooks/pre-commit"])(
        "%s cannot be read, searched, mentioned or written",
        async (file) => {
            write(file, "SECRET");
            await expect(executor.readFile(file)).rejects.toThrow("excluded by policy");
            await expect(executor.prepareWrite(file, "x")).rejects.toThrow("excluded by policy");
            expect(await executor.grep("SECRET")).toBe("(no matches)");
            expect(await buildFileContents([file], root)).toBe("");
        },
    );

    test("a symlink does not get around the policy or the workspace boundary", async () => {
        write(".env", "SECRET");
        fs.writeFileSync(path.join(base, "outside.txt"), "SECRET");
        fs.symlinkSync(at(".env"), at("alias.txt"));
        fs.symlinkSync(path.join(base, "outside.txt"), at("escape.txt"));
        await expect(executor.readFile("alias.txt")).rejects.toThrow("excluded by policy");
        await expect(executor.prepareWrite("escape.txt", "x")).rejects.toThrow("escapes workspace");
        expect(await executor.grep("SECRET")).toBe("(no matches)");
    });

    test("git config can be read but not written", async () => {
        write(".git/config", "[core]");
        expect(await executor.readFile(".git/config")).toBe("1\t[core]");
        await expect(executor.prepareWrite(".git/config", "x")).rejects.toThrow("excluded by policy");
    });

    test("similar names stay usable", async () => {
        write("distributed.ts", "ok");
        write(".env.example", "KEY=");
        expect(await executor.readFile("distributed.ts")).toBe("1\tok");
        expect(await executor.readFile(".env.example")).toBe("1\tKEY=");
    });
});

describe("finding", () => {
    beforeEach(() => {
        write("src/a.ts", "first\nneedle(1)");
        write("src/deep/b.ts", "hay");
        write("src2/c.md", "Needle");
    });

    // Both paths have to give the same answers
    const which = Bun.which;
    for (const withRipgrep of [true, false]) {
        test.if(!withRipgrep || which("rg") !== null)(`grep ${withRipgrep ? "with" : "without"} ripgrep`, async () => {
            if (!withRipgrep) Bun.which = ((name: string) => (name === "rg" ? null : which(name))) as typeof which;
            try {
                expect(await executor.grep("needle\\(\\d\\)")).toBe("src/a.ts:2:needle(1)");
                expect(await executor.grep("needle", { ignoreCase: true })).toBe("src/a.ts:2:needle(1)\nsrc2/c.md:1:Needle");
                expect(await executor.grep("needle", { ignoreCase: true, glob: "*.md" })).toBe("src2/c.md:1:Needle");
                expect(await executor.grep("needle", { path: "src/a.ts" })).toBe("src/a.ts:2:needle(1)");
                await expect(executor.grep("(")).rejects.toThrow();
            } finally {
                Bun.which = which;
            }
        });
    }

    test("globs match paths relative to the project or the search folder", async () => {
        expect(await executor.searchFiles("src/**/*.ts")).toBe("src/a.ts\nsrc/deep/b.ts");
        expect(await executor.searchFiles("deep/*.ts", "src")).toBe("src/deep/b.ts");
    });

    test("a folder does not include siblings that share its prefix", async () => {
        expect(await executor.listFiles("src")).toBe("a.ts\ndeep/");
        expect(await executor.listFiles("src", true)).toBe("a.ts\ndeep/b.ts");
        await expect(executor.listFiles("nope")).rejects.toThrow("not found");
    });

    test("an Obsidian query cannot run a command", async () => {
        process.env.OBSIDIAN_VAULT = root;
        await executor.searchObsidian(`$(touch ${at("pwned")})`);
        expect(fs.existsSync(at("pwned"))).toBe(false);
        expect(await executor.searchObsidian("HAY")).toContain("b.ts:1:hay");
        await expect(executor.readObsidian("../outside")).rejects.toThrow("escapes workspace");
    });
});
