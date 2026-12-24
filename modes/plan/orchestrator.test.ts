import { describe, expect, test } from "bun:test";
import { Session } from "../session.ts";
import { runPlanMode } from "./orchestrator.ts";

const steps = ["one", "two", "three"].map((title) => ({ id: title, title, description: title }));
const cancelled = Symbol.for("clack:cancel"); // any non-boolean stands for a cancelled prompt

function plan(answer: unknown, failAt?: string) {
    const sent: string[] = [];
    const session = Object.assign(Object.create(Session.prototype) as Session, {
        send: async (input: string) => {
            sent.push(input);
            const error = failAt && input.includes(`Step: ${failAt}`) ? new Error("x") : undefined;
            return { messages: [], text: "", steps: 1, interrupted: false, error };
        },
    });
    const done = runPlanMode("goal", {
        generatePlan: async () => ({ goal: "goal", steps }),
        selectSteps: async () => steps,
        confirm: async () => answer as boolean,
        session: () => session,
    });
    return done.then(() => sent);
}

describe("plan mode", () => {
    test("only Yes starts the plan", async () => {
        expect(await plan(false)).toEqual([]);
        expect(await plan(cancelled)).toEqual([]);
        expect((await plan(true)).length).toBe(3);
    });

    test("stops at a step that fails", async () => {
        expect((await plan(true, "two")).length).toBe(2);
    });
});
