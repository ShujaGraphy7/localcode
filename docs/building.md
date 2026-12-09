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

`.github/workflows/release.yml` builds the macOS (Apple silicon and Intel) DMGs and the Windows setup and portable zip on GitHub's runners, then publishes them as a GitHub Release. To release:

1. Choose the version from what changed ([semantic versioning](https://semver.org); while in 0.x, new features raise the middle number, fixes the last).
2. Add a section to `CHANGELOG.md` headed `## vX.Y.Z — Short name of the main changes`. Its heading becomes the release title and its text the release notes, followed by `.github/release-notes.md` (downloads and first-start help).
3. Commit, then tag and push the tag:

```sh
git tag -a v0.2.0 -m "LocalCode v0.2.0"
git push github v0.2.0
```

Each build also attaches `update-<platform>.json` (the build's commit, the version, the download URL and its SHA-256). Installed LocalCode reads it from `releases/latest/download/`, so a release must be a full release, not a pre-release, to reach users. `apply-localcode.py` points VS Code's update service at this feed (`updateUrl`, `quality: release`); macOS uses the download-only update service because installing updates needs an Apple Developer ID.

### Windows code signing (SignPath Foundation)

The workflow can sign the Windows installer with SignPath Foundation's free certificate for open-source projects (see the [code signing policy](code-signing.md)). The signing steps are skipped until SignPath is set up:

1. Apply at [signpath.org/apply](https://signpath.org/apply). Turn on two-factor authentication on GitHub first; SignPath requires it for everyone on the team.
2. Once accepted, in SignPath: add the predefined **GitHub.com** trusted build system to the organization and link it to the project; create the project (slug `localcode`) with a signing policy (slug `release-signing`); and use this artifact configuration, since the workflow uploads the installer as a zipped GitHub artifact:

   ```xml
   <?xml version="1.0" encoding="utf-8"?>
   <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
     <zip-file>
       <pe-file path="LocalCode-*-windows-x64-setup.exe">
         <authenticode-sign/>
       </pe-file>
     </zip-file>
   </artifact-configuration>
   ```

3. In the GitHub repository settings: add the secret `SIGNPATH_API_TOKEN` (a SignPath user token with submitter rights) and the variable `SIGNPATH_ORGANIZATION_ID`. Set `SIGNPATH_PROJECT_SLUG` or `SIGNPATH_SIGNING_POLICY_SLUG` only if you used other slugs.
4. Replace the status line in [code-signing.md](code-signing.md) with the SignPath wording it shows.

From then on, each release's Windows job uploads the installer, waits up to two hours for you to approve the signing request in SignPath, and publishes the signed installer (the update feed's hash is computed after signing). The portable zip stays unsigned.

The workflow also writes the version (the tag without `v`) into `product.json` as `localCodeVersion`, which the About box shows; builds from source show "Development Build". The root `package.json` version stays at VS Code's version (extensions check compatibility against it).

or from the **Actions** tab (**Release → Run workflow**, with the tag). Packaging runs `gulp vscode-<platform>-<arch>-min`; `apply-localcode.py` removes the Copilot Chat extension from it. The apps are signed ad hoc only (no Apple Developer ID or Windows certificate), so users see a first-start warning; `.github/release-notes.md` explains how to open the app.

## Project layout

| Path | What |
|---|---|
| `extensions/localcode-ai/` | All AI features: model discovery, the language model provider and Auto routing, chat participants (ask, edit, agent, inline, terminal), workspace tools, Tab autocomplete, online providers, prompt refinement, image generation, the model installer |
| `extensions/localcode-ai/src/models/` | Model layer without VS Code dependencies (Ollama and OpenAI-compatible clients, tool-call parsing, model catalog, online providers, sharing protocol, power policy, secret detection, bandwidth trimming, savings, Learn mode); unit tested |
| `extensions/theme-localcode/` | The LocalCode Dark and LocalCode Light themes, generated from one palette by `scripts/localcode/make-themes.py` |
| `scripts/localcode/apply-localcode.py` | Every change to upstream VS Code files: branding, removing Copilot sign-in, Open VSX, disabling the agent host, the walkthrough, icons. Idempotent; run again after merging a newer VS Code |
| `scripts/localcode/make-icon.py` | Renders the app icon and all platform icon assets |
| `src/vs/workbench/contrib/chat/browser/widget/localCodeWorkingLogo.ts` | The animated LocalCode mark in chat |
| `src/vs/workbench/contrib/localCodeShell/` | The window shell: animation level (`lc-motion-*`), window-width classes, responsive side bars, and the styles of the calm design on top of VS Code's Modern UI |
| `src/vs/workbench/contrib/localCodeOnboarding/`, `localCodeSettings/`, `localCodeProjectCheck/` | The setup guide, LocalCode Settings and Project Check |
| `resources/localcode/` | Generated icons |
| `docs/` | This documentation |

## Tests

```sh
pnpm exec gulp compile-extension:localcode-ai
cd extensions/localcode-ai
../../node_modules/.bin/mocha --ui tdd 'out/test/*.test.js'
```

## Reverse-engineering tools manifest

`extensions/localcode-ai/re-tools.json` pins each downloadable engine: version, license, per-platform URL, size and SHA-256/SHA-512 hash, where the programs are inside the archive, and how to detect a copy already installed. A unit test (`reTools.test.ts`) validates it: HTTPS only, allowed hosts, hashes, sizes and a path for every program. To update an engine, change its version, URL, size and hash (take the hash from the release's published digest), then run the extension tests.

Engines without a usable upstream download (rizin with rz-ghidra, pycdc, webcrack, frida-inject, WABT for Intel Macs) are built by `.github/workflows/re-tools.yml`: run it manually (**Actions → RE tools → Run workflow**, input `tag`, e.g. `re-tools-2`). It publishes a prerelease that never becomes the latest release (the updater reads the latest one) with a `SHA256SUMS` file, then a verify job downloads every engine in `re-tools.json` on macOS (both chips) and Windows, checks its hash and runs it. The verify job also runs weekly.

## Updating to a newer VS Code

Merge the new upstream release, then run `python3 scripts/localcode/apply-localcode.py`. The script prints each file it changes and reports anything it could not find.
