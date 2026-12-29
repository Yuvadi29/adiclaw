import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import { loadSettings, setSettings } from "../config/settings";
import { configuredIntegrations, initMCP, integrationStatus, loadIntegration } from "./index";
import { handleHttp } from "./test-server";

const http = Bun.serve({ port: 0, fetch: handleHttp });
const call = (tools: any, name: string, text: string) => tools[name].execute({ text }, {});

beforeAll(async () => {
    setSettings({
        ...loadSettings({ dir: "/nonexistent", cwd: "/nonexistent", env: {} }),
        mcpServers: {
            local: { command: process.execPath, args: [path.join(import.meta.dir, "test-server.ts")], env: { TEST_VALUE: "from env" }, readOnlyTools: ["echo"] },
            remote: { url: `http://127.0.0.1:${http.port}/mcp`, headers: { "x-key": "secret" } },
            broken: { command: "/no/such/program" },
        },
    });
    await initMCP();
});
afterAll(() => {
    http.stop(true);
    setSettings();
});

test("a server that fails does not affect the others", () => {
    expect(configuredIntegrations()).toEqual(["local", "remote", "broken"]);
    expect(integrationStatus().map((s) => s.state)).toEqual(["connected", "connected", "failed"]);
});

test("local server: names are prefixed and only listed tools are read-only", async () => {
    const tools = await loadIntegration("local");
    expect(Object.keys(tools)).toEqual(["local_echo", "local_write_it", "local_fail"]);
    expect(Object.keys(await loadIntegration("local", { readOnly: true }))).toEqual(["local_echo"]);
    expect(await call(tools, "local_echo", "hi")).toBe("echo: hi from env");
    await expect(call(tools, "local_fail", "x")).rejects.toThrow("fail: x");
});

test("remote server over HTTP, with headers", async () => {
    expect(await call(await loadIntegration("remote"), "remote_write_it", "hi")).toBe("write-it: hi");
});

test("an unknown name says what there is", async () => {
    await expect(loadIntegration("nope")).rejects.toThrow("Available: local, remote, broken");
});
