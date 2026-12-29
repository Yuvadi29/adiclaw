import type { MCPProvider } from "./types";

/** Model providers accept only letters, digits and underscores here, up to 64 characters. */
export function safeToolName(name: string): string {
    return name.replace(/\W/g, "_").slice(0, 64);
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
}
