# Troubleshooting and FAQ

## Troubleshooting

**"No local models" in the status bar.** Start Ollama (or LM Studio), then run **LocalCode: Refresh Local Models**. Install a model with **LocalCode: Install Local Model**.

**"LocalCode installs local models with Ollama, which is not running."** Install Ollama from [ollama.com/download](https://ollama.com/download), start it, and choose **Retry**.

**Chat answers are slow.** The first request after a while loads the model into memory (a few seconds). For faster answers choose a smaller model, or turn on free online models. Large models on computers without Apple silicon or a GPU run on the CPU and are slow.

**No Tab suggestions.** Check the status bar shows `Tab: <model>`. Install `qwen2.5-coder:1.5b` if you have no small code model. Suggestions appear after a short pause in typing; if your computer is slow, choose a smaller Tab model.

**The agent stopped before finishing.** Small models sometimes do. Reply *"continue"*, or use a larger model or Auto with online models.

**"<model> is at its free limit" or "busy".** Free online services limit requests. Wait a little, or choose **Auto**, which moves on to another model. If the message gives a date, the provider's free allowance for that model is used up until then; choose Auto or another model.

**Status bar says "offline".** LocalCode could not reach the online providers and is using local models. It checks again every minute and when the window regains focus.

**Something else.** Open the Output panel (`Cmd/Ctrl+Shift+U`) and choose **LocalCode** from the drop-down: it logs model discovery, which model answered, downloads and errors.

## FAQ

**Is LocalCode really free?** Yes. It is open source (MIT), uses free models, and has no paid plan. Free online providers have usage limits; local models have none.

**Is this Cursor?** No. LocalCode is an independent, open-source editor that works in a similar way (chat, agent, Tab autocomplete, inline edit). It is not affiliated with Cursor or Anysphere.

**Does it work offline?** Yes, with local models. With online models on, it switches to local models automatically when you go offline.

**Does my code leave my computer?** Not with local models. With free online models turned on, the code you share with chat is sent to the provider that answers. See [Privacy](privacy.md).

**Which model should I use?** Run **LocalCode: Install Local Model**; the ★ marks the best models for your computer. See [Models](models.md).

**Can I use my VS Code extensions and settings?** Extensions install from Open VSX, which has most popular extensions. Settings and keybindings work the same as in VS Code.

**I only have 8 GB of memory.** Use `qwen3:4b` or `qwen2.5-coder:3b` for chat and `qwen2.5-coder:1.5b` for Tab, and turn on free online models for harder tasks.
