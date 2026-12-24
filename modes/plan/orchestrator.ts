import chalk from "chalk";
import { confirm, isCancel, text, spinner } from "@clack/prompts";
import { ToolLoopAgent, stepCountIs } from "ai";
import { getAgentModel } from "../../ai/ai.config.ts";
import { ActionTracker } from "../agent/action-tracker.ts";
import { ToolExecutor } from "../agent/tool-executor.ts";
import { createAgentTools } from "../agent/agent-tools.ts";
import { TaskTracker } from "../agent/task-tracker.ts";
import { defaultAgentConfig } from "../agent/types.ts";
import { runApprovalFlow } from "../agent/approval.ts";
import { renderTerminalMarkdown } from "../../tui/terminal-md.ts";
import { generatePlan } from "./planner.ts";
import type { PlanStep } from "./types.ts";
import { createWebTools } from "./web-tools.ts";
import { printPlan, selectSteps } from "./selection.ts";
import { activity } from "../../tui/activity.ts";
import { activityEvents } from "../agent/activity-events.ts";
import { sessionTracker } from "../../ai/session/session-tracker.ts";
import { getAITools } from "../../mcp/index.ts";
import { guardTools } from "../agent/permissions.ts";
import { describeError } from "../run-turn.ts";
import { buildWorkspaceSummary } from "../../workspace/summary.ts";
import { buildSystemPrompt } from "../../context/prompt-builder.ts";
import { extractFileMentions } from "../../input/file-mentions.ts";
import { buildFileContents } from "../../input/build-file-contents.ts";

function stepPrompt(goal: string, step: PlanStep): string {
  return [`Goal: ${goal}`, `Step: ${step.title}`, step.description].join('\n');
}


export async function runPlanMode(initialGoal?: string): Promise<void> {
  console.log(chalk.bold("\n🧭 Plan Mode\n"));
  activityEvents.onStart(msg => activity.update(msg));
  activityEvents.onFinish(msg => activity.success(msg));
  activityEvents.onSilentFinish(msg => activity.done(msg));
  activityEvents.onFail(msg => activity.fail(msg));

  let goal = initialGoal;
  if (!goal) {
    const input = await text({ message: "What is your goal?" });
    if (isCancel(input) || !input.trim()) return;
    goal = input.trim();
  }

  activity.start("Parsing file mentions...");
  let finalGoal = goal;
  const mentions = extractFileMentions(goal);
  if (mentions.length > 0) {
      const fileData = await buildFileContents(mentions);
      if (fileData) {
          finalGoal = `${goal}\n\n${fileData}`;
      }
  }
  activity.stop();

  const plan = await generatePlan(finalGoal);

  printPlan(plan);

  const selected = await selectSteps(plan);
  if (selected.length === 0) return;

  const proceed = await confirm({
    message: `Execute ${selected.length} step(s)`,
    initialValue: true,
  });
  if (isCancel(proceed) || !proceed) return;

  const config = defaultAgentConfig();
  const summary = buildWorkspaceSummary();
  const gitRemoteText = summary.gitRemote ? `Connected to GitHub repository: ${summary.gitRemote}` : "";
  const tracker = new ActionTracker();
  const executor = new ToolExecutor(tracker, config);

  const taskTracker = new TaskTracker();
  taskTracker.setTasks(selected.map((step, idx) => ({
      id: `step-${idx}`,
      title: step.title,
      status: "pending"
  })));

  const hasWeb = !!process.env.FIRECRAWL_API_KEY;
  // MCP tools come first so that none of them can replace a built-in tool
  const tools = guardTools({
    ...getAITools(),
    ...createAgentTools(executor, taskTracker),
    ...(hasWeb ? createWebTools(tracker) : {}),
  });

  // Temporarily detach activity tracker listeners so they don't corrupt the scrolling history
  activityEvents.clear();

  let currentStepIdx = 0;
  for (const step of selected) {
    const taskId = `step-${currentStepIdx}`;
    taskTracker.start(taskId);

    sessionTracker.startTurn();
    activity.setStep(currentStepIdx + 1, selected.length);
    activity.start(`🔧 ${step.title}`);

    const agent = new ToolLoopAgent({
      model: getAgentModel("plan"),
      stopWhen: stepCountIs(30),
      instructions: buildSystemPrompt({
          mode: "agent",
          userPrompt: plan.goal,
          workspaceRoot: config.codebasePath,
          hasWeb
      }) + `\nCRITICAL: You are executing ONE step of a larger plan. ONLY focus on completing this exact step. DO NOT output the entire plan. Step to execute: ${step.title}\nAll mutations are staged until approval.`,
      tools
    });

    const allToolCalls: any[] = [];

    let r;
    try {
      r = await agent.generate({
        prompt: stepPrompt(plan.goal, step),
        onStepFinish: ({ toolCalls, usage }) => {
          if (usage) {
              const u = usage as any;
              sessionTracker.addTokens(u.promptTokens ?? u.inputTokens ?? 0, u.completionTokens ?? u.outputTokens ?? 0);
          }
          for (const tc of toolCalls ?? []) {
            const tcAny = tc as any;
            const args = tcAny.args ?? tcAny.input ?? {};
            allToolCalls.push(tc);
            activity.logCompletedAction(tcAny.toolName, args);
          }
          activity.update(`🔧 ${step.title}`);
        }
      });
    } catch (error) {
      // Later steps build on this one, so stop here but keep what is staged
      sessionTracker.endTurn();
      activity.stop();
      taskTracker.fail(taskId);
      taskTracker.detach();
      console.log(chalk.red(`\n✖ ${step.title}: ${describeError(error)}`));
      if (tracker.getPendingMutations().length > 0) {
        console.log(chalk.yellow("  The plan stopped part-way: the staged changes may be incomplete."));
      }
      break;
    }

    sessionTracker.endTurn();
    activity.stop(`Completed step: ${step.title}`);
    taskTracker.complete(taskId);
    currentStepIdx++;

    if (allToolCalls.length > 0 || r.text) {
        taskTracker.detach();
    }

    if (r.text) {
        console.log(renderTerminalMarkdown(r.text));
        console.log();
    }
  }

  const ok = await runApprovalFlow(tracker);

  if(!ok) return executor.clearStaging();

   const { errors } = executor.applyApprovedFromTracker();
  if (errors.length) {
    console.log(chalk.red('\nSome operations reported errors:\n'));
    for (const e of errors) console.log(chalk.red(`  • ${e}`));
  } else {
    console.log(chalk.green('\n✓ Applied.\n'));
  }
  executor.clearStaging();
}