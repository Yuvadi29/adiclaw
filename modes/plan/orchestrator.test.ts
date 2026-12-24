import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as clack from "@clack/prompts";
import * as planner from "./planner.ts";
import * as selection from "./selection.ts";
import { ActionTracker } from "../agent/action-tracker.ts";
import { runApprovalFlow } from "../agent/approval.ts";
import { TaskTracker } from "../agent/task-tracker.ts";
import { runPlanMode } from "./orchestrator.ts";

const real = { clack: { ...clack }, planner: { ...planner }, selection: { ...selection } };
const CANCEL = Symbol("cancel");
let answers: unknown[] = [];
const answer = async () => answers.shift();

const step = { id: "step-1", title: "Step", description: "Do it" };
mock.module("@clack/prompts", () => ({
    ...real.clack,
    confirm: answer,
    select: answer,
    isCancel: (value: unknown) => value === CANCEL,
}));
mock.module("./planner.ts", () => ({ generatePlan: async () => ({ goal: "goal", steps: [step] }) }));
mock.module("./selection.ts", () => ({ printPlan() { }, selectSteps: async () => [step] }));

afterAll(() => {
    mock.module("@clack/prompts", () => real.clack);
    mock.module("./planner.ts", () => real.planner);
    mock.module("./selection.ts", () => real.selection);
    mock.restore();
});
beforeEach(() => { answers = []; });

describe("plan mode", () => {
    test.each([["No", false], ["cancel", CANCEL]])("answering %s runs nothing", async (_label, reply) => {
        const started = spyOn(TaskTracker.prototype, "setTasks").mockImplementation(() => {
            throw new Error("the plan was started");
        });
        answers = [reply];
        await runPlanMode("goal");
        expect(started).not.toHaveBeenCalled();
        started.mockRestore();
    });
});

describe("approval review", () => {
    test("cancelling part-way ends the review and applies nothing", async () => {
        const tracker = new ActionTracker();
        for (const command of ["one", "two"]) {
            tracker.log({ type: "tool_execute", path: "shell", details: { command }, status: "pending" });
        }
        answers = ["select", "accept", CANCEL];
        expect(await runApprovalFlow(tracker)).toBe(false);
        expect(tracker.getActions().map((a) => a.status)).toEqual(["rejected", "rejected"]);
    });
});
