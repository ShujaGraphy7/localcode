# LocalCode

An AI code editor in the style of Cursor that runs on **models installed on your own machine**, and optionally on **free online models**. It is a fork of [VS Code OSS](https://github.com/microsoft/vscode) (MIT).

## Features

| Feature | How to use | What it does |
|---|---|---|
| **Chat** | `Cmd+L` | Chat panel on the right. Ask about your code; attach files with `#` or drag them in. |
| **Agent** | `Cmd+I` (outside the editor), or choose *Agent* in the chat mode picker | The model reads, searches and edits files and runs terminal commands. You approve each command and review every edit with Keep/Undo. |
| **Inline edit** | `Cmd+K` in the editor | Select code, describe the change, then accept or reject the diff. With no selection, it inserts code at the cursor. |
| **Tab autocomplete** | type, then `Tab` | Ghost-text completions from a small fill-in-the-middle code model. |
| **Model picker** | below the chat input | *Auto*, plus every model found on the machine (*Local Models*) and, if enabled, free online models (*Online Models (free)*). |
| **Auto** | choose *Auto* in the model picker | Picks the best available model for each request and falls back to the next one when a free model is busy. Agent and edit work goes to models without tight rate limits; local models are always the last resort. |
| **Prompt refinement** | automatic | A local model (7B or larger) rewrites your request into a clearer prompt before the coding model sees it. Same intent, nothing added; skipped when it would take longer than 5 seconds. |
| **Image generation** | ask in Agent or Edit mode, e.g. "generate an app icon and save it as assets/icon.jpg" | Uses a free online image model and saves the image in your workspace (needs free online models). |

## Supported local runtimes (auto-detected)

| Runtime | Default address |
|---|---|
| Ollama | `http://127.0.0.1:11434` |
| LM Studio | `http://127.0.0.1:1234` |
| llama.cpp server | `http://127.0.0.1:8080` |
| vLLM | `http://127.0.0.1:8000` |
| Jan | `http://127.0.0.1:1337` |
| KoboldCpp | `http://127.0.0.1:5001` |
| GPT4All | `http://127.0.0.1:4891` |

You can add any other OpenAI-compatible or Ollama server (for example, another machine on your network) with the `localcode.endpoints` setting. New servers and newly downloaded models are picked up automatically every 30 seconds, and also when the window regains focus.

## Free online models (optional)

Off by default: nothing leaves your machine until you run **LocalCode: Enable Free Online Models**. When on, your prompts and the code you share with chat are sent to the provider of the model that answers, and free services may log requests.

| Provider | Account needed | Free limit |
|---|---|---|
| Pollinations | none, or a free key | without a key: one model, about one request at a time; images one per 45 seconds with a watermark. With a free key: dozens of top models (GPT, DeepSeek, Kimi, GLM, Grok, Nemotron) and FLUX images without a watermark, paid from a free credit balance |
| OVHcloud AI Endpoints | none | 2 requests per minute per model, per IP |
| OpenRouter (free models) | free API key | about 50 requests per day |
| Groq | free API key | per-minute and daily limits |
| Google Gemini | free API key | per-minute and daily limits |

Open **LocalCode: Manage Free AI Providers** (also in the status bar menu and the welcome walkthrough) to see what each provider offers, open its page to create a free key, and paste the key. Keys are checked with the provider before they are saved, and stored in the system keychain, not in settings. Model lists refresh in the background at most once a day, about 15 seconds after the app opens; an unchanged list costs a few hundred bytes, and keyed providers are only contacted once you add their key. Free services change their limits and models without notice, so a model may disappear or be busy; Auto then uses the next one.

## Recommended models

| Use | Model | Memory needed |
|---|---|---|
| Chat / Agent | `qwen2.5-coder:14b` (or `:7b` on 16 GB machines) | ~9 GB / ~5 GB |
| Tab autocomplete | `qwen2.5-coder:1.5b` or `deepseek-coder:1.3b` | ~1–2 GB |

```sh
ollama pull qwen2.5-coder:7b
ollama pull qwen2.5-coder:1.5b
```

LocalCode picks sensible defaults on its own: the most capable model for chat and agent, and the smallest code model for Tab. To change the Tab model, click the status bar item (`✨ N local models`) and choose a different one.

## Settings

| Setting | Default | |
|---|---|---|
| `localcode.autoDetect` | `true` | Probe the default ports listed above |
| `localcode.endpoints` | `[]` | Extra servers: `{ "kind": "ollama" \| "openai-compatible", "baseUrl", "label?", "apiKey?" }` |
| `localcode.contextLength` | `16384` | Context window requested from local models |
| `localcode.autocomplete.enabled` | `true` | Tab autocomplete on or off |
| `localcode.autocomplete.model` | `""` | Force a specific Tab model (empty means pick automatically) |
| `localcode.agent.maxSteps` | `25` | Maximum tool calls per agent request |
| `localcode.agent.smartStart` | `true` | Give the agent a project map and the files related to the request before its first step |
| `localcode.agent.helpers` | `true` | Let the agent send search and reading jobs to helper agents that run at the same time (read-only, never paid models) |
| `localcode.agent.maxHelpers` | `3` | Most helper agents running at the same time (1–6) |
| `localcode.agent.applyCodeBlocks` | `true` | Turn a file's code written in a reply into a reviewable edit |
| `localcode.online.enabled` | `false` | Use free online models in addition to local ones |
| `localcode.online.disabledProviders` | `[]` | Online providers to leave out |
| `localcode.online.imageModel` | `black-forest-labs/flux.1-schnell` | Image model used when a Pollinations key is saved |
| `localcode.promptRefinement.enabled` | `true` | Rewrite requests into clearer prompts with a local model |
| `localcode.promptRefinement.model` | `""` | Local model for prompt refinement (empty means the smallest local model of 7B or more) |
| `localcode.promptRefinement.timeoutMs` | `5000` | Longest time refinement may take before the original request is used |

## Where the code lives

| Path | What |
|---|---|
| `extensions/localcode-ai/` | The AI integration: model discovery, language-model provider, chat participants (ask, edit, agent, inline, terminal), workspace tools, Tab completions |
| `extensions/localcode-ai/src/models/` | Runtime-neutral model layer (Ollama and OpenAI-compatible clients, FIM templates, text tool-call parsing). No VS Code dependency. |
| `extensions/theme-localcode/` | The *LocalCode Dark* and *LocalCode Light* themes (generated by `scripts/localcode/make-themes.py`) |
| `scripts/localcode/apply-localcode.py` | Idempotent changes to upstream files (branding, removing the Copilot setup, Open VSX marketplace, build lists) |

## Building

Requires Node `24.22.3` (see `.nvmrc`) and pnpm (the version pinned in `package.json`).

```sh
python3 scripts/localcode/apply-localcode.py   # once, and again after merging upstream
pnpm install
pnpm run watch          # in one terminal, keep it running
./scripts/code.sh       # launches LocalCode (Windows: scripts\code.bat)
```

## Platforms

LocalCode runs on macOS, Windows and Linux, like VS Code. The app icons for every platform are generated with `python3 scripts/localcode/make-icon.py --all` and copied into place by `apply-localcode.py`. Each platform's installer has to be built on that platform (VS Code has native modules), for example on a Windows PC or a Windows CI runner. Development and testing so far has been on macOS.
