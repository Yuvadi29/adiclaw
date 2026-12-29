# 🐾 AdiClaw

> **An autonomous, sandboxed AI Powered local CLI coding assistant & high-performance inference engine built with Bun, TypeScript, Vercel AI SDK, Ollama, OpenRouter, and Firecrawl.**

## 🎥 Demo

[**Watch the Demo Video**](https://drive.google.com/file/d/1P1w1UCxnW7Mps57vz0ouIwCYRRKfoUTt/view?usp=sharing)

---

## 🌟 Overview

**AdiClaw** is a terminal coding agent. You describe a task, and it reads the code, edits files, runs commands, checks the result and carries on until the work is done:

1. **You approve changes as they happen.** Each edit is shown as a diff and each command in full before anything is written or run. Allow it once, for the session, or refuse it.
2. **It sees real results.** Commands run immediately and their output goes back to the model, so it can fix what failed.
3. **You can stop or go back.** Esc interrupts, and `/undo` restores the files from the last turn that changed any.
4. **One conversation.** Agent, Ask and Plan share the same history.

---

## ✨ Key Features

- **Agent mode:** reads, searches, edits and runs commands, with your approval.
- **Ask mode:** the same agent with every tool that can change something removed.
- **Plan mode:** researches first, then lets you pick which steps to run.
- **Streaming:** answers are rendered as they arrive.
- **Project instructions:** `CLAUDE.md` (or `AGENTS.md`) is loaded automatically.
- **Integrations:** GitHub (MCP), YouTube analytics, Obsidian and Firecrawl. GitHub and YouTube tools are sent to the model only when needed, which keeps requests small.
- **Saved conversations:** carry on after closing the terminal, and long ones are summarised automatically when the context fills up.
- **Subagents:** broad research runs in a separate read-only agent, so the main conversation stays small.
- **Your own MCP servers and hooks**, set up in one file.
- **Optional sandbox** for shell commands on macOS and Linux.
- **Local or cloud models:** Ollama or OpenRouter.
- **Protected files:** `.env*`, `client_secret*.json` and git internals are blocked from the file tools. A shell command you approve can still read them.

---

## 🔄 Core Architecture & Workflow

```
your message ─► Session (one shared history)
                  │
                  ▼
              model ◄────────────────────────┐
                  │ streams text and tool calls
                  ▼                          │
        read-only tool ──► runs at once ─────┤
        edit or command ─► you approve ─► runs ─► output
```

The system prompt and tool list stay the same between turns, so the model can reuse the work it did on them. Old tool results are shortened only when the conversation outgrows the context window.

---

## 🛠️ CLI Modes & Commands

### Slash Commands

| Command | Description |
|---|---|
| `/agent [task]` | Do a task, or switch to Agent mode |
| `/ask [question]` | Ask one read-only question, or switch to Ask mode |
| `/plan [goal]` | Draft a plan, pick steps and run them |
| `/resume` | Carry on an earlier conversation in this folder |
| `/compact [focus]` | Summarise the conversation to free context |
| `/context` | Show how much context is in use |
| `/undo` | Restore the files from the agent's last edits |
| `/save [name.md]` | Save the conversation as Markdown |
| `/think [on\|off]` | Reasoning for local thinking models. Off is faster |
| `/model [name]` | Switch model |
| `/inference` | Timing and cache figures; `/inference warmup` loads the model |
| `/youtube` | Your YouTube channel's statistics |
| `/mcp` | State of integrations and MCP servers |
| `/status` | Session statistics |
| `/help` | Display command reference and keybindings |
| `/clear` | Start a new conversation |
| `/exit` | Gracefully shut down AdiClaw |

While it works, press **Esc** to interrupt. At the prompt, **Ctrl+C** clears the line, or quits if it is empty.

---

## ⚡ Speed

- The prompt appears at once. MCP servers connect and the model loads in the background.
- Local models read the system prompt and tools before your first message.
- Thinking is off by default for local models, because it means a long wait before the answer. Set `"think": true` or use `/think on` for hard tasks.
- Install [ripgrep](https://github.com/BurntSushi/ripgrep) for faster search in large projects.

The model sets the ceiling: a small local model answers more slowly, and less well, than a hosted one.

---

## 🚀 Getting Started

### Prerequisites

- [Bun](https://bun.sh) (v1.0.0 or higher)
- [Ollama](https://ollama.com) (Recommended for local inference, e.g. `gemma4:latest`, `qwen2.5-coder`)
- OpenRouter API Key *(Optional, for cloud model inference)*
- Firecrawl API Key *(Optional, for web searching & crawling)*
- GitHub Personal Access Token *(Optional, for GitHub MCP tools)*

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Yuvadi29/adiclaw.git
   cd adiclaw
   ```

2. **Install dependencies:**
   ```bash
   bun install
   ```

3. **Make the `adiclaw` command available:**
   ```bash
   bun link
   ```

4. **Choose a model and save your keys:**
   ```bash
   adiclaw setup
   ```

### Settings

Settings live in `~/.adiclaw/`, so they work in every project. `adiclaw setup` writes both files and only you can read them.

`config.json` (every field is optional):

```json
{
  "provider": "ollama",
  "model": "gemma4:latest",
  "think": false,
  "obsidianVault": "~/Documents/Notes",
  "skillsDirs": ["~/my-skills"],
  "youtube": { "channelId": "UC...", "name": "My Channel" },
  "permissions": { "allow": ["shell:bun test", "shell:git add"] },
  "smallModel": "name-of-a-smaller-model",
  "contextWindow": 32768,
  "sandbox": { "network": true },
  "hooks": {
    "postToolUse": [{ "tool": "edit_file", "command": "bunx tsc --noEmit" }]
  },
  "mcpServers": {
    "files": { "command": "bunx", "args": ["some-mcp-server"], "readOnlyTools": ["search"] },
    "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } }
  }
}
```

| Setting | Meaning |
|---|---|
| `smallModel` | Model for summaries and subagents, from the same provider. With Ollama, a second model needs its own memory. |
| `contextWindow` | Upper limit in tokens. Ollama allocates this much, 16384 by default. More needs more memory. |
| `sandbox` | Commands can write only to the project, temporary folders and package caches, and cannot read folders such as `~/.ssh`. `"network": false` also blocks the network. Git remotes and hooks cannot be changed from inside it. |
| `hooks` | Commands run before (`preToolUse`) or after (`postToolUse`) a tool, with `{ tool, input, output }` as JSON on standard input. `"tool": "*"` matches every tool. Before a tool, exit code 2 blocks it. After one, a failure is shown to the model. |
| `mcpServers` | A local `command` or a remote `url`. Tools not in `readOnlyTools` ask for permission. |

`permissions.allow` lists what never asks: `edit`, `delete`, `tool:<name>`, or `shell:` with a command such as `shell:bun test`. `shell:bun test` also covers `bun test src`, but nothing chained to it.

`.env` holds the keys: `OPENROUTER_API_KEY`, `FIRECRAWL_API_KEY` and `GITHUB_PERSONAL_ACCESS_TOKEN`. Commands the agent runs do not receive keys from this file.

A variable set in your shell (`ADICLAW_PROVIDER`, `ADICLAW_MODEL`, `ADICLAW_THINK` or a key) comes first, then `~/.adiclaw`, then the project's own `.env`.

---

## 💻 Usage

Start it in the project you want to work on:

```bash
cd my-project
adiclaw                 # start
adiclaw --continue      # carry on the last conversation in this folder
adiclaw --resume        # choose an earlier one
adiclaw -p "Explain src/index.ts" --ask                      # one answer, read only
adiclaw -p "Fix the failing test" --allow edit --allow "shell:bun test"
```

Conversations are kept in `~/.adiclaw/sessions/`, readable only by you. They contain your messages, file contents and command output. Delete a file there to remove a conversation.

## 🧪 Development

```bash
bun run check           # type check and tests, as CI does
bun run eval            # 20 small coding tasks with your current model
bun run eval fix-       # only tasks whose name contains "fix-"
```

Run the benchmark before and after changing a prompt, tool or model. It edits files in temporary folders and runs the tests there.

---

## 📂 Project Structure

```
adiclaw/
├── index.ts                     # CLI Entry point (Commander.js)
├── ai/                 # Provider, model and session statistics
├── inference/          # Model adapter, context trimming, timing
├── context/            # System prompt and memory lookup
├── modes/
│   ├── session.ts      # The conversation shared by every mode
│   ├── run-turn.ts     # One model turn: streaming, errors, interruption
│   ├── agent/          # Tools, shell, permissions, diffs
│   └── plan/           # Planner
├── mcp/                # GitHub and YouTube integrations
├── workspace/          # File walking and protected-file policy
├── config/             # Settings and keys
├── commands/           # Slash commands
├── evals/              # Benchmark tasks
└── tui/                # Prompt, status line, Markdown streaming, Esc
```

---

## 🧰 Tech Stack

- **Runtime:** [Bun](https://bun.sh)
- **AI Integration:** [Vercel AI SDK](https://sdk.vercel.ai/docs), [Ollama](https://ollama.ai), [`@openrouter/ai-sdk-provider`](https://www.npmjs.com/package/@openrouter/ai-sdk-provider)
- **Protocol:** [Model Context Protocol (MCP)](https://modelcontextprotocol.io)
- **Web Crawling:** [`@mendable/firecrawl-js`](https://www.npmjs.com/package/@mendable/firecrawl-js)
- **CLI Framework:** [Commander.js](https://github.com/tj/commander.js)
- **Terminal UI & Styling:** [`@clack/prompts`](https://github.com/natemoo-re/clack), [`chalk`](https://github.com/chalk/chalk), [`figlet`](https://github.com/patorjk/figlet.js), [`marked-terminal`](https://github.com/mscdex/marked-terminal)
- **Diff Generation:** [`diff`](https://github.com/kpdecker/jsdiff)
