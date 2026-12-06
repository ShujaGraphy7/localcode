# Privacy

LocalCode is private by default.

## Stays on your computer

- **Local models.** Chat, agent, inline edit, Tab autocomplete and prompt refinement with local models run entirely on your computer (Ollama, LM Studio or another server you configure). Your code is not sent anywhere.
- **Prompt refinement** always uses a local model, even when online models are on.
- **Telemetry** is off. LocalCode is built from Code - OSS, which sends no usage data, and LocalCode adds none.
- **No account.** LocalCode has no sign-in and no GitHub Copilot integration.

## Sent online — only when you turn it on

Free online models are **off** until you choose to use them. When they are on:

- When an **online model answers** (picked by Auto or by you), your prompt and the code included with it (the open file, attachments, files the agent reads) go to that model's provider.
- **Free services may log requests.** Check each provider's terms before sending code you must keep private.
- **Generated images** send the image description to Pollinations.
- **Background checks** are small: model lists (at most once a day per provider) and DNS lookups to tell whether you're online. Keyed providers are only contacted after you add their key.

To keep everything local: choose **Local Only** when asked, or run **LocalCode: Turn Off Free Online Models**, or set `localcode.online.enabled` to `false`.

## API keys

Keys you add in **Manage Free AI Providers** are stored in your operating system's secure storage (macOS Keychain, Windows Credential Manager, Linux Secret Service), not in settings files. Remove them from the same screen.

## Extensions

Extensions come from [Open VSX](https://open-vsx.org). Like in any editor, an extension you install can access your files; install only extensions you trust.
