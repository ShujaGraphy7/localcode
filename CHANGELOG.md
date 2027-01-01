# Changelog

LocalCode's versions (v0.5.0 was released as Kernivro) follow [semantic versioning](https://semver.org): while in 0.x, new features raise the middle number (0.1.0 → 0.2.0) and fixes the last (0.2.0 → 0.2.1). The release workflow uses each heading as the release title and the text below it as the release notes. LocalCode is based on VS Code 1.149.

## v0.6.0 — Faster agent: smart start, helper agents and parallel reads

- **Smart start.** Before its first step, the agent gets a compact map of your project and the files most related to your request (from codebase search when it is set up, otherwise by matching your words against file names and contents). It starts editing right away instead of listing folders one at a time.
- **Parallel reads and Read Files.** File reads and searches the model asks for in one step now run at the same time, and the new **Read Files** tool opens several files in one call. Edits and commands still run one after another.
- **Helper agents.** The agent can send search and reading jobs to helper agents. One call can start several at the same time, each with a fresh context, and the agent gets back only what they found (files, lines, what to change), so its own context stays small. Helpers use Auto: local and shared models first, free online models only for extra helpers when online models are on, and never paid models. They only read and never edit files.
- **Code in replies becomes edits.** When a model writes a file's code in its reply instead of editing the file, LocalCode turns the code block into a reviewable new file or whole-file change with **Keep** and **Undo**.
- **Clear notices when edits are off.** In an untrusted folder the agent says it can only read and offers **Manage Workspace Trust**; with no folder open it offers **Open Folder**; in Ask mode a request to change code suggests switching to Agent mode.
- **New settings** in LocalCode Settings → Agents: **Smart Start**, **Helper Agents**, **Most Helper Agents at Once** and **Turn Code in Replies into Edits** (`localcode.agent.smartStart`, `localcode.agent.helpers`, `localcode.agent.maxHelpers`, `localcode.agent.applyCodeBlocks`).

## v0.5.1 — Back to the LocalCode name

- **The name stays LocalCode.** v0.5.0 was released as Kernivro; this update brings back the LocalCode name everywhere (app, menus, settings, themes, setup guide and installers). Everything else from v0.5.0 stays: the calm design, the light theme, and local-first models with a question before paid use.
- Updating keeps your settings, API keys, models and chat history. On a Mac the update installs as **LocalCode.app**; you can delete **Kernivro.app**. On Windows the update removes the Kernivro shortcuts.

## v0.5.0 — Kernivro: a new name, a calm design and local-first models

- **LocalCode is now Kernivro.** Updating keeps your settings, API keys (no need to enter them again), models and chat history; the `localcode` command, settings and extension stay as they were. On a Mac the update installs as **Kernivro.app**, and you can delete the old **LocalCode.app**. On Windows the update replaces the old shortcuts.
- **Calm design.** A slightly darker window with the side bar, editor, chat and panel as rounded cards, one indigo accent, a quieter status bar, a smaller empty-editor mark, and chat suggestions as chips. Built on VS Code's Modern UI layout.
- **Kernivro Light**, a new light theme, and **Match the System** to switch between Kernivro Dark and Light with your computer's dark/light mode. Both themes come from one palette, so they stay consistent.
- **Appearance page** in Kernivro Settings: theme, window layout, floating panels, comfortable or compact spacing, tab style, animations and frosted glass.
- **Small windows:** the chat hides when the window gets narrow, and the side bar when it gets very narrow; both come back when it is wider, and one you open yourself stays open. Kernivro Settings, the setup guide and Project Check adapt to small windows.
- **Light on older computers:** animations only fade or move things for 0.1–0.2 seconds and turn down to fades by themselves in battery mode or with reduced motion (**Animations: Automatic**, or set Full, Reduced or Off). Frosted glass (blurred menus) is now off by default, and the setup guide no longer blurs the window behind it.
- **Model downloads:** hovering the download in the status bar no longer blinks; click it for the size and speed.
- **Local first, free next, paid last.** For every task (chat, agent, edits, inline chat, reviews, commit messages), **Auto** now uses your local and shared models first, free online models only when no local model can answer, and paid models on your own API key (OpenAI, Anthropic) last. Before, a large free online model could be picked ahead of a local one.
- **Asks before paid use.** Before a chat message uses a paid model, from Auto or picked by you, Kernivro asks and suggests free models that can do the same task (with their wait) and ways to get more. An agent run asks once per message. Answer details mark paid answers. Turn it off with **Ask Before Using Paid Models** in Kernivro Settings or the setup guide.

## v0.4.0 — Project Check: scan new projects before you trust them

- **Project Check.** When you open a folder with 20 or more code files for the first time, LocalCode keeps it in Restricted Mode and asks **Check This Project?** before anything in it can run. **Scan First** checks, on your computer and without running anything from the project:
  - **code that runs without asking**: install scripts, tasks that start when the folder opens, git settings and hooks, dev container and build commands, each with when it would run;
  - **harmful code**: downloading and running programs, hidden or encoded code, reading SSH keys, browser passwords, wallets or cloud credentials, sending data out, reverse shells, miners, persistence, turning off security tools, Trojan Source characters;
  - **dependencies**: typosquatted look-alikes of popular packages, and known vulnerable versions from OSV if you allow it (only names and versions are sent);
  - **bundled programs** and **bugs and vulnerabilities** (OpenGrep when installed, secrets, and a review by a local AI model, marked unverified).
- Results stream in live. Each finding shows the exact code, what it does and how it could harm you, with **Show Code**, **Explain** and **Fix with LocalCode**. A verdict (Looks Safe, Review, Dangerous) and score help you decide; LocalCode never trusts a folder by itself, and a dangerous one needs an extra confirmation.
- **Suggested tasks** for the detected project type (frameworks, package manager, tests, entry points): install (with an **Install Without Scripts** option), test, dev server, build, the AI tour, codebase search, tests and review.
- **Project report** page with filters, search, Ignore and **Export Markdown**; a status bar shield while the folder is untrusted; **LocalCode: Check This Project** and **LocalCode: Show Project Report**.
- **Re-check on changes:** when install scripts, tasks, hooks or dependency files change (for example after `git pull`), only new risky items raise a warning.
- **`/tour`** in chat explains how a project is organized, its entry points and where to start.
- New **Project Check** settings in LocalCode Settings → Tools & MCP. They can't be changed by a project's own settings.

## v0.3.1 — Ghidra decompiler, Python, JavaScript and Frida downloads

- **Decompile native code to C:** the rizin download now includes the Ghidra decompiler (rz-ghidra), on Apple silicon, Intel Macs (new) and Windows. If you installed rizin in v0.3.0, LocalCode Settings → Reverse Engineering offers the update.
- **New one-click engines:** pycdc for Python `.pyc` files (with a bytecode listing when decompiling is incomplete), webcrack for bundled JavaScript (runs with LocalCode's own Node), and Frida for dynamic analysis. WABT now also downloads on Intel Macs.
- These builds come from LocalCode's public `re-tools` workflow, built from the official sources; a weekly job downloads and checks every engine on macOS and Windows.
- **FLOSS** now installs natively on Apple silicon (no Rosetta needed); on Intel Macs, install it with pip.
- **Settings polish:** clearer engine rows (version and update in one badge), Pause and Resume for the codebase index, "found 1 problem" instead of "1 findings", search finds Ghidra, Frida, pycdc and webcrack, and search results start at the top.
- Tools found on the PATH now resolve each of their programs (for example WABT's `wasm2c` next to `wasm2wat`).

## v0.3.0 — Reverse engineering, MCP tools and codebase search

A major update: LocalCode can now take apart compiled programs, use MCP tools, search your whole project by meaning, see images, search the web and scan your code for security problems. Nothing new downloads unless you choose it.

- **Reverse engineering.** Right-click an executable, library, app or wasm file → **Inspect Binary**: headers, imports and exports, strings, entropy, signatures, hardening and a hex view, read by LocalCode itself (PE/.NET, ELF, Mach-O, DEX/APK, JAR, wasm, `.pyc`). **Analyze Binary in Chat** opens `/re`, which explains code step by step for learning (with Learn-mode support). [Reverse engineering](docs/reverse-engineering.md)
- **One-click RE engines** in LocalCode Settings → Reverse Engineering, downloaded from official releases and checked by hash: rizin (disassemble, decompile, cross-references), jadx (Android/Java), ILSpy (.NET), WABT (WebAssembly), capa, FLOSS, YARA-X with YARA Forge rules, and Detect It Easy. The agent uses them through new tools and shows an **Install** button when one is missing.
- **Dynamic analysis** (off by default): the agent can run a program under Frida or the CodeLLDB debugger, with your confirmation for every run.
- **MCP tools in the agent.** Tools from MCP servers and extensions now reach LocalCode's agent, sized to the model so small models stay accurate, read-only in Ask mode. **Add RE Tools** connects Ghidra (GhidraMCP), radare2 (r2mcp) or IDA Pro (ida-pro-mcp) through the editor's own MCP install page.
- **Codebase search:** `@codebase` or `#codebase` in chat, plus automatic project context in Ask mode, from a local embedding index (`nomic-embed-text` and others) that updates as you edit and pauses while you chat or save battery.
- **Images in chat:** paste screenshots and pictures for local vision models (qwen2.5vl, gemma3, llama3.2-vision…) and online models that see images.
- **Web search for the agent** (off by default, asks for consent): DuckDuckGo with Wikipedia, MDN and Stack Overflow as fallback, or your own SearXNG. Only search words leave your computer; private addresses are never opened.
- **Security scan:** `/scan` or **LocalCode: Scan for Security Problems** finds security bugs with OpenGrep (one-click download) and secrets written in code; findings go to the Problems panel with **Fix with LocalCode**.
- **New LocalCode Settings pages:** Tools & MCP, Reverse Engineering and Codebase Search.

## v0.2.5 — Windows updates fixed

- **Windows updates install again.** Updating LocalCode on Windows failed with "Failed to install … update" and could leave it without its AI extension ("The extension 'vscode.localcode-ai' cannot be installed because it was not found"). The setup now applies the downloaded update itself once LocalCode has closed, and puts the previous version back if any file can't be replaced, so a failed update never breaks LocalCode. If your LocalCode on Windows is already in that state, install the latest version once from the releases page; your settings and chats are kept.
- The Windows update progress says "Updating LocalCode…" instead of "Updating Visual Studio Code…".
- **One gear at the top right** (from v0.2.4, now on Windows too): LocalCode Settings is the first item of the gear menu (still `Ctrl/Cmd+Shift+J`).

## v0.2.4 — One settings gear (macOS)

- **One gear at the top right:** LocalCode Settings is now the first item of the gear menu (still `Cmd+Shift+J`), instead of a second gear next to it.
- Released for macOS only; the Windows build is v0.2.5.

## v0.2.3 — Clearer Hugging Face installs

- **Hugging Face: clear answers for models Ollama can't download.** Repos whose sizes are all split into several files are marked "Split Files Only" in search, listed last and can't be chosen; the message names the split sizes. Add-on files (vision projectors, `mtp-` speculative-decoding heads, control vectors) are no longer offered as model sizes, and ternary sizes (`TQ1_0`–`TQ3_0`) are recognized.

## v0.2.2 — Delete local models and fewer Ollama errors

- **Delete local models:** LocalCode: Delete Local Model, or Delete next to a model in LocalCode Settings → Models. It asks first, shows how much disk space it frees, and updates the Tab autocomplete and Auto settings if they used the model.
- **Fewer "Ollama chat failed (500)" errors on computers with little memory:** when Ollama's model process stops or runs out of memory before answering ("An existing connection was forcibly closed…"), LocalCode retries once with half the context window and keeps it for that model. If it still fails, the message explains what to do instead of showing Ollama's raw error.

## v0.2.1 — LocalCode version in the About box

- **See which LocalCode you have:** Help → About (on macOS LocalCode → About LocalCode) now starts with the LocalCode version, above the VS Code version it is based on. Include it when you report a problem.
- **Faster Mac release builds:** macOS installers skip a build step that needed a signed app.

## v0.2.0 — Automatic updates

LocalCode now keeps itself up to date.

- **Windows:** new versions download in the background and install when you restart LocalCode (**Restart to Update**).
- **macOS:** LocalCode tells you when a new version is out and opens the download for your Mac; drag it to Applications as before. (Installing by itself on macOS needs a paid Apple certificate.)
- **Choose how often** in LocalCode Settings → General → Updates (**Automatically**, **When LocalCode Starts**, **Only When I Check** or **Never**), or check right away with **Check Now**.

Updating from v0.1.0: download v0.2.0 once by hand; from then on, updates come to you.

## v0.1.0 — First release: local AI editor with Mac and Windows installers

The first downloadable LocalCode.

- **AI that runs on your computer:** chat, edit and agent modes with local models (Ollama, LM Studio and any OpenAI-compatible server), multi-line Tab autocomplete, inline chat and edit review.
- **Install models from inside LocalCode:** recommendations for your computer's memory and disk, and any GGUF model from Hugging Face, including uncensored (abliterated) models.
- **Free online models (optional)** with Auto modes that pick a model for you, plus your own Claude Code, Codex, Anthropic and OpenAI accounts.
- **LocalCode Settings:** every option on one page, and importing settings, shortcuts and extensions from VS Code.
- **For classrooms and slow computers:** sharing models over the local network, Learn mode, power saving, low-bandwidth mode and Secret guard.
- **Setup guide** on first start.
