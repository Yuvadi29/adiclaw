import { expect, test } from "bun:test";
import { MetricsCollector } from "./metrics-collector";

test("reports timing and the share of input tokens reused", async () => {
  const collector = new MetricsCollector();
  collector.start("a", "m");
  await Bun.sleep(5);
  collector.firstToken("a");
  await Bun.sleep(5);
  collector.complete("a", { input: 100, output: 50, cached: 80 });
  collector.start("b", "m");
  collector.fail("b", true);
  collector.complete("b", { output: 1 }); // already closed

  const status = collector.getStatus();
  expect(status).toMatchObject({ totalRequests: 2, completedRequests: 1, cancelledRequests: 1, cacheHitRate: 80, totalCachedTokens: 80 });
  expect(status.averageTTFT).toBeGreaterThan(0);
  expect(status.averageTPS).toBeGreaterThan(0);
});
