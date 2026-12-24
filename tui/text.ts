/** Remove escape sequences and control characters that could drive the terminal. */
export function stripControl(text: string): string {
    return Bun.stripANSI(text)
        .replace(/\r\n?/g, "\n")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** Last part of a text, on one line, for the status line. */
export function lastLine(text: string, max = 400): string {
    return stripControl(text.slice(-max)).replace(/\s+/g, " ").trim();
}

/** Keep the end of `text` that fits in `width` terminal columns. */
export function fitEnd(text: string, width: number): string {
    if (width <= 0) return "";
    if (Bun.stringWidth(text) <= width) return text;
    const chars = [...text];
    let used = 1; // the ellipsis
    let start = chars.length;
    while (start > 0) {
        const next = Bun.stringWidth(chars[start - 1]!);
        if (used + next > width) break;
        used += next;
        start--;
    }
    return "…" + chars.slice(start).join("");
}
