import { isExcluded, resolveInside } from "../workspace/policy";

export async function buildFileContents(
    mentions: string[],
    root: string = process.cwd(),
): Promise<string> {
    let content = "";
    for (const mention of mentions) {
        try {
            const { abs, realRel } = resolveInside(root, mention);
            if (isExcluded(mention) || isExcluded(realRel)) {
                console.warn(`Skipped protected file: ${mention}`);
                continue;
            }
            const fileContent = await Bun.file(abs).text();
            content += `\n<file path="${mention}">\n${fileContent}\n</file>\n`;
        } catch {
            console.warn(`Could not read mentioned file: ${mention}`);
        }
    }
    return content;
}
