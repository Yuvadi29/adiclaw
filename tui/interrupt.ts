export interface InterruptListener {
    /** Give the keyboard to a prompt. Call the result to take it back. */
    pause(): () => void;
    stop(): void;
}

/**
 * Call `onInterrupt` on Esc or Ctrl+C while the agent works. A second Ctrl+C
 * quits, in case something does not stop.
 */
export function listenForInterrupt(
    onInterrupt: () => void,
    input: NodeJS.ReadStream = process.stdin,
): InterruptListener {
    if (!input.isTTY) return { pause: () => () => { }, stop() { } };

    let interrupted = false;
    const onData = (data: Buffer | string) => {
        const key = data.toString();
        // Arrow and function keys also begin with Esc, but arrive as longer sequences
        if (key !== "\x1b" && key !== "\x03") return;
        if (interrupted && key === "\x03") {
            process.emit("SIGINT");
            return;
        }
        interrupted = true;
        onInterrupt();
    };
    const listen = () => {
        input.setRawMode(true);
        input.resume();
        input.on("data", onData);
    };
    const release = () => {
        input.off("data", onData);
        input.setRawMode(false);
        input.pause();
    };

    listen();
    return {
        pause() {
            release();
            return listen;
        },
        stop: release,
    };
}
