import { describe, expect, test } from "bun:test";
import { MarkdownStream } from "./stream-markdown";

function stream(text: string, size: number) {
    const blocks: string[] = [];
    const markdown = new MarkdownStream((block) => blocks.push(block));
    for (let i = 0; i < text.length; i += size) markdown.push(text.slice(i, i + size));
    const beforeFlush = blocks.length;
    markdown.flush();
    return { blocks, beforeFlush };
}

const PARAGRAPH = "First paragraph.";
const CODE = "```ts\nconst a = 1;\n\nconst b = 2;\n```";
const LIST = "1. one\n\n   more on one\n\n2. two\n10. ten";
const LAST = "The end.";
const TEXT = [PARAGRAPH, CODE, LIST, LAST].join("\n\n");

describe("MarkdownStream", () => {
    test.each([1, 3, 7, 1000])("gives the same whole blocks in pieces of %d", (size) => {
        expect(stream(TEXT, size).blocks).toEqual([PARAGRAPH, CODE, LIST, LAST]);
    });

    test("does not wait for the end to show finished blocks", () => {
        expect(stream(TEXT, 1).beforeFlush).toBe(3);
    });

    test("an unfinished code block is still shown at the end", () => {
        expect(stream("```\nabc", 2).blocks).toEqual(["```\nabc"]);
    });
});
