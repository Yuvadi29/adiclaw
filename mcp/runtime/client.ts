import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { jsonSchema } from "ai";
import type { MCPProvider, MCPTool } from "../types";

const CONNECT_TIMEOUT_MS = 60_000; // a first run may have to download the server
const CALL_TIMEOUT_MS = 120_000;

export interface MCPServerConfig {
    /** Program to start, for a local server. */
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    /** Address, for a remote server. */
    url?: string;
    headers?: Record<string, string>;
    /** Tools that only read. Any tool not listed asks for permission. */
    readOnlyTools?: readonly string[];
}

export interface MCPClientConfig extends MCPServerConfig {
    name: string;
    /** Put the server's name in front of each tool, so that two servers cannot clash. */
    prefixTools?: boolean;
}

function createTransport({ name, command, args, env, url, headers }: MCPClientConfig) {
    if (url) return new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
    if (!command) throw new Error(`MCP server "${name}" needs a command or a url`);
    return new StdioClientTransport({
        command,
        args,
        stderr: "ignore", // server chatter would land in the middle of the prompt
        env: { ...process.env, ...env } as Record<string, string>,
    });
}

export async function createMCPProvider(config: MCPClientConfig): Promise<MCPProvider> {
    const client = new Client({ name: "adiclaw", version: "0.1.0" }, { capabilities: {} });
    // The cast is for an optional field that the SDK's own types disagree on
    await client.connect(createTransport(config) as Parameters<Client["connect"]>[0], { timeout: CONNECT_TIMEOUT_MS });

    const tools: MCPTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await client.listTools({ cursor });
        for (const { name, description, inputSchema } of page.tools) {
            tools.push({
                name: config.prefixTools ? `${config.name}_${name}` : name,
                description: description ?? "",
                schema: jsonSchema(inputSchema as any),
                readOnly: config.readOnlyTools?.includes(name) ?? false,
                execute: async (input, signal) => {
                    const result = await client.callTool({ name, arguments: input }, undefined, { signal, timeout: CALL_TIMEOUT_MS });
                    const content = (result.content ?? []) as { type: string; text?: string }[];
                    const text = content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
                    if (result.isError) throw new Error(text || `${name} failed`);
                    return text;
                },
            });
        }
        cursor = page.nextCursor;
    } while (cursor);

    return { name: config.name, getTools: () => tools };
}
