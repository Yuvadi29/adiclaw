import type { InferenceMetrics, InferenceStatus } from "../types";

const MAX_HISTORY = 100;
const RECENT = 20;

function average(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

export class MetricsCollector {
  private readonly open = new Map<string, InferenceMetrics>();
  private history: InferenceMetrics[] = [];
  private total = 0;
  private completed = 0;
  private failed = 0;
  private cancelled = 0;

  start(requestId: string, modelId: string) {
    this.open.set(requestId, { requestId, modelId, startedAt: Date.now() });
    this.total++;
  }

  firstToken(requestId: string) {
    const metric = this.open.get(requestId);
    if (!metric || metric.firstTokenAt !== undefined) return;
    metric.firstTokenAt = Date.now();
    metric.timeToFirstToken = metric.firstTokenAt - metric.startedAt;
  }

  complete(requestId: string, tokens: { input?: number; output?: number; cached?: number }) {
    const metric = this.open.get(requestId);
    if (!metric) return;
    this.open.delete(requestId);
    metric.completedAt = Date.now();
    metric.inputTokens = tokens.input;
    metric.outputTokens = tokens.output;
    metric.cachedTokens = tokens.cached;

    const seconds = (metric.completedAt - (metric.firstTokenAt ?? metric.startedAt)) / 1000;
    if (tokens.output && seconds > 0) metric.tokensPerSecond = tokens.output / seconds;

    this.completed++;
    this.history = [...this.history, metric].slice(-MAX_HISTORY);
  }

  fail(requestId: string, wasCancelled = false) {
    if (!this.open.delete(requestId)) return;
    if (wasCancelled) this.cancelled++;
    else this.failed++;
  }

  getStatus(): InferenceStatus {
    const recent = this.history.slice(-RECENT);
    const input = recent.reduce((sum, m) => sum + (m.inputTokens ?? 0), 0);
    const cached = recent.reduce((sum, m) => sum + (m.cachedTokens ?? 0), 0);
    return {
      totalRequests: this.total,
      completedRequests: this.completed,
      failedRequests: this.failed,
      cancelledRequests: this.cancelled,
      averageTTFT: Math.round(average(recent.flatMap((m) => m.timeToFirstToken ?? []))),
      averageTPS: Number(average(recent.flatMap((m) => m.tokensPerSecond ?? [])).toFixed(1)),
      cacheHitRate: input ? Number(((cached / input) * 100).toFixed(1)) : 0,
      totalCachedTokens: this.history.reduce((sum, m) => sum + (m.cachedTokens ?? 0), 0),
    };
  }
}

export const metricsCollector = new MetricsCollector();
