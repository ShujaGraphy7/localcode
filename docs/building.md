# Building from source

LocalCode is a fork of [Code - OSS](https://github.com/microsoft/vscode), the open-source core of VS Code. Building it is the same as building Code - OSS, with one extra step.

## Requirements

- **Git**
- **Node.js 24.22.3** (see `.nvmrc`; [nvm](https://github.com/nvm-sh/nvm) or [fnm](https://github.com/Schniz/fnm) make this easy)
- **pnpm** (the version pinned in `package.json`; `corepack enable` installs it)
- **Python 3** (for the LocalCode patch script and native module builds)
- Platform build tools: Xcode Command Line Tools on macOS; Visual Studio Build Tools with "Desktop development with C++" on Windows; `build-essential`, `libx11-dev`, `libxkbfile-dev`, `libsecret-1-dev` on Debian/Ubuntu. See [How to Contribute](https://github.com/microsoft/vscode/wiki/How-to-Contribute) for details.

## Build and run

```sh
git clone https://github.com/ShujaGraphy7/localcode.git
cd localcode

# Applies LocalCode's changes to the VS Code sources (already applied in this repo; safe to repeat)
python3 scripts/localcode/apply-localcode.py

# The in-tree Copilot Chat extension is not used, so skip its dependencies
pnpm install --filter '!copilot-chat' --filter '!@vscode/chat-lib'

pnpm run compile           # one-time build (or: pnpm run watch, to rebuild on changes)
./scripts/code.sh          # macOS and Linux
scripts\code.bat           # Windows
```

The first build downloads Electron and takes 10–20 minutes. Later starts are quick.

## Platforms

LocalCode runs wherever VS Code runs: macOS, Windows and Linux. App icons for every platform are generated from the LocalCode artwork with `python3 scripts/localcode/make-icon.py --all` and copied into place by `apply-localcode.py`. Installers must be built on each platform (VS Code includes native modules), which the release workflow does on GitHub's runners (see [Releases](#releases-installers)). So far LocalCode has been developed and tested on macOS.

## Releases (installers)

`.github/workflows/release.yml` builds the macOS (Apple silicon and Intel) DMGs and the Windows setup and portable zip on GitHub's runners, then publishes them as a GitHub Release. Start it by pushing a tag:

```sh
git tag v0.1.0
git push github v0.1.0
```

or from the **Actions** tab (**Release → Run workflow**, with the tag). Packaging runs `gulp vscode-<platform>-<arch>-min`; `apply-localcode.py` removes the Copilot Chat extension from it. The apps are signed ad hoc only (no Apple Developer ID or Windows certificate), so users see a first-start warning; `.github/release-notes.md` explains how to open the app.

## Project layout

| Path | What |
|---|---|
| `extensions/localcode-ai/` | All AI features: model discovery, the language model provider and Auto routing, chat participants (ask, edit, agent, inline, terminal), workspace tools, Tab autocomplete, online providers, prompt refinement, image generation, the model installer |
| `extensions/localcode-ai/src/models/` | Model layer without VS Code dependencies (Ollama and OpenAI-compatible clients, tool-call parsing, model catalog, online providers, sharing protocol, power policy, secret detection, bandwidth trimming, savings, Learn mode); unit tested |
| `extensions/theme-localcode/` | The LocalCode Dark theme |
| `scripts/localcode/apply-localcode.py` | Every change to upstream VS Code files: branding, removing Copilot sign-in, Open VSX, disabling the agent host, the walkthrough, icons. Idempotent; run again after merging a newer VS Code |
| `scripts/localcode/make-icon.py` | Renders the app icon and all platform icon assets |
| `src/vs/workbench/contrib/chat/browser/widget/localCodeWorkingLogo.ts` | The animated LocalCode mark in chat |
| `resources/localcode/` | Generated icons |
| `docs/` | This documentation |

## Tests

```sh
pnpm exec gulp compile-extension:localcode-ai
cd extensions/localcode-ai
../../node_modules/.bin/mocha --ui tdd 'out/test/*.test.js'
```

## Updating to a newer VS Code

Merge the new upstream release, then run `python3 scripts/localcode/apply-localcode.py`. The script prints each file it changes and reports anything it could not find.
