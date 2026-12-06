# Settings and commands

Open settings with `Cmd/Ctrl+,` and search for `localcode`.

## Settings

| Setting | Default | Description |
|---|---|---|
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

## Commands

Run from the Command Palette (`Cmd/Ctrl+Shift+P`):

| Command | What it does |
|---|---|
| **LocalCode: Install Local Model** | Recommend and install free local models for this computer |
| **LocalCode: Manage Free AI Providers** | Turn online models or single providers on or off, get and paste free keys |
| **LocalCode: Enable Free Online Models** / **Turn Off Free Online Models** | Switch online models on or off |
| **LocalCode: Refresh Online Models** | Fetch the latest free model lists now |
| **LocalCode: Show Detected Local Models** | All models, plus shortcuts (also: click the status bar entry) |
| **LocalCode: Select Autocomplete Model** | Choose the Tab model |
| **LocalCode: Toggle Tab Autocomplete** | Turn Tab on or off |
| **LocalCode: Refresh Local Models** | Look for servers and models now |

## Keyboard shortcuts

| Shortcut (macOS / Windows, Linux) | Action |
|---|---|
| `Cmd+L` / `Ctrl+L` | Open chat |
| `Cmd+I` / `Ctrl+I` (outside the editor) | Open chat in Agent mode |
| `Cmd+K` / `Ctrl+K` (in the editor) | Inline edit |
| `Tab` | Accept an autocomplete suggestion |
