import { tool } from "ai";
import { settings } from "../config/settings";
import { MCPRegistry, safeToolName } from "./registry";
import { githubProviderConfig } from "./providers/github";
import { youtubeMCPProvider } from "./providers/youtube";
import type { MCPProvider } from "./types";

export const mcpRegistry = new MCPRegistry();

const MAX_RESULT_CHARS = 30_000;

type Connect = () => Promise<MCPProvider>;
const connecting = new Map<string, Promise<MCPProvider>>();
const failures = new Map<string, string>();

/** How to reach each integration that is set up. The user's own servers win over built-in ones. */
function connectors(): Map<string, Connect> {
    const { youtube, keys, mcpServers } = settings();
    const all = new Map<string, Connect>();
    const client = async () => (await import("./runtime/client")).createMCPProvider;

    if (youtube) all.set("youtube", async () => youtubeMCPProvider);
    if (keys.github) all.set("github", async () => (await client())(githubProviderConfig(keys.github!)));
    for (const [name, server] of Object.entries(mcpServers)) {
        all.set(name, async () => (await client())({ name, prefixTools: true, ...server }));
    }
    return all;
}

export function configuredIntegrations(): string[] {
    return [...connectors().keys()];
}

/** Connect to one integration. A failed attempt is forgotten, so asking again retries. */
function connect(name: string): Promise<MCPProvider> {
    const ready = mcpRegistry.getProvider(name);
    if (ready) return Promise.resolve(ready);

    let attempt = connecting.get(name);
    if (!attempt) {
        const start = connectors().get(name);
        if (!start) return Promise.reject(new Error(`Unknown integration: ${name}. Available: ${configuredIntegrations().join(", ") || "none"}`));
        attempt = start().then(
            (provider) => {
                mcpRegistry.register(provider);
                failures.delete(name);
                return provider;
            },
            (error) => {
                connecting.delete(name);
                failures.set(name, error instanceof Error ? error.message : String(error));
                throw error;
            },
        );
        connecting.set(name, attempt);
    }
    return attempt;
}

/** Connect to everything in the background. One that fails does not affect the others. */
export async function initMCP(): Promise<void> {
    await Promise.allSettled(configuredIntegrations().map(connect));
}

/** Wait for an integration and return its tools. Throws with the reason if it is unavailable. */
export async function loadIntegration(name: string, options: { readOnly?: boolean } = {}) {
    await connect(name);
    return getAITools({ ...options, provider: name });
}

export interface IntegrationStatus {
    name: string;
    state: "connected" | "connecting" | "failed" | "not connected";
    tools: number;
    error?: string;
}

export function integrationStatus(): IntegrationStatus[] {
    return configuredIntegrations().map((name) => {
        const provider = mcpRegistry.getProvider(name);
        if (provider) return { name, state: "connected", tools: provider.getTools().length };
        if (failures.has(name)) return { name, state: "failed", tools: 0, error: failures.get(name) };
        return { name, state: connecting.has(name) ? "connecting" : "not connected", tools: 0 };
    });
}

function clip(result: unknown): unknown {
    if (typeof result !== "string" || result.length <= MAX_RESULT_CHARS) return result;
    return `${result.slice(0, MAX_RESULT_CHARS)}\n… [${result.length - MAX_RESULT_CHARS} characters cut]`;
}

/** MCP tools for an agent. `readOnly` leaves out every tool that can change something. */
export function getAITools(options: { readOnly?: boolean; provider?: string } = {}) {
    const providers = mcpRegistry.getProviders().filter((p) => !options.provider || p.name === options.provider);
    const aiTools: Record<string, any> = {};

    for (const mcpTool of providers.flatMap((p) => p.getTools())) {
        if (options.readOnly && !mcpTool.readOnly) continue;
        aiTools[safeToolName(mcpTool.name)] = tool({
            description: mcpTool.description,
            inputSchema: mcpTool.schema,
            execute: async (args: any, { abortSignal }) => clip(await mcpTool.execute(args, abortSignal)),
        });
    }
    return aiTools;
}
