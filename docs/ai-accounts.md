# AI accounts: Claude Code, Codex and your own API keys

LocalCode works with free models out of the box. If you also have a Claude or ChatGPT account, or API keys, you can use them in two ways:

| | What you get | Where it runs | You pay |
|---|---|---|---|
| **Claude Code** and **Codex** (official extensions) | Anthropic's and OpenAI's own coding agents, each with its own chat | Their own panel in the side bar | Your Claude or ChatGPT plan (or as set up in the extension) |
| **API keys** (Anthropic, OpenAI) | Claude and GPT models inside LocalCode's own chat, agent, slash commands and Auto (if you choose) | LocalCode's chat | Per use, billed by Anthropic or OpenAI to your account |

Open everything from **AI Accounts**: the person button at the top of the chat panel, **LocalCode: AI Accounts** in the Command Palette, or the **Your AI Accounts** step of the setup guide.

## Claude Code and Codex

LocalCode installs the **official extensions** from Open VSX and opens them:

- **Claude Code**: Anthropic's official Claude Code extension. Run **LocalCode: Connect Claude Code**.
- **Codex**: OpenAI's official Codex extension. Run **LocalCode: Connect Codex**.

You sign in **inside each extension**, through Anthropic's or OpenAI's own sign-in, with your Claude or ChatGPT account. LocalCode never sees your sign-in or password. Each extension has its own chat panel in the side bar, its own settings and its own privacy terms; LocalCode's features (Learn mode, Secret guard, the savings meter) don't apply inside them.

Why not "sign in with Claude" directly in LocalCode's chat? Anthropic doesn't allow other apps to offer Claude account (Pro or Max) sign-in or to use subscription limits; the supported ways are Anthropic's own Claude Code, which you get through the official extension, or an API key.

## API keys in LocalCode chat

1. Create a key: [Anthropic Console](https://console.anthropic.com/settings/keys) or [OpenAI Platform](https://platform.openai.com/api-keys).
2. Add it in **AI Accounts** (or **LocalCode: Manage Free AI Providers** → **Your Own API Keys (Paid)**, or the setup guide). LocalCode checks the key and stores it in your system's secure storage (macOS Keychain, Windows Credential Manager, Linux Secret Service).
3. Claude or GPT models appear in the **Online Models** tab of the model picker, marked as using your key.

Good to know:

- **Billing.** Every request with these models is billed to your Anthropic or OpenAI account. LocalCode's savings meter doesn't count them as money saved.
- **Paid models are the last resort, and LocalCode asks first.** Auto uses local models first, then free online models, and a paid model only when none of those can answer. Before a chat message uses a paid model (from Auto or picked by you), LocalCode asks and suggests free models that can do the same task. An agent run asks once per message. To let Auto use only some of your paid models, tick them in **LocalCode: Choose Auto Models**. The question can be turned off with **Ask Before Using Paid Models** (`localcode.paidModels.confirm`).
- **Privacy.** Your prompt and the code included go to Anthropic or OpenAI. [Secret guard](features.md#secret-guard) removes keys and passwords first, and the [data limit](features.md#low-bandwidth-mode) applies.
- **Free online models are separate.** Adding a paid key doesn't turn on the free online models, and turning those off doesn't hide your paid models.
- To remove a key, open **AI Accounts** or **Manage Free AI Providers** and remove it.
