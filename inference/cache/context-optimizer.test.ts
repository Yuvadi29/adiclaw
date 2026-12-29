import { beforeEach, describe, expect, it } from "bun:test";
import { ContextOptimizer } from "./context-optimizer";

describe("ContextOptimizer", () => {
  let optimizer: ContextOptimizer;

  beforeEach(() => {
    optimizer = new ContextOptimizer();
  });

  it("should compress older agent turns while keeping recent turns intact", () => {
    const bulkyOldResult = "x".repeat(3000);
    const recentResult = "console.log('hello');";

    const messages = [
      { role: "user", content: "Check codebase" },
      {
        role: "tool",
        content: [{ type: "tool-result", toolName: "read_file", result: bulkyOldResult }],
      },
      { role: "assistant", content: "I inspected the file." },
      { role: "user", content: "Next step" },
      {
        role: "tool",
        content: [{ type: "tool-result", toolName: "modify_file", result: recentResult }],
      },
      { role: "assistant", content: "File updated." },
      { role: "user", content: "Run test" },
    ];

    const result = optimizer.optimizeMessages(messages, "System instructions", {
      maxRecentDetailedTurns: 2,
      maxToolResultChars: 200,
    });

    expect(result.optimizedMessages.length).toBe(messages.length);
    expect(result.prunedTokensEstimate).toBeGreaterThan(0);

    // Old turn should have been compressed
    const compressedOld = result.optimizedMessages[1].content[0].result;
    expect(compressedOld.length).toBeLessThan(bulkyOldResult.length);
    expect(compressedOld).toContain("truncated from earlier turn history");

    // Recent turn should be preserved
    const recent = result.optimizedMessages[4].content[0].result;
    expect(recent).toBe(recentResult);
  });
});

describe("ContextOptimizer with AI SDK messages", () => {
  const optimizer = new ContextOptimizer();
  const task = "Do this. " + "x".repeat(5000) + " FINAL REQUIREMENT";
  const toolResult = (output: any) => ({
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "1", toolName: "read_file", output }],
  });
  const conversation = [
    { role: "user", content: [{ type: "text", text: task }] },
    toolResult({ type: "text", value: "y".repeat(20000) }),
    toolResult({ type: "json", value: { rows: "z".repeat(20000) } }),
    { role: "assistant", content: [{ type: "text", text: "a".repeat(5000) }] },
    ...Array.from({ length: 6 }, () => ({ role: "user", content: "next" })),
  ];

  it("never cuts what the user or the assistant wrote", () => {
    const { optimizedMessages } = optimizer.optimizeMessages(conversation);
    expect(optimizedMessages[0]).toEqual(conversation[0]);
    expect(optimizedMessages[3]).toEqual(conversation[3]);
  });

  it("shortens old text and JSON tool results", () => {
    const { optimizedMessages } = optimizer.optimizeMessages(conversation);
    for (const index of [1, 2]) {
      const { output } = optimizedMessages[index].content[0];
      expect(output.type).toBe("text");
      expect(output.value.length).toBeLessThan(500);
    }
  });

  it("changes nothing while the conversation fits the context window", () => {
    const { optimizedMessages } = optimizer.optimizeMessages(conversation, "", { maxContextTokens: 100_000 });
    expect(optimizedMessages).toEqual(conversation);
  });
});
