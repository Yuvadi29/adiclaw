import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import chalk from "chalk";
import { cancel, confirm, intro, isCancel, outro, password, select, text } from "@clack/prompts";
import { checkOllama } from "../ai/ollama";
import type { AIProvider } from "../ai/provider";
import {
    KEY_NAMES,
    loadSettings,
    readSavedKeys,
    readSettingsFile,
    saveKeys,
    saveSettingsFile,
    settingsDir,
    type KeyName,
    type SettingsFile,
} from "../config/settings";

class Cancelled extends Error { }

function answered<T>(value: T | symbol): T {
    if (isCancel(value)) throw new Cancelled();
    return value as T;
}

async function chooseModel(provider: AIProvider, current: string): Promise<string> {
    if (provider === "ollama") {
        const { models = [] } = await checkOllama();
        if (models.length > 0) {
            return answered(await select<string>({
                message: "Which model?",
                options: models.map((m) => ({ value: m.name, label: m.name })),
                initialValue: current,
            }));
        }
    }
    const answer = answered(await text({ message: "Which model?", initialValue: current }));
    return answer.trim() || current;
}

/** `adiclaw setup`: ask for the settings and save them. Nothing is written if it is cancelled. */
export async function runSetup() {
    const dir = settingsDir();
    intro("AdiClaw setup");

    let existing: SettingsFile;
    try {
        existing = readSettingsFile(dir) ?? {};
    } catch (error) {
        cancel(`${path.join(dir, "config.json")} is not valid: ${error instanceof Error ? error.message : error}\nFix or remove it, then run setup again.`);
        return;
    }

    try {
        const now = loadSettings({ dir });
        const provider = answered(await select<AIProvider>({
            message: "Where should models run?",
            options: [
                { value: "ollama", label: "Ollama", hint: "on this computer" },
                { value: "openrouter", label: "OpenRouter", hint: "in the cloud, needs an API key" },
            ],
            initialValue: now.provider,
        }));
        const current = provider === now.provider ? now.model : provider === "ollama" ? "gemma4:latest" : "openrouter/free";
        const model = await chooseModel(provider, current);

        // Keys found here or in the shell can be kept for every folder
        const saved = readSavedKeys(dir);
        const keys: Partial<Record<KeyName, string>> = {};
        const found = (Object.keys(KEY_NAMES) as KeyName[]).filter((k) => now.keys[k] && !saved[k]);
        if (found.length > 0) {
            const copy = answered(await confirm({
                message: `Save ${found.map((k) => KEY_NAMES[k]).join(", ")} from this folder or shell, for use everywhere?`,
            }));
            if (copy) for (const key of found) keys[key] = now.keys[key];
        }
        if (provider === "openrouter" && !saved.openrouter && !keys.openrouter) {
            const key = answered(await password({ message: "OpenRouter API key (Enter to skip)" }));
            if (key?.trim()) keys.openrouter = key.trim();
        }

        const vault = answered(await text({
            message: "Obsidian vault folder (Enter to skip)",
            initialValue: existing.obsidianVault ?? "",
            validate: (value) => {
                const folder = value?.trim().replace(/^~(?=\/|$)/, homedir());
                if (folder && !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return "That folder does not exist";
            },
        }))?.trim();
        const channelId = answered(await text({
            message: "YouTube channel ID, for your own channel's statistics (Enter to skip)",
            initialValue: existing.youtube?.channelId ?? "",
            validate: (value) => {
                if (value?.trim() && !/^UC[\w-]{22}$/.test(value.trim())) return "A channel ID starts with UC and has 24 characters";
            },
        }))?.trim();

        saveSettingsFile({
            ...existing,
            provider,
            model,
            obsidianVault: vault || undefined,
            youtube: channelId ? { ...existing.youtube, channelId } : undefined,
        }, dir);
        if (Object.keys(keys).length > 0) saveKeys(keys, dir);
        outro(`Saved in ${chalk.cyan(dir)}. Run adiclaw in any project.`);
    } catch (error) {
        if (!(error instanceof Cancelled)) throw error;
        cancel("Nothing was changed. Run `adiclaw setup` when you are ready.");
    }
}
