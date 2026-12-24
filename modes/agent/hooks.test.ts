import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withPostHooks, withPreHooks } from "./hooks";
import { ToolExecutor } from "./tool-executor";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
const tools = () => {
    const ran: any[] = [];
    return { ran, set: { edit_file: { execute: async (input: any) => (ran.push(input), "edited") }, read_file: { execute: async () => "text" } } as Record<string, any> };
};

test("a hook before a tool gets the call, and exit code 2 blocks it", async () => {
    const { ran, set } = tools();
    const hooked = withPreHooks(set, [{ tool: "edit_file", command: "if grep -q locked; then echo 'file is locked'; exit 2; fi" }], root);
    expect(await hooked.edit_file.execute({ path: "locked.ts" }, {})).toBe("Blocked by a hook: file is locked");
    expect(await hooked.edit_file.execute({ path: "a.ts" }, {})).toBe("edited");
    expect(await hooked.read_file.execute({}, {})).toBe("text");
    expect(ran).toEqual([{ path: "a.ts" }]);
});

test("the model sees the output of a hook that fails after a tool", async () => {
    const { set } = tools();
    const hooked = withPostHooks(set, [{ tool: "*", command: "echo 'type error in a.ts'; exit 1" }], root, async () => { });
    expect(await hooked.edit_file.execute({}, {})).toContain("type error in a.ts");
});

test("undo also covers what a formatter hook changed", async () => {
    const executor = new ToolExecutor(root);
    fs.writeFileSync(path.join(root, "f.txt"), "one");
    executor.beginTurn();
    const set: Record<string, any> = { write_file: { execute: async (a: any) => executor.apply(await executor.prepareWrite(a.path, a.content)) } };
    const hooked = withPostHooks(set, [{ tool: "write_file", command: "echo formatted > f.txt" }], root, (_t, a) => executor.acceptCurrent(a.path));
    await hooked.write_file.execute({ path: "f.txt", content: "two" }, {});
    expect(fs.readFileSync(path.join(root, "f.txt"), "utf8")).toBe("formatted\n");
    expect((await executor.undo()).restored).toEqual(["f.txt"]);
    expect(fs.readFileSync(path.join(root, "f.txt"), "utf8")).toBe("one");
});
