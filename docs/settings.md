# Settings and commands

The easiest way to change LocalCode's options is **LocalCode Settings**: click the gear at the top right of the window and choose **LocalCode Settings** (the first item), or press `Cmd/Ctrl+Shift+J`. It has a page for each area (General, Usage, Models, Auto, Online Models, Agents, Tab, Learn Mode, Privacy & Network, Power, Classroom) and a search box. See [LocalCode Settings](features.md#localcode-settings).

You can also open the VS Code settings with `Cmd/Ctrl+,` and search for `localcode`.

## Settings

| Setting | Default | Description |
|---|---|---|
| `localcode.ui.animations` | `auto` | How much LocalCode animates: `auto` (full, reduced to fades with reduced motion or in battery mode), `full`, `reduced` or `off`. See [Appearance](appearance.md) |
| `localcode.ui.autoCollapse` | `true` | Hide the chat in narrow windows and the side bar in very narrow ones, and bring them back when the window is wider |
| `workbench.modernUIFrostedGlass` | `false` | Blurred backgrounds for menus and pop-ups (VS Code setting; off by default in LocalCode because blur uses more graphics power) |
| `update.mode` | `default` | Checking for new LocalCode versions: `default` (automatically), `start` (only at startup), `manual` (only when you check) or `none`. On Windows updates install on restart; on macOS LocalCode offers the download |
| `localcode.autoDetect` | `true` | Find local model servers on their default ports (Ollama, LM Studio, llama.cpp, vLLM, Jan, KoboldCpp, GPT4All) |
| `localcode.endpoints` | `[]` | Extra servers: `{ "kind": "ollama" \| "openai-compatible", "baseUrl", "label?", "apiKey?" }` |
| `localcode.refreshIntervalSeconds` | `30` | How often to look for new servers and models |
| `localcode.contextLength` | `16384` | Context window requested from local models (more context uses more memory) |
| `localcode.agent.maxSteps` | `25` | Maximum tool calls per agent request |
| `localcode.agent.smartStart` | `true` | Give the agent a project map and the files related to the request before its first step |
| `localcode.agent.helpers` | `true` | Let the agent send search and reading jobs to helper agents that run at the same time (read-only, never paid models) |
| `localcode.agent.maxHelpers` | `3` | Most helper agents running at the same time (1–6) |
| `localcode.agent.applyCodeBlocks` | `true` | Turn a file's code written in a reply into a reviewable edit |
| `localcode.autocomplete.enabled` | `true` | Tab autocomplete on or off |
| `localcode.autocomplete.model` | `""` | Tab model (empty: best small code model) |
| `localcode.autocomplete.debounceMs` | `100` | Pause after typing before a suggestion is requested |
| `localcode.autocomplete.maxTokens` | `64` | Longest suggestion |
| `localcode.promptRefinement.enabled` | `true` | Rewrite requests into clearer prompts with a local model |
| `localcode.promptRefinement.model` | `""` | Refinement model (empty: smallest local model of 7B or more) |
| `localcode.promptRefinement.timeoutMs` | `5000` | Longest refinement time before the original request is used |
| `localcode.online.enabled` | `false` | Use free online models when online (local models when offline) |
| `localcode.online.disabledProviders` | `["ovhcloud"]` | Online providers to leave out: `pollinations`, `ovhcloud`, `openrouter`, `groq`, `gemini` |
| `localcode.online.imageModel` | `black-forest-labs/flux.1-schnell` | Image model when a Pollinations key is saved |
| `localcode.localModels.suggestOnStartup` | `true` | Offer to install a model when none is installed |
| `localcode.explanationLanguage` | `auto` | Language for chat explanations (`auto` follows the editor's display language); code stays in English |
| `localcode.learnMode.enabled` | `false` | Learn mode: hints and guiding questions instead of finished answers; no file edits or commands |
| `localcode.learnMode.allowSolutions` | `true` | In Learn mode, give the full solution when the student explicitly asks |
| `localcode.powerSaving` | `auto` | Battery and heat mode: `auto` (on battery, low memory or hot), `on` (always) or `off` |
| `localcode.secretGuard` | `redact` | Before sending to online models or shared computers: `redact` secrets, `ask` first, or `off` |
| `localcode.lowBandwidth.enabled` | `false` | Send less context to online models and show the data used |
| `localcode.lowBandwidth.dailyLimitMB` | `0` | Daily data limit for online models in MB (`0`: no limit) |
| `localcode.savings.enabled` | `true` | Count requests and estimate the money saved (stays on this computer) |
| `localcode.share.port` | `47610` | Port used when sharing this computer's models |
| `localcode.share.maxConcurrent` | `2` | Requests from other computers answered at the same time when sharing |
| `localcode.shared.discover` | `true` | Look for computers on the local network that share their models |
| `localcode.auto.localModels` | `[]` | Local and shared models Auto and Auto (Local) may choose from: `name` for this computer, `name @ computer` for shared (empty: all) |
| `localcode.auto.onlineModels` | `[]` | Online models Auto and Auto (Online) may choose from: free models by name, models on your own API key as `provider:name` (e.g. `anthropic:claude-opus-5-5`). Empty: all free models. Paid models are always the last resort: with none listed, all of them; list some to use only those |
| `localcode.paidModels.confirm` | `true` | Ask before a chat message uses a paid model on your own API key, and suggest free models for the same task (user setting only; projects can't change it) |
| `localcode.chat.answerInfo` | `true` | Show the model, location, time, tokens and data used under each chat answer |
| `localcode.agent.mcpTools` | `auto` | Tools from MCP servers and extensions for the agent: `auto` (those that fit the request and model size), `all` or `off` |
| `localcode.agent.maxExternalTools` | `0` | Most MCP and extension tools offered at once (`0`: from the model's size) |
| `localcode.re.agentTools` | `auto` | Offer reverse-engineering tools: `auto` (with `/re`, a binary attached or open, or RE questions), `always` or `off` |
| `localcode.reMode.detail` | `stepByStep` | `/re` explanations: `stepByStep` or `concise` |
| `localcode.re.analysisDepth` | `quick` | rizin analysis: `quick` or `full` (finds more, slower) |
| `localcode.re.preferSystemTools` | `true` | Use RE tools already on the PATH instead of downloading them |
| `localcode.re.toolPaths` | `{}` | Your own paths to RE tools, e.g. `{ "rizin": "/opt/rizin/bin/rizin" }` (machine setting) |
| `localcode.re.downloadMirror` | `""` | An HTTPS mirror for RE tool downloads (machine setting; hashes are still checked) |
| `localcode.re.timeoutSeconds` | `120` | Longest run of one RE tool |
| `localcode.re.maxOutputChars` | `16000` | Most characters of RE tool output given to the model |
| `localcode.re.yaraRulesFolder` | `""` | Your own YARA rules instead of the YARA Forge core rules (machine setting) |
| `localcode.re.dynamic.enabled` | `false` | Let the agent run programs under Frida or the debugger (you confirm every run) |
| `localcode.codebase.enabled` | `true` | Codebase search (`#codebase`, `@codebase`) |
| `localcode.codebase.embeddingModel` | `""` | Embedding model for the index (empty: an installed one, picked automatically) |
| `localcode.codebase.autoContext` | `true` | In Ask mode, add matching code to questions about this project |
| `localcode.codebase.allowRemoteEndpoint` | `false` | Allow an embedding server on another computer (your code is sent to it) |
| `localcode.codebase.exclude` | `[]` | Extra glob patterns to leave out of the index |
| `localcode.codebase.maxFiles` | `5000` | Most files indexed |
| `localcode.codebase.maxFileSizeKB` | `512` | Largest file indexed |
| `localcode.webSearch.enabled` | `false` | Let the agent search the web and read pages |
| `localcode.webSearch.provider` | `auto` | `auto`, `duckduckgo`, `searxng` or `docsOnly` (Wikipedia, MDN, Stack Overflow) |
| `localcode.webSearch.searxngUrl` | `""` | Your SearXNG server, e.g. `http://localhost:8888` |
| `localcode.webSearch.confirm` | `true` | Confirm each search and page |
| `localcode.security.engine` | `auto` | Security scan: `auto` (OpenGrep when installed, plus secrets), `opengrep` or `secretsOnly` |
| `localcode.security.minSeverity` | `warning` | Findings shown: `error`, `warning` or `info` |
| `localcode.security.scanOnSave` | `false` | Check a file for secrets each time it is saved |
| `localcode.security.exclude` | `[]` | Glob patterns the security scan skips |
| `localcode.projectCheck.enabled` | `true` | Offer Project Check when a folder with enough code is opened for the first time |
| `localcode.projectCheck.minCodeFiles` | `20` | Code files a folder needs before Project Check is offered |
| `localcode.projectCheck.watchForChanges` | `true` | Check install scripts, tasks, hooks and dependency files again when they change |
| `localcode.projectCheck.notifyMinSeverity` | `high` | Lowest severity of new findings that shows a warning |
| `localcode.projectCheck.osv` | `ask` | Look up known vulnerable package versions in the OSV database: `ask`, `on` or `off` (only package names and versions are sent) |
| `localcode.projectCheck.aiReview.enabled` | `true` | Let a local model review the riskiest files |
| `localcode.projectCheck.aiReview.maxFiles` | `5` | Most files the AI reviews (2 in battery and heat mode) |
| `localcode.projectCheck.aiReview.model` | `""` | Local model for the AI review (empty: picked automatically) |
| `localcode.projectCheck.deepScan` | `auto` | OpenGrep in Project Check: `auto` (when installed), `always` or `never` |
| `localcode.projectCheck.maxFiles` | `5000` | Most files Project Check reads |
| `localcode.projectCheck.maxFileSizeKB` | `512` | Largest file Project Check reads |
| `localcode.projectCheck.timeBudgetSeconds` | `60` | Time limit for the harm check (OpenGrep gets twice as long) |
| `localcode.projectCheck.exclude` | `[]` | Glob patterns Project Check skips (config folders like `.vscode` and `.github` are always checked) |

## Commands

Run from the Command Palette (`Cmd/Ctrl+Shift+P`):

| Command | What it does |
|---|---|
| **LocalCode: Open LocalCode Settings** | Every LocalCode option on one page (also the first item of the gear menu at the top right, `Cmd/Ctrl+Shift+J`) |
| **LocalCode: Set Up LocalCode** | Open the setup guide: language, theme, models, battery, low bandwidth, Learn mode, sharing |
| **LocalCode: Install Local Model** | Recommend and install free local models for this computer |
| **LocalCode: Delete Local Model** | Delete a model installed with Ollama to free disk space (asks first) |
| **LocalCode: Install Model from Hugging Face** | Search Hugging Face for GGUF models (including uncensored/abliterated ones) or paste a link, and install one through Ollama |
| **LocalCode: Manage Free AI Providers** | Turn online models or single providers on or off, get and paste free keys |
| **LocalCode: Enable Free Online Models** / **Turn Off Free Online Models** | Switch online models on or off |
| **LocalCode: Refresh Online Models** | Fetch the latest free model lists now |
| **LocalCode: Show Detected Local Models** | All models, plus shortcuts (also: click the status bar entry) |
| **LocalCode: Select Autocomplete Model** | Choose the Tab model |
| **LocalCode: Toggle Tab Autocomplete** | Turn Tab on or off |
| **LocalCode: Refresh Local Models** | Look for servers and models now |
| **LocalCode: AI Accounts** | Claude Code, Codex and your own API keys in one menu |
| **LocalCode: Connect Claude Code** / **Connect Codex** | Install and open Anthropic's / OpenAI's official extension |
| **LocalCode: Choose Auto Models** | Pick the local and online models Auto may choose from |
| **LocalCode: Switch Auto Mode** | Switch the chat between Auto, Auto (Local) and Auto (Online) |
| **LocalCode: Toggle Learn Mode** | Turn Learn mode (AI tutor) on or off |
| **LocalCode: Show Learning Progress** | Concepts practiced in Learn mode |
| **LocalCode: Show Savings** | Requests, where they ran, and the estimated money saved |
| **LocalCode: Share This Computer's Models** / **Stop Sharing** | Share local models with computers on the local network, with a join code |
| **LocalCode: Join Shared Computer** / **Leave Shared Computer** | Use or stop using another computer's shared models |
| **LocalCode: Inspect Binary** | Headers, imports, strings and more of an executable, library, app or wasm file (also in the Explorer's right-click menu) |
| **LocalCode: Analyze Binary in Chat** | Open the chat with `/re` and the file attached |
| **LocalCode: Show Binary as Hex** | A hex view of a file, in pages |
| **LocalCode: Reverse Engineering Tools** | Install, update or remove the RE engines |
| **LocalCode: Cancel Tool Download** | Stop an engine download |
| **LocalCode: Add Reverse Engineering Tools (MCP)** | Connect radare2, Ghidra or IDA Pro to the agent |
| **LocalCode: Set Up Codebase Search** | Install an embedding model and index the folder |
| **LocalCode: Codebase Index** / **Rebuild Codebase Index** | Pause, resume or rebuild the index |
| **LocalCode: Check This Project** | Scan the open folder for code that runs without asking, harmful code, risky dependencies, bundled programs and bugs |
| **LocalCode: Show Project Report** | Open the last Project Check report |
| **LocalCode: Scan for Security Problems** / **Clear Security Scan Results** | Scan the folder for security bugs and secrets; clear the findings |

## Keyboard shortcuts

| Shortcut (macOS / Windows, Linux) | Action |
|---|---|
| `Cmd+Shift+J` / `Ctrl+Shift+J` | Open LocalCode Settings |
| `Cmd+L` / `Ctrl+L` | Open chat |
| `Cmd+I` / `Ctrl+I` (outside the editor) | Open chat in Agent mode |
| `Cmd+K` / `Ctrl+K` (in the editor) | Inline edit |
| `Tab` | Accept an autocomplete suggestion |
