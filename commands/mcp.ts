import chalk from "chalk";
import type { Command } from "./types";
import { integrationStatus } from "../mcp";
import { stripControl } from "../tui/text";

export const mcpCommand: Command = {
    name: "mcp",
    description: "Show integrations and MCP servers",

    async execute() {
        const all = integrationStatus();
        if (all.length === 0) console.log(chalk.dim('  None. Add servers under "mcpServers" in ~/.adiclaw/config.json.'));
        for (const { name, state, tools, error } of all) {
            const icon = { connected: chalk.green("●"), connecting: chalk.yellow("●"), failed: chalk.red("●"), "not connected": chalk.dim("○") }[state];
            console.log(`  ${icon} ${name.padEnd(16)} ${chalk.dim(state === "connected" ? `${tools} tools` : state)}`);
            if (error) console.log(chalk.red(`      ${stripControl(error).split("\n")[0]!.slice(0, 200)}`));
        }
        console.log();
    }
};
