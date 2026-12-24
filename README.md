# 🐾 AdiClaw

> **A terminal coding agent for local and cloud models, built with Bun, TypeScript and the Vercel AI SDK.**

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
| `/undo` | Restore the files from the agent's last edits |
| `/save [name.md]` | Save the conversation as Markdown |
| `/think [on\|off]` | Reasoning for local thinking models. Off is faster |
| `/model [name]` | Switch model |
| `/inference` | Timing and cache figures; `/inference warmup` loads the model |
| `/youtube` | Coding Adda YouTube dashboard |
| `/status` | Session statistics |
| `/help` | Display command reference and keybindings |
| `/clear` | Start a new conversation |
| `/exit` | Gracefully shut down AdiClaw |

While it works, press **Esc** to interrupt. At the prompt, **Ctrl+C** clears the line, or quits if it is empty.

---

## ⚡ Speed

- The prompt appears at once. MCP servers connect and the model loads in the background.
- Local models read the system prompt and tools before your first message.
- Thinking is off by default for local models, because it means a long wait before the answer. Set `ADICLAW_THINK=1` or use `/think on` for hard tasks.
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

3. **Configure Environment Variables:**
   Create a `.env` file in the root directory:
   ```env
   # Local Model Configuration (Ollama)
   ADICLAW_PROVIDER=ollama
   ADICLAW_MODEL=gemma4:latest

   # Cloud Model Configuration (OpenRouter)
   OPENROUTER_API_KEY=your_openrouter_api_key
   OPENROUTER_DEFAULT_MODEL="openrouter/free"

   # Optional Integrations
   FIRECRAWL_API_KEY=your_firecrawl_api_key
   GITHUB_PERSONAL_ACCESS_TOKEN=your_github_token
   ```

---

## 💻 Usage

Start it in the project you want to work on:

```bash
bun run index.ts
```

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
├── commands/           # Slash commands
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
