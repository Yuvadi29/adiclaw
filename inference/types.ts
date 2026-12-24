/** What a request is for. "compact" and "explore" can use a smaller model. */
export type InferenceMode = "ask" | "plan" | "agent" | "compact" | "explore";

/** Timing and token counts of one model request. Times are in milliseconds. */
export interface InferenceMetrics {
  requestId: string;
  startedAt: number;
  modelId: string;
  firstTokenAt?: number;
  completedAt?: number;
  timeToFirstToken?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  tokensPerSecond?: number;
}

export interface InferenceStatus {
  totalRequests: number;
  completedRequests: number;
  failedRequests: number;
  cancelledRequests: number;
  averageTTFT: number;
  averageTPS: number;
  /** Share of input tokens the provider reused, in percent. */
  cacheHitRate: number;
  totalCachedTokens: number;
}
