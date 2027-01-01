# Troubleshooting and FAQ

## Troubleshooting

**The agent only browses folders, or answers without editing files.** Check the following:
- Use **Agent** mode. Ask mode only answers questions and never changes files.
- Trust the folder (**Workspaces: Manage Workspace Trust**). In an untrusted folder the agent can only read.
- Keep **Smart Start** on (`localcode.agent.smartStart`), so the agent gets a project map and the related files before its first step instead of listing folders one at a time.
- Keep **Turn Code in Replies into Edits** on (`localcode.agent.applyCodeBlocks`) for small models that write code in the reply instead of editing.
- Attach the file with `#` if you know where the change goes.

**Helper agents aren't faster.** On one local Ollama, helpers share the same model, so their requests mostly take turns. Let Ollama answer several requests at once by setting `OLLAMA_NUM_PARALLEL` (for example `2`, if you have the memory) and restarting Ollama. For truly parallel helpers, use a model shared by another computer on your network or turn on free online models. Helpers never use paid models.

**"No local models" in the status bar.** Start Ollama (or LM Studio), then run **LocalCode: Refresh Local Models**. Install a model with **LocalCode: Install Local Model**.

**"LocalCode installs local models with Ollama, which is not running."** Install Ollama from [ollama.com/download](https://ollama.com/download), start it, and choose **Retry**.

**"Ollama chat failed (500): … An existing connection was forcibly closed" or "… ran out of memory".** Ollama's process for the model stopped, almost always because the computer ran out of memory (the chat model, the Tab model and the context window all need room). LocalCode retries once with half the context window and keeps the smaller one for that model until you restart LocalCode. If it still fails: close other apps, choose a smaller chat model (★ in **LocalCode: Install Local Model** marks what fits), or lower **Context Length** in LocalCode Settings (`localcode.contextLength`, e.g. `8192`). Updating Ollama also helps.

**Windows: "Failed to install Visual Studio Code update", then "The extension 'vscode.localcode-ai' cannot be installed because it was not found".** Updating from LocalCode v0.2.3 or earlier could fail halfway and leave the install broken (fixed in v0.2.5). Close LocalCode, download the latest `…-windows-x64-setup.exe` from the [releases page](https://github.com/ShujaGraphy7/localcode/releases/latest) and run it; your settings, chats and models are kept. The update log is in `%TEMP%\vscode-inno-updater-*.log`. If an antivirus asks about LocalCode's updater, allow it.

**Chat answers are slow.** The first request after a while loads the model into memory (a few seconds). For faster answers choose a smaller model, or turn on free online models. Large models on computers without Apple silicon or a GPU run on the CPU and are slow.

**No Tab suggestions.** Check the status bar shows `Tab: <model>`. Install `qwen2.5-coder:1.5b` if you have no small code model. Suggestions appear after a short pause in typing; if your computer is slow, choose a smaller Tab model.

**The agent stopped before finishing.** Small models sometimes do. Reply *"continue"*, or use a larger model or Auto with online models.

**"<model> is at its free limit" or "busy".** Free online services limit requests. Wait a little, or choose **Auto**, which moves on to another model. If the message gives a date, the provider's free allowance for that model is used up until then; choose Auto or another model.

**Status bar says "offline".** LocalCode could not reach the online providers and is using local models. It checks again every minute and when the window regains focus.

**"Today's data limit for online models is used up."** You set a daily limit in low-bandwidth mode (`localcode.lowBandwidth.dailyLimitMB`). Local and shared models keep working; the limit resets at midnight. Raise or remove the limit in Settings.

**LocalCode switched to a smaller model.** Battery and heat mode saves power on battery, when memory is low or when the computer is hot (the status bar shows a lightning icon and the reason). Plug in, or set `localcode.powerSaving` to `off`. A model you pick yourself in the model picker is never changed.

**A shared computer doesn't show up, or can't be reached.** See [Classroom sharing](classroom.md#troubleshooting): same network, firewall, or enter the address manually.

**The answer only gives hints.** Learn mode is on (graduation cap in the status bar). Turn it off with **LocalCode: Toggle Learn Mode**.

**I see `[REDACTED …]` in what the model received.** Secret guard removed a key or password before sending to an online model or shared computer. If it removed something that isn't a secret, set `localcode.secretGuard` to `ask`.

**Windows: an RE tool disappears or "access is denied" after installing it.** Microsoft Defender sometimes quarantines reverse-engineering tools because malware analysts use them. Open Windows Security → Protection history, and restore the file if you trust it (it was checked against the official hash), or exclude LocalCode's tools folder. LocalCode never changes Defender settings.

**macOS: the debugger doesn't start.** Install the developer tools with `xcode-select --install` and allow debugging with `sudo DevToolsSecurity -enable`.

**Web search says it couldn't search DuckDuckGo.** DuckDuckGo sometimes shows a "are you a robot" check to automated searches. LocalCode then searches Wikipedia, MDN and Stack Overflow instead. For full web results, run your own [SearXNG](https://docs.searxng.org) and set `localcode.webSearch.provider` to `searxng`.

**Codebase search says "not set up".** It needs an embedding model: run **LocalCode: Set Up Codebase Search**. If Ollama isn't running the index waits; start Ollama and it continues.

**The model ignored my image.** The chosen model can't see images. Choose a vision model (see [Models](models.md#vision-models-images-in-chat)).

**Project Check didn't appear when I opened a folder.** It only appears the first time a folder with at least 20 code files is opened, while the folder is not trusted yet, and not if you turned on VS Code's own trust prompt (`security.workspace.trust.startupPrompt`) or turned off workspace trust. Run **LocalCode: Check This Project** any time, or lower `localcode.projectCheck.minCodeFiles`.

**Project Check says the vulnerability lookup was skipped.** It needs your permission (choose **Allow Once** or **Always Allow** in the scan window or report), an internet connection, and data left under the daily limit.

**Project Check flags something that is fine.** Choose **Ignore** on the finding; it stays ignored for this folder. Single signals (a script that only runs a build tool, a file that only makes web requests) are shown as information, not warnings. A package name close to a popular one may be a real, different package: check the name on its registry.

**Project Check is slow on a very large repository.** It reads at most `localcode.projectCheck.maxFiles` files and stops the harm check after `timeBudgetSeconds`; the report says when it stopped early. Choose **See Results Now** while OpenGrep and the AI review keep running.

**Something else.** Open the Output panel (`Cmd/Ctrl+Shift+U`) and choose **LocalCode** from the drop-down: it logs model discovery, which model answered, downloads and errors.

## FAQ

**Which version do I have?** **Help → About** (on macOS **LocalCode → About LocalCode**): the first line is the LocalCode version. Copy it into bug reports.

**Is LocalCode really free?** Yes. It is open source (MIT), uses free models, and has no paid plan. Free online providers have usage limits; local models have none.

**Is this Cursor?** No. LocalCode is an independent, open-source editor that works in a similar way (chat, agent, Tab autocomplete, inline edit). It is not affiliated with Cursor or Anysphere.

**Does it work offline?** Yes, with local models. With online models on, it switches to local models automatically when you go offline.

**Does my code leave my computer?** Not with local models. With free online models turned on, the code you share with chat is sent to the provider that answers. See [Privacy](privacy.md).

**Which model should I use?** Run **LocalCode: Install Local Model**; the ★ marks the best models for your computer. See [Models](models.md).

**Can I use my VS Code extensions and settings?** Extensions install from Open VSX, which has most popular extensions. Settings and keybindings work the same as in VS Code.

**Can a school lab share one strong computer?** Yes, see [Classroom sharing](classroom.md).

**Can I get explanations in Urdu, Hindi, Arabic or another language?** Yes: choose it during **LocalCode: Set Up LocalCode** or with `localcode.explanationLanguage`. Code stays in English.

**I only have 8 GB of memory.** Use `qwen3:4b` or `qwen2.5-coder:3b` for chat and `qwen2.5-coder:1.5b` for Tab, and turn on free online models for harder tasks.
