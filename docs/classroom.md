# Classroom sharing: use a stronger computer's models

Good coding models need 16–32 GB of memory, but many laptops have 8 GB. If one computer in your lab, hostel, office or home has more memory or a good GPU, it can **share its local models** with the other LocalCode computers on the same Wi-Fi or network. Everyone gets answers from the bigger models, for free, without internet.

- Works on the local network only. Nothing goes to the internet.
- The sharing computer chooses to share and gives out a **join code**; only people with the code can connect.
- LocalCode finds sharing computers automatically. If your network blocks that, you can type the address.
- Auto spreads requests across sharing computers and uses another one, or your own models, when one is busy.

## Share your computer's models (host)

1. Install models on the stronger computer (**LocalCode: Install Local Model**). Bigger models such as `qwen3:14b` or `qwen3-coder:30b` are what make sharing worthwhile.
2. Run **LocalCode: Share This Computer's Models** and confirm (or choose **Share** in the classroom step of the setup guide).
3. LocalCode shows a **join code** such as `K7P-4QD`. Click **Copy Code** and give it to the people who should connect (write it on the board, send it in your class chat).
4. The status bar shows `$(broadcast)` while sharing. Hover it to see the code and how many computers are using it.

The first time, your operating system may ask whether LocalCode may accept incoming network connections. Choose **Allow** (on Windows, allow it on **Private** networks).

Sharing stays on after you restart LocalCode, with the same code, until you run **LocalCode: Stop Sharing**. Each time you start sharing yourself, LocalCode makes a **new code**, so codes given out earlier (for example to last term's class) stop working. Computers that enter a wrong code 10 times in a row are blocked for a while.

Only models served by this computer (Ollama, LM Studio and other servers on `127.0.0.1`) are shared. Servers you added elsewhere in `localcode.endpoints`, such as another machine or a paid API, are never shared.

Shared Ollama models answer with Ollama's default context window. For agent work on large projects, give the host a longer one by starting Ollama with `OLLAMA_CONTEXT_LENGTH=16384` (or set it in Ollama's settings), if the host has the memory.

The host answers up to two requests at the same time (`localcode.share.maxConcurrent`); others wait in a short queue. Your own LocalCode on the host is not slowed by the queue.

## Use a shared computer (client)

1. When a sharing computer is on the same network, the status bar shows `1 shared computer nearby`.
2. Run **LocalCode: Join Shared Computer** (or choose **Join** in the classroom step of the setup guide), pick the computer and enter the join code.
3. Its models appear in the **Shared Computers** tab of the chat model picker. **Auto** uses them too, and the chat shows `Auto: qwen3:14b (shared from Lab-PC)`.

If the computer is not listed (some school and office networks block discovery), choose **Enter address manually…** and type the host's address, for example `192.168.1.20` (the host can find it in its network settings).

To stop using a computer, run **LocalCode: Leave Shared Computer**.

If the sharing computer gets a new network address (after a restart of the router, for example), run **LocalCode: Join Shared Computer** again and re-enter the code. LocalCode doesn't follow a new address on its own, because anyone on the network could pretend to be the sharing computer.

Tab autocomplete and prompt refinement always use your own computer's models, because they need to be instant.

## Privacy

- Your prompt and the code you share with chat go to the sharing computer, over your local network. They are not sent to the internet.
- Traffic on the local network is not encrypted. The join code controls who can connect but does not hide the content from others on the same network. Don't use sharing on networks you don't trust.
- [Secret guard](features.md#secret-guard) removes API keys and passwords before a request goes to a shared computer.
- The sharing computer only answers chat requests. It cannot install or delete models, and other computers cannot read its files.
- In Learn mode, LocalCode only runs the tools offered for the request, so a model (shared or not) can't edit files or run commands.

## Troubleshooting

- **"No shared computer nearby."** Both computers must be on the same network, and the host must be sharing. Guest Wi-Fi and some school networks isolate devices; try **Enter address manually…** or a phone hotspot.
- **"Wrong join code."** Codes ignore case and dashes; ask the host to check the code in its status bar.
- **The host can't be reached.** Allow LocalCode in the host's firewall, and check that nothing else uses port 47610 (change it with `localcode.share.port`; clients then enter `address:port`).
- **"<computer> is busy."** It is answering other computers. Choose Auto, which moves on to another model, or ask the host to raise `localcode.share.maxConcurrent` if it has the memory.
