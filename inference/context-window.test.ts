import { afterEach, expect, test } from "bun:test";
import { loadSettings, setSettings } from "../config/settings";
import { contextWindow, resolveContextWindow } from "./context-window";

const realFetch = globalThis.fetch;
const base = loadSettings({ dir: "/nonexistent", cwd: "/nonexistent", env: {} });
const answer = (body: unknown) => { globalThis.fetch = (async () => Response.json(body)) as unknown as typeof fetch; };
afterEach(() => {
    globalThis.fetch = realFetch;
    setSettings();
});

test("cloud models use their real size", async () => {
    setSettings(base);
    answer({ data: [{ id: "a/big", context_length: 200_000 }, { id: "a/small", context_length: 8_000 }] });
    expect(await resolveContextWindow({ provider: "openrouter", model: "a/big" })).toBe(200_000);
    expect(contextWindow({ provider: "openrouter", model: "a/small" })).toBe(8_000);
    expect(contextWindow({ provider: "openrouter", model: "a/unknown" })).toBe(32_000);
});

test("local models stay at a size the machine can hold, unless set higher", async () => {
    setSettings(base);
    answer({ model_info: { "gemma4.context_length": 131_072 } });
    expect(await resolveContextWindow({ provider: "ollama", model: "g" })).toBe(16_384);
    setSettings({ ...base, contextWindow: 65_536 });
    expect(contextWindow({ provider: "ollama", model: "g" })).toBe(65_536);
    answer({ model_info: { "tiny.context_length": 4_096 } });
    expect(await resolveContextWindow({ provider: "ollama", model: "t" })).toBe(4_096);
});

test("a failed lookup is not fatal", async () => {
    setSettings(base);
    globalThis.fetch = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await resolveContextWindow({ provider: "openrouter", model: "x" })).toBe(32_000);
});
