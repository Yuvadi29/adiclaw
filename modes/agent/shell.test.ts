import { describe, expect, test } from "bun:test";
import os from "node:os";
import { commandRule, isReadOnlyCommand, run } from "./shell";

const cwd = os.tmpdir();

describe("run", () => {
    test("returns output and exit code as soon as the command ends", async () => {
        const chunks: string[] = [];
        const result = await run("echo out; echo err >&2; exit 3", undefined, { cwd, onOutput: (c) => chunks.push(c) });
        expect(result.exitCode).toBe(3);
        expect(result.output).toContain("out");
        expect(result.output).toContain("err");
        expect(chunks.join("")).toContain("out");
    });

    test("stops at the timeout, including processes it started", async () => {
        const started = Date.now();
        const result = await run("sleep 20 & sleep 20", undefined, { cwd, timeoutMs: 100 });
        expect(result.timedOut).toBe(true);
        expect(Date.now() - started).toBeLessThan(3_000);
    });

    test("stops when interrupted", async () => {
        const controller = new AbortController();
        const running = run("sleep 20", undefined, { cwd, signal: controller.signal });
        setTimeout(() => controller.abort(), 50);
        await expect(running).rejects.toThrow();
    });

    test("does not wait for a background process", async () => {
        const started = Date.now();
        await run("sleep 5 & echo ready", undefined, { cwd });
        expect(Date.now() - started).toBeLessThan(3_000);
    });

    test("keeps the start and end of a long output", async () => {
        const { output } = await run("echo START; head -c 100000 /dev/zero | tr '\\0' x; echo END", undefined, { cwd });
        expect(output).toStartWith("START");
        expect(output).toContain("characters omitted");
        expect(output.trimEnd()).toEndWith("END");
        expect(output.length).toBeLessThan(30_000);
    });
});

describe("command rules", () => {
    test.each(["git status -sb", "git diff --stat", "ls -la", "pwd"])("%s runs without asking", (command) => {
        expect(isReadOnlyCommand(command)).toBe(true);
    });

    test.each([
        "git status; rm -rf x", "git status\nrm x", "ls $(rm x)", "ls ..", "cat .env",
        "git diff --output=x", "git log --output=x", "git branch new", "pwd > x", "git push",
    ])("%s asks", (command) => {
        expect(isReadOnlyCommand(command)).toBe(false);
    });

    test("'always' covers a plain runner command and nothing chained to it", () => {
        const allowed = commandRule("bun test").key;
        expect(commandRule("bun test src/a.test.ts").key).toBe(allowed);
        for (const other of ["bun test; rm x", "bun test && rm x", "bun test $(rm x)", "bun test\nrm x", "bun run x", "bun -e x"]) {
            expect(commandRule(other).key).not.toBe(allowed);
        }
        expect(commandRule("rm a").key).not.toBe(commandRule("rm a b").key);
        expect(commandRule("npm run test").key).not.toBe(commandRule("npm run deploy").key);
    });
});
