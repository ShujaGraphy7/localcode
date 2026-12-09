# Getting started with LocalCode

This guide takes you from nothing to your first AI-assisted edit. LocalCode is free; everything below uses free software and free models.

## 1. What you need

- A computer with **8 GB of memory or more** (16 GB is comfortable for good chat models).
- About **5–20 GB of free disk** for models.
- **macOS**, **Windows** or **Linux**. LocalCode is tested on macOS (Apple silicon); Windows and Linux are supported but not yet tested.

## 2. Install Ollama

[Ollama](https://ollama.com) runs AI models on your computer. Download it from [ollama.com/download](https://ollama.com/download), install it and start it. You do not need to download models from the terminal: LocalCode can do that for you.

LocalCode also works with LM Studio, llama.cpp, vLLM, Jan, KoboldCpp, GPT4All or any OpenAI-compatible server. It finds them automatically when they run on their usual ports.

## 3. Download and install LocalCode

Download the installer for your computer from the **[latest release](https://github.com/ShujaGraphy7/localcode/releases/latest)**:

| Computer | File |
|---|---|
| Mac with Apple silicon (M1, M2, M3, M4…) | `LocalCode-…-mac-arm64.dmg` |
| Mac with an Intel chip | `LocalCode-…-mac-x64.dmg` |
| Windows PC | `LocalCode-…-windows-x64-setup.exe`, or the `.zip` to run without installing |

LocalCode isn't signed with a paid Apple or Microsoft certificate yet, so the first start shows a warning:

- **macOS:** drag LocalCode from the `.dmg` to **Applications** and open it. When macOS says it can't verify the app, go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app "is damaged", run `xattr -cr /Applications/LocalCode.app` in Terminal once.
- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.

### Or build from source

On Linux, or to change LocalCode itself, build it from source. Follow [Building from source](building.md); in short:

```sh
git clone https://github.com/ShujaGraphy7/localcode.git
cd localcode
pnpm install --filter '!copilot-chat' --filter '!@vscode/chat-lib'
pnpm run compile
./scripts/code.sh            # Windows: scripts\code.bat
```

## 4. First start: Set Up LocalCode

When LocalCode opens for the first time, the **setup guide** opens over the window. It takes about a minute; every step can be skipped, and you can open it again any time with **LocalCode: Set Up LocalCode** or the **Personalize LocalCode** step on the Welcome page.

1. **Welcome and language.** Choose the language for AI explanations: English, Urdu, Hindi, Bengali, Arabic, Spanish and more. Code stays in English.
2. **Theme.** Pick LocalCode Dark, LocalCode Light or another theme; it changes as you click, so you can compare. More options, such as following your computer's dark/light mode, are in LocalCode Settings → [Appearance](appearance.md).
3. **AI models.** Turn free online models on (your prompts and shared code are then sent to the free providers; the guide shows exactly what that means) or keep everything local. Install a recommended model for your computer and watch the download right in the guide. If Ollama isn't running yet, the guide links to the download and checks again.
4. **Your AI accounts (optional).** Connect Claude Code or Codex (official extensions; sign in with your Claude or ChatGPT account inside them), or add your own Anthropic or OpenAI API key ([AI accounts](ai-accounts.md)).
5. **Your computer.** Battery and heat mode (**Auto** is recommended), and, if you use online models, low-bandwidth mode with an optional daily data limit.
6. **How you want help.** **Normal** answers, or **Learn mode**, which gives hints instead of finished code ([Learn mode](learn-mode.md)).
7. **Classroom sharing (optional).** Share this computer's models and get a join code, or join a computer nearby ([Classroom sharing](classroom.md)).
8. **Shortcuts.** The keys worth knowing: `Cmd/Ctrl+L` chat, `Cmd/Ctrl+I` agent, `Cmd/Ctrl+K` inline edit, `Tab` autocomplete, and `/` commands. **Finish** opens the chat.

Choices are saved as you make them, so closing the guide early keeps what you picked. Change anything later in Settings (search for `localcode`).

## 5. Install models

Open the Command Palette (`Cmd+Shift+P` on macOS, `Ctrl+Shift+P` on Windows and Linux) and run **LocalCode: Install Local Model**.

![Install Local Model](images/install-models.jpg)

- The title shows your computer's memory and free disk.
- **★** marks the best model for your computer in each group: one for **Chat and Agent**, one for **Tab autocomplete**. Install both.
- Each model says whether it **runs well**, **fits but may be slow**, or is **too large**.
- **Another Ollama model…** installs any model from [ollama.com/library](https://ollama.com/library).
- **Search Hugging Face…** installs any GGUF model from [huggingface.co](https://huggingface.co), and **Uncensored / abliterated models…** jumps straight to those. See [Models from Hugging Face](models.md#models-from-hugging-face).

The download shows as a small entry in the status bar with its percentage. Hover it for a **Cancel** link, or click it to see the size downloaded and the speed; it disappears when the download finishes.

![Download progress in the status bar](images/download-status.jpg)

## 6. Your first chat

1. Open a project folder (**File > Open Folder**).
2. Open a file and press **`Cmd/Ctrl+L`** to open chat.
3. Ask something about the file, for example *"Explain what this file does."* The open file is included automatically.

## 7. Let the agent make changes

1. In the chat input, switch the mode to **Agent**.
2. Ask for a change, for example *"Add input validation to the signup form and show an error message."*
3. LocalCode reads the relevant files, edits them and runs commands if needed (you approve each command).
4. Review each edit in the editor and choose **Keep** or **Undo**.

## 8. Tab autocomplete

Start typing code. Grey ghost text appears with a suggestion; press **`Tab`** to accept it. The status bar shows which model Tab uses (`Tab: qwen2.5-coder:1.5b`). Click it to change the model.

## 9. Choose a model

The model picker sits below the chat input. **Auto** (recommended) uses your local models first, free online models when no local one can answer, and your paid API keys only after asking you; **Auto (Local)** keeps everything on your computer, and **Auto (Online)** uses only free online models. You can also pick a specific local model, a free online model from the **Online Models (free)** tab, or a model from the **Shared Computers** tab.

Tip: type `/` in chat for quick commands such as `/explain`, `/fix` and `/tests`, and use the buttons under each answer for the next step.

![Model picker](images/model-picker.jpg)

## Next steps

- [Features](features.md) — everything LocalCode can do
- [LocalCode Settings](features.md#localcode-settings) — every option on one page: the gear at the top right → **LocalCode Settings**, or `Cmd/Ctrl+Shift+J`
- [Models](models.md) — free online providers, keys and how Auto chooses
- [Privacy](privacy.md) — what leaves your computer, and when
- [Learn mode](learn-mode.md) — the AI tutor for students
- [Classroom sharing](classroom.md) — use a stronger computer's models over your network
