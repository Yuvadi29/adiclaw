import { extractJsonMiddleware, Output, stepCountIs, streamText, wrapLanguageModel } from "ai";
import { z } from "zod";
import { getAgentModel } from "../../ai/ai.config";
import { settings } from "../../config/settings";
import { activity } from "../../tui/activity";
import { createReadTools } from "../agent/agent-tools";
import { ToolExecutor } from "../agent/tool-executor";
import { createWebTools } from "../agent/web-tools";
import { describeCall } from "../session";
import type { Plan } from "./types";

const planSchema = z.object({
    researchSummary: z.string().optional(),
    steps: z
        .array(
            z.object({
                title: z.string(),
                description: z.string(),
                hints: z.array(z.string()).optional(),
                complexity: z.enum(["low", "medium", "high"]).optional(),
            }),
        ).min(1).max(15),
});

const INSTRUCTIONS = (root: string) => [
    "You plan work on a codebase. You do not change files.",
    `Project root: ${root}`,
    "Research with the read-only tools first, then answer with a plan that matches the JSON schema.",
    "Use 1-15 steps, as few as the work needs. Each step must be possible to carry out and check on its own.",
].join("\n");

export async function generatePlan(goal: string, signal?: AbortSignal): Promise<Plan> {
    const root = process.cwd();
    let failure: unknown;
    const result = streamText({
        model: wrapLanguageModel({ model: getAgentModel("plan") as any, middleware: extractJsonMiddleware() }),
        tools: {
            ...createReadTools(new ToolExecutor(root)).tools,
            ...(settings().keys.firecrawl ? createWebTools() : {}),
        },
        stopWhen: stepCountIs(20),
        system: INSTRUCTIONS(root),
        prompt: `Goal: ${goal}`,
        output: Output.object({ schema: planSchema }),
        abortSignal: signal,
        onError: ({ error }) => { failure ??= error; },
    });

    for await (const part of result.fullStream) {
        if (part.type === "tool-call") activity.update(describeCall(part.toolName, part.input));
        else if (part.type === "text-start") activity.update("Writing the plan");
    }
    signal?.throwIfAborted();
    if (failure) throw failure;

    const plan = planSchema.parse(await result.output);
    return {
        goal,
        researchSummary: plan.researchSummary,
        steps: plan.steps.map((step, i) => ({ id: `step-${i + 1}`, ...step })),
    };
}
