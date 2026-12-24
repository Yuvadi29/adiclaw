import type { MCPProvider, MCPTool } from "./types";

/** Model providers reject hyphens in tool names, so agents see this form. */
export function safeToolName(name: string): string {
    return name.replace(/-/g, "_");
}

export class MCPRegistry {
    private providers = new Map<string, MCPProvider>();

    register(provider: MCPProvider) {
        this.providers.set(provider.name, provider);
    }

    getProviders() {
        return [...this.providers.values()];
    }

    getProvider(name: string) {
        return this.providers.get(name);
    }

    getTools(): MCPTool[] {
        return this.getProviders().flatMap(provider => provider.getTools());
    }

    /** Whether a tool is known to be read-only. Unknown tools are not. */
    isReadOnly(name: string): boolean {
        const named = this.getTools().filter(tool => safeToolName(tool.name) === name);
        return named.length > 0 && named.every(tool => tool.readOnly === true);
    }

    findTool(name: string) {
        return this.getTools().find(tool => tool.name === name);
    }
}