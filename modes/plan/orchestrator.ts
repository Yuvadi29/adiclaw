import chalk from "chalk";
import { confirm, isCancel, text } from "@clack/prompts";
import { buildFileContents } from "../../input/build-file-contents.ts";
import { extractFileMentions } from "../../input/file-mentions.ts";
import { activity } from "../../tui/activity.ts";
import { listenForInterrupt } from "../../tui/interrupt.ts";
import { getSession } from "../session.ts";
import { generatePlan } from "./planner.ts";
import { printPlan, selectSteps } from "./selection.ts";
import type { Plan, PlanStep } from "./types.ts";

function stepPrompt(goal: string, step: PlanStep, index: number, total: number): string {
  return [
    `Carry out step ${index + 1} of ${total} of a plan. Do only this step.`,
    `Goal: ${goal}`,
    `Step: ${step.title}`,
    step.description,
    ...(step.hints ?? []).map((hint) => `- ${hint}`),
  ].join("\n");
}

const defaults = {
  generatePlan,
  selectSteps,
  confirm: () => confirm({ message: "Execute these steps?", initialValue: true }),
  session: getSession,
};

async function draftPlan(goal: string, generate: typeof generatePlan): Promise<Plan | undefined> {
  const controller = new AbortController();
  const keyboard = listenForInterrupt(() => controller.abort());
  activity.start("Researching");
  try {
    const files = await buildFileContents(extractFileMentions(goal));
    return await generate(files ? `${goal}\n\n${files}` : goal, controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    activity.print(chalk.yellow("■ Interrupted."));
    return undefined;
  } finally {
    keyboard.stop();
    activity.stop();
  }
}

export async function runPlanMode(initialGoal?: string, overrides: Partial<typeof defaults> = {}): Promise<void> {
  const deps = { ...defaults, ...overrides };
  let goal = initialGoal;
  if (!goal) {
    const input = await text({ message: "What is your goal?" });
    if (isCancel(input) || !input?.trim()) return;
    goal = input.trim();
  }

  const plan = await draftPlan(goal, deps.generatePlan);
  if (!plan) return;
  printPlan(plan);

  const selected = await deps.selectSteps(plan);
  if (selected.length === 0) return;

  const proceed = await deps.confirm();
  if (proceed !== true) return; // No, or cancelled

  // Steps share the session, so each one knows what the earlier ones did
  for (const [i, step] of selected.entries()) {
    console.log(chalk.bold.cyan(`\nStep ${i + 1}/${selected.length}: ${step.title}`));
    const turn = await deps.session().send(stepPrompt(goal, step, i, selected.length), "agent");
    if (turn.interrupted || turn.error) {
      const left = selected.length - i - 1;
      if (left > 0) console.log(chalk.yellow(`Plan stopped with ${left} step(s) not started.`));
      return;
    }
  }
}
