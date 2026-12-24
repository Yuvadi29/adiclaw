export interface ContextOptimizationOptions {
  /** Compress only when the messages are estimated to exceed this. Default: always. */
  maxContextTokens?: number;
  maxRecentDetailedTurns?: number;
  maxToolResultChars?: number;
  maxFileContextChars?: number;
}

export interface OptimizationResult {
  optimizedMessages: any[];
  optimizedSystem?: string;
  retainedTokensEstimate: number;
  prunedTokensEstimate: number;
  prefixInvariantText: string;
}

export class ContextOptimizer {
  private readonly defaultOptions: Required<ContextOptimizationOptions> = {
    maxContextTokens: 0,
    maxRecentDetailedTurns: 3,
    maxToolResultChars: 400,
    maxFileContextChars: 12000, // ~3000 tokens
  };

  /**
   * Optimize messages for repeated agent turns and context budgeting
   */
  optimizeMessages(
    messages: any[],
    systemPrompt?: string,
    options?: ContextOptimizationOptions,
  ): OptimizationResult {
    const opts = { ...this.defaultOptions, ...options };
    if (!messages || messages.length === 0) {
      return {
        optimizedMessages: [],
        optimizedSystem: systemPrompt,
        retainedTokensEstimate: 0,
        prunedTokensEstimate: 0,
        prefixInvariantText: systemPrompt || "",
      };
    }

    let initialLength = 0;
    for (const m of messages) {
      initialLength += this.getMessageCharLength(m);
    }

    if (Math.ceil(initialLength / 3.8) <= opts.maxContextTokens) {
      return {
        optimizedMessages: messages,
        optimizedSystem: systemPrompt,
        retainedTokensEstimate: Math.ceil(initialLength / 3.8),
        prunedTokensEstimate: 0,
        prefixInvariantText: systemPrompt || "",
      };
    }

    const totalMessages = messages.length;
    // Calculate the cutoff index: keep messages from the last `maxRecentDetailedTurns * 2` uncompressed
    const recentCutoffIndex = Math.max(0, totalMessages - opts.maxRecentDetailedTurns * 2);

    const optimizedMessages = messages.map((msg, index) => {
      // Recent messages stay untouched
      if (index >= recentCutoffIndex) {
        return msg;
      }

      // Older messages: compress bulky tool results or verbose text
      return this.compressOldMessage(msg, opts.maxToolResultChars);
    });

    let finalLength = 0;
    for (const m of optimizedMessages) {
      finalLength += this.getMessageCharLength(m);
    }

    const prunedChars = Math.max(0, initialLength - finalLength);
    const retainedTokens = Math.ceil(finalLength / 3.8);
    const prunedTokens = Math.ceil(prunedChars / 3.8);

    return {
      optimizedMessages,
      optimizedSystem: systemPrompt,
      retainedTokensEstimate: retainedTokens,
      prunedTokensEstimate: prunedTokens,
      prefixInvariantText: systemPrompt || "",
    };
  }

  /**
   * Shorten the tool results in an older message. What the user and the
   * assistant wrote is never cut: it holds the task and the decisions so far.
   */
  private compressOldMessage(msg: any, maxChars: number): any {
    if (msg?.role !== "tool") return msg;
    if (typeof msg.content === "string") {
      return { ...msg, content: this.shorten(msg.content, maxChars) };
    }
    if (!Array.isArray(msg.content)) return msg;

    return {
      ...msg,
      content: msg.content.map((part: any) => {
        if (part.type !== "tool-result") return part;

        // AI SDK 5+ nests the payload: { output: { type, value } }
        const output = part.output;
        if (output?.type === "text" || output?.type === "error-text") {
          return { ...part, output: { ...output, value: this.shorten(output.value, maxChars) } };
        }
        if (output?.type === "json" || output?.type === "error-json") {
          const text = this.asText(output.value);
          if (text.length <= maxChars) return part;
          const type = output.type === "json" ? "text" : "error-text";
          return { ...part, output: { ...output, type, value: this.shorten(text, maxChars) } };
        }
        if (typeof part.result === "string") {
          return { ...part, result: this.shorten(part.result, maxChars) };
        }
        return part;
      }),
    };
  }

  private asText(value: unknown): string {
    return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  }

  private shorten(text: string, maxChars: number): string {
    if (text.length <= maxChars) return text;
    const kept = text.slice(0, Math.floor(maxChars * 0.7));
    return `${kept}\n... [${text.length - kept.length} chars truncated from earlier turn history]`;
  }

  private getMessageCharLength(msg: any): number {
    if (!msg) return 0;
    if (typeof msg.content === "string") return msg.content.length;
    if (Array.isArray(msg.content)) {
      return msg.content.reduce((acc: number, part: any) => {
        if (typeof part.text === "string") return acc + part.text.length;
        if (typeof part.result === "string") return acc + part.result.length;
        const payload = part.output?.value ?? part.output ?? part.input;
        return acc + (payload === undefined ? 50 : this.asText(payload).length);
      }, 0);
    }
    return 100;
  }

  /**
   * Structure invariant prefix: System prompt + Tool descriptions
   */
  buildInvariantPrefix(systemPrompt: string, tools?: Record<string, any>): string {
    const parts = [systemPrompt.trim()];
    if (tools && Object.keys(tools).length > 0) {
      const toolNames = Object.keys(tools).sort().join(",");
      parts.push(`Available tools: ${toolNames}`);
    }
    return parts.join("\n---\n");
  }
}

export const contextOptimizer = new ContextOptimizer();
