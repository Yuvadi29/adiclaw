import chalk from "chalk";
import { fitEnd, lastLine } from "./text";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * One live status line below the output. Finished output goes through `print`,
 * which writes above the line. While paused for a prompt, output is held back.
 */
export class ActivityRenderer {
    private timer: ReturnType<typeof setInterval> | undefined;
    private active = false;
    private paused = false;
    private drawn = false;
    private frame = 0;
    private startedAt = 0;
    private message = "";
    private tail = "";
    private held: string[] = [];

    /** Show nothing, for `adiclaw -p`, whose output is only the answer. */
    silent = false;

    constructor(private readonly out: NodeJS.WriteStream = process.stdout) { }

    get isBusy() {
        return this.active;
    }

    start(message: string) {
        if (!this.active) {
            this.active = true;
            this.startedAt = Date.now();
            if (this.out.isTTY) this.timer = setInterval(() => this.draw(), 80);
        }
        this.update(message);
    }

    update(message: string) {
        this.message = message;
        this.tail = "";
        this.draw();
    }

    /** Show the end of text that is still arriving. */
    setTail(text: string) {
        this.tail = lastLine(text);
    }

    /** Add to the text that is still arriving. */
    appendTail(text: string) {
        this.tail = lastLine(this.tail + text);
    }

    print(text: string) {
        if (this.silent) return;
        if (this.paused) {
            this.held.push(text);
            return;
        }
        this.erase();
        this.out.write(text + "\n");
        this.draw();
    }

    /** Hide the line for a prompt. Call the result to bring it back. */
    pause(): () => void {
        this.erase();
        this.paused = true;
        return () => {
            this.paused = false;
            for (const text of this.held.splice(0)) this.print(text);
            this.draw();
        };
    }

    stop() {
        clearInterval(this.timer);
        this.erase();
        this.active = false;
        this.paused = false;
        for (const text of this.held.splice(0)) this.out.write(text + "\n");
    }

    private erase() {
        if (this.drawn) this.out.write("\r\x1b[2K");
        this.drawn = false;
    }

    private draw() {
        if (this.silent || !this.active || this.paused || !this.out.isTTY) return;
        const seconds = Math.floor((Date.now() - this.startedAt) / 1000);
        const icon = FRAMES[this.frame++ % FRAMES.length]!;
        const hint = `(${seconds}s · esc to interrupt)`;
        const width = (this.out.columns || 80) - 1;
        const label = fitEnd(this.message, Math.max(10, width - hint.length - 4));
        const room = width - Bun.stringWidth(label) - hint.length - 6;
        const tail = room > 12 ? fitEnd(this.tail, room) : "";
        this.out.write(`\r\x1b[2K${chalk.cyan(icon)} ${chalk.bold(label)} ${chalk.dim(hint)}${tail ? `  ${chalk.dim(tail)}` : ""}`);
        this.drawn = true;
    }
}

export const activity = new ActivityRenderer();
