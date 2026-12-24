import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import * as config from "../ai/ai.config";
import { mcpRegistry } from "../mcp";
import { githubProviderConfig } from "../mcp/providers/github";
import { Session } from "./session";

const realConfig = { ...config };
const usage: any = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const reply = (parts: any[], reason: string, delay = 0): any => ({
    stream: simulateReadableStream({
        chunkDelayInMs: delay,
        chunks: [{ type: "stream-start", warnings: [] }, ...parts, { type: "finish", finishReason: { unified: reason, raw: reason }, usage }],
    }),
});
const say = (text: string) => reply([{ type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: text }, { type: "text-end", id: "1" }], "stop");
const callTool = (toolName: string, input: object) =>
    reply([{ type: "tool-call", toolCallId: `c${Math.random()}`, toolName, input: JSON.stringify(input) }], "tool-calls");

let replies: any[] = [];
let requests: any[] = [];
let root: string;
const model = new MockLanguageModelV4({
    doStream: async (request: any) => {
        requests.push(request);
        return replies.shift();
    },
});
const savedToken = process.env.GITHUB_PERSONAL_ACCESS_TOKEN;

const toolNames = (request: any): string[] => request.tools.map((t: any) => t.name);
const systemOf = (request: any): string => request.prompt.find((m: any) => m.role === "system").content;

beforeAll(() => {
    mock.module("../ai/ai.config", () => ({ getAgentModel: () => model }));
    process.env.GITHUB_PERSONAL_ACCESS_TOKEN = "test";
    mcpRegistry.register({
        name: "github",
        getTools: () => ["get_issue", "merge_pull_request"].map((name) => ({
            name,
            description: name,
            schema: (require("zod") as typeof import("zod")).z.object({}),
            readOnly: githubProviderConfig.readOnlyTools!.includes(name),
            execute: async () => `${name} ran`,
        })),
    });
});
afterAll(() => {
    mock.module("../ai/ai.config", () => realConfig);
    if (savedToken === undefined) delete process.env.GITHUB_PERSONAL_ACCESS_TOKEN;
    else process.env.GITHUB_PERSONAL_ACCESS_TOKEN = savedToken;
});
beforeEach(() => {
    requests = [];
    root = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "Always use tabs.");
});

describe("Session", () => {
    test("modes share one conversation, and the prompt start does not change between turns", async () => {
        const session = new Session(root);
        replies = [say("noted"), say("two"), say("Falcon")];
        await session.send("my codename is Falcon");
        await session.send("next");
        await session.send("what is my codename?", "ask");

        expect(JSON.stringify(requests[2].prompt)).toContain("my codename is Falcon");
        expect(systemOf(requests[0])).toContain("Always use tabs.");
        expect(systemOf(requests[1])).toBe(systemOf(requests[0]));
        expect(requests[1].tools).toEqual(requests[0].tools);
    });

    test("Ask mode has no tool that can change something", async () => {
        const session = new Session(root);
        replies = [say("ok")];
        await session.send("look at github", "ask");
        const names = toolNames(requests[0]);
        expect(names).toContain("grep");
        expect(names).toContain("get_issue");
        for (const name of ["edit_file", "write_file", "delete_file", "execute_shell", "merge_pull_request"]) {
            expect(names).not.toContain(name);
        }
    });

    test("integration tools are sent only once they are needed", async () => {
        const session = new Session(root);
        replies = [callTool("use_integration", { name: "github" }), callTool("get_issue", {}), say("done"), say("more")];
        await session.send("what is issue 1?");
        expect(toolNames(requests[0])).not.toContain("get_issue");
        expect(toolNames(requests[1])).toContain("get_issue");
        expect(JSON.stringify(requests[2].prompt)).toContain("get_issue ran");
        await session.send("and now?");
        expect(toolNames(requests[3])).toContain("get_issue");
    });

    test("the model sees a command's output in the same turn", async () => {
        const session = new Session(root);
        replies = [callTool("execute_shell", { command: "pwd" }), say("done")];
        await session.send("where are we?");
        expect(JSON.stringify(requests[1].prompt)).toContain(`exit code 0\\n${fs.realpathSync(root)}`);
    });

    test("an error does not end the session", async () => {
        const session = new Session(root);
        replies = [undefined, say("fine")];
        expect((await session.send("one")).error).toBeDefined();
        expect((await session.send("two")).text).toBe("fine");
        expect(JSON.stringify(requests.at(-1).prompt)).toContain("one");
    });
});
