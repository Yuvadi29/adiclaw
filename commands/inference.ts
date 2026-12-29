import chalk from "chalk";
import type { Command } from "./types";
import { aiSession } from "../ai/session";
import { metricsCollector } from "../inference/telemetry/metrics-collector";
import { getSession } from "../modes/session";

export const inferenceCommand: Command = {
    name: "inference",
    aliases: ["inf"],
    description: "Show response times and cache use, or load the model: /inference warmup",

    async execute(args) {
        const { providerName, model, provider } = aiSession.get();
        if (args[0] === "warmup") {
            if (provider !== "ollama") {
                console.log(chalk.dim("  Only local models need warming up.\n"));
                return;
            }
            const started = Date.now();
            const ok = await getSession().prewarm();
            console.log(ok
                ? chalk.green(`  ✔ ${model} is ready (${((Date.now() - started) / 1000).toFixed(1)}s)\n`)
                : chalk.red(`  ✖ Could not load ${model}. Is Ollama running, and is the model pulled?\n`));
            return;
        }

        const status = metricsCollector.getStatus();
        const row = (label: string, value: string) => console.log(`  ${chalk.dim(label.padEnd(24))}${value}`);
        console.log(`\n  ${chalk.bold(`${providerName} · ${model}`)}`);
        row("Time to first token", status.averageTTFT ? `${status.averageTTFT} ms` : "no requests yet");
        row("Tokens per second", status.averageTPS ? String(status.averageTPS) : "no requests yet");
        row("Input reused from cache", `${status.cacheHitRate}% (as reported by the provider)`);
        row("Requests", `${status.completedRequests} done, ${status.failedRequests} failed, ${status.cancelledRequests} stopped`);
        console.log();
    },
};
