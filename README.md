<p align="center">
  <img src="docs/images/logo.png" width="96" alt="LocalCode logo">
</p>

<h1 align="center">LocalCode</h1>

<p align="center"><b>The AI code editor for free and local models. No subscription.</b></p>

<p align="center">
  A free, open-source alternative to Cursor and GitHub Copilot.<br>
  AI chat, an autonomous coding agent and Tab autocomplete, running on free models on your own computer or on free online models.<br>
  No account. Made for students and everyone who can't pay for AI coding tools.
</p>

> **v0.5.0 was briefly called Kernivro; from v0.5.1 it is LocalCode again.** Updating keeps your settings, API keys, models and chat history. On a Mac, the update installs as **LocalCode.app**; you can delete **Kernivro.app** afterwards.

<p align="center">
  <a href="LICENSE.txt"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-6f7bf7"></a>
  <img alt="Price: free" src="https://img.shields.io/badge/price-%240%20forever-67c3dd">
  <img alt="Runs offline" src="https://img.shields.io/badge/works-offline-6f7bf7">
  <img alt="Models: Ollama, LM Studio" src="https://img.shields.io/badge/models-Ollama%20%7C%20LM%20Studio%20%7C%20free%20online-67c3dd">
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-6f7bf7">
</p>

<p align="center">
  <img src="docs/images/agent.jpg" alt="LocalCode agent implementing a function, exporting it and generating an app icon in one request" width="900">
</p>

---

## Why LocalCode?

AI code editors like Cursor and GitHub Copilot cost $10–$40 a month. That is out of reach for many students and developers. LocalCode gives you the same way of working for **$0**:

- **Free forever.** Built on free, open models. There is no paid plan and nothing to upgrade to.
- **Runs on your computer.** Use local models through [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai). Your code stays on your machine and works without internet.
- **Or use free online models.** When you are online, LocalCode can use free cloud models (no account needed for some), and switches back to local models automatically when you go offline.
- **Picks the best model for you.** "Auto" chooses the best available model for each request and falls back when a free service is busy.
- **Recommends models for your hardware.** LocalCode checks your memory and disk and suggests models that run well on *your* laptop, then installs them in one click.
- **Familiar.** Built on VS Code (open-source "Code - OSS"), so your shortcuts, themes and extensions work. Extensions come from [Open VSX](https://open-vsx.org).

## Features

| Feature | How | What it does |
|---|---|---|
| **AI Chat** | `Cmd/Ctrl+L` | Ask about your code. The file you have open is included automatically; attach more with `#`. |
| **Coding Agent** | Agent mode in chat, or `Cmd/Ctrl+I` | Reads, searches and edits files and runs terminal commands (you approve each command). Every edit is shown as a diff you can **Keep** or **Undo**. Finishes multi-part tasks and checks its own work. Starts with a project map and the related files, reads several files at once, and sends search jobs to helper agents that run at the same time. |
| **Inline Edit** | `Cmd/Ctrl+K` in the editor | Select code, describe the change, review the diff. |
| **Tab Autocomplete** | type, then `Tab` | Multi-line ghost-text suggestions from a small, fast local model. |
| **Auto models** | "Auto" in the model picker | Three modes: **Auto** (local first, then free online, then paid keys after asking), **Auto (Local)** and **Auto (Online)**. Pick which models each may use. |
| **Chat quick actions** | `/` in chat, buttons under answers | `/explain`, `/fix`, `/tests`, `/doc`, `/review`, `/commit`; follow-up buttons; which model answered, time and tokens; retry with another model. |
| **Prompt refinement** | automatic | A local model rewrites your request into a clearer prompt before it is answered (same intent, nothing added). |
| **Image generation** | ask the agent | "Generate an app icon and save it as assets/icon.png" — uses a free image model. |
| **Model installer** | `LocalCode: Install Local Model` | Recommends free models for your computer and downloads them with a minimal progress indicator you can cancel. **LocalCode: Delete Local Model** (or Delete in LocalCode Settings → Models) frees the disk space again. |
| **Automatic updates** | LocalCode Settings → General → Updates | New versions download and install on restart on Windows; on macOS LocalCode tells you and opens the download. |
| **Hugging Face models** | `LocalCode: Install Model from Hugging Face` | Search any GGUF model on Hugging Face (fine-tunes, uncensored/abliterated models) or paste a link, pick a size that fits your computer, and install it through Ollama. |
| **Free provider manager** | `LocalCode: Manage Free AI Providers` | Shows every free online provider, opens the page to create a free key, and stores keys securely. |
| **Learn mode** | `LocalCode: Toggle Learn Mode` or `/learn` | An AI tutor for students: hints, guiding questions and step-by-step error explanations instead of finished code, plus a list of concepts practiced. |
| **Your language** | `localcode.explanationLanguage` | Explanations in Urdu, Hindi, Bengali, Arabic, Spanish and more, with code kept in English. |
| **Classroom sharing** | `LocalCode: Share This Computer's Models` | One stronger computer shares its models with every laptop on the same Wi-Fi, protected by a join code. No internet needed. |
| **Battery and heat mode** | automatic | On battery, low memory or heat, uses smaller models, a shorter context and lighter Tab, then switches back. |
| **Secret guard** | automatic | Removes API keys, passwords and `.env` values before anything is sent to an online model or shared computer. |
| **Low-bandwidth mode** | `localcode.lowBandwidth.enabled` | Sends less data to online models and enforces an optional daily data limit. |
| **Savings meter** | `LocalCode: Show Savings` | Shows how much LocalCode saved you compared with paid AI tools. |
| **LocalCode Settings** | gear at the top right → **LocalCode Settings**, or `Cmd/Ctrl+Shift+J` | Every LocalCode option on one page with a sidebar, like Cursor's settings: models, Auto, online providers and keys, agents, tools and MCP, reverse engineering, codebase search, Tab, Learn mode, privacy, power, classroom sharing and usage. Also imports settings, keyboard shortcuts and extensions from VS Code, shows hidden "Don't ask again" warnings again, and switches between the Agent and Editor window layouts. |
| **Project Check** | automatic for new projects, or `LocalCode: Check This Project` | Before you trust a new folder, checks it for code that runs without asking, harmful code (stealing keys or passwords, downloading and running programs, miners), risky dependencies, bundled programs and bugs, and shows the exact code and how it could harm you. Then suggests tasks for the project type. |
| **AI project tour** | `/tour` in chat | Explains how the open project is organized, its entry points and where to start. |
| **Codebase search** | `#codebase` or `@codebase` in chat | Finds the code that answers a question across the whole project, with a small local embedding model. Nothing leaves your computer. |
| **Images in chat** | paste or drag into chat | Ask about screenshots, errors and designs with local vision models or online models that see images. |
| **Reverse engineering** | right-click a binary → **Inspect Binary**, `/re` | Inspect executables, libraries, apps and wasm files; the AI disassembles, decompiles and checks them with rizin, jadx, ILSpy, WABT, capa, FLOSS, YARA-X and Detect It Easy (one-click downloads), or Ghidra, radare2 and IDA Pro through MCP. |
| **MCP tools** | tool picker in chat | Tools from MCP servers and extensions in agent mode, sized to the model so small models stay accurate. |
| **Web search** | LocalCode Settings → Tools & MCP | Off by default. The agent looks up docs and errors; only search words leave your computer, never your code. |
| **Security scan** | `/scan` or `LocalCode: Scan for Security Problems` | Finds security bugs (OpenGrep) and secrets written in code; **Fix with LocalCode** from the Problems panel. |
| **Calm design** | LocalCode Settings → Appearance | LocalCode Dark and LocalCode Light themes (or follow your computer's dark/light mode), floating panels, comfortable or compact spacing, and a window that makes room for the editor when it gets small. Short animations that turn down by themselves in battery mode; no blur by default, so it stays fast on older computers. |
| **AI accounts** | `LocalCode: AI Accounts` | One click to Anthropic's official Claude Code and OpenAI's official Codex extensions (sign in with your own account), or add your own Anthropic and OpenAI API keys to use Claude and GPT in LocalCode's chat. |

<p align="center">
  <img src="docs/images/chat.jpg" alt="LocalCode chat explaining the open file with a local model" width="49%">
  <img src="docs/images/tab-autocomplete.jpg" alt="Multi-line Tab autocomplete in LocalCode" width="49%">
</p>

## Quick start

1. **Download LocalCode** from the **[latest release](https://github.com/ShujaGraphy7/localcode/releases/latest)**: the `.dmg` for Mac (`arm64` for Apple silicon, `x64` for Intel) or the `-setup.exe` for Windows. No build or clone needed. LocalCode isn't signed with a paid certificate yet, so the first start shows a warning; the release page explains how to open it.
2. **Install Ollama** (free) from [ollama.com/download](https://ollama.com/download) and start it.
   Developers can also [build from source](docs/building.md); Linux users build from source for now.
3. **Install a model from inside LocalCode:** open the Command Palette (`Cmd/Ctrl+Shift+P`) and run **LocalCode: Install Local Model**. Pick the ★ recommended chat model and Tab model for your computer.
4. **Set up in one minute:** on first start choose **Set Up** to pick your explanation language, free online models, battery mode and Learn mode.
5. **Press `Cmd/Ctrl+L`** and start coding with AI.

Full walkthrough: **[Getting started](docs/getting-started.md)**.

## Free models

**Local (private, offline).** LocalCode recommends models based on your memory. Typical picks:

| Your computer | Chat & Agent | Tab autocomplete |
|---|---|---|
| 8 GB memory | `qwen3:4b` or `qwen2.5-coder:3b` | `qwen2.5-coder:1.5b` |
| 16–18 GB | `qwen3:14b` or `qwen2.5-coder:14b` | `qwen2.5-coder:1.5b` |
| 32 GB+ | `qwen3-coder:30b`, `devstral:24b` | `qwen2.5-coder:3b` |

**Online (free, opt-in).** Pollinations works without an account. Add a free key for more models from Pollinations, OpenRouter, Groq and Google Gemini. Details and limits: **[Models](docs/models.md)**.

<p align="center">
  <img src="docs/images/install-models.jpg" alt="LocalCode recommending free local models for an 18 GB Mac" width="49%">
  <img src="docs/images/providers.jpg" alt="LocalCode free AI provider manager" width="49%">
</p>

## Documentation

- [Getting started](docs/getting-started.md) — install, first run, first chat
- [Features](docs/features.md) — chat, agent, inline edit, Tab, Auto, prompt refinement, Project Check, `/tour`, codebase search, images in chat, MCP tools, web search, security scan, image generation, Learn mode, battery mode, Secret guard, low bandwidth, savings
- [Models](docs/models.md) — local models, free online providers, keys, Auto and offline switching
- [Settings](docs/settings.md) — every LocalCode setting and command
- [Appearance](docs/appearance.md) — themes, floating panels, spacing, small windows, animations
- [Reverse engineering](docs/reverse-engineering.md) — inspect and decompile binaries, `/re`, engines, Ghidra/radare2/IDA through MCP
- [Learn mode](docs/learn-mode.md) — the AI tutor for students and teachers
- [Classroom sharing](docs/classroom.md) — share one strong computer's models over your network
- [AI accounts](docs/ai-accounts.md) — Claude Code, Codex, and your own Anthropic and OpenAI API keys
- [Privacy](docs/privacy.md) — what stays on your computer and what does not
- [Code signing policy](docs/code-signing.md) — how Windows downloads are signed
- [Building from source](docs/building.md) — macOS, Windows, Linux; project layout
- [Troubleshooting & FAQ](docs/troubleshooting.md)

## Status

LocalCode is an early preview built and tested on macOS (Apple silicon). Windows and Linux support is built in but not yet tested on real machines. Planned next: installers for every platform, more tests on Windows and Linux, and support for more local runtimes in the installer.

## Contributing

Issues and pull requests are welcome. LocalCode's own code lives in [`extensions/localcode-ai`](extensions/localcode-ai) (AI features), [`extensions/theme-localcode`](extensions/theme-localcode) (theme) and [`scripts/localcode`](scripts/localcode) (changes applied to the VS Code source). See [Building from source](docs/building.md).

## License and credits

LocalCode is released under the [MIT license](LICENSE.txt). It is built on [Code - OSS](https://github.com/microsoft/vscode) by Microsoft (MIT).

LocalCode is an independent project. It is not affiliated with, endorsed by or sponsored by Anysphere (Cursor), GitHub, Microsoft, Ollama or any model provider. Product names are trademarks of their respective owners and are used only to describe compatibility and alternatives.
