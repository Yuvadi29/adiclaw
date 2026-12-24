import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { loadSettings, readSavedKeys, readSettingsFile, saveKeys, saveSettingsFile } from "./settings";

let base: string;
let dir: string;
let cwd: string;
const load = (env: Record<string, string> = {}) => loadSettings({ dir, cwd, env });
const config = (value: unknown) => fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(value));

beforeEach(() => {
    base = fs.mkdtempSync(path.join(tmpdir(), "adiclaw-"));
    dir = path.join(base, "home");
    cwd = path.join(base, "project");
    fs.mkdirSync(dir);
    fs.mkdirSync(cwd);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("settings", () => {
    test("work without any file", () => {
        expect(load()).toMatchObject({ provider: "ollama", model: "gemma4:latest", think: false, keys: {}, configured: false, warnings: [] });
        expect(load().youtube).toBeUndefined();
        expect(load().obsidianVault).toBeUndefined();
    });

    test("the shell wins over ~/.adiclaw, which wins over the project's .env", () => {
        saveKeys({ openrouter: "mine" }, dir);
        config({ provider: "openrouter", model: "saved" });
        expect(load({ OPENROUTER_API_KEY: "shell", ADICLAW_MODEL: "m" })).toMatchObject({ model: "m", keys: { openrouter: "shell" } });

        // Bun has already put the project's values in the environment
        fs.writeFileSync(path.join(cwd, ".env"), "OPENROUTER_API_KEY=project\nFIRECRAWL_API_KEY=project\nADICLAW_MODEL=project");
        const env = { OPENROUTER_API_KEY: "project", FIRECRAWL_API_KEY: "project", ADICLAW_MODEL: "project" };
        expect(load(env)).toMatchObject({ model: "saved", keys: { openrouter: "mine", firecrawl: "project" } });
    });

    test("a project cannot point the notes or skills tools at other folders", () => {
        expect(load({ OBSIDIAN_VAULT: "/", SKILLS_DIRS: "/" })).toMatchObject({ obsidianVault: undefined, skillsDirs: [] });
        config({ obsidianVault: "~/Notes", skillsDirs: ["~/skills"] });
        expect(load()).toMatchObject({ obsidianVault: path.join(homedir(), "Notes"), skillsDirs: [path.join(homedir(), "skills")] });
    });

    test("a saved model is not used with another provider", () => {
        config({ provider: "ollama", model: "gemma4:latest" });
        expect(load({ ADICLAW_PROVIDER: "openrouter" }).model).toBe("openrouter/free");
    });

    test("mistakes are reported, not fatal", () => {
        config({ provider: "nope" });
        expect(load()).toMatchObject({ provider: "ollama", warnings: [expect.stringContaining("provider")] });
        fs.writeFileSync(path.join(dir, "config.json"), "{ broken");
        expect(load().warnings.length).toBe(1);
    });

    test("only permission rules that can match exactly what they say are kept", () => {
        config({ permissions: { allow: ["edit", "shell:bun test", "tool:get_issue", "shell:rm", "shell:bun test; rm x", "*"] } });
        expect(load().allow).toEqual(["edit", "shell:bun test", "tool:get_issue"]);
        expect(load().warnings.length).toBe(3);
    });
});

test("sandbox, hooks and servers", () => {
    const hook = { tool: "edit_file", command: "true" };
    config({ sandbox: { network: false }, hooks: { postToolUse: [hook] }, mcpServers: { docs: { url: "https://example.com/mcp" } } });
    expect(load()).toMatchObject({ sandbox: { network: false }, hooks: { preToolUse: [], postToolUse: [hook] }, mcpServers: { docs: {} }, warnings: [] });
    config({ sandbox: true });
    expect(load().sandbox).toEqual({ network: true });
    config({ sandbox: false });
    expect(load().sandbox).toBeUndefined();
    config({ mcpServers: { bad: {} } });
    expect(load().warnings[0]).toContain("either a command or a url");
});

describe("saving", () => {
    test("files are private, and other content is kept", () => {
        fs.writeFileSync(path.join(dir, ".env"), "# note\nOTHER=1\nOPENROUTER_API_KEY=old\n");
        saveKeys({ openrouter: "new", github: "g" }, dir);
        expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe('# note\nOTHER=1\nOPENROUTER_API_KEY="new"\nGITHUB_PERSONAL_ACCESS_TOKEN="g"\n');
        expect(readSavedKeys(dir)).toEqual({ openrouter: "new", github: "g" });

        config({ future: true });
        saveSettingsFile({ ...readSettingsFile(dir), model: "m" }, dir);
        expect(readSettingsFile(dir)).toEqual({ future: true, model: "m" });
        for (const file of [".env", "config.json"]) expect(fs.statSync(path.join(dir, file)).mode & 0o777).toBe(0o600);
        expect(fs.readdirSync(dir).sort()).toEqual([".env", "config.json"]);
    });

    test("a key cannot add lines to the file", () => {
        expect(() => saveKeys({ openrouter: "a\nEVIL=1" }, dir)).toThrow("characters");
    });
});
