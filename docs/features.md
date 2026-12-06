# Features

LocalCode builds on VS Code's chat, editor and terminal, and plugs in free models. All AI features live in the built-in `LocalCode AI` extension.

## Chat — `Cmd/Ctrl+L`

The chat panel on the right answers questions about your code.

- **Current file included.** When you haven't attached a file, the file in the active editor (and your selection) is sent as context, so *"explain this"* means the code on screen.
- **Attach more context** with `#` (files, folders, symbols) or by dragging files into the input.
- **Modes:** *Ask* answers questions (it can read and search files); *Agent* can also edit files and run commands.

## Agent

The agent completes tasks on its own:

- It **reads and searches** files, **edits** them, **creates** new files, and **runs terminal commands**. You approve every command before it runs.
- **Every edit is reviewable:** changes appear as a diff in the editor with **Keep** and **Undo**, per change or for the whole request.
- **It finishes multi-part requests.** After each edit the model sees the updated file; if it stops early it is asked to continue, and after changing files it checks its work against your request and fixes anything missing.
- **It doesn't guess file contents:** an edit to a file it hasn't read is refused once and the real content is returned, so edits match the file.

Settings: `localcode.agent.maxSteps` (default 25 tool calls per request).

## Inline edit — `Cmd/Ctrl+K`

Select code in the editor, press `Cmd/Ctrl+K` and describe the change. LocalCode rewrites the selection and shows a diff to accept or reject. With nothing selected, it inserts code at the cursor.

## Tab autocomplete

Ghost-text suggestions as you type; press `Tab` to accept.

- Uses a small, fast **fill-in-the-middle** model (by default the best small code model you have, such as `qwen2.5-coder:1.5b`).
- Tuned for speed: the model is kept loaded, suggestions stream and stop within the editor's time budget, so they appear while you type.
- Change the model from the status bar (`Tab: …`) or with `localcode.autocomplete.model`; turn it off with **LocalCode: Toggle Tab Autocomplete**.

## Auto model

Choose **Auto** in the model picker and LocalCode picks a model for every request:

- **Online and enabled:** the strongest free online model suited to the task. Agent and edit work, which needs many calls, goes to models without tight rate limits.
- **Offline:** your local models, automatically. The status bar shows `offline`.
- **Busy or rate limited:** the next model in line; a local model is always the last fallback.

While Auto is working, the progress line shows which model it picked.

## Prompt refinement

Before a request is answered, a local model of 7B or more rewrites it into a clearer prompt: grammar fixed, the open file named, compound requests split into steps. It never adds requirements, never answers the request, and is skipped when the request is very short or already detailed. If refinement takes longer than 5 seconds, the original request is used.

Settings: `localcode.promptRefinement.enabled`, `.model`, `.timeoutMs`.

## Image generation

With free online models on, ask the agent for images: *"Generate a 512x512 app icon of a blue rocket and save it as assets/icon.jpg."* The image is saved in your project.

- Without a key: Pollinations' keyless image model (one image every 45 seconds, small watermark).
- With a free Pollinations key: FLUX and other image models, no watermark (`localcode.online.imageModel`).

## Model installer and recommendations

**LocalCode: Install Local Model** lists free models that suit your computer, based on memory, free disk and chip, with the best one per role marked ★. Downloads go through Ollama, show in the status bar, and can be cancelled. A cancel is verified: LocalCode confirms the download stopped and the model was not installed. See [Models](models.md).

## Free provider manager

**LocalCode: Manage Free AI Providers** turns free online models on or off, shows each provider and its limits, opens the page to create a free key, and stores keys in your system keychain after checking them. See [Models](models.md).

## Look and feel

- **LocalCode Dark** theme with colors from the LocalCode logo and a visible keyboard focus ring.
- While a response is generated, the chat shows LocalCode's animated mark (static when reduced motion is on).

![LocalCode working indicator frames](images/working-logo.png)
