LocalCode is a free AI code editor that runs AI models on your own computer. Download the file for your computer below.

| Computer | Download |
|---|---|
| Mac with Apple silicon (M1, M2, M3, M4…) | `LocalCode-…-mac-arm64.dmg` |
| Mac with an Intel chip | `LocalCode-…-mac-x64.dmg` |
| Windows PC | `LocalCode-…-windows-x64-setup.exe` (or the `.zip` to run without installing) |

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip: Apple M…" means Apple silicon.

## First start

LocalCode isn't signed with a paid Apple or Microsoft certificate yet, so your computer warns you the first time.

**macOS:** open the `.dmg` and drag **LocalCode** to **Applications**. Open it once; when macOS says it can't verify the app, open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. If macOS says the app "is damaged", run this once in Terminal:

```sh
xattr -cr /Applications/LocalCode.app
```

**Windows:** run the setup. If SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.

Then install [Ollama](https://ollama.com/download) (free) to run models locally. LocalCode's setup guide walks you through the rest. See the [getting started guide](https://github.com/ShujaGraphy7/localcode/blob/main/docs/getting-started.md).
