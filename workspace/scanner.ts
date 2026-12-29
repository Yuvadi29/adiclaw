import { workspace } from "./index";

export async function scan(dir: string) {
    const start = Date.now();
    const { totalFiles } = await workspace.refresh(dir);
    const time = Date.now() - start;

    console.log();
    console.log(`✓ Indexed ${totalFiles} files`);
    console.log(`✓ Completed in ${time} ms\n`);

    return time;
}
