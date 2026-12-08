# Changelog

LocalCode's versions follow [semantic versioning](https://semver.org): while in 0.x, new features raise the middle number (0.1.0 → 0.2.0) and fixes the last (0.2.0 → 0.2.1). The release workflow uses each heading as the release title and the text below it as the release notes. LocalCode is based on VS Code 1.149.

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
