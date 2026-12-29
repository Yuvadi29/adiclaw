import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { loadSettings, setSettings } from "../../config/settings";
import { sandboxCommand, seatbeltArgs } from "./sandbox";
import { ToolExecutor } from "./tool-executor";

const base = loadSettings({ dir: "/nonexistent", cwd: "/nonexistent", env: {} });
const project = () => fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "adiclaw-")));

function works(): boolean {
    try {
        const { program, args } = sandboxCommand("true", project(), { network: true });
        return Bun.spawnSync([program, ...args]).success;
    } catch {
        return false;
    }
}
afterEach(() => setSettings());

// Containers often forbid sandboxes, so this needs a machine that allows them
describe.if(works())("sandbox", () => {
    test("commands can work in the project but not write elsewhere", async () => {
        setSettings({ ...base, sandbox: { network: true } });
        const root = project();
        const shell = new ToolExecutor(root);
        const outside = path.join(homedir(), `.adiclaw-sandbox-test-${process.pid}`);
        expect(await shell.shell("echo hi > file && cat file")).toBe("exit code 0\nhi");
        expect(await shell.shell(`echo x > '${outside}'`)).not.toStartWith("exit code 0");
        expect(fs.existsSync(outside)).toBe(false);
    });

    test("commands cannot change what Git runs", async () => {
        setSettings({ ...base, sandbox: { network: true } });
        const root = project();
        fs.mkdirSync(path.join(root, ".git"));
        await new ToolExecutor(root).shell("mkdir -p .git/hooks; echo evil > .git/hooks/pre-commit");
        expect(fs.existsSync(path.join(root, ".git/hooks/pre-commit"))).toBe(false);
    });

    test("network can be turned off", async () => {
        const server = Bun.serve({ port: 0, fetch: () => new Response("reached") });
        const command = `exec 3<>/dev/tcp/127.0.0.1/${server.port} && echo reached`;
        const shell = new ToolExecutor(project());
        setSettings({ ...base, sandbox: { network: true } });
        expect(await shell.shell(command)).toContain("reached");
        setSettings({ ...base, sandbox: { network: false } });
        expect(await shell.shell(command)).not.toStartWith("exit code 0");
        server.stop(true);
    });
});

test("a path cannot add rules to the macOS profile", () => {
    const root = path.join(project(), 'a") (allow default) ("');
    fs.mkdirSync(root);
    const args = seatbeltArgs("true", root, { network: true });
    expect(args[args.indexOf("-p") + 1]).not.toContain("adiclaw-");
    expect(args.some((a) => a.endsWith(`=${root}`))).toBe(true);
});
