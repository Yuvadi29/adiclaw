import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWriteTools } from "./agent-tools";
import { formatArgs, guardTools, PermissionGate, type PermissionAnswer, type PermissionRequest } from "./permissions";
import { ToolExecutor } from "./tool-executor";

function gateAnswering(...answers: PermissionAnswer[]) {
    const asked: PermissionRequest[] = [];
    const gate = new PermissionGate(async (request) => {
        asked.push(request);
        return answers.shift() ?? "deny";
    });
    return { gate, asked };
}

function writeTools(gate: PermissionGate) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    fs.writeFileSync(path.join(root, "a.txt"), "one two");
    const { tools, policies } = createWriteTools(new ToolExecutor(root));
    return { tools: guardTools(tools, policies, gate), read: () => fs.readFileSync(path.join(root, "a.txt"), "utf8"), root };
}

const call = (tool: any, args: any, abortSignal?: AbortSignal) => tool.execute(args, { abortSignal });

describe("permission gate", () => {
    test("shows the diff first and writes nothing when refused", async () => {
        const { gate, asked } = gateAnswering("deny", "once");
        const { tools, read } = writeTools(gate);
        const edit = { path: "a.txt", old_string: "one", new_string: "1" };

        expect(await call(tools.edit_file, edit)).toContain("denied");
        expect(asked[0]!.title).toBe("Edit a.txt");
        expect(asked[0]!.detail).toContain("+1 two");
        expect(read()).toBe("one two");

        await call(tools.edit_file, { ...edit });
        expect(read()).toBe("1 two");
    });

    test("runs changes in the order they were called, each on the result of the last", async () => {
        const { gate } = gateAnswering("once", "once", "once");
        const { tools, read } = writeTools(gate);
        const [, , shell] = await Promise.all([
            call(tools.edit_file, { path: "a.txt", old_string: "one", new_string: "1" }),
            call(tools.edit_file, { path: "a.txt", old_string: "1 two", new_string: "1 2" }),
            call(tools.execute_shell, { command: "cat a.txt" }),
        ]);
        expect(read()).toBe("1 2");
        expect(shell).toBe("exit code 0\n1 2");
    });

    test("'always' for edits does not cover commands or deletions", async () => {
        const { gate, asked } = gateAnswering("always", "deny", "deny");
        const { tools } = writeTools(gate);
        await call(tools.write_file, { path: "a.txt", content: "x" });
        await call(tools.write_file, { path: "b.txt", content: "y" });
        await call(tools.execute_shell, { command: "rm a.txt" });
        await call(tools.delete_file, { path: "a.txt" });
        expect(asked.map((r) => r.title)).toEqual(["Edit a.txt", "Run command", "Delete a.txt"]);
    });

    test("a bad edit fails without asking", async () => {
        const { gate, asked } = gateAnswering();
        const { tools } = writeTools(gate);
        await expect(call(tools.edit_file, { path: "a.txt", old_string: "zzz", new_string: "" })).rejects.toThrow("not found");
        expect(asked).toEqual([]);
    });

    test("queued calls are dropped after an interruption", async () => {
        const controller = new AbortController();
        const gate = new PermissionGate(async () => {
            controller.abort();
            return "once";
        });
        const { tools, read } = writeTools(gate);
        const results = await Promise.allSettled(
            ["x", "y"].map((content) => call(tools.write_file, { path: "a.txt", content }, controller.signal)),
        );
        expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
        expect(read()).toBe("one two");
    });

    test("a tool without a policy asks, even with an inherited name", async () => {
        const { gate, asked } = gateAnswering();
        const tools: any = guardTools({ merge_pull_request: { execute: async () => "ran" }, toString: { execute: async () => "ran" } }, {}, gate);
        expect(await call(tools.merge_pull_request, {})).toContain("denied");
        expect(await call(tools.toString, {})).toContain("denied");
        expect(asked.length).toBe(2);
    });

    test("rules from settings do not ask, and survive a new conversation", async () => {
        const asked: string[] = [];
        const gate = new PermissionGate(async (r) => { asked.push(r.title); return "deny"; }, ["edit", "shell:bun test"]);
        const { tools, read } = writeTools(gate);
        gate.reset();
        await call(tools.write_file, { path: "a.txt", content: "x" });
        expect(read()).toBe("x");
        await call(tools.execute_shell, { command: "bun test; rm a.txt" });
        await call(tools.delete_file, { path: "a.txt" });
        expect(asked).toEqual(["Run command", "Delete a.txt"]);
    });

    test("arguments cannot send control codes to the terminal", () => {
        expect(formatArgs({ x: "\u001b[2Jhi\u009b2J" })).not.toMatch(/[\u001b\u009b]/);
    });
});
