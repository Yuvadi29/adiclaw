import { expect, test } from "bun:test";
import { createProject, passes, writeFiles } from "./check";
import { tasks } from "./tasks";

test("task names are unique", () => {
    expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
});

// A check that passes on untouched files, or fails on correct ones, would make the score meaningless
for (const task of tasks.filter((t) => t.check)) {
    test(`${task.id}: the check fails before and passes after`, async () => {
        const dir = createProject(task);
        expect(await passes(task, dir, "")).toBe(false);
        writeFiles(dir, task.solution!);
        expect(await passes(task, dir, "")).toBe(true);
    }, 20_000);
}

test("answers are judged by content, and questions must leave the files alone", async () => {
    const task = tasks.find((t) => t.id === "ask-where")!;
    const dir = createProject(task);
    expect(await passes(task, dir, "src/limits.ts line 3 sets it to 45 seconds")).toBe(true);
    expect(await passes(task, dir, "src/http.ts, 30 seconds")).toBe(false);
    writeFiles(dir, { "src/limits.ts": "changed" });
    expect(await passes(task, dir, "src/limits.ts:3, 45 seconds")).toBe(false);
});
