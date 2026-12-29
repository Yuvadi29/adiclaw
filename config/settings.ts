import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import type { AIProvider } from "../ai/provider";
import type { MCPServerConfig } from "../mcp/runtime/client";
import type { Hooks } from "../modes/agent/hooks";
import type { SandboxSettings } from "../modes/agent/sandbox";
import { commandRule } from "../modes/agent/shell";

const hookSchema = z.array(z.object({ tool: z.string().min(1), command: z.string().min(1) }));
const serverSchema = z
    .object({
        command: z.string().min(1).optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string()).optional(),
        url: z.string().url().optional(),
        headers: z.record(z.string()).optional(),
        readOnlyTools: z.array(z.string()).optional(),
    })
    .refine((s) => Boolean(s.command) !== Boolean(s.url), "needs either a command or a url");

const fileSchema = z
    .object({
        provider: z.enum(["ollama", "openrouter"]).optional(),
        model: z.string().min(1).optional(),
        think: z.boolean().optional(),
        smallModel: z.string().min(1).optional(),
        contextWindow: z.number().int().min(4096).optional(),
        obsidianVault: z.string().min(1).optional(),
        skillsDirs: z.array(z.string().min(1)).optional(),
        youtube: z.object({ channelId: z.string().min(1), name: z.string().optional() }).optional(),
        permissions: z.object({ allow: z.array(z.string()).optional() }).optional(),
        sandbox: z.union([z.boolean(), z.object({ network: z.boolean().optional() })]).optional(),
        hooks: z.object({ preToolUse: hookSchema.optional(), postToolUse: hookSchema.optional() }).optional(),
        mcpServers: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/, "use lower-case letters, digits, - and _"), serverSchema).optional(),
    })
    .passthrough(); // keep settings from newer versions when saving

/** Contents of config.json. */
export type SettingsFile = z.infer<typeof fileSchema>;

export const KEY_NAMES = {
    openrouter: "OPENROUTER_API_KEY",
    firecrawl: "FIRECRAWL_API_KEY",
    github: "GITHUB_PERSONAL_ACCESS_TOKEN",
} as const;
export type KeyName = keyof typeof KEY_NAMES;

export interface Settings {
    provider: AIProvider;
    providerName: string;
    model: string;
    think: boolean;
    /** Cheaper model of the same provider, for summaries and exploring. */
    smallModel?: string;
    /** Upper limit in tokens. For Ollama this is also what gets allocated. */
    contextWindow?: number;
    /** Held here and not in process.env, so commands the agent runs do not inherit them. */
    keys: Partial<Record<KeyName, string>>;
    obsidianVault?: string;
    skillsDirs: string[];
    youtube?: { channelId: string; name: string };
    /** Permission rules that never ask. */
    allow: string[];
    /** Set when shell commands must run in the sandbox. */
    sandbox?: SandboxSettings;
    hooks: Hooks;
    mcpServers: Record<string, MCPServerConfig>;
    /** Whether config.json exists. */
    configured: boolean;
    /** Problems to tell the user about. Bad settings are ignored, never fatal. */
    warnings: string[];
}

export interface SettingsLocation {
    dir?: string;
    cwd?: string;
    env?: Record<string, string | undefined>;
}

const PROVIDER_NAMES: Record<AIProvider, string> = { ollama: "Ollama", openrouter: "OpenRouter" };
const DEFAULT_MODELS: Record<AIProvider, string> = { ollama: "gemma4:latest", openrouter: "openrouter/free" };

export function settingsDir(): string {
    return path.join(homedir(), ".adiclaw");
}

function expandHome(p: string): string {
    return p === "~" || p.startsWith("~/") ? path.join(homedir(), p.slice(1)) : p;
}

function readIfExists(file: string): string | undefined {
    try {
        return fs.readFileSync(file, "utf8");
    } catch (error: any) {
        if (error.code === "ENOENT") return undefined;
        throw error;
    }
}

/** Read config.json. Throws with a readable reason when it is not valid. */
export function readSettingsFile(dir = settingsDir()): SettingsFile | undefined {
    const text = readIfExists(path.join(dir, "config.json"));
    if (text === undefined) return undefined;
    const parsed = fileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    throw new Error(parsed.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; "));
}

export function readSavedKeys(dir = settingsDir()): Partial<Record<KeyName, string>> {
    const saved = parseEnv(readIfExists(path.join(dir, ".env")) ?? "");
    const keys: Partial<Record<KeyName, string>> = {};
    for (const [key, variable] of Object.entries(KEY_NAMES) as [KeyName, string][]) {
        if (saved[variable]) keys[key] = saved[variable];
    }
    return keys;
}

/** Text of the .env files that Bun loads from the folder it starts in. */
function projectEnvText(cwd: string): string {
    const names = ["", ".local", ...["development", "production", "test"].flatMap((m) => [`.${m}`, `.${m}.local`])];
    return names
        .map((suffix) => {
            try {
                return readIfExists(path.join(cwd, `.env${suffix}`)) ?? "";
            } catch {
                return "";
            }
        })
        .join("\n");
}

/** Whether a permission rule can match exactly what it says. */
export function isUsableRule(rule: string): boolean {
    if (rule === "edit" || rule === "delete" || /^tool:\w+$/.test(rule)) return true;
    return rule.startsWith("shell:") && commandRule(rule.slice("shell:".length)).key === rule;
}

/**
 * Work out the settings. A variable set in the shell wins, then ~/.adiclaw,
 * then the current project's .env, so a project cannot replace your own setup.
 */
export function loadSettings(location: SettingsLocation = {}): Settings {
    const { dir = settingsDir(), cwd = process.cwd(), env = process.env } = location;
    const warnings: string[] = [];

    let file: SettingsFile | undefined;
    try {
        file = readSettingsFile(dir);
    } catch (error) {
        warnings.push(`${path.join(dir, "config.json")} was ignored: ${error instanceof Error ? error.message : error}`);
    }
    let savedKeys: Settings["keys"] = {};
    try {
        savedKeys = readSavedKeys(dir);
    } catch (error) {
        warnings.push(`${path.join(dir, ".env")} was ignored: ${error instanceof Error ? error.message : error}`);
    }

    const projectEnv = projectEnvText(cwd);
    const pick = (variable: string, saved: string | undefined) => {
        const value = env[variable] || undefined;
        const fromProject = new RegExp(`\\b${variable}\\b\\s*=`).test(projectEnv);
        return fromProject ? (saved ?? value) : (value ?? saved);
    };

    const providerSetting = pick("ADICLAW_PROVIDER", file?.provider) ?? "ollama";
    let provider = providerSetting as AIProvider;
    if (!Object.hasOwn(PROVIDER_NAMES, provider)) {
        warnings.push(`Unknown provider "${providerSetting}". Using Ollama.`);
        provider = "ollama";
    }

    const keys: Settings["keys"] = {};
    for (const [key, variable] of Object.entries(KEY_NAMES) as [KeyName, string][]) {
        const value = pick(variable, savedKeys[key]);
        if (value) keys[key] = value;
    }

    const rules = file?.permissions?.allow ?? [];
    for (const rule of rules.filter((r) => !isUsableRule(r))) {
        warnings.push(`Permission rule "${rule}" was ignored. Use "edit", "delete", "tool:<name>" or "shell:" with a command such as "shell:bun test".`);
    }

    // A saved model belongs to the saved provider
    const savedModel = file?.provider === undefined || file.provider === provider ? file?.model : undefined;
    const think = pick("ADICLAW_THINK", file?.think === undefined ? undefined : file.think ? "1" : "0");

    return {
        provider,
        providerName: PROVIDER_NAMES[provider],
        model: pick("ADICLAW_MODEL", savedModel) ?? DEFAULT_MODELS[provider],
        think: think === "1" || think === "true",
        smallModel: file?.provider === undefined || file.provider === provider ? file?.smallModel : undefined,
        contextWindow: file?.contextWindow,
        keys,
        // Folders come from config.json only. From a project's .env, they could
        // point the notes and skills tools at any file on the machine.
        obsidianVault: file?.obsidianVault && expandHome(file.obsidianVault),
        skillsDirs: (file?.skillsDirs ?? []).map(expandHome),
        youtube: file?.youtube && { channelId: file.youtube.channelId, name: file.youtube.name || "your channel" },
        allow: rules.filter(isUsableRule),
        sandbox: file?.sandbox ? { network: file.sandbox === true || file.sandbox.network !== false } : undefined,
        hooks: { preToolUse: file?.hooks?.preToolUse ?? [], postToolUse: file?.hooks?.postToolUse ?? [] },
        mcpServers: file?.mcpServers ?? {},
        configured: file !== undefined || warnings.length > 0,
        warnings,
    };
}

let current: Settings | undefined;

/** The settings of this process, read on first use. */
export function settings(): Settings {
    return (current ??= loadSettings());
}

/** Replace the settings, for tests. Without an argument, they are read again. */
export function setSettings(value?: Settings) {
    current = value;
}

/** Write a file that only the user can read, without ever leaving half of it. */
function writePrivate(file: string, content: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, content, { mode: 0o600 });
    fs.renameSync(temporary, file);
}

export function saveSettingsFile(file: SettingsFile, dir = settingsDir()) {
    writePrivate(path.join(dir, "config.json"), JSON.stringify(fileSchema.parse(file), null, 2) + "\n");
}

/** Add or replace keys, leaving every other line of the file as it is. */
export function saveKeys(keys: Settings["keys"], dir = settingsDir()) {
    const target = path.join(dir, ".env");
    let lines = (readIfExists(target) ?? "").split("\n");
    for (const [key, value] of Object.entries(keys) as [KeyName, string][]) {
        if (!/^[\x21-\x7e]+$/.test(value) || /['"\\]/.test(value)) throw new Error(`${KEY_NAMES[key]} has characters a key cannot contain`);
        const variable = KEY_NAMES[key];
        lines = lines.filter((line) => !new RegExp(`^\\s*(export\\s+)?${variable}\\s*=`).test(line));
        while (lines.at(-1) === "") lines.pop();
        lines.push(`${variable}="${value}"`, "");
    }
    writePrivate(target, lines.join("\n"));
}
