import { aiSession } from "../ai/session";
import { settings } from "../config/settings";

/** Used when a cloud model's real size cannot be looked up. */
const UNKNOWN_CLOUD_TOKENS = 32_000;
/** Local models can take more, but memory use and load time grow with it. */
const DEFAULT_LOCAL_TOKENS = 16_384;
const LOOKUP_TIMEOUT_MS = 3_000;

const known = new Map<string, number>();
const cacheKey = (provider: string, model: string) => `${provider}:${model}`;

export function estimateTokens(value: unknown): number {
    const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
    return Math.ceil(text.length / 3.8);
}

async function lookUpOllama(model: string): Promise<number | undefined> {
    const res = await fetch("http://127.0.0.1:11434/api/show", {
        method: "POST",
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { model_info } = (await res.json()) as { model_info?: Record<string, unknown> };
    const max = Object.entries(model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    return typeof max === "number" ? max : undefined;
}

async function lookUpOpenRouter(model: string): Promise<number | undefined> {
    const res = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { data } = (await res.json()) as { data?: { id: string; context_length?: number }[] };
    for (const entry of data ?? []) {
        if (entry.context_length) known.set(cacheKey("openrouter", entry.id), entry.context_length);
    }
    return known.get(cacheKey("openrouter", model));
}

/** Find out a model's context size. Call before `contextWindow` for a new model. */
export async function resolveContextWindow(
    { provider, model }: { provider: string; model: string } = aiSession.get(),
): Promise<number> {
    const key = cacheKey(provider, model);
    if (!known.has(key)) {
        try {
            const found = await (provider === "ollama" ? lookUpOllama(model) : lookUpOpenRouter(model));
            known.set(key, found ?? (provider === "ollama" ? Infinity : UNKNOWN_CLOUD_TOKENS));
        } catch {
            // Offline or not ready: use the default now and ask again next time
        }
    }
    return contextWindow({ provider, model });
}

/** Tokens a request may use: the model's size, limited by the user's setting. */
export function contextWindow({ provider, model }: { provider: string; model: string } = aiSession.get()): number {
    const limit = settings().contextWindow;
    const size = known.get(cacheKey(provider, model));
    if (provider === "ollama") return Math.min(limit ?? DEFAULT_LOCAL_TOKENS, size ?? Infinity);
    return Math.min(limit ?? Infinity, size ?? UNKNOWN_CLOUD_TOKENS);
}
