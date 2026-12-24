import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOllama } from "ai-sdk-ollama";
import type { InferenceMode } from "./types";
import { settings } from "../config/settings";
import { aiSession } from "../ai/session";
import { contextOptimizer } from "./cache/context-optimizer";
import { macHardware } from "./hardware";
import { metricsCollector } from "./telemetry/metrics-collector";

/**
 * The Ollama provider drops the caller's abort signal, so a cancelled answer
 * would keep the GPU busy and delay the next one. Carry the signal to fetch.
 */
const abortSignals = new AsyncLocalStorage<AbortSignal | undefined>();
const ollama = createOllama({
  fetch: ((input: any, init?: RequestInit) => {
    const signals = [abortSignals.getStore(), init?.signal].filter((s): s is AbortSignal => Boolean(s));
    return fetch(input, signals.length ? { ...init, signal: AbortSignal.any(signals) } : init);
  }) as typeof fetch,
});

/** Assumed window for cloud models, whose real limit is not looked up. */
const CLOUD_CONTEXT_TOKENS = 100_000;
/** Room left for the model's reply. */
const REPLY_TOKENS = 2_048;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.8);
}

/** The session's model for the AI SDK, with context trimming and timing. */
export function createInferenceModel(mode?: InferenceMode): LanguageModel {
  const session = aiSession.get();
  const provider = (session.provider || "ollama").toLowerCase();
  const modelName = session.model || (provider === "ollama" ? "gemma4:latest" : "openrouter/free");

  let baseModel: any;
  let contextWindow = CLOUD_CONTEXT_TOKENS;
  if (provider === "openrouter") {
    // Most providers reuse a repeated prompt start by themselves. Anthropic models need asking.
    const openRouter = createOpenRouter({ apiKey: settings().keys.openrouter ?? "" });
    baseModel = openRouter(
      modelName,
      modelName.startsWith("anthropic/") ? { cache_control: { type: "ephemeral" } } : {},
    );
  } else {
    const hw = macHardware.getOptionsForMode(mode);
    contextWindow = hw.num_ctx || 16384;
    baseModel = ollama(modelName, {
      keep_alive: "2h",
      // Unset, a thinking model reasons first and the provider hides it: a long silent wait
      think: session.think ?? false,
      // Adds its own retries on top of the agent loop's
      reliableToolCalling: false,
      options: {
        num_ctx: contextWindow,
        num_thread: hw.num_thread,
        num_gpu: hw.num_gpu,
        num_batch: hw.num_batch,
        temperature: hw.temperature ?? 0.6,
      },
    });
  }

  return wrapLanguageModel({
    model: baseModel,
    middleware: {
      transformParams: async ({ params }) => {
        // Shorten old tool results, but only once the conversation outgrows the window
        const system = params.prompt.filter((m) => m.role === "system");
        const rest = params.prompt.filter((m) => m.role !== "system");
        if (rest.length <= 6) return params;

        const fixedTokens = estimateTokens(JSON.stringify([system, params.tools ?? []]));
        const { optimizedMessages } = contextOptimizer.optimizeMessages(rest, undefined, {
          maxRecentDetailedTurns: 3,
          maxToolResultChars: 2000,
          maxContextTokens: Math.max(0, contextWindow - REPLY_TOKENS - fixedTokens),
        });
        return { ...params, prompt: [...system, ...optimizedMessages] };
      },

      wrapStream: async ({ doStream, params }) => {
        const requestId = `inf_${randomUUID()}`;
        metricsCollector.initRequest(requestId, provider as any, modelName);

        let result;
        try {
          result = await abortSignals.run(params.abortSignal, () => doStream());
        } catch (error) {
          metricsCollector.recordFailure(requestId, params.abortSignal?.aborted);
          throw error;
        }

        const timing = new TransformStream({
          transform(chunk: any, controller) {
            if (chunk.type === "text-delta" || chunk.type === "reasoning-delta" || chunk.type === "tool-call") {
              metricsCollector.recordFirstToken(requestId);
            } else if (chunk.type === "finish") {
              const input = chunk.usage?.inputTokens;
              const output = chunk.usage?.outputTokens?.total;
              metricsCollector.recordCompletion(requestId, {
                input: input?.total,
                output,
                total: (input?.total ?? 0) + (output ?? 0),
                cached: input?.cacheRead ?? 0,
                cacheHit: (input?.cacheRead ?? 0) > 0,
              });
            }
            controller.enqueue(chunk);
          },
        });
        return { ...result, stream: result.stream.pipeThrough(timing) };
      },
    },
  });
}
