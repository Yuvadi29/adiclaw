export interface TurnOptions {
    /** A ToolLoopAgent, or anything with the same `stream` method. */
    agent: { stream(options: any): PromiseLike<any> };
    history: any[];
    input: string;
    onStepFinish?: (step: any) => void;
}

export interface TurnResult {
    /** Full conversation, to pass as `history` for the next turn. */
    messages: any[];
    text: string;
    error?: unknown;
}

/**
 * Run one user turn. Model errors are returned, not thrown, and `messages`
 * always holds the user's input and every completed step, so a failed turn
 * does not cost the conversation.
 */
export async function runTurn({ agent, history, input, onStepFinish }: TurnOptions): Promise<TurnResult> {
    const sent = [...history, { role: "user", content: input }];
    const generated: any[] = [];

    try {
        const result = await agent.stream({
            messages: sent,
            onError: () => { }, // the SDK default prints a raw stack trace; the caller reports the error
            onStepFinish: (step: any) => {
                // `result.response.messages` covers the last step only, so collect all of them
                generated.push(...step.response.messages);
                onStepFinish?.(step);
            },
        });

        // Errors arrive as stream parts. `result.text` alone would hide the cause.
        let error: unknown;
        for await (const part of result.fullStream) {
            if (part.type === "error") error ??= part.error;
        }
        if (error) return { messages: [...sent, ...generated], text: "", error };

        return { messages: [...sent, ...generated], text: await result.text };
    } catch (error) {
        return { messages: [...sent, ...generated], text: "", error };
    }
}

/** One readable line for a model error, looking through retry wrappers. */
export function describeError(error: unknown): string {
    const cause: any = (error as any)?.lastError ?? error;
    const message = cause instanceof Error ? cause.message : String(cause);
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
