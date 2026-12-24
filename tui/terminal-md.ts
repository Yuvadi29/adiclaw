import { Marked } from "marked";

let marked: Marked | undefined;

/** Load the renderer. Its syntax highlighter is slow to import, so not at startup. */
export function ensureMarked(): Marked {
    if (marked) return marked;
    const { markedTerminal } = require("marked-terminal") as typeof import("marked-terminal");
    const w = Math.max(40, Math.min(process.stdout.columns || 80, 120));
    const terminalExtension = markedTerminal({
        width: w,
        reflowText: true
    }, {});

    // @ts-ignore
    const defaultCode = terminalExtension.renderer.code;
    // @ts-ignore
    terminalExtension.renderer.code = function(code: string, lang: string, escaped: boolean) {
        if (lang === 'mermaid') {
            try {
                const { renderMermaidASCII } = require("beautiful-mermaid");
                return renderMermaidASCII(code, {}) + '\n';
            } catch (e) {
                return code + '\n';
            }
        }
        return defaultCode.call(this, code, lang, escaped);
    };

    // @ts-ignore
    marked = new Marked(terminalExtension);
    return marked;
}

export function renderTerminalMarkdown(source: string): string {
    return ensureMarked().parse(source.trimEnd(), { async: false }) as string;
}