import { spawn } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
const HEAD_CHARS = 8_000;
const TAIL_CHARS = 16_000;

export interface RunOptions {
    cwd: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
    /** Text for the program's standard input. */
    input?: string;
}

export interface RunResult {
    output: string;
    exitCode: number | null;
    timedOut: boolean;
}

/** Keeps the start and the end of an output, where errors usually are. */
class OutputBuffer {
    private head = "";
    private tail = "";
    private dropped = 0;

    push(chunk: string) {
        const room = HEAD_CHARS - this.head.length;
        this.head += chunk.slice(0, room);
        this.tail += chunk.slice(Math.max(0, room));
        if (this.tail.length > TAIL_CHARS) {
            this.dropped += this.tail.length - TAIL_CHARS;
            this.tail = this.tail.slice(-TAIL_CHARS);
        }
    }

    toString() {
        const gap = this.dropped ? `\n… [${this.dropped} characters omitted] …\n` : "";
        return this.head + gap + this.tail;
    }
}

/** Run a program, or a shell command when `args` is left out, without blocking the UI. */
export function run(command: string, args: string[] | undefined, options: RunOptions): Promise<RunResult> {
    const { cwd, signal, onOutput } = options;
    const timeoutMs = Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);

    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const child = spawn(command, args ?? [], {
            cwd,
            shell: args ? false : (Bun.which("bash") ?? true),
            detached: true, // its own process group, so everything it starts can be stopped
            stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
            env: { ...process.env, PAGER: "cat", GIT_PAGER: "cat" },
        });

        child.stdin?.on("error", () => { }); // the program may not read it
        child.stdin?.end(options.input);

        const output = new OutputBuffer();
        const collect = (stream: NodeJS.ReadableStream) => {
            stream.setEncoding("utf8");
            stream.on("data", (chunk: string) => {
                output.push(chunk);
                onOutput?.(chunk);
            });
        };
        collect(child.stdout!);
        collect(child.stderr!);

        let timedOut = false;
        const kill = () => {
            const send = (sig: NodeJS.Signals) => {
                try {
                    process.kill(-child.pid!, sig);
                } catch {
                    // already gone
                }
            };
            send("SIGTERM");
            setTimeout(() => send("SIGKILL"), 1_000).unref();
        };
        const timer = setTimeout(() => {
            timedOut = true;
            kill();
        }, timeoutMs);
        signal?.addEventListener("abort", kill, { once: true });

        let settled = false;
        const finish = (exitCode: number | null, error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", kill);
            if (signal?.aborted) reject(signal.reason);
            else if (error) reject(error);
            else resolve({ output: output.toString(), exitCode, timedOut });
        };
        child.on("error", (error) => finish(null, error));
        child.on("close", (code) => finish(code));
        // A background process can hold the pipes open after the shell has exited
        child.on("exit", (code) => setTimeout(() => finish(code), 300));
    });
}

const READ_ONLY_COMMANDS = [
    /^pwd$/,
    /^ls( -[a-zA-Z1]+)*$/,
    /^git status( (-s|-sb|--short|--porcelain))*$/,
    /^git diff( (--stat|--staged|--cached|--name-only|--name-status))*$/,
    /^git log( (--oneline|--stat|-\d+|-n \d+))*$/,
    /^git branch( (-a|-v|-vv|--show-current))*$/,
];

/** Exact forms known to change nothing. Everything else asks. */
export function isReadOnlyCommand(command: string): boolean {
    const text = command.trim();
    return READ_ONLY_COMMANDS.some((pattern) => pattern.test(text));
}

const RUNNERS = new Set(["bun", "npm", "pnpm", "yarn", "npx", "bunx", "git", "cargo", "go", "make", "deno"]);

/**
 * What "always allow" covers for a command. Plain runner commands such as
 * `bun test src` share the rule `bun test`; anything else only allows itself.
 */
export function commandRule(command: string): { key: string; label: string } {
    const text = command.trim();
    const exact = { key: `shell:=${text}`, label: "this exact command" };
    if (!/^[\w\s./:@=,+-]+$/.test(text) || text.includes("\n")) return exact;

    const words = text.split(/\s+/);
    const count = words[1] === "run" ? 3 : 2;
    const prefix = words.slice(0, count);
    if (!RUNNERS.has(prefix[0]!) || prefix.length < count || prefix.slice(1).some((w) => w.startsWith("-"))) {
        return exact;
    }
    const rule = prefix.join(" ");
    return { key: `shell:${rule}`, label: `\`${rule} …\` commands` };
}
