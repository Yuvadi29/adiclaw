import { describe, expect, test } from "bun:test";
import { stepCountIs, tool, ToolLoopAgent } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { z } from "zod";
import { describeError, messageText, runTurn } from "./run-turn";

const usage: any = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const stream = (parts: any[], reason: string): any => ({
    stream: simulateReadableStream({
        chunks: [
            { type: "stream-start", warnings: [] },
            ...parts,
            { type: "finish", finishReason: { unified: reason, raw: reason }, usage },
        ],
    }),
});
const say = (text: string) =>
    stream([{ type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: text }, { type: "text-end", id: "1" }], "stop");
const callPing = () =>
    stream([{ type: "tool-call", toolCallId: "c1", toolName: "ping", input: "{}" }], "tool-calls");

function agentWith(...replies: (() => any)[]) {
    const prompts: any[][] = [];
    const agent = new ToolLoopAgent({
        model: new MockLanguageModelV4({
            doStream: async ({ prompt }: any) => {
                prompts.push(prompt);
                return replies.shift()!();
            },
        }),
        maxRetries: 0,
        stopWhen: stepCountIs(5),
        tools: { ping: tool({ description: "ping", inputSchema: z.object({}), execute: async () => "PONG" }) },
    });
    return { agent, prompts };
}

describe("runTurn", () => {
    test("the model sees every earlier message, including tool results", async () => {
        const { agent, prompts } = agentWith(callPing, () => say("noted"), () => say("two"), () => say("Falcon"));
        let messages: any[] = [];
        for (const input of ["my codename is Falcon", "next", "what is my codename?"]) {
            const turn = await runTurn({ agent, history: messages, input });
            expect(turn.error).toBeUndefined();
            messages = turn.messages;
        }

        const last = prompts.at(-1)!;
        expect(last.map((m) => m.role)).toEqual([
            "user", "assistant", "tool", "assistant", "user", "assistant", "user",
        ]);
        expect(JSON.stringify(last)).toContain("my codename is Falcon");
        expect(JSON.stringify(last)).toContain("PONG");
        expect(messageText(messages.at(-1))).toBe("Falcon");
    });

    test("a model error is returned, and finished steps are kept", async () => {
        const fail = () => { throw new Error("overloaded"); };
        const { agent } = agentWith(callPing, fail, () => say("recovered"));

        const failed = await runTurn({ agent, history: [], input: "start" });
        expect(describeError(failed.error)).toContain("overloaded");
        expect(failed.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);

        const next = await runTurn({ agent, history: failed.messages, input: "again" });
        expect(next.error).toBeUndefined();
        expect(next.text).toBe("recovered");
    });

    test("an interruption keeps the text shown so far", async () => {
        const controller = new AbortController();
        const slow = (): any => ({
            stream: simulateReadableStream({
                chunkDelayInMs: 20,
                chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: "1" },
                    ...Array.from({ length: 200 }, () => ({ type: "text-delta", id: "1", delta: "word " })),
                ],
            }),
        });
        const { agent } = agentWith(slow, () => say("ok"));
        const started = Date.now();
        const turn = await runTurn({
            agent, history: [], input: "write", signal: controller.signal,
            onPart: (part) => { if (part.type === "text-delta") controller.abort(); },
        });
        expect(Date.now() - started).toBeLessThan(2_000);
        expect(turn.interrupted).toBe(true);
        expect(messageText(turn.messages.at(-1))).toMatch(/^word [^]*Interrupted by the user/);
        expect((await runTurn({ agent, history: turn.messages, input: "go on" })).text).toBe("ok");
    });
});
