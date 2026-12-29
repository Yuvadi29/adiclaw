export interface MCPTool {
    name: string;
    description: string;
    /** Zod schema, or a JSON schema wrapped for the AI SDK. */
    schema: any;
    /** True only if the tool cannot change anything. Other tools ask first. */
    readOnly?: boolean;
    execute(input: any, signal?: AbortSignal): Promise<unknown>;
}

export interface MCPProvider {
    name: string;
    getTools(): MCPTool[];
}
