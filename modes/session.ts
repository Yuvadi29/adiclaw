import { asSchema, stepCountIs, streamText, tool, ToolLoopAgent } from "ai";
import chalk from "chalk";
import { z } from "zod";
import { getAgentModel } from "../ai/ai.config";
import { aiSession } from "../ai/session";
import { sessionTracker } from "../ai/session/session-tracker";
import { settings } from "../config/settings";
import { buildSystemPrompt, loadProjectContext, type ProjectContext } from "../context/prompt-builder";
import { contextWindow, estimateTokens, resolveContextWindow } from "../inference/context-window";
import { modelFor } from "../inference/adapter";
import { retrieveMemoryContext } from "../context/retrivers/engine";
import { buildFileContents } from "../input/build-file-contents";
import { extractFileMentions } from "../input/file-mentions";
import { configuredIntegrations, loadIntegration } from "../mcp";
import { activity } from "../tui/activity";
import { listenForInterrupt } from "../tui/interrupt";
import { MarkdownStream } from "../tui/stream-markdown";
import { renderTerminalMarkdown } from "../tui/terminal-md";
import { stripControl } from "../tui/text";
import { createExploreTool } from "./agent/explore";
import { withPostHooks, withPreHooks } from "./agent/hooks";
import { createReadTools, createWriteTools, type ToolSet } from "./agent/agent-tools";
import { guardTools, PermissionGate, setKeyboardOwner, type ToolPolicy } from "./agent/permissions";
import { ToolExecutor } from "./agent/tool-executor";
import { createWebTools } from "./agent/web-tools";
import { compact } from "./compact";
import { SessionStore, type SessionInfo } from "./session-store";
import { describeError, messageText, runTurn, type TurnResult } from "./run-turn";

export type SessionMode = "agent" | "ask";

const MAX_STEPS = 50;
/** Compact before a message once this much of the context window is in use. */
const COMPACT_AT = 0.75;

/** `read_file src/a.ts`: the tool and the one argument that identifies the call. */
export function describeCall(toolName: string, input: any): string {
    const value = ["path", "command", "pattern", "query", "url", "notePath", "name", "task"]
        .map((key) => input?.[key])
        .find((v) => typeof v === "string");
    const line = value ? stripControl(value).replace(/\s+/g, " ") : "";
    return line ? `${toolName} ${line.length > 100 ? `${line.slice(0, 99)}…` : line}` : toolName;
}

/** One line on what a call returned. */
function describeOutput(toolName: string, output: unknown): string {
    const text = stripControl(typeof output === "string" ? output : (JSON.stringify(output) ?? ""));
    const lines = text.trimEnd().split("\n");
    if (toolName === "execute_shell") {
        const last = lines.slice(1).slice(-3).map((l) => l.slice(0, 160)).join("\n    ");
        return `${lines[0]}${last ? `\n    ${last}` : ""}`;
    }
    return lines.length > 1 ? `${lines.length} lines` : lines[0]!.slice(0, 160);
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("still connecting")), ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function fixedTokens(system: string, tools: Record<string, any>, names: string[]): Promise<number> {
    const schemas = await Promise.all(names.map((name) => asSchema(tools[name].inputSchema).jsonSchema));
    return estimateTokens(system) + estimateTokens(names.map((name, i) => [name, tools[name].description, schemas[i]]));
}

/** One conversation with the model, shared by every mode of the REPL. */
export class Session {
    mode: SessionMode = "agent";
    private messages: any[] = [];
    private id: string;
    /** Tokens of the prompt and tools in the last request, which every request repeats. */
    private fixedTokens = 0;
    private readonly store: SessionStore;
    private project: Promise<ProjectContext>;
    private readonly executor: ToolExecutor;
    private readonly gate = new PermissionGate(undefined, settings().allow);
    private readonly activeIntegrations = new Set<string>();
    private readonly knownMemories = new Set<string>();

    constructor(private readonly root: string = process.cwd(), store?: SessionStore) {
        this.executor = new ToolExecutor(root);
        this.store = store ?? new SessionStore(root);
        this.id = this.store.newId();
        this.project = loadProjectContext(root);
    }

    get isEmpty() {
        return this.messages.length === 0;
    }

    /** Forget the conversation and the permissions given in it. */
    reset() {
        this.messages = [];
        this.id = this.store.newId();
        this.gate.reset();
        this.activeIntegrations.clear();
        this.knownMemories.clear();
        this.project = loadProjectContext(this.root);
    }

    savedSessions(): SessionInfo[] {
        return this.store.list();
    }

    /** Carry on a saved conversation of this project. */
    resume(id: string) {
        const messages = this.store.load(id);
        this.reset();
        this.id = id;
        this.messages = messages;
    }

    /** The last few exchanges, to show where a resumed conversation stopped. */
    recap(count = 4): { role: string; text: string }[] {
        return this.messages
            .map((m) => ({ role: m.role, text: messageText(m) }))
            .filter((m) => m.role !== "tool" && m.text)
            .slice(-count);
    }

    /** Estimated context use. The prompt and tools are counted from the first message on. */
    contextUse() {
        const conversation = estimateTokens(this.messages);
        return { fixed: this.fixedTokens, conversation, window: contextWindow() };
    }

    /** Summarise the conversation to free context. Returns the tokens before and after. */
    async compact(focus?: string, signal?: AbortSignal): Promise<{ before: number; after: number }> {
        const before = estimateTokens(this.messages);
        const model = modelFor("compact");
        const window = await resolveContextWindow({ provider: aiSession.get().provider, model });
        const messages = await compact(this.messages, { window, focus, signal });
        const after = estimateTokens(messages);
        if (after >= before) throw new Error("the conversation is already short");
        this.messages = messages;
        this.store.replace(this.id, messages);
        this.knownMemories.clear(); // the summary may have dropped them
        return { before, after };
    }

    private async compactIfNeeded(signal: AbortSignal) {
        const { fixed, conversation, window } = this.contextUse();
        if (this.messages.length < 4 || fixed + conversation < window * COMPACT_AT) return;
        activity.update("Summarising the conversation to free context");
        try {
            const { before, after } = await this.compact(undefined, signal);
            activity.print(chalk.dim(`  Summarised the conversation: ${before} → ${after} tokens`));
        } catch (error) {
            // Old tool results are still shortened to fit, so carry on without a summary
            if (!signal.aborted) activity.print(chalk.yellow(`  Could not summarise the conversation: ${stripControl(describeError(error))}`));
        }
        activity.update("Thinking");
    }

    private saveNew(from: number) {
        try {
            this.store.append(this.id, this.messages.slice(from));
        } catch (error) {
            activity.print(chalk.yellow(`  This conversation is not being saved: ${stripControl(describeError(error))}`));
        }
    }

    undo() {
        return this.executor.undo();
    }

    toMarkdown(): string {
        return this.messages
            .filter((m) => m.role === "user" || m.role === "assistant")
            .map((m) => ({ role: m.role === "user" ? "You" : "AdiClaw", text: messageText(m) }))
            .filter((m) => m.text)
            .map((m) => `## ${m.role}\n\n${m.text}\n`)
            .join("\n");
    }

    /**
     * Load the model and let it read the system prompt and tools before the
     * first message. Local models only: a cloud call would cost money.
     */
    async prewarm(): Promise<boolean> {
        if (aiSession.get().provider !== "ollama") return false;
        let ok = true;
        const { system, tools, activeTools } = await this.setup(this.mode);
        const result = streamText({
            model: getAgentModel(this.mode),
            system,
            tools,
            activeTools: activeTools(),
            prompt: "hi",
            maxOutputTokens: 1,
            maxRetries: 0,
            onError: () => { ok = false; }, // the first real message will report it
        });
        await result.consumeStream();
        return ok;
    }

    async send(input: string, mode: SessionMode = this.mode): Promise<TurnResult> {
        const controller = new AbortController();
        const keyboard = listenForInterrupt(() => {
            controller.abort();
            activity.update("Stopping");
        });
        setKeyboardOwner(() => keyboard.pause());
        activity.start("Thinking");
        sessionTracker.startTurn();
        this.executor.beginTurn();

        const markdown = new MarkdownStream((block) => activity.print(`\n${renderTerminalMarkdown(block).trimEnd()}`));
        try {
            const prepared = await this.prepareInput(input);
            const { system, tools, activeTools } = await this.setup(mode, input);
            await this.compactIfNeeded(controller.signal);
            const saved = this.messages.length;
            const agent = new ToolLoopAgent({
                model: getAgentModel(mode),
                stopWhen: stepCountIs(MAX_STEPS),
                instructions: system,
                tools,
                prepareStep: () => ({ activeTools: activeTools() }),
            });

            const turn = await runTurn({
                agent,
                history: this.messages,
                input: prepared,
                signal: controller.signal,
                onPart: (part) => this.render(part, markdown),
            });
            this.messages = turn.messages;
            this.saveNew(saved);
            markdown.flush();

            if (turn.interrupted) activity.print(chalk.yellow("\n■ Interrupted. Tell me what to do differently."));
            else if (turn.error) activity.print(chalk.red(`\n✖ ${stripControl(describeError(turn.error))}`));
            else if (turn.steps >= MAX_STEPS) activity.print(chalk.yellow(`\n■ Stopped after ${MAX_STEPS} steps. Say "continue" to go on.`));
            return turn;
        } finally {
            keyboard.stop();
            setKeyboardOwner(undefined);
            activity.stop();
            sessionTracker.endTurn();
            if (!activity.silent) process.stdout.write("\n");
        }
    }

    /** Show a stream part as it arrives. */
    private render(part: any, markdown: MarkdownStream) {
        switch (part.type) {
            case "start-step":
                activity.update("Thinking");
                break;
            case "reasoning-delta":
                activity.appendTail(part.text);
                break;
            case "text-delta":
                markdown.push(part.text);
                activity.setTail(markdown.pending);
                break;
            case "tool-input-start":
                activity.update(`Preparing ${part.toolName}`);
                break;
            case "tool-call":
                markdown.flush();
                activity.update(describeCall(part.toolName, part.input));
                break;
            case "tool-result":
            case "tool-error": {
                if (part.toolName === "manage_tasks") break; // prints its own list
                const failed = part.type === "tool-error";
                const outcome = failed ? describeError(part.error) : describeOutput(part.toolName, part.output);
                sessionTracker.incrementToolCalls();
                sessionTracker.recordToolExecution(part.toolName, 0, !failed);
                activity.print(
                    `${failed ? chalk.red("●") : chalk.green("●")} ${describeCall(part.toolName, part.input)}\n` +
                    (failed ? chalk.red : chalk.dim)(`  ⎿ ${stripControl(outcome)}`),
                );
                break;
            }
            case "finish-step":
                sessionTracker.addTokens(part.usage?.inputTokens ?? 0, part.usage?.outputTokens ?? 0);
                break;
        }
    }

    /** Add mentioned files and newly relevant memories to a message. */
    private async prepareInput(input: string): Promise<string> {
        const parts = [input];
        const files = await buildFileContents(extractFileMentions(input), this.root);
        if (files) parts.push(files.trim());

        const memories = (retrieveMemoryContext(input)?.content ?? []).filter((m) => !this.knownMemories.has(m));
        if (memories.length > 0) {
            for (const memory of memories) this.knownMemories.add(memory);
            parts.push(`<user_memory>\n${memories.map((m) => `- ${m}`).join("\n")}\n</user_memory>`);
        }
        return parts.join("\n\n");
    }

    /** Prompt and tools for a mode. Integrations stay out of the request until they are needed. */
    private async setup(mode: SessionMode, input = "") {
        const readOnly = mode === "ask";
        const sets: ToolSet[] = [createReadTools(this.executor)];
        if (!readOnly) sets.push(createWriteTools(this.executor));
        const policies = Object.assign({}, ...sets.map((s) => s.policies));
        const own: Record<string, any> = Object.assign({}, ...sets.map((s) => s.tools));

        if (settings().keys.firecrawl) {
            for (const [name, webTool] of Object.entries(createWebTools())) {
                own[name] = webTool;
                policies[name] = "auto";
            }
        }
        // Everything so far that needs no approval can only read, so a subagent may have it
        const researchTools = Object.fromEntries(
            Object.entries(own).filter(([name]) => policies[name] === "auto" && name !== "save_memory"),
        );
        own.explore = createExploreTool(this.root, this.guard(researchTools, policies), describeCall);
        policies.explore = "auto";
        if (!readOnly) {
            own.manage_tasks = this.tasksTool();
            policies.manage_tasks = "auto";
        }

        const integrations = configuredIntegrations();
        const loaded = new Map<string, string[]>();
        const tools: Record<string, any> = {};
        const load = async (name: string) => {
            const added = await loadIntegration(name, { readOnly });
            const names = Object.keys(added).filter((n) => !Object.hasOwn(own, n));
            const reading = await loadIntegration(name, { readOnly: true });
            const auto = Object.fromEntries(Object.keys(reading).map((n) => [n, "auto" as const]));
            Object.assign(tools, this.guard(Object.fromEntries(names.map((n) => [n, added[n]])), auto));
            loaded.set(name, names);
            this.activeIntegrations.add(name);
            return names;
        };

        if (integrations.length > 0) {
            own.use_integration = tool({
                description: "Load the tools of an integration so you can call them in the next step.",
                inputSchema: z.object({ name: z.string().describe(integrations.join(" or ")) }),
                execute: async ({ name }) => `Loaded: ${(await load(name)).join(", ")}`,
            });
            policies.use_integration = "auto";
        }
        Object.assign(tools, this.guard(own, policies));

        // Skip the extra step when the message already names an integration
        for (const name of integrations) {
            if (this.activeIntegrations.has(name) || new RegExp(`\\b${name}\\b`, "i").test(input)) {
                await withTimeout(load(name), 10_000).catch((error) =>
                    activity.print(chalk.yellow(`${name} is unavailable: ${stripControl(describeError(error))}`)),
                );
            }
        }

        const system = buildSystemPrompt(await this.project, { readOnly, integrations });
        const activeTools = () => [...Object.keys(own), ...[...loaded.values()].flat()];
        await resolveContextWindow(); // before the model is created: Ollama reloads if the size changes
        this.fixedTokens = await fixedTokens(system, tools, activeTools());
        return { system, tools, activeTools };
    }

    /** Hooks and permissions around a set of tools. Hooks after a call run before the next change. */
    private guard(tools: Record<string, any>, policies: Record<string, ToolPolicy>) {
        const { preToolUse, postToolUse } = settings().hooks;
        const hooked = withPostHooks(tools, postToolUse, this.root, async (name, input) => {
            if (name === "edit_file" || name === "write_file") await this.executor.acceptCurrent(input.path);
        });
        return withPreHooks(guardTools(hooked, policies, this.gate), preToolUse, this.root);
    }

    private tasksTool() {
        const icons = { pending: chalk.dim("☐"), running: chalk.yellow("▶"), completed: chalk.green("☑"), failed: chalk.red("☒") };
        return tool({
            description: "Show the user your task list. Send the whole list each time.",
            inputSchema: z.object({
                tasks: z.array(z.object({
                    title: z.string(),
                    status: z.enum(["pending", "running", "completed", "failed"]),
                })),
            }),
            execute: async ({ tasks }) => {
                activity.print(tasks.map((t) => `  ${icons[t.status]} ${stripControl(t.title)}`).join("\n"));
                return "Shown.";
            },
        });
    }
}

let current: Session | undefined;

/** The REPL's session, created on first use so that it starts in the right folder. */
export function getSession(): Session {
    return (current ??= new Session());
}
