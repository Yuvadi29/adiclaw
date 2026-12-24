import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import * as config from "../ai/ai.config";
import { aiSession } from "../ai/session";
import { mcpRegistry } from "../mcp";
import { GITHUB_READ_ONLY_TOOLS } from "../mcp/providers/github";
import { loadSettings, setSettings } from "../config/settings";
import { Session } from "./session";
import { SessionStore } from "./session-store";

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
let store: SessionStore;
const newSession = () => new Session(root, store);
const model = new MockLanguageModelV4({
    doStream: async (request: any) => {
        requests.push(request);
        return replies.shift();
    },
});

const toolNames = (request: any): string[] => request.tools.map((t: any) => t.name);
const systemOf = (request: any): string => request.prompt.find((m: any) => m.role === "system").content;

const realFetch = globalThis.fetch;
beforeAll(() => {
    globalThis.fetch = (async () => { throw new Error("tests do not use the network"); }) as unknown as typeof fetch;
    aiSession.set({ provider: "ollama", model: "m", providerName: "Ollama" });
    mock.module("../ai/ai.config", () => ({ getAgentModel: () => model }));
    setSettings({ ...loadSettings({ dir: "/nonexistent", cwd: "/nonexistent", env: {} }), keys: { github: "test" } });
    mcpRegistry.register({
        name: "github",
        getTools: () => ["get_issue", "merge_pull_request"].map((name) => ({
            name,
            description: name,
            schema: (require("zod") as typeof import("zod")).z.object({}),
            readOnly: GITHUB_READ_ONLY_TOOLS.includes(name),
            execute: async () => `${name} ran`,
        })),
    });
});
afterAll(() => {
    globalThis.fetch = realFetch;
    mock.module("../ai/ai.config", () => realConfig);
    setSettings();
});
beforeEach(() => {
    requests = [];
    root = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-"));
    store = new SessionStore(root, path.join(root, ".sessions"));
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "Always use tabs.");
});

describe("Session", () => {
    test("modes share one conversation, and the prompt start does not change between turns", async () => {
        const session = newSession();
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
        const session = newSession();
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
        const session = newSession();
        replies = [callTool("use_integration", { name: "github" }), callTool("get_issue", {}), say("done"), say("more")];
        await session.send("what is issue 1?");
        expect(toolNames(requests[0])).not.toContain("get_issue");
        expect(toolNames(requests[1])).toContain("get_issue");
        expect(JSON.stringify(requests[2].prompt)).toContain("get_issue ran");
        await session.send("and now?");
        expect(toolNames(requests[3])).toContain("get_issue");
    });

    test("the model sees a command's output in the same turn", async () => {
        const session = newSession();
        replies = [callTool("execute_shell", { command: "pwd" }), say("done")];
        await session.send("where are we?");
        expect(JSON.stringify(requests[1].prompt)).toContain(`exit code 0\\n${fs.realpathSync(root)}`);
    });

    test("an error does not end the session", async () => {
        const session = newSession();
        replies = [undefined, say("fine")];
        expect((await session.send("one")).error).toBeDefined();
        expect((await session.send("two")).text).toBe("fine");
        expect(JSON.stringify(requests.at(-1).prompt)).toContain("one");
    });

    test("a saved conversation can be resumed", async () => {
        const first = newSession();
        replies = [callTool("execute_shell", { command: "pwd" }), say("noted"), say("Falcon")];
        await first.send("my codename is Falcon");

        const [saved] = store.list();
        expect(saved!.title).toBe("my codename is Falcon");
        const second = newSession();
        second.resume(saved!.id);
        expect(second.recap().at(-1)).toEqual({ role: "assistant", text: "noted" });
        await second.send("what is it?");
        const sent = JSON.stringify(requests.at(-1).prompt);
        for (const earlier of ["my codename is Falcon", "exit code 0", "noted"]) expect(sent).toContain(earlier);
        expect(store.list().length).toBe(1);
        expect(store.load(saved!.id).filter((m) => m.role === "user").length).toBe(2);
    });

    test("compacting keeps a summary and the last exchange, and is saved", async () => {
        const session = newSession();
        replies = [say("a ".repeat(3000)), say("b"), say("SUMMARY: codename Falcon"), say("ok")];
        await session.send("my codename is Falcon");
        await session.send("second question");
        const { before, after } = await session.compact("names");
        expect(after).toBeLessThan(before);
        expect(JSON.stringify(requests[2].prompt)).toContain("focus on: names");

        await session.send("third");
        const sent = JSON.stringify(requests[3].prompt);
        expect(sent).toContain("SUMMARY: codename Falcon");
        expect(sent).toContain("second question");
        expect(sent).not.toContain("a a a a");
        expect(JSON.stringify(store.load(store.list()[0]!.id))).not.toContain("a a a a");
    });

    test("a full context is summarised before the next message", async () => {
        const session = newSession();
        replies = [say("x ".repeat(25_000)), say("short"), say("SUMMARY"), say("done")];
        await session.send("one");
        await session.send("two");
        await session.send("three");
        expect(requests.length).toBe(4);
        expect(JSON.stringify(requests[3].prompt)).toContain("SUMMARY");
        expect(JSON.stringify(requests[3].prompt)).toContain("three");
    });

    test("a failed summary changes nothing", async () => {
        const session = newSession();
        replies = [say("a ".repeat(3000)), say("b"), say("")];
        await session.send("one");
        await session.send("two");
        await expect(session.compact()).rejects.toThrow("empty summary");
        expect(session.recap(9).length).toBe(4);
    });

    test("a subagent researches in its own context and only its report comes back", async () => {
        const session = newSession();
        fs.writeFileSync(path.join(root, "secret-detail.txt"), "LONG FILE CONTENT");
        replies = [
            callTool("explore", { task: "find the detail" }),
            callTool("read_file", { path: "secret-detail.txt" }), // the subagent's first step
            say("REPORT: it is in secret-detail.txt"), // its report
            say("done"),
        ];
        await session.send("where is the detail?", "agent");

        expect(toolNames(requests[1])).toContain("grep");
        for (const name of ["explore", "edit_file", "execute_shell", "save_memory"]) expect(toolNames(requests[1])).not.toContain(name);
        expect(JSON.stringify(requests[1].prompt)).not.toContain("where is the detail?");
        const last = JSON.stringify(requests[3].prompt);
        expect(last).toContain("REPORT: it is in secret-detail.txt");
        expect(last).not.toContain("LONG FILE CONTENT");
    });
});
