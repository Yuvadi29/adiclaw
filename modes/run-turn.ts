export interface TurnOptions {
    /** A ToolLoopAgent, or anything with the same `stream` method. */
    agent: { stream(options: any): PromiseLike<any> };
    history: any[];
    input: string;
    signal?: AbortSignal;
    /** Every stream part, as it arrives. */
    onPart?: (part: any) => void;
}

export interface TurnResult {
    /** Full conversation, to pass as `history` for the next turn. */
    messages: any[];
    text: string;
    steps: number;
    interrupted: boolean;
    error?: unknown;
}

/**
 * Run one user turn. Errors and interruptions are returned, not thrown, and
 * `messages` always holds the user's input, every completed step and any text
 * already shown, so neither costs the conversation.
 */
export async function runTurn({ agent, history, input, signal, onPart }: TurnOptions): Promise<TurnResult> {
    const messages = [...history, { role: "user", content: input }];
    let steps = 0;
    let text = "";
    let usedTools = false;
    let error: unknown;

    try {
        const result = await agent.stream({
            messages: [...messages],
            abortSignal: signal,
            onError: () => { }, // the SDK default prints a raw stack trace; the caller reports the error
            onStepFinish: (step: any) => {
                // `result.response.messages` covers the last step only, so collect all of them
                messages.push(...step.response.messages);
                steps++;
            },
        });

        for await (const part of result.fullStream) {
            if (part.type === "start-step") {
                text = "";
                usedTools = false;
            } else if (part.type === "text-delta") {
                text += part.text;
            } else if (part.type === "tool-call") {
                usedTools = true;
            } else if (part.type === "error") {
                error ??= part.error;
            }
            onPart?.(part);
        }
    } catch (caught) {
        error ??= caught;
    }

    if (signal?.aborted) {
        const note = usedTools
            ? "[Interrupted by the user. The last tool calls may have taken effect.]"
            : "[Interrupted by the user.]";
        messages.push({ role: "assistant", content: text ? `${text}\n\n${note}` : note });
        return { messages, text, steps, interrupted: true };
    }
    return { messages, text, steps, interrupted: false, error };
}

/** One readable line for a model error, looking through retry wrappers. */
export function describeError(error: unknown): string {
    const cause: any = (error as any)?.lastError ?? error;
    const message = cause instanceof Error ? cause.message : String(cause);
    if (/ECONNREFUSED|Unable to connect|fetch failed/i.test(message)) {
        return `${message} Is the model server running? For Ollama: ollama serve`;
    }
    return cause?.statusCode ? `${message} (HTTP ${cause.statusCode})` : message;
}

/** Plain text of a message, ignoring tool calls and results. */
export function messageText(message: any): string {
    if (typeof message.content === "string") return message.content;
    if (!Array.isArray(message.content)) return "";
    return message.content
        .filter((part: any) => part.type === "text")
        .map((part: any) => part.text)
        .join("\n");
}
