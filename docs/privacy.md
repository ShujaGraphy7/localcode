# Privacy

LocalCode is private by default.

## Stays on your computer

- **Local models.** Chat, agent, inline edit, Tab autocomplete and prompt refinement with local models run entirely on your computer (Ollama, LM Studio or another server you configure). Your code is not sent anywhere.
- **Prompt refinement** and **Tab autocomplete** always use a model on your own computer, even when online models or shared computers are available.
- **Telemetry** is off. LocalCode is built from Code - OSS, which sends no usage data, and LocalCode adds none.
- **No account.** LocalCode has no sign-in and no GitHub Copilot integration.

## Update checks

LocalCode checks for new versions by downloading a small file from LocalCode's GitHub releases (when it starts and every few hours), and downloads an update from there when one is available. The request carries no code, prompts or account; GitHub sees your IP address, as with any download. Turn it off with **LocalCode Settings → General → Updates → Never** (`"update.mode": "none"`).

## Sent online — only when you turn it on

Free online models are **off** until you choose to use them. When they are on:

- When an **online model answers** (picked by Auto or by you), your prompt and the code included with it (the open file, attachments, files the agent reads, and your uncommitted changes for `/review` and `/commit`) go to that model's provider. Choose **Auto (Local)** to keep everything on your computer.
- **Free services may log requests.** Check each provider's terms before sending code you must keep private.
- **Generated images** send the image description to Pollinations.
- **Background checks** are small: model lists (at most once a day per provider) and DNS lookups to tell whether you're online. Keyed providers are only contacted after you add their key.

To keep everything local: choose **Local Only** when asked, or run **LocalCode: Turn Off Free Online Models**, or set `localcode.online.enabled` to `false`.

## Tools and downloads you choose

- **Reverse-engineering engines and the security scanner** download only when you click Install, from each project's official release (GitHub, NuGet, Microsoft's .NET downloads) or a mirror you set. Each download is checked against a hash shipped with LocalCode. The tools run on your computer; nothing about the files you analyze is sent anywhere.
- **The codebase index** is built and stored on your computer by a local embedding model. LocalCode refuses an embedding server on another computer unless you allow it (`localcode.codebase.allowRemoteEndpoint`).
- **Images** you paste go to the model you chose, like the rest of the message: they stay on your computer with a local model and go to the provider with an online model.
- **Web search** is off until you turn it on and agree. Then the agent's search words go to DuckDuckGo (or Wikipedia, MDN, Stack Exchange, or your SearXNG server) and pages it reads are downloaded from their sites. Your code is not sent; queries that look like secrets are refused.
- **MCP servers** you add run as programs on your computer, or connect to the service they belong to, and get what the agent sends them. Add servers you trust; the editor asks you to trust each one when it first starts.

## Project Check

- The scan runs on your computer and never runs anything from the project. Its settings can't be changed by a project's own settings.
- **AI review** uses only models on your computer, never online or shared models.
- **Known-vulnerability lookup (OSV)** is the only part that goes online, and only after you allow it (**Allow Once** or **Always Allow**; `localcode.projectCheck.osv`). It sends package names, versions and their ecosystem (npm, PyPI…) to Google's open-source vulnerability database at `api.osv.dev`, never code or file names. Private packages (from a file, a git URL, a workspace or a private registry) are never sent. It counts toward the daily data limit and is skipped when you are offline. Reset the permission with **Reset OSV Permission** in LocalCode Settings → Tools & MCP.
- The report is stored in LocalCode's storage for this folder on your computer.

## Shared computers (Classroom sharing)

- When you **use** a shared computer's model, your prompt and the code included with it go to that computer over your local network, not to the internet.
- Local network traffic is **not encrypted**. The join code controls who can connect, but others on the same network could see the content. Use sharing on networks you trust, such as your home, lab or office.
- When you **share**, other people's prompts are processed by the models on your computer. LocalCode only answers chat requests: other computers can't read your files, install or delete models, or use other parts of your model server.

## Secret guard

Before anything is sent to a free online model or a shared computer, Secret guard replaces API keys, private keys, tokens, passwords and `.env` values with `[REDACTED …]` (or asks first, if you choose). It also redacts prompts written to LocalCode's log. It can miss unusual secret formats, so still avoid sending code you must keep private to online models.

## Statistics

The savings meter and Learn-mode progress are stored only on your computer and are never sent anywhere. Turn the savings meter off with `localcode.savings.enabled`.

## Claude Code, Codex and paid API keys

- **Claude Code and Codex** are Anthropic's and OpenAI's own extensions. You sign in inside them; they send your code to their providers under their own terms, and LocalCode doesn't see your sign-in.
- **Your Anthropic or OpenAI API key**: when you use those models in LocalCode chat, your prompt and the code included go to Anthropic or OpenAI under your account, after Secret guard removes secrets. Requests are billed to you. LocalCode uses these models only when no local or free model can answer, and asks before each chat message that would use them.

## API keys

Keys you add in **Manage Free AI Providers** are stored in your operating system's secure storage (macOS Keychain, Windows Credential Manager, Linux Secret Service), not in settings files. Remove them from the same screen.

## Extensions

Extensions come from [Open VSX](https://open-vsx.org). Like in any editor, an extension you install can access your files; install only extensions you trust.
