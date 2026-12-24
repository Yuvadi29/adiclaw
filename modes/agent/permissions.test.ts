import { afterAll, describe, expect, test } from "bun:test";
import { getAITools, mcpRegistry, youtubeMCPProvider } from "../../mcp";
import { githubProviderConfig } from "../../mcp/providers/github";
import type { MCPProvider } from "../../mcp/types";
import { formatArgs, guardTools, needsPermission, PermissionGate, type PermissionAnswer } from "./permissions";

const github: MCPProvider = {
    name: "github",
    getTools: () =>
        ["get_issue", "merge_pull_request", "push_files", "brand-new-tool"].map((name) => ({
            name,
            description: name,
            schema: {},
            readOnly: githubProviderConfig.readOnlyTools!.includes(name),
            execute: async () => "ran",
        })),
};
mcpRegistry.register(github);
mcpRegistry.register(youtubeMCPProvider);
afterAll(() => mcpRegistry.register({ name: "github", getTools: () => [] }));

function gateAnswering(...answers: PermissionAnswer[]) {
    const asked: string[] = [];
    const gate = new PermissionGate(async (name) => {
        asked.push(name);
        return answers.shift() ?? "deny";
    });
    return { gate, asked };
}

describe("tool permissions", () => {
    test("Ask mode is not given tools that can change something", () => {
        const names = Object.keys(getAITools({ readOnly: true }));
        expect(names).toContain("get_issue");
        expect(names).toContain("youtube_channel");
        expect(names).not.toContain("merge_pull_request");
        expect(names).not.toContain("push_files");
        expect(names).not.toContain("brand_new_tool");
    });

    test("anything not known to be safe asks", () => {
        for (const name of ["merge_pull_request", "brand_new_tool", "run_tests", "unheard_of"]) {
            expect(needsPermission(name)).toBe(true);
        }
        for (const name of ["read_file", "modify_file", "get_issue"]) {
            expect(needsPermission(name)).toBe(false);
        }
    });

    test("a denied tool does not run", async () => {
        const { gate } = gateAnswering("deny", "once");
        let runs = 0;
        const tools = guardTools({ push_files: { execute: async () => `ran ${++runs}` } as any }, gate);
        expect(await tools.push_files.execute({}, {})).toContain("Permission denied");
        expect(runs).toBe(0);
        expect(await tools.push_files.execute({}, {})).toBe("ran 1");
    });

    test("'always' covers that tool only", async () => {
        const { gate, asked } = gateAnswering("always", "deny");
        expect(await gate.check("push_files", {})).toBe(true);
        expect(await gate.check("push_files", {})).toBe(true);
        expect(await gate.check("merge_pull_request", {})).toBe(false);
        expect(asked).toEqual(["push_files", "merge_pull_request"]);
    });

    test("parallel calls are asked about one at a time", async () => {
        let open = 0;
        let most = 0;
        const gate = new PermissionGate(async () => {
            most = Math.max(most, ++open);
            await Bun.sleep(5);
            open--;
            return "once";
        });
        await Promise.all(["a", "b", "c"].map((name) => gate.check(name, {})));
        expect(most).toBe(1);
    });

    test("arguments cannot send control codes to the terminal", () => {
        expect(formatArgs({ x: "\u001b[2Jhi\u009b2J" })).not.toMatch(/[\u001b\u009b]/);
    });
});
