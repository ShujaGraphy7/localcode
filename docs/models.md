# Models

LocalCode runs on **local models** (on your computer, private, offline) and optionally on **free online models**. Everything here is free.

## Local models

### Installing

Run **LocalCode: Install Local Model** from the Command Palette. LocalCode needs [Ollama](https://ollama.com/download) running; if it isn't, it offers the download page.

The list is tailored to your computer:

| Rating | Meaning |
|---|---|
| ★ recommended | The best model in its group that runs comfortably here |
| Runs well | Fits comfortably in memory |
| Fits, but may be slow | Fits, but leaves little memory for other apps |
| Too large | Needs more memory than this computer has |
| Not enough disk | Free disk space is too low |

A model needs roughly 1.25× its download size in memory plus about 1 GB. Apple silicon Macs share memory with the GPU and run larger models well (up to about 70% of memory comfortably); other computers about 60%, and large models there run on the CPU, which is slower.

### Deleting models

Run **LocalCode: Delete Local Model**, or click **Delete** next to a model in **LocalCode Settings → Models**. LocalCode asks first and says how much disk space the model frees; you can install it again later. Deleting your Tab autocomplete model makes LocalCode pick another one, and a deleted model is removed from the models Auto may use. Only models installed with Ollama can be deleted from LocalCode; delete LM Studio models in LM Studio.

### Models from Hugging Face

Run **LocalCode: Install Model from Hugging Face**, or choose **Search Hugging Face…** in **Install Local Model** or in the setup guide's models step. Ollama downloads the model straight from Hugging Face.

1. **Search** with any words (`qwen coder`, `llama 3.2 3b`), or paste a link such as `https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF` or just `user/repo`. Results are repos with GGUF files, most downloaded first.
2. **Choose a size.** Each quantization (`Q4_K_M`, `Q5_K_M`, `Q8_0`…) shows its download size and whether it runs well on this computer, rated as above. ★ marks the best fit, usually `Q4_K_M`. Smaller sizes use less memory; larger ones answer a little better.
3. The model installs as `hf.co/<user>/<repo>:<size>` and appears in the chat model picker like any other Ollama model.

**Uncensored / abliterated models.** The **Uncensored / abliterated** shortcut searches for models whose refusal training was removed ("abliterated"), so they answer requests other models decline. They are marked **Uncensored** in the results. You are responsible for how you use them.

Limits:

- Only **GGUF** files can be installed, since Ollama runs GGUF. For a model published only as safetensors, search for a GGUF version of it (uploaders such as bartowski, unsloth, mlabonne and huihui-ai publish them for most popular models).
- **Split files:** Ollama can't yet download models split into several files (`-00001-of-00003.gguf`, often one folder per size). Repos that only have split sizes are marked **Split Files Only**, listed last and can't be chosen; search for another upload of the same model, since many uploaders offer single-file sizes.
- **Not models:** files such as vision add-ons (`mmproj`), speculative-decoding heads (`mtp-…`) and control vectors (`…refusal-direction…`) aren't offered as sizes.
- **Gated repos** (marked **Needs Access**) usually can't be downloaded by Ollama.
- Fine-tunes may not support tool calling. Agent mode then falls back to tools written as text, which works less reliably.

### Recommended free models

| Model | Size | Use | Good for |
|---|---|---|---|
| `qwen3-coder:30b` | 18.6 GB | Chat & Agent | 32 GB+ machines; strongest local coding agent |
| `devstral:24b` | 14.3 GB | Chat & Agent | 24–32 GB; agentic coding |
| `gpt-oss:20b` | 13.8 GB | Chat & Agent | 24 GB+; reasoning and tools |
| `qwen3:14b` | 9.3 GB | Chat & Agent | 16–18 GB |
| `qwen2.5-coder:14b` | 9.0 GB | Chat & Agent | 16–18 GB |
| `qwen3:8b` | 5.2 GB | Chat & Agent | 12–16 GB |
| `qwen2.5-coder:7b` | 4.7 GB | Chat & Agent | 8–16 GB |
| `qwen3:4b` | 2.5 GB | Chat & Agent | 8 GB |
| `qwen2.5-coder:3b` | 1.9 GB | Chat or Tab | 8 GB |
| `qwen2.5-coder:1.5b` | 1.0 GB | Tab | most machines |
| `starcoder2:3b`, `codegemma:2b` | ~1.6 GB | Tab | alternatives |
| `qwen2.5-coder:0.5b` | 0.4 GB | Tab | low-memory machines |

### Other local runtimes

LocalCode finds these automatically on their default ports: Ollama `11434`, LM Studio `1234`, llama.cpp `8080`, vLLM `8000`, Jan `1337`, KoboldCpp `5001`, GPT4All `4891`. Add others, such as a GPU box on your network, with `localcode.endpoints`:

```json
"localcode.endpoints": [
  { "kind": "openai-compatible", "baseUrl": "http://192.168.1.20:8080", "label": "GPU box" }
]
```

New servers and new models appear within 30 seconds, or when the window regains focus. Models smaller than 0.5B parameters are hidden from the chat model picker (they are too small to chat), but can still be used for Tab.

### Embedding models (codebase search)

Codebase search uses a small embedding model that turns code into numbers it can compare; it doesn't chat and isn't shown in the model picker. **LocalCode: Set Up Codebase Search** recommends one for your computer: `nomic-embed-text` (274 MB, recommended), `qwen3-embedding:0.6b` (best quality, 16 GB or more), `embeddinggemma` or `all-minilm` (46 MB, for slow connections). Any embedding model served by Ollama or an OpenAI-compatible server on this computer works; choose it with `localcode.codebase.embeddingModel`.

### Vision models (images in chat)

To ask about screenshots and pictures, use a model that can see images: for example `qwen2.5vl`, `gemma3` (4B and larger), `llama3.2-vision`, `llava` or `minicpm-v`. LocalCode recognizes them from Ollama's model details and from their names.

## Free online models

Off until you turn them on (LocalCode asks once, or use **LocalCode: Manage Free AI Providers**). When on, your prompts and the code you share with chat are sent to the provider of the model that answers.

| Provider | Account | What you get (free) |
|---|---|---|
| **Pollinations** | none, or a free key | Without a key: one model, about one request at a time; images one per 45 s with a watermark. With a free key: dozens of top models (GPT, DeepSeek, Kimi, GLM, Grok, Nemotron) and FLUX images without a watermark, from a free credit balance |
| **OVHcloud AI Endpoints** | none | Off by default: without an account OVHcloud now allows only one request per model per year |
| **OpenRouter** | free key | About 15 free models, about 50 requests per day |
| **Groq** | free key | Very fast open models, per-minute and daily limits |
| **Google Gemini** | free key | Gemini Flash and Pro, per-minute and daily limits |

Free services change their models and limits without notice. LocalCode handles that: model lists refresh in the background (at most once a day, a few hundred bytes when nothing changed), and busy or rate-limited models are skipped. To turn a provider off or back on, choose it in **LocalCode: Manage Free AI Providers**.

### Adding a free key

1. Run **LocalCode: Manage Free AI Providers**.
2. Choose a provider and click **Get a free key** (opens the provider's page). Sign up and create a key.
3. Back in LocalCode choose **Paste a key**. The key is checked with the provider and saved in your system keychain (never in settings files).

![Free AI providers](images/providers.jpg)

## Auto, online and offline

There are three Auto modes: **Auto** (local and shared models first, then free online models, then your paid API keys after you confirm), **Auto (Local)** (this computer and shared computers only) and **Auto (Online)** (free online models only). Choose the models each may use with **LocalCode: Choose Auto Models**; see [Auto models](features.md#auto-models).

With **Auto** selected in the model picker:

- **Online:** the strongest suitable free online model; agent and edit work avoids providers that allow only a request or two per minute.
- **Offline:** local models only. LocalCode notices with a cheap DNS check (every minute, on window focus, and right after a network error), so there is no waiting for timeouts. The status bar shows `offline`.
- **Back online:** online models return automatically.
- **Busy:** the next model is tried; local models are always the last fallback.

If you pick an online model directly while offline, LocalCode tells you to choose Auto or a local model.
