# Reverse engineering

LocalCode can open compiled programs and libraries, explain them, and let the AI disassemble, decompile and check them with well-known free tools. It is meant for learning, for checking software you are allowed to analyze, and for security work.

**Only analyze files you have the right to analyze.** Running unknown programs is dangerous: use a virtual machine for anything you don't trust.

## Inspect a binary (no download needed)

Right-click an executable, library, app or wasm file in the Explorer and choose **Inspect Binary**, or run **LocalCode: Inspect Binary**. LocalCode reads the file itself (nothing is run) and shows:

- the file type: Windows PE (including .NET), Linux ELF, macOS Mach-O (including universal files), Android DEX/APK, Java class/JAR, iOS IPA, WebAssembly, Python `.pyc`, and archives;
- headers, sections and segments, imports and exports, linked libraries, code signature, hardening (ASLR, DEP/NX, PIE, RELRO, stack canaries), the debug path;
- strings (ASCII and UTF-16), entropy per section with packer hints, and embedded files (a signature scan that covers the common cases of binwalk);
- a hex view in pages (**LocalCode: Show Binary as Hex**; **Open in Hex Editor** when that extension is installed).

**Analyze Binary in Chat** (also in the right-click menu) opens the chat with `/re` and the file attached.

## `/re` — explanations for learning

Type `/re` in chat with a binary attached or open, then ask, for example, *"what does main do?"* or *"is this packed?"*. The answer follows a fixed structure: what the code is for, the calling convention and stack frame, a walk-through block by block (which register holds which variable), pseudo-C, anything suspicious, and a question to check yourself. Long functions are explained in parts. Choose **Step by Step** or **Short** in LocalCode Settings → Reverse Engineering.

In Learn mode, `/re` asks you to predict what code does before it explains, and adds reverse-engineering concepts to your learning progress. The read-only RE tools stay available in Learn mode, because studying decompiled code is the point.

## Engines (one-click downloads)

LocalCode Settings → **Reverse Engineering** lists the engines with their status and size. **Install** downloads one from its official release, checks its SHA-256 or SHA-512 hash and unpacks it into LocalCode's own folder; **Remove** deletes it again. Nothing downloads by itself: when the AI needs an engine that is missing, the chat shows an **Install (≈ size)** button. Tools you already have on your PATH (for example from Homebrew) are used instead when **Use Tools Already Installed** is on.

| Engine | Used for | License |
|---|---|---|
| **rizin** with the **Ghidra decompiler** (rz-ghidra) | Functions, disassembly, cross-references and decompiling native code (PE, ELF, Mach-O) to C. A rizin you installed yourself without rz-ghidra shows annotated disassembly instead | LGPL-3.0; Ghidra decompiler: Apache-2.0 |
| **jadx** (+ Java 21 runtime if needed) | Android APK/DEX and Java JAR/class → Java source | Apache-2.0 |
| **ILSpy** (+ .NET 8 runtime if needed) | .NET assemblies → C# | MIT |
| **WABT** | WebAssembly → text format and C | Apache-2.0 |
| **pycdc** | Python `.pyc` → Python source, with a bytecode listing (pycdas) when decompiling is incomplete. Newer Python versions are only partly supported | GPL-3.0 |
| **webcrack** | Bundled and minified JavaScript (webpack, browserify) → readable modules. Runs with LocalCode's own Node; the deobfuscation that runs the file's code is left out | MIT |
| **Frida** (frida-inject) | Dynamic analysis: runs a program with an instrumentation script (see below) | wxWindows Library Licence |
| **capa** | What a program can do (network, crypto, persistence…), mapped to MITRE ATT&CK | Apache-2.0 |
| **FLOSS** | Hidden and stack strings in Windows programs | Apache-2.0 |
| **YARA-X** with **YARA Forge** core rules | Known malware families and tools; or your own rules folder (`localcode.re.yaraRulesFolder`) | BSD-3-Clause; rules: see each rule |
| **Detect It Easy** | Compiler, packer and protector detection | MIT |
| **OpenGrep** with community rules | The security scan of your own code (see [Features](features.md#security-scan)) | LGPL-2.1 |

Notes per platform:

- **Intel Macs:** FLOSS has no Intel Mac build; install it with `pip install flare-floss` and LocalCode finds it.
- **Windows:** Defender may quarantine reverse-engineering tools. LocalCode explains this when it happens and never changes Defender settings.
- **Where downloads come from:** most engines come straight from their official releases. rizin with rz-ghidra, pycdc, webcrack, Frida and WABT for Intel Macs are built or repackaged from the official sources by LocalCode's public `re-tools` workflow and published on LocalCode's [re-tools release](https://github.com/ShujaGraphy7/localcode/releases/tag/re-tools-1); a weekly job downloads and checks every engine.

Every engine runs without a shell, with a clean environment, in an empty temporary folder, with a time limit (`localcode.re.timeoutSeconds`) and a cap on output (`localcode.re.maxOutputChars`); the file being analyzed is never run. Output from an analyzed file is passed to the AI as data, not instructions.

## Agent tools

| Tool | What it does | Needs |
|---|---|---|
| `#binaryInfo`, `#binaryStrings`, `#hexDump`, `#binaryScan` | The inspector above | nothing (also in untrusted folders) |
| `#reFunctions`, `#reDisassemble`, `#reDecompile`, `#reXrefs` | rizin | trusted folder, rizin |
| `#reDecompileFile` | jadx, ILSpy, WABT, pycdc or webcrack, chosen from the file type | trusted folder, the engine |
| `#reTriage` | Detect It Easy, capa, YARA-X and FLOSS together | trusted folder, the engines |
| `#reRunWithFrida`, `#reDebug` | Run a program under Frida or the CodeLLDB debugger | agent mode, trusted folder, **Dynamic Analysis** on |

The RE tools are offered automatically with `/re`, when a binary is attached or open, or when you ask about reverse engineering (`localcode.re.agentTools`: `auto`, `always` or `off`). **Analysis Depth** chooses between quick and full rizin analysis.

## Dynamic analysis (off by default)

Turn on **Dynamic Analysis** in LocalCode Settings → Reverse Engineering to let the agent run a program under Frida or debug it with CodeLLDB. Every run asks you first in a dialog that shows the program, its arguments and the full Frida script; auto-approve can't skip it. When the triage flagged the file, the dialog tells you to run it only in a virtual machine. The agent never chooses a running process to attach to.

On macOS, debugging needs the developer tools: run `xcode-select --install` and `DevToolsSecurity -enable`.

## MCP: Ghidra, radare2 and IDA Pro

**LocalCode: Add Reverse Engineering Tools (MCP)** (also LocalCode Settings → Tools & MCP → **Add RE Tools**) connects the agent to:

- **radare2** (free): needs radare2 and `r2pm -ci r2mcp`.
- **Ghidra** (free) through GhidraMCP: needs Ghidra with the GhidraMCP plugin running, Python with `pip install mcp requests`, and the `bridge_mcp_ghidra.py` file, which LocalCode asks you to pick.
- **IDA Pro** (paid) through ida-pro-mcp.

LocalCode checks what is missing and explains each step. It then opens the editor's own MCP install page, where you click **Install**; the server is added to your user MCP configuration and asks to be trusted the first time it starts. Its tools then appear in agent mode and with `/re`.
