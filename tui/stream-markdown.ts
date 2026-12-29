/**
 * Splits Markdown that arrives in pieces into finished blocks, so each one can
 * be rendered as soon as it is complete. Blocks end at a blank line, except
 * inside a code fence, and inside a list so that its numbering is kept.
 */
export class MarkdownStream {
    private buffer = "";

    constructor(private readonly onBlock: (block: string) => void) { }

    /** Text received but not yet part of a finished block. */
    get pending(): string {
        return this.buffer;
    }

    push(text: string) {
        this.buffer += text;
        let end = this.nextBlockEnd();
        while (end !== -1) {
            this.emit(this.buffer.slice(0, end));
            this.buffer = this.buffer.slice(end);
            end = this.nextBlockEnd();
        }
    }

    flush() {
        this.emit(this.buffer);
        this.buffer = "";
    }

    private emit(block: string) {
        if (block.trim()) this.onBlock(block.replace(/^\n+|\s+$/g, ""));
    }

    private nextBlockEnd(): number {
        let fence = "";
        let isList = false;
        let hasContent = false;
        let offset = 0;

        const lines = this.buffer.split("\n");
        for (const [i, line] of lines.entries()) {
            const lineEnd = offset + line.length + 1;
            const isLast = i === lines.length - 1; // may still be growing
            const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];

            if (fence) {
                if (!isLast && marker?.startsWith(fence) && line.trim() === marker) {
                    if (!isList) return lineEnd;
                    fence = "";
                }
            } else if (marker) {
                fence = marker;
                hasContent = true;
            } else if (line.trim()) {
                if (!hasContent) isList = /^\s*([-*+]|\d+[.)])\s/.test(line);
                hasContent = true;
            } else if (hasContent && !isLast) {
                if (!isList) return lineEnd;
                // A list goes on past a blank line if an item or an indented line follows
                const next = lines.slice(i + 1).find((l) => l.trim());
                const nextIsLast = lines.findIndex((l, n) => n > i && l.trim() !== "") === lines.length - 1;
                if (next && !/^(\s+\S|[-*+]\s|\d+[.)]\s)/.test(next)) {
                    // "1" or "-" may be the start of the next item
                    if (!nextIsLast || !/^([-*+]|\d+[.)]?)$/.test(next)) return lineEnd;
                }
            }
            offset = lineEnd;
        }
        return -1;
    }
}
