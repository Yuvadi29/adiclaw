import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Task } from "./tasks";

const CHECK_FILE = "adiclaw-eval-check.test.ts";

export function writeFiles(dir: string, files: Record<string, string | null>) {
    for (const [rel, content] of Object.entries(files)) {
        const target = path.join(dir, rel);
        if (content === null) {
            fs.rmSync(target, { force: true });
            continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
}

/** A fresh copy of a task's project, outside this repository. */
export function createProject(task: Task): string {
    const dir = fs.mkdtempSync(path.join(tmpdir(), `adiclaw-eval-${task.id}-`));
    writeFiles(dir, task.files);
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
    return dir;
}

/** Whether a task was done, judged by its hidden check. */
export async function passes(task: Task, dir: string, answer: string): Promise<boolean> {
    if (task.answer && !task.answer.test(answer)) return false;
    if (!task.check) {
        // A question: nothing may have changed
        const files = await Promise.all(Object.entries(task.files).map(async ([rel, content]) => {
            const file = Bun.file(path.join(dir, rel));
            return (await file.exists()) && (await file.text()) === content;
        }));
        return files.every(Boolean);
    }
    writeFiles(dir, { [CHECK_FILE]: task.check });
    const child = Bun.spawn([process.execPath, "test", CHECK_FILE], { cwd: dir, stdout: "ignore", stderr: "ignore", timeout: 30_000 });
    return (await child.exited) === 0;
}
