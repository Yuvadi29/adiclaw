import { aiSession } from "../ai/session";
import { isUsableRule, setSettings, settings } from "../config/settings";
import { memory } from "../memory";
import { describeError } from "../modes/run-turn";
import { getSession } from "../modes/session";
import { activity } from "./activity";

/** Do one task without a prompt, write the answer to standard output, and return the exit code. */
export async function runPrintMode(prompt: string, options: { allow: string[]; ask: boolean }): Promise<number> {
    const unusable = options.allow.filter((rule) => !isUsableRule(rule));
    if (unusable.length > 0) {
        console.error(`Unknown permission rule: ${unusable.join(", ")}`);
        return 2;
    }
    const config = settings();
    for (const warning of config.warnings) console.error(`Warning: ${warning}`);
    setSettings({ ...config, allow: [...config.allow, ...options.allow] });
    aiSession.set({ provider: config.provider, model: config.model, providerName: config.providerName, think: config.think });
    memory.initialize();
    activity.silent = true;

    const turn = await getSession().send(prompt, options.ask ? "ask" : "agent");
    if (turn.error) {
        console.error(describeError(turn.error));
        return 1;
    }
    if (turn.interrupted) return 130;
    console.log(turn.text.trim());
    return 0;
}
