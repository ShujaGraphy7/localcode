# Features

LocalCode builds on VS Code's chat, editor and terminal, and plugs in free models. All AI features live in the built-in `LocalCode AI` extension.

## Chat — `Cmd/Ctrl+L`

The chat panel on the right answers questions about your code.

- **Current file included.** When you haven't attached a file, the file in the active editor (and your selection) is sent as context, so *"explain this"* means the code on screen.
- **Attach more context** with `#` (files, folders, symbols) or by dragging files into the input.
- **Modes:** *Ask* answers questions (it can read and search files); *Agent* can also edit files and run commands.

## Agent

The agent completes tasks on its own:

- It **reads and searches** files, **edits** them, **creates** new files, and **runs terminal commands**. You approve every command before it runs.
- **Every edit is reviewable:** changes appear as a diff in the editor with **Keep** and **Undo**, per change or for the whole request.
- **It finishes multi-part requests.** After each edit the model sees the updated file; if it stops early it is asked to continue, and after changing files it checks its work against your request and fixes anything missing.
- **It doesn't guess file contents:** an edit to a file it hasn't read is refused once and the real content is returned, so edits match the file.

- **Smart start.** Before the first step, the agent gets a compact map of the project and the files most related to your request (found with codebase search when the index is ready, or by matching words from your request against file names and contents). It can start editing right away instead of browsing folder by folder. Turn it off with **Smart Start** (`localcode.agent.smartStart`).
- **Parallel reads.** When the model asks for several files or searches in one step, they run at the same time. The **Read Files** tool (`#readFiles`) opens several files in one call. Edits and commands still run one after another, in order.
- **Helper agents.** The agent can send search and reading jobs ("find where the login token is checked") to helper agents. One request can start several helpers at the same time, each with a fresh context, and the agent gets back only what they found: files, lines and what should change. This keeps the agent's own context small, which matters on local models. Helpers only read, never edit, and never use paid models. They use Auto: your local and shared models first, and free online models only for extra helpers when online models are on. On a single local Ollama the helpers share the same model, so they mostly take turns; a model shared by another computer, or free online models, let them truly run in parallel. Turn helpers off with **Helper Agents** (`localcode.agent.helpers`) and limit them with **Most Helper Agents at Once** (`localcode.agent.maxHelpers`, default 3).
- **Code in replies becomes edits.** Small models sometimes write a file's code in their reply instead of editing the file. LocalCode turns a code block labeled with a file path into a reviewable change: a new file, or a whole-file change you can **Keep** or **Undo**. Turn it off with **Turn Code in Replies into Edits** (`localcode.agent.applyCodeBlocks`).
- **It tells you when it can't edit.** In an untrusted folder the agent can only read, and LocalCode says so with a **Manage Workspace Trust** button; with no folder open it offers **Open Folder**. In Ask mode, a request to change code gets a hint to switch to Agent mode. In Learn mode the agent gives hints instead of editing, by design.

Settings: `localcode.agent.maxSteps` (default 25 tool calls per request), `localcode.agent.smartStart`, `localcode.agent.helpers`, `localcode.agent.maxHelpers`, `localcode.agent.applyCodeBlocks`.

## Inline edit — `Cmd/Ctrl+K`

Select code in the editor, press `Cmd/Ctrl+K` and describe the change. LocalCode rewrites the selection and shows a diff to accept or reject. With nothing selected, it inserts code at the cursor.

## Tab autocomplete

Ghost-text suggestions as you type; press `Tab` to accept.

- Uses a small, fast **fill-in-the-middle** model (by default the best small code model you have, such as `qwen2.5-coder:1.5b`).
- Tuned for speed: the model is kept loaded, suggestions stream and stop within the editor's time budget, so they appear while you type.
- Change the model from the status bar (`Tab: …`) or with `localcode.autocomplete.model`; turn it off with **LocalCode: Toggle Tab Autocomplete**.

## Auto models

There are three Auto entries at the top of the model picker. Each picks a model for every request:

| Auto mode | Chooses from | Use it when |
|---|---|---|
| **Auto** | your local and shared models first, then free online models, then your paid API keys | you want local models whenever they can do the job, with free online models as a backup |
| **Auto (Local)** | models on this computer and shared computers | your code must stay on your computer or local network, or you're offline |
| **Auto (Online)** | free online models, then your paid API keys | your laptop is slow and you have internet (shown when online models are on) |

**Local first, free next, paid last.** For every task (chat, agent, edits, inline chat, `/review`, `/fix`, `/tests`, commit messages and more), **Auto** tries models in this order:

1. **Local and shared models** (this computer and computers sharing on your network), the best one for the task first.
2. **Free online models**, only when no local model can answer: none is running, they are busy or fail, they can't use the tools an agent or edit request needs, or they are too small.
3. **Paid models on your own API key** (OpenAI, Anthropic), only when no free model can answer, and only after you confirm.

- **Asking before paid use.** Before a chat message would use a paid model, LocalCode asks first. The question names the model and lists free models that can do the same task (with how long until a busy one is free again) and ways to get more free models (install a local model, turn on free online models, add a free key). You can **Use** the free model (the default button), use the paid model for this message, or cancel. An agent run asks once per message, not for every step. It also asks when you pick a paid model yourself in the model picker. Turn the question off with **Ask Before Using Paid Models** in LocalCode Settings → Models (`localcode.paidModels.confirm`); a project's own settings can't turn it off.
- **Offline:** **Auto** uses your local models (the status bar shows `offline`); **Auto (Online)** says it needs the internet instead of switching to local.
- **Busy or rate limited:** the next model in the same group, then the next group.
- The answer details under each answer say where it ran: this computer, a shared computer, a free online provider, or **your API key, paid**.

**Choose which models Auto uses** with **LocalCode: Choose Auto Models** (or the list button at the top of the chat panel): tick the local and online models Auto may pick from. A model shared by another computer is listed separately from the same model on your computer, so choosing your own copy keeps your code on your computer. Until you narrow it down, Auto uses all suitable models, and new models join automatically. Paid models are unticked: with none ticked, Auto may use any of your keys as its last resort; tick some to use only those. For agent and edit requests, models that can't use tools are skipped even if you chose them. Switch between the Auto modes with the sparkle button at the top of the chat panel or **LocalCode: Switch Auto Mode**.

While Auto is working, the progress line shows which model it picked.

## Chat quick actions

- **Slash commands.** Type `/` in chat: `/explain`, `/fix`, `/tests`, `/doc`, `/review`, `/simplify`, `/commit`, `/learn`. They work on your selection or the current file even without more text. `/review` without a selection reviews your uncommitted changes in this folder, and `/commit` writes a commit message for them (in trusted folders only, because a repository can be set up to run programs when git runs). Very large diffs are shortened. In Agent or Edit mode, `/fix`, `/doc`, `/simplify` and `/tests` change your files (with Keep and Undo as usual).
- **Follow-up buttons** under each answer suggest the next step, such as **Write Tests**, **Review the Changes**, **Explain in More Detail** or **Continue**. In Learn mode they offer **Give Me Another Hint** and **Check My Solution**.
- **Answer info.** Under each answer: the model that answered, where it ran (this computer, a shared computer or online), the time taken, tokens and, for online models, the data used. Turn it off with `localcode.chat.answerInfo`.
- **Retry with Another Model.** A button under the answer sends the same request again with a model you pick.
- **Chat toolbar.** Buttons at the top of the chat panel: switch Auto mode, choose Auto models, Learn mode on or off, and savings.

## Prompt refinement

Before a request is answered, a local model of 7B or more rewrites it into a clearer prompt: grammar fixed, the open file named, compound requests split into steps. It never adds requirements, never answers the request, and is skipped when the request is very short or already detailed. If refinement takes longer than 5 seconds, the original request is used.

Settings: `localcode.promptRefinement.enabled`, `.model`, `.timeoutMs`.

## Image generation

With free online models on, ask the agent for images: *"Generate a 512x512 app icon of a blue rocket and save it as assets/icon.jpg."* The image is saved in your project.

- Without a key: Pollinations' keyless image model (one image every 45 seconds, small watermark).
- With a free Pollinations key: FLUX and other image models, no watermark (`localcode.online.imageModel`).

## Model installer and recommendations

**LocalCode: Install Local Model** lists free models that suit your computer, based on memory, free disk and chip, with the best one per role marked ★. Downloads go through Ollama, show in the status bar, and can be cancelled. A cancel is verified: LocalCode confirms the download stopped and the model was not installed. See [Models](models.md).

**LocalCode: Delete Local Model** (also **Delete** next to each model in LocalCode Settings → Models, and in the status bar menu) removes a model installed with Ollama after asking, and says how much disk space it frees. If the model was your Tab autocomplete model or in the list Auto may use, LocalCode updates those settings.

**LocalCode: Install Model from Hugging Face** (also in the installer list and the setup guide) searches Hugging Face for GGUF models, most downloaded first, or looks up a pasted link or `user/repo`. Choose a repo, then a size (quantization): each shows its download size and whether it runs well here, with the best fit marked ★. An **Uncensored / abliterated** shortcut finds models with their refusal training removed. See [Models from Hugging Face](models.md#models-from-hugging-face).

## Free provider manager

**LocalCode: Manage Free AI Providers** turns free online models on or off, shows each provider and its limits, opens the page to create a free key, and stores keys in your system keychain after checking them. See [Models](models.md).

## Learn mode (AI tutor)

For students: hints, guiding questions and step-by-step error explanations instead of finished code. It reads your project but doesn't edit files or run commands, and it keeps a list of the concepts you've practiced (**LocalCode: Show Learning Progress**). Turn it on during setup, with **LocalCode: Toggle Learn Mode**, or type `/learn` before a single question. See [Learn mode](learn-mode.md).

## Explanations in your language

Choose the language for explanations during setup or with `localcode.explanationLanguage`: English, Urdu, Hindi, Bengali, Arabic, Spanish, Portuguese, French, Indonesian, Turkish or Chinese. **Auto** follows the editor's display language. Code, names, commands and error messages stay in English. Larger models write other languages better.

## Classroom sharing

One stronger computer on the same Wi-Fi or network can share its local models with other LocalCode computers, protected by a join code. Shared models appear in the **Shared Computers** tab of the model picker, and Auto spreads requests across sharing computers. No internet needed. See [Classroom sharing](classroom.md).

## Battery and heat mode

When your laptop is on battery, low on memory or hot, LocalCode saves power: Auto and the default model use local models up to 8B, the context is shorter (8K), Tab uses a model up to 1.5B with lighter settings, and models are unloaded from memory sooner. With online or shared models available, Auto prefers them to spare your laptop. When the laptop is very hot, Tab pauses. Everything switches back a minute after conditions return to normal. A model you pick yourself is never changed.

Choose **Auto** (recommended), **Always Save Power** or **Off** during setup or with `localcode.powerSaving`. The status bar shows a lightning icon and the reason while saving power.

## Secret guard

Before your prompt and code are sent to a free online model or a shared computer, LocalCode looks for API keys (AWS, GitHub, OpenAI, Anthropic, Google, Slack, Stripe), private keys, tokens, passwords, credentials in URLs and `.env` values, and replaces them with `[REDACTED …]`. This also covers files the agent reads, such as `.env`. A status bar message says how many secrets were removed. Local models get your code unchanged, because it never leaves your computer.

Set `localcode.secretGuard` to `ask` to decide each time, or `off` to turn it off.

## Low-bandwidth mode

For slow or metered internet (`localcode.lowBandwidth.enabled`, or choose it during setup). Requests to online models carry less: older conversation turns are dropped first, and long files and tool output are shortened to their beginning and end. The status bar tooltip shows the data used today.

Set a daily limit with `localcode.lowBandwidth.dailyLimitMB`. When it's reached, LocalCode uses local and shared models until midnight.

## Savings meter

**LocalCode: Show Savings** shows how many AI requests you've made, how many ran on your own computer, on shared computers or offline, and an estimate of the money saved compared with paid AI tools. There are two comparisons: the same tokens at typical paid API prices ($3 per million input and $15 per million output tokens), and a typical $20 a month AI editor plan; the headline figure is the larger of the two. **Copy to Share** copies a short summary. The numbers are estimates, stay on your computer, and can be turned off with `localcode.savings.enabled`.

## Project Check — scan new projects before you trust them

When you open a folder for the first time and it has 20 or more code files, LocalCode opens it in Restricted Mode (nothing in the project can run: no tasks, debugging, git hooks or workspace settings) and asks **Check This Project?**

- **Scan First** checks the folder on your computer and shows the results live:
  - **Code that runs without asking:** install scripts (npm/yarn/pnpm `postinstall`, Python build hooks), tasks that start when the folder opens, git settings and hooks, dev container commands, build scripts. Each one says when it would run ("when you install dependencies", "when you trust this folder").
  - **Harmful code:** downloading and running programs (`curl … | sh`), hidden or encoded code, reading SSH keys, browser passwords and cookies, crypto wallets or cloud credentials, sending data to webhooks, reverse shells, crypto miners, staying on the computer after restart, turning off security tools, and hidden characters that make code look different from what runs (Trojan Source).
  - **Dependencies:** misspelled look-alikes of popular packages (typosquatting), and, if you allow it, package versions with known vulnerabilities from the OSV database.
  - **Bundled programs:** executables, libraries and packed files inside the repository.
  - **Bugs and vulnerabilities:** OpenGrep rules (when installed) and secrets written in code, plus a local AI model that reviews the riskiest files (marked "AI review, unverified").
- Every finding shows the exact code with its file and line, **what it does** and **how it could harm** your computer or data, with **Show Code**, **Explain** and **Fix with LocalCode**.
- The result is a verdict (**Looks Safe**, **Review** or **Dangerous**) with a score. You decide: **Trust Folder** or **Stay Restricted**. LocalCode never trusts a folder by itself; for a dangerous project it lists everything that would run and asks you to confirm.
- **Next steps** suggest tasks for the detected project type (for example a Next.js app with pnpm, a Django app, a Rust crate): install dependencies (with an **Install Without Scripts** option when install scripts were flagged), run tests, start the dev server, take the AI tour, set up codebase search, write tests, review the code.
- **Project report:** **LocalCode: Show Project Report** opens the full report: everything that runs without asking, all findings with filters and search, dependencies, bundled programs, the project overview and scan details. **Export Markdown** saves it.
- **Re-check on changes:** when install scripts, tasks, git hooks, dev container files, workflows or dependency files change (for example after `git pull`), LocalCode checks them again and warns only about new risky items. It watches the project root and its config folders (`.vscode`, `.git`, `.husky`, `.devcontainer`, `.github/workflows`).
- Run it any time with **LocalCode: Check This Project**. A scan can't prove that code is safe; it shows what to look at.

## AI project tour — `/tour`

Type `/tour` in chat to get a guided explanation of the open project: what it is, how it's organized, the entry points, how data flows, where to start reading and good first tasks. It uses the detected project type, the README, the file tree and key files, and codebase search when it is set up.

## Codebase search — `#codebase`, `@codebase`

Ask about the whole project: *"@codebase where do we check the login token?"*. A small local embedding model indexes the folder on your computer, and LocalCode finds the matching code by meaning and by exact words, then adds it to the question. In Ask mode, questions about "this project" or "our code" get matching code automatically (`localcode.codebase.autoContext`); the agent can also search with `#codebase`.

Set it up once with **LocalCode: Set Up Codebase Search** (or LocalCode Settings → Codebase Search → **Set Up**), which installs an embedding model through Ollama:

| Model | Download | For |
|---|---|---|
| `nomic-embed-text` | 274 MB | Recommended |
| `qwen3-embedding:0.6b` | 640 MB | Best quality, 16 GB or more |
| `embeddinggemma` | 622 MB | Alternative from Google |
| `all-minilm` | 46 MB | Slow connections or 8 GB computers |

The index respects `.gitignore` and `localcode.codebase.exclude`, skips binary, minified, generated, lock and secret files, and updates as you edit (only changed parts are indexed again). It pauses while a chat request runs and in battery and heat mode. The status bar shows its progress; **LocalCode: Codebase Index** pauses, resumes or rebuilds it. The index is stored per folder in LocalCode's workspace storage.

## Images in chat

Paste or drag screenshots and pictures into the chat (up to 4 images of 5 MB each per message) and ask about them: an error dialog, a design to build, a diagram. Images go to models that can see them: local vision models (for example `qwen2.5vl`, `gemma3`, `llava`, `llama3.2-vision`, `minicpm-v`) and online models that accept images. If the chosen model can't see images, LocalCode says so instead of dropping them.

## MCP tools in the agent

Tools from MCP servers and other extensions (enabled in the chat's tool picker) are offered to the agent. Small local models are offered fewer tools so they stay accurate (none under 4B, then 5, 10 and 20 by size, 40 for online models); the agent can find the others with a search tool. Ask mode, `/explain`, `/review` and Learn mode get only read-only tools; Edit mode, terminal mode and untrusted folders get none. Change this in LocalCode Settings → **Tools & MCP** (`localcode.agent.mcpTools`, `localcode.agent.maxExternalTools`). Output from MCP tools is passed to the model as data, not instructions.

## Reverse engineering

Inspect executables, libraries, apps and wasm files, explain them with `/re`, and let the AI disassemble, decompile and check them with rizin, jadx, ILSpy, WABT, capa, FLOSS, YARA-X and Detect It Easy (one-click downloads), or connect Ghidra, radare2 and IDA Pro through MCP. See [Reverse engineering](reverse-engineering.md).

## Web search for the agent (off by default)

Turn on **Web Search for the Agent** in LocalCode Settings → Tools & MCP to let the agent look things up: documentation, error messages, release notes. It searches with DuckDuckGo, falling back to Wikipedia, MDN and Stack Overflow, or your own SearXNG server (`localcode.webSearch.provider`), and reads pages as text. Only short search words and page addresses leave your computer, never your code; queries that look like secrets are refused. Private and local network addresses are never opened. By default you confirm each search and page (`localcode.webSearch.confirm`). Web search counts toward the daily data limit and returns fewer results in low-bandwidth mode.

## Security scan

**LocalCode: Scan for Security Problems**, `/scan` in chat, or **Scan Now** in LocalCode Settings → Tools & MCP checks the open folder for security bugs (with OpenGrep and its community rules, a one-click download) and for passwords, keys and tokens written in code (always, no download needed). Findings appear in the Problems panel with **Fix with LocalCode**, which opens the agent with the finding. `/scan` explains the findings; in agent mode it also fixes the high-severity ones (each edit shown as a diff), and in Learn mode it gives hints instead. Choose what to show with `localcode.security.minSeverity`; `localcode.security.scanOnSave` checks for secrets each time you save. Scanning only reads files, so it also works in untrusted folders.

## LocalCode Settings

Click the gear at the top right of the window and choose **LocalCode Settings** (the first item; the same menu has VS Code's Extensions, Themes, Profiles and **Restart to Update**), press `Cmd/Ctrl+Shift+J` or run **LocalCode: Open LocalCode Settings**. A sidebar lists the pages, and the search box at the top finds any option (`Cmd/Ctrl+F`). Changes are saved right away.

| Page | What's on it |
|---|---|
| **General** | AI accounts (Claude Code, Codex, API keys), the setup guide, Editor Settings, Keyboard Shortcuts, **Import Settings from VS Code**, **Reset "Don't Ask Again" Dialogs**, the explanation language and answer details |
| **Appearance** | Color theme and **Match the System**, the **Window Layout** (Agent or Editor), **Floating Panels**, **Spacing**, **Editor Tabs**, **Make Room in Small Windows**, **Animations** and **Frosted Glass**. See [Appearance](appearance.md) |
| **VS Code Settings** ↗ | Opens the full VS Code settings editor |
| **Usage** | Requests, where they ran, tokens, online data used today and the estimated money saved; the savings meter switch |
| **Models** | Local models found on this computer (and which one Tab uses), Install Model, Refresh, models from shared computers, server detection, other servers, context length, and your own paid API keys |
| **Auto** | Which models Auto may choose from, and switching the Auto mode |
| **Online Models** | The free online models switch, every free provider with its status, Get Free Key, Paste Key, Remove and an on/off switch, refreshing the lists, the image model |
| **Agents** | Maximum agent steps, **Smart Start**, **Helper Agents** and how many run at once, **Turn Code in Replies into Edits**, prompt refinement on/off, its model and time limit |
| **Tools & MCP** | Which MCP tools the agent gets and how many, **Add RE Tools** (Ghidra, radare2, IDA Pro) and **Manage Servers**, web search, the security scan with **Scan Now**, and **Project Check** (checking new projects, the dependency lookup, AI review, **Check This Project Now**, **Show Last Report**) |
| **Reverse Engineering** | **Inspect a Binary**, the engines with Install, Update and Remove, when RE tools are offered, `/re` explanations, analysis depth, using tools already installed, dynamic analysis |
| **Codebase Search** | The index status with **Set Up** and **Rebuild**, codebase search on/off, automatic code in questions, the embedding model and limits |
| **Tab** | Tab autocomplete on/off, the Tab model, the delay after typing and the longest suggestion |
| **Learn Mode** | Learn mode, allowing full solutions, learning progress |
| **Privacy & Network** | Secret guard, low-bandwidth mode, the daily data limit |
| **Power** | Battery and heat mode |
| **Classroom** | Start or stop sharing (with the join code shown), join or leave a shared computer, computers sharing on this network, the sharing port, requests answered at once and discovery |
| **Docs** ↗ | Opens this documentation |

**Import Settings from VS Code** looks for VS Code on this computer and offers its settings (only those you have not set in LocalCode), keyboard shortcuts and extensions. Extensions are installed from Open VSX when they are available there; GitHub Copilot is skipped. **Reset "Don't Ask Again" Dialogs** lists the confirmations and warnings you hid (deleting files, Git sync and force push, terminal paste, extension recommendations, the local model offer, and more) and shows the ones you choose again. The **Agent** layout puts the chat in front and hides the files; **Editor** shows files and code with the chat beside them.

## Setup guide

On first start, LocalCode opens a setup guide over the window: explanation language, theme (with live preview), free online models, installing a recommended model (or any GGUF model from Hugging Face) with the download shown in the guide, battery and low-bandwidth mode, Learn mode, classroom sharing and a short shortcuts tour. Open it again with **LocalCode: Set Up LocalCode** or from the Welcome page. Choices are saved as you make them, and every one can be changed later in Settings.

## Updates

LocalCode checks GitHub for a new release when it starts and every few hours.

- **Windows** (installed with the setup): the update downloads in the background; **Restart to Update** installs it. With the portable `.zip`, LocalCode offers the download instead.
- **macOS:** LocalCode shows that an update is available and **Download Update** opens the right `.dmg` for your Mac. macOS only lets apps install updates by themselves when they are signed with a paid Apple Developer ID, which LocalCode doesn't have yet.

Choose how often in **LocalCode Settings → General → Updates**: **Automatically** (default), **When LocalCode Starts**, **Only When I Check** or **Never**; **Check Now** checks right away (also **Check for Updates…** in the gear menu). This is VS Code's `update.mode` setting. Versions and what changed are listed in the [changelog](../CHANGELOG.md). **Help → About** (on macOS **LocalCode → About LocalCode**) shows which LocalCode version you have, above the VS Code version it is based on.

## AI accounts

Connect **Claude Code** (Anthropic's official extension) and **Codex** (OpenAI's official extension) with one click, and sign in inside them with your own Claude or ChatGPT account. Or add your own **Anthropic** and **OpenAI API keys** to use Claude and GPT models in LocalCode's chat, billed to your account. Open it from the person button at the top of the chat panel or **LocalCode: AI Accounts**. See [AI accounts](ai-accounts.md).

## Look and feel

- **LocalCode Dark** and **LocalCode Light** themes in a calm design: cards on a slightly darker window, one indigo accent and a visible keyboard focus ring. See [Appearance](appearance.md).
- While a response is generated, the chat shows LocalCode's animated mark (static when reduced motion is on).

![LocalCode working indicator frames](images/working-logo.png)
