import { tool } from "ai";
import { settings } from "../config/settings";
import { MCPRegistry, safeToolName } from "./registry";
import { githubProviderConfig } from "./providers/github";
import { youtubeMCPProvider } from "./providers/youtube";

export const mcpRegistry = new MCPRegistry();

let connecting: Promise<void> | undefined;

/** Names of the integrations that are set up, whether or not they have connected yet. */
export function configuredIntegrations(): string[] {
    return [...(settings().youtube ? ["youtube"] : []), ...(settings().keys.github ? ["github"] : [])];
}

/** Connect once, in the background. Failures are kept for whoever asks for the tools. */
export function initMCP(): Promise<void> {
    connecting ??= (async () => {
        const { youtube, keys } = settings();
        if (youtube) mcpRegistry.register(youtubeMCPProvider);
        if (keys.github) {
            const { createMCPProvider } = await import("./runtime/client");
            mcpRegistry.register(await createMCPProvider(githubProviderConfig(keys.github)));
        }
    })();
    connecting.catch(() => { }); // reported by loadIntegration
    return connecting;
}

/** Wait for an integration and return its tools. Throws with the reason if it is unavailable. */
export async function loadIntegration(name: string, options: { readOnly?: boolean } = {}) {
    if (!mcpRegistry.getProvider(name)) await initMCP();
    if (!mcpRegistry.getProvider(name)) throw new Error(`Unknown integration: ${name}`);
    return getAITools({ ...options, provider: name });
}

/** MCP tools for an agent. `readOnly` leaves out every tool that can change something. */
export function getAITools(options: { readOnly?: boolean; provider?: string } = {}) {
    const providers = mcpRegistry.getProviders().filter((p) => !options.provider || p.name === options.provider);
    const aiTools: Record<string, any> = {};

    for (const mcpTool of providers.flatMap((p) => p.getTools())) {
        const safeName = safeToolName(mcpTool.name);
        if (options.readOnly && !mcpRegistry.isReadOnly(safeName)) continue;
        aiTools[safeName] = tool({
            description: mcpTool.description,
            inputSchema: mcpTool.schema,
            execute: async (args: any) => await mcpTool.execute(args),
        });
    }
    return aiTools;
}
