import { beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { walk } from "./workspace";

let root: string;
const write = (rel: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), "x");
};
const names = async (dir = root) => (await walk(dir)).files.map((f) => path.relative(root, f.path)).sort();
const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root });

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    for (const file of ["src/a.ts", "generated/big.js", "node_modules/x/i.js", ".env", "naïve file.ts"]) write(file);
    fs.writeFileSync(path.join(root, ".gitignore"), "generated/\n");
});

test("respects .gitignore, and still lists an ignored folder when asked for it", async () => {
    git("init", "-q");
    git("add", "src/a.ts");
    expect(await names()).toEqual([".gitignore", "naïve file.ts", "src/a.ts"]);
    expect(await names(path.join(root, "generated"))).toEqual(["generated/big.js"]);
    fs.rmSync(path.join(root, "src/a.ts")); // still in Git's index
    expect(await names()).not.toContain("src/a.ts");
});

test("includes a repository inside the repository", async () => {
    git("init", "-q");
    write("inner/b.ts");
    Bun.spawnSync(["git", "init", "-q"], { cwd: path.join(root, "inner") });
    expect(await names()).toContain("inner/b.ts");
});

test("works without Git", async () => {
    expect(await names()).toEqual([".gitignore", "generated/big.js", "naïve file.ts", "src/a.ts"]);
});
