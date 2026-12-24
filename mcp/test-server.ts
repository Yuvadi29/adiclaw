/** Small MCP server for the tests. With a port, it speaks HTTP; otherwise standard input and output. */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export function createServer(): Server {
    const server = new Server({ name: "test", version: "1" }, { capabilities: { tools: {} } });
    const inputSchema = { type: "object" as const, properties: { text: { type: "string" } } };
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: ["echo", "write-it", "fail"].map((name) => ({ name, description: name, inputSchema })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => ({
        content: [{ type: "text", text: `${params.name}: ${params.arguments?.text} ${process.env.TEST_VALUE ?? ""}`.trim() }],
        isError: params.name === "fail",
    }));
    return server;
}

export async function handleHttp(request: Request): Promise<Response> {
    if (request.headers.get("x-key") !== "secret") return new Response("no", { status: 401 });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await createServer().connect(transport);
    return transport.handleRequest(request);
}

if (import.meta.main) await createServer().connect(new StdioServerTransport());
