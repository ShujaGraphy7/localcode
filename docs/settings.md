# Settings and commands

The easiest way to change LocalCode's options is **LocalCode Settings**: click the gear at the top right of the window and choose **LocalCode Settings** (the first item), or press `Cmd/Ctrl+Shift+J`. It has a page for each area (General, Usage, Models, Auto, Online Models, Agents, Tab, Learn Mode, Privacy & Network, Power, Classroom) and a search box. See [LocalCode Settings](features.md#localcode-settings).

You can also open the VS Code settings with `Cmd/Ctrl+,` and search for `localcode`.

## Settings

| Setting | Default | Description |
|---|---|---|
| `update.mode` | `default` | Checking for new LocalCode versions: `default` (automatically), `start` (only at startup), `manual` (only when you check) or `none`. On Windows updates install on restart; on macOS LocalCode offers the download |
| `localcode.autoDetect` | `true` | Find local model servers on their default ports (Ollama, LM Studio, llama.cpp, vLLM, Jan, KoboldCpp, GPT4All) |
| `localcode.endpoints` | `[]` | Extra servers: `{ "kind": "ollama" \| "openai-compatible", "baseUrl", "label?", "apiKey?" }` |
| `localcode.refreshIntervalSeconds` | `30` | How often to look for new servers and models |
| `localcode.contextLength` | `16384` | Context window requested from local models (more context uses more memory) |
| `localcode.agent.maxSteps` | `25` | Maximum tool calls per agent request |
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
| `localcode.auto.onlineModels` | `[]` | Online models Auto and Auto (Online) may choose from: free models by name, models on your own API key as `provider:name` (e.g. `anthropic:claude-opus-5-5`). Empty: all free models; paid models are never used unless listed |
| `localcode.chat.answerInfo` | `true` | Show the model, location, time, tokens and data used under each chat answer |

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

## Keyboard shortcuts

| Shortcut (macOS / Windows, Linux) | Action |
|---|---|
| `Cmd+Shift+J` / `Ctrl+Shift+J` | Open LocalCode Settings |
| `Cmd+L` / `Ctrl+L` | Open chat |
| `Cmd+I` / `Ctrl+I` (outside the editor) | Open chat in Agent mode |
| `Cmd+K` / `Ctrl+K` (in the editor) | Inline edit |
| `Tab` | Accept an autocomplete suggestion |
