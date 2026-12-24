/**
 * Measures how well AdiClaw does real tasks with the model you have set.
 *
 *   bun run eval                     every task
 *   bun run eval fix- ask-where      tasks whose name contains one of these
 *   ADICLAW_MODEL=... bun run eval   another model
 *
 * Each task runs in a temporary folder. The agent may edit files there and run
 * `bun test`, which executes code that the model wrote.
 */
import fs from "node:fs";
import path from "node:path";
import { settings } from "../config/settings";
import { createProject, passes } from "./check";
import { tasks } from "./tasks";

const TIMEOUT_MS = 5 * 60_000;
const ENTRY = path.join(import.meta.dir, "..", "index.ts");

const filters = process.argv.slice(2);
const selected = tasks.filter((t) => filters.length === 0 || filters.some((f) => t.id.includes(f)));
const { providerName, model } = settings();
console.log(`${selected.length} tasks with ${providerName} · ${model}\n`);

const results: { id: string; passed: boolean; seconds: number; note?: string }[] = [];
for (const task of selected) {
    const dir = createProject(task);
    const allow = ["edit", "delete", "shell:bun test"].flatMap((rule) => ["--allow", rule]);
    const started = Date.now();
    const agent = Bun.spawn([process.execPath, ENTRY, "--print", task.prompt, ...allow], {
        cwd: dir,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: TIMEOUT_MS,
        env: { ...process.env, ADICLAW_PROVIDER: settings().provider, ADICLAW_MODEL: model },
    });
    const [answer, errors] = await Promise.all([new Response(agent.stdout).text(), new Response(agent.stderr).text()]);
    const exitCode = await agent.exited;
    const seconds = Math.round((Date.now() - started) / 100) / 10;

    const passed = exitCode === 0 && (await passes(task, dir, answer));
    const note = exitCode === 0 ? undefined : agent.signalCode ? "timed out" : errors.trim().split("\n").at(-1);
    results.push({ id: task.id, passed, seconds, note });
    console.log(`${passed ? "✔" : "✖"} ${task.id.padEnd(22)} ${String(seconds).padStart(6)}s${note ? `  ${note}` : ""}${passed ? "" : `  ${dir}`}`);
    if (passed) fs.rmSync(dir, { recursive: true, force: true });
}

const passed = results.filter((r) => r.passed).length;
const total = results.reduce((sum, r) => sum + r.seconds, 0);
console.log(`\n${passed}/${results.length} passed in ${Math.round(total)}s. Folders of failed tasks were kept.`);

const out = path.join(import.meta.dir, "results");
fs.mkdirSync(out, { recursive: true });
const file = path.join(out, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
fs.writeFileSync(file, JSON.stringify({ provider: providerName, model, passed, total: results.length, results }, null, 2) + "\n");
console.log(`Saved ${path.relative(process.cwd(), file)}`);
