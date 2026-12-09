/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: data-only catalog of line rules for code that could harm the computer (no vscode import).
// Every pattern is linear: no nested quantifiers, and every `[^\n]` run is bounded.

import { FindingCategory, FindingConfidence, ProjectSeverity } from './projectReport';

/** What a matched line tells about the file; composite rules combine these. */
export type HarmSignal =
	| 'download' | 'exec' | 'network' | 'exfil' | 'sensitiveRead' | 'envHarvest' | 'decode' | 'dynamicCode'
	| 'obfuscated' | 'persistence' | 'tamper' | 'reverseShell' | 'miner';

/** A rule matched against each line (capped at 4k characters) of a file. */
export interface HarmRule {
	readonly id: string;
	readonly category: FindingCategory;
	readonly severity: ProjectSeverity;
	readonly confidence: FindingConfidence;
	/** Linear regex; a named group `hit` marks the part to highlight (the whole match otherwise). */
	readonly pattern: RegExp;
	/** Lower-case literals; the rule runs only on files containing at least one of them. */
	readonly hints: readonly string[];
	/** Only files whose relative path matches. */
	readonly paths?: RegExp;
	/** The match is ignored when its line also matches this. */
	readonly unless?: RegExp;
	readonly signals: readonly HarmSignal[];
	/** Contributes signals only; never a finding of its own. */
	readonly signalOnly?: true;
	readonly title: string;
	readonly what: string;
	readonly how: string;
	readonly fix?: string;
	readonly cwe?: string;
}

/** Raises a finding when one file has all of `all` (and one of `anyOf`) from at least two different rules. */
export interface CompositeRule {
	readonly id: string;
	readonly all: readonly HarmSignal[];
	readonly anyOf?: readonly HarmSignal[];
	/** Composite rules this one replaces when both fire in the same file. */
	readonly supersedes?: readonly string[];
	readonly category: FindingCategory;
	readonly severity: ProjectSeverity;
	readonly confidence: FindingConfidence;
	readonly title: string;
	readonly what: string;
	readonly how: string;
	readonly fix?: string;
	readonly cwe?: string;
}

const JS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
const PY = /\.pyw?$/i;
const PHP = /\.(?:php\d?|phtml)$/i;

const REVIEW = 'Don\'t run or trust this project until you know why this code is here. Remove it if it isn\'t needed.';

export const HARM_RULES: readonly HarmRule[] = [
	// Downloading and running code.
	{
		id: 'harm.download.pipeShell', category: 'malicious', severity: 'high', confidence: 'medium',
		pattern: /\|(?<=\b(?:curl|wget)\b[^|\n]{0,200}\|)[ \t]*(?:sudo[ \t]+)?(?<hit>(?:ba|z|da|k)?sh|python[23]?|node|perl|ruby)\b/i,
		hints: ['curl', 'wget'], signals: ['download', 'exec'],
		title: 'Downloads a script and runs it',
		what: 'Downloads a script from the internet and pipes it straight into a shell or interpreter.',
		how: 'Whatever the server sends runs with your permissions, without being saved or checked first. The server can change it at any time.',
		fix: 'Download the script, read it, pin its version or checksum, then run it yourself.', cwe: 'CWE-494',
	},
	{
		id: 'harm.download.shellSubstitution', category: 'malicious', severity: 'high', confidence: 'medium',
		pattern: /\b(?:ba|z)?sh\b[ \t]{1,4}(?:-c[ \t]+["']?\$\(|<\()[ \t]*(?:curl|wget)\b/i,
		hints: ['curl', 'wget'], signals: ['download', 'exec'],
		title: 'Downloads a script and runs it',
		what: 'Runs the output of `curl` or `wget` as a shell script.',
		how: 'Whatever the server sends runs with your permissions, without being saved or checked first.',
		fix: 'Download the script, read it, pin its version or checksum, then run it yourself.', cwe: 'CWE-494',
	},
	{
		id: 'harm.download.powershellIex', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\b(?:iex|invoke-expression)\b[^\n]{0,100}\b(?:downloadstring|downloaddata|invoke-webrequest|invoke-restmethod|iwr|irm|net\.webclient)\b|\b(?:downloadstring|invoke-webrequest|invoke-restmethod|iwr|irm)\b[^\n|]{0,100}\|[ \t]*(?:iex|invoke-expression)\b/i,
		hints: ['iex', 'invoke-expression'], signals: ['download', 'exec'],
		title: 'Downloads PowerShell code and runs it',
		what: 'Downloads text from the internet and runs it with `Invoke-Expression` (IEX).',
		how: 'Code from a remote server runs with your permissions, a common first step of Windows malware.',
		fix: REVIEW, cwe: 'CWE-494',
	},
	{
		id: 'harm.exec.powershellEncoded', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]{0,60}[ \t]-(?:e|ec|enc|enco|encodedcommand)[ \t]+(?<hit>[A-Za-z0-9+/]{40,}={0,2})/i,
		hints: ['powershell', 'pwsh'], signals: ['exec', 'obfuscated', 'decode'],
		title: 'Runs hidden (encoded) PowerShell',
		what: 'Starts PowerShell with a Base64-encoded command, so the command can\'t be read in the code.',
		how: 'Encoding hides what runs. Malware uses it to slip commands past reviewers and antivirus.',
		fix: 'Decode the command to see what it does, and replace it with readable code.', cwe: 'CWE-506',
	},
	{
		id: 'harm.download.lolbin', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\bcertutil(?:\.exe)?\b[^\n]{0,60}-(?:urlcache|decode)\b|\bmshta(?:\.exe)?[ \t]+["']?(?:https?|vbscript|javascript):|\bbitsadmin(?:\.exe)?\b[^\n]{0,40}\/transfer\b|\bregsvr32(?:\.exe)?\b[^\n]{0,60}\/i:https?:/i,
		hints: ['certutil', 'mshta', 'bitsadmin', 'regsvr32'], signals: ['download', 'exec'],
		title: 'Uses a Windows tool to download or run code',
		what: 'Uses `certutil`, `mshta`, `bitsadmin` or `regsvr32` to fetch or run code, a trick to avoid security tools.',
		how: 'These built-in tools are trusted by Windows, so code they fetch or run is less likely to be blocked.',
		fix: REVIEW, cwe: 'CWE-494',
	},
	{
		id: 'sig.download', category: 'malicious', severity: 'info', confidence: 'low', signalOnly: true,
		pattern: /\b(?:curl|wget)\b[^\n]{0,80}https?:\/\/|\b(?:urlretrieve|DownloadFile|DownloadString|Invoke-WebRequest)\b/i,
		hints: ['curl', 'wget', 'urlretrieve', 'downloadfile', 'downloadstring', 'invoke-webrequest'], signals: ['download'],
		title: 'Downloads a file', what: 'Downloads a file from the internet.', how: 'Downloaded files can contain anything.',
	},
	{
		id: 'sig.exec.js', category: 'malicious', severity: 'info', confidence: 'low', signalOnly: true, paths: JS,
		pattern: /(?:\b(?:child_process|childProcess|cp)\.|(?<![.\w$]))(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)\s*\(|\b(?:require\s*\(|from[ \t]+)\s*['"](?:node:)?child_process['"]|\bexeca\s*\(/,
		hints: ['exec', 'spawn', 'child_process', 'execa'], signals: ['exec'],
		title: 'Runs a program', what: 'Starts another program.', how: 'Programs started here run with your permissions.',
	},
	{
		id: 'sig.exec.other', category: 'malicious', severity: 'info', confidence: 'low', signalOnly: true,
		pattern: /\bsubprocess\.(?:run|call|Popen|check_output|check_call|getoutput)\s*\(|\bos\.(?:system|popen|execv|execl|execvp|spawnl)\s*\(|\bexec\.Command(?:Context)?\s*\(|\bCommand::new\s*\(|\bRuntime\.getRuntime\s*\(\s*\)\.exec\b|\bnew[ \t]+ProcessBuilder\b|\bProcess\.Start\s*\(|\bStart-Process\b|\bshell_exec\s*\(|\bIO\.popen\b/,
		hints: ['subprocess', 'os.', 'exec.command', 'command::new', 'runtime', 'processbuilder', 'process.start', 'start-process', 'shell_exec', 'popen'], signals: ['exec'],
		title: 'Runs a program', what: 'Starts another program.', how: 'Programs started here run with your permissions.',
	},
	{
		id: 'sig.exec.chmod', category: 'malicious', severity: 'info', confidence: 'low', signalOnly: true,
		pattern: /\bchmod(?:Sync)?\b[^\n]{0,40}(?:\+x\b|\b0o?7[0-7]{2}\b|\b7[0-7]{2}\b)/,
		hints: ['chmod'], signals: ['exec'],
		title: 'Makes a file executable', what: 'Marks a file as a program that can run.', how: 'A downloaded file made executable can then be run.',
	},
	{
		id: 'sig.network', category: 'exfiltration', severity: 'info', confidence: 'low', signalOnly: true,
		pattern: /\bfetch\s*\(|\baxios\b|\bhttps?\.(?:get|request)\s*\(|\bXMLHttpRequest\b|\bnew[ \t]+WebSocket\s*\(|\bnet\.(?:connect|createConnection|Socket)\b|\brequests\.(?:get|post|put|patch|request)\s*\(|\burllib[23]?\.(?:request|urlopen|PoolManager)\b|\burlopen\s*\(|\bhttpx\.|\bsocket\.(?:socket|create_connection)\s*\(|\bhttp\.(?:Get|Post|NewRequest)\b|\breqwest::|\bInvoke-(?:WebRequest|RestMethod)\b|\bNet\.WebClient\b|\bnew[ \t]+HttpClient\b|\bsendBeacon\s*\(/,
		hints: ['fetch', 'axios', 'http', 'websocket', 'net.', 'requests.', 'urllib', 'urlopen', 'socket', 'reqwest', 'invoke-', 'webclient', 'sendbeacon'], signals: ['network'],
		title: 'Uses the network', what: 'Connects to a server.', how: 'Data can be sent to or received from the internet.',
	},

	// Running decoded code.
	{
		id: 'harm.eval.decoded', category: 'malicious', severity: 'high', confidence: 'medium', paths: JS,
		pattern: /\b(?:eval|Function)\s*\(\s*(?:atob|unescape|decodeURIComponent|String\.fromCharCode|Buffer\.from)\s*\(/,
		hints: ['eval', 'function'], signals: ['decode', 'dynamicCode'],
		title: 'Runs code that was hidden in an encoded string',
		what: 'Decodes a string (Base64, hex or character codes) and runs the result as code.',
		how: 'The code that really runs can\'t be read in the file. Malware hides its payload this way.',
		fix: 'Decode the string to see what it does. Replace it with readable code, or remove it.', cwe: 'CWE-506',
	},
	{
		id: 'harm.eval.decodedPython', category: 'malicious', severity: 'high', confidence: 'medium', paths: PY,
		pattern: /\b(?:exec|eval)\s*\(\s*(?:base64\.b(?:64|32|16|85)decode|codecs\.decode|bytes\.fromhex|zlib\.decompress|marshal\.loads|binascii\.(?:a2b_base64|unhexlify)|__import__\s*\(\s*['"](?:base64|zlib|marshal|codecs)['"]\s*\))/,
		hints: ['exec', 'eval'], signals: ['decode', 'dynamicCode'],
		title: 'Runs code that was hidden in an encoded string',
		what: 'Decodes or decompresses data and runs it with `exec` or `eval`.',
		how: 'The code that really runs can\'t be read in the file. Malicious packages hide their payload this way.',
		fix: 'Decode the data to see what it does. Replace it with readable code, or remove it.', cwe: 'CWE-506',
	},
	{
		id: 'harm.eval.decodedPhp', category: 'malicious', severity: 'high', confidence: 'medium', paths: PHP,
		pattern: /\b(?:eval|assert)\s*\(\s*(?:base64_decode|gzinflate|gzuncompress|gzdecode|str_rot13|hex2bin)\s*\(/i,
		hints: ['eval', 'assert'], signals: ['decode', 'dynamicCode'],
		title: 'Runs code that was hidden in an encoded string',
		what: 'Decodes data and runs it with `eval`, a pattern typical of PHP web shells.',
		how: 'The code that really runs can\'t be read in the file.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'sig.decode', category: 'obfuscation', severity: 'info', confidence: 'low', signalOnly: true,
		pattern: /\batob\s*\(|\bBuffer\.from\s*\([^)\n]{0,200}['"](?:base64|hex)['"]|\bb(?:64|32|85)decode\s*\(|\bfromCharCode\s*\(|\bbytes\.fromhex\s*\(|\bbase64_decode\s*\(|\bFromBase64String\s*\(|\bunhexlify\s*\(/,
		hints: ['atob', 'buffer.from', 'decode', 'fromcharcode', 'fromhex', 'frombase64string', 'unhexlify'], signals: ['decode'],
		title: 'Decodes data', what: 'Decodes Base64 or hex data.', how: 'Decoding can reveal hidden code.',
	},
	{
		id: 'sig.dynamicCode.js', category: 'obfuscation', severity: 'info', confidence: 'low', signalOnly: true, paths: JS,
		pattern: /(?<![.\w$])eval\s*\(|\bnew[ \t]+Function\s*\(|\bvm\.(?:runInNewContext|runInThisContext|runInContext|Script)\b|\bsetTimeout\s*\(\s*['"]/,
		hints: ['eval', 'function', 'vm.', 'settimeout'], signals: ['dynamicCode'],
		title: 'Runs code from a string', what: 'Turns a string into code and runs it.', how: 'Code built at run time can\'t be reviewed.',
	},
	{
		id: 'sig.dynamicCode.py', category: 'obfuscation', severity: 'info', confidence: 'low', signalOnly: true, paths: PY,
		pattern: /(?<![.\w])(?:exec|eval)\s*\(|\bcompile\s*\([^)\n]{0,100}['"]exec['"]/,
		hints: ['exec', 'eval', 'compile'], signals: ['dynamicCode'],
		title: 'Runs code from a string', what: 'Turns a string into code and runs it.', how: 'Code built at run time can\'t be reviewed.',
	},

	// Reading private data.
	{
		id: 'harm.read.sshKeys', category: 'exfiltration', severity: 'low', confidence: 'medium',
		pattern: /[~/\\'"`]\.ssh\b|\bid_(?:rsa|ed25519|ecdsa|dsa)\b(?!\.pub)/,
		unless: /ssh-keygen|ssh-keyscan|known_hosts|\.pub\b/,
		hints: ['.ssh', 'id_'], signals: ['sensitiveRead'],
		title: 'Reads your SSH keys',
		what: 'Refers to the `.ssh` folder or a private SSH key file.',
		how: 'SSH keys log in to servers and Git hosts as you. Stolen keys give an attacker that access.',
		fix: 'Check why the project needs your SSH folder. Normal projects never read it.', cwe: 'CWE-522',
	},
	{
		id: 'harm.read.browserData', category: 'exfiltration', severity: 'medium', confidence: 'medium',
		pattern: /\b(?:Chrome|Chromium|BraveSoftware|Brave-Browser|Edge|Opera|Vivaldi|Yandex|Firefox|Mozilla)\b[^\n]{0,120}\b(?<hit>Login Data|Web Data|Local State|Cookies|cookies\.sqlite|logins\.json|key[34]\.db)\b|\b(?<file>logins\.json|key[34]\.db|cookies\.sqlite|formhistory\.sqlite)\b/,
		hints: ['login data', 'web data', 'local state', 'cookies', 'logins.json', 'key3.db', 'key4.db', 'formhistory'], signals: ['sensitiveRead'],
		title: 'Reads browser passwords or cookies',
		what: 'Refers to the files where browsers keep saved passwords, cookies or login sessions.',
		how: 'With these files someone can log in to your accounts (email, banking, work) without your password.',
		fix: REVIEW, cwe: 'CWE-522',
	},
	{
		id: 'harm.read.wallets', category: 'exfiltration', severity: 'medium', confidence: 'medium',
		pattern: /\bwallet\.dat\b|\bExodus[/\\]exodus\.wallet\b|\bElectrum[/\\]wallets\b|\bEthereum[/\\]keystore\b|\bAtomic[/\\]Local Storage\b|\bnkbihfbeogaeaoehlefnkodbefgpgknn\b|\bbfnaelmomeimhlpmgjnjophhpkkoljpa\b|\bsolana[/\\]id\.json\b|\bcom\.liberty\.jaxx\b/i,
		hints: ['wallet', 'exodus', 'electrum', 'keystore', 'atomic', 'nkbihfbeogaeaoehlefnkodbefgpgknn', 'bfnaelmomeimhlpmgjnjophhpkkoljpa', 'solana', 'jaxx'], signals: ['sensitiveRead'],
		title: 'Reads cryptocurrency wallets',
		what: 'Refers to the files or browser extensions that hold cryptocurrency wallets.',
		how: 'Wallet files and keys let someone move your funds. Theft can\'t be undone.',
		fix: REVIEW, cwe: 'CWE-522',
	},
	{
		id: 'harm.read.cloudCredentials', category: 'exfiltration', severity: 'low', confidence: 'medium',
		pattern: /\.aws[/\\'"`,\s]{1,6}credentials\b|\.config[/\\]gcloud\b|\.azure[/\\](?:accessTokens|msal_token_cache|azureProfile)|\.kube[/\\]config\b|\.docker[/\\]config\.json\b|\.git-credentials\b|[~/\\'"`]\.netrc\b|\.config[/\\]gh[/\\]hosts\.yml\b/,
		hints: ['.aws', 'gcloud', '.azure', '.kube', '.docker', 'git-credentials', '.netrc', 'hosts.yml'], signals: ['sensitiveRead'],
		title: 'Reads cloud or Git credentials',
		what: 'Refers to files that hold cloud, Kubernetes, Docker or Git login tokens.',
		how: 'These tokens give access to your cloud accounts, servers and private code.',
		fix: 'Check why the project needs these files. Most projects use environment variables instead.', cwe: 'CWE-522',
	},
	{
		id: 'harm.read.keychain', category: 'exfiltration', severity: 'medium', confidence: 'medium',
		pattern: /\bsecurity[ \t]+(?:find-generic-password|find-internet-password|dump-keychain)\b|\blogin\.keychain(?:-db)?\b|\bCryptUnprotectData\b|\/etc\/(?:shadow|sudoers)\b/,
		hints: ['security', 'keychain', 'cryptunprotectdata', '/etc/'], signals: ['sensitiveRead'],
		title: 'Reads saved passwords from the system',
		what: 'Reads the macOS keychain, Windows protected data or system password files.',
		how: 'These hold the passwords your computer saved for apps, Wi-Fi and websites.',
		fix: REVIEW, cwe: 'CWE-522',
	},
	{
		id: 'harm.env.harvest', category: 'exfiltration', severity: 'low', confidence: 'low',
		pattern: /\bJSON\.stringify\s*\(\s*process\.env\s*[),]|\bObject\.(?:entries|keys|values)\s*\(\s*process\.env\s*\)|\bjson\.dumps\s*\(\s*(?:dict\s*\(\s*)?os\.environ\b|\bstr\s*\(\s*os\.environ\s*\)|\bos\.environ\.items\s*\(\s*\)|\b(?:printenv|env)\b[ \t]*\|[ \t]*(?:curl|nc|ncat|base64)\b|\bGet-ChildItem[ \t]+env:/,
		hints: ['process.env', 'os.environ', 'printenv', 'env', 'get-childitem'], signals: ['envHarvest'],
		title: 'Collects all environment variables',
		what: 'Reads every environment variable at once instead of the few it needs.',
		how: 'Environment variables often hold API keys, tokens and passwords. Collected together they are easy to steal.',
		fix: 'Read only the variables the code needs, by name.', cwe: 'CWE-526',
	},

	// Sending data out.
	{
		id: 'harm.exfil.webhook', category: 'exfiltration', severity: 'medium', confidence: 'medium',
		pattern: /\/api\/webhooks\/\d{6,}\/[\w-]{10,}|\bdiscord(?:app)?\.com\/api\/webhooks\b|\bapi\.telegram\.org\/bot|\/bot\d{6,}:[\w-]{20,}|\bhooks\.slack\.com\/services\/|\bwebhook\.site\b|\bpipedream\.net\b|\brequestbin\.|\binteract\.sh\b|\boast\.(?:pro|live|site|online|fun|me)\b|\bburpcollaborator\.net\b/i,
		hints: ['webhook', 'telegram', '/bot', 'pipedream', 'requestbin', 'interact.sh', 'oast.', 'burpcollaborator'], signals: ['exfil', 'network'],
		title: 'Sends data to a chat webhook or collector',
		what: 'Contains a Discord, Telegram or Slack webhook, or a request-collector address.',
		how: 'Webhooks are an easy, anonymous way to receive stolen data. Anything posted there leaves your computer.',
		fix: 'Check what is sent to this address. Remove it if you don\'t know who owns it.', cwe: 'CWE-200',
	},
	{
		id: 'harm.exfil.paste', category: 'exfiltration', severity: 'medium', confidence: 'low',
		pattern: /\bpastebin\.com\/(?:raw|api)|\bpaste\.ee\/|\bhastebin\.com\b|\bghostbin\.|\btransfer\.sh\b|\bfile\.io\b|\b0x0\.st\b|\btemp\.sh\b|\bngrok(?:-free)?\.(?:io|app|dev)\b|\btrycloudflare\.com\b|\bserveo\.net\b/i,
		hints: ['pastebin', 'paste.ee', 'hastebin', 'ghostbin', 'transfer.sh', 'file.io', '0x0.st', 'temp.sh', 'ngrok', 'trycloudflare', 'serveo'], signals: ['exfil', 'network'],
		title: 'Uses an anonymous paste or tunnel service',
		what: 'Contacts a paste site, anonymous file host or tunnel service.',
		how: 'These services are used to fetch hidden payloads or to receive stolen data without revealing who runs them.',
		fix: 'Check what is sent or fetched. Remove it if you don\'t know why it is needed.', cwe: 'CWE-200',
	},
	{
		id: 'harm.exfil.bareIp', category: 'exfiltration', severity: 'low', confidence: 'low',
		pattern: /\b(?:https?|wss?|tcp|ftp):\/\/(?!(?:127|10|0)\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|255\.)(?<hit>\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d{1,5})?(?![\w.])/i,
		hints: ['://'], signals: ['network', 'exfil'],
		title: 'Connects to a raw IP address',
		what: 'Connects to a server by its IP address instead of a domain name.',
		how: 'Hard-coded IP addresses are common in malware, which avoids domains that can be taken down or looked up.',
		fix: 'Check who owns this address and why the project needs it.',
	},

	// Remote shells and miners.
	{
		id: 'harm.shell.devTcp', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\/dev\/(?:tcp|udp)\/[\w.-]{1,255}\/\d{1,5}/,
		hints: ['/dev/tcp/', '/dev/udp/'], signals: ['reverseShell', 'network'],
		title: 'Opens a remote shell (reverse shell)',
		what: 'Connects a shell to a remote server through `/dev/tcp`.',
		how: 'Whoever controls that server can type commands on your computer.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.shell.netcat', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\b(?:nc|ncat|netcat)(?:\.exe)?\b[^\n|;]{0,80}[ \t]-[ec][ \t]+["']?(?:\/bin\/|\/usr\/bin\/)?(?:(?:ba|z|da)?sh|cmd(?:\.exe)?)\b|\bmkfifo\b[^\n]{0,120}\b(?:nc|ncat|netcat|telnet)\b/,
		hints: ['nc', 'netcat', 'mkfifo'], signals: ['reverseShell', 'network'],
		title: 'Opens a remote shell (reverse shell)',
		what: 'Uses netcat to connect a shell to another computer.',
		how: 'Whoever is on the other end can type commands on your computer.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.shell.interactive', category: 'malicious', severity: 'medium', confidence: 'medium',
		pattern: /\bpty\.spawn\s*\(\s*['"](?:\/bin\/)?(?:ba|z)?sh['"]|\bos\.dup2\s*\(\s*\w{1,40}\.fileno\s*\(\s*\)\s*,\s*[012]\s*\)|['"](?:\/bin\/)?(?:ba|z)?sh['"]\s*,\s*\[?\s*['"]-i['"]/,
		hints: ['pty.spawn', 'dup2', '-i'], signals: ['reverseShell'],
		title: 'Starts an interactive shell wired to a connection',
		what: 'Starts an interactive shell or connects the program\'s input and output to a socket.',
		how: 'Combined with a network connection this lets someone else control your computer.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.miner.pool', category: 'malicious', severity: 'high', confidence: 'high',
		pattern: /\bstratum\+(?:tcp|ssl|tls):\/\//i,
		hints: ['stratum+'], signals: ['miner', 'network'],
		title: 'Connects to a cryptocurrency mining pool',
		what: 'Contains a mining-pool address (`stratum+tcp://`).',
		how: 'Hidden miners use your processor and power to earn money for someone else, slowing and heating your computer.',
		fix: REVIEW,
	},
	{
		id: 'harm.miner.names', category: 'malicious', severity: 'medium', confidence: 'medium',
		pattern: /\b(?:xmrig|xmr-stak|minerd|cpuminer|cgminer|nbminer|phoenixminer|lolminer|coinhive|coin-hive|nicehash)\b|\b(?:supportxmr|moneroocean|nanopool|2miners|minexmr|hashvault|c3pool)\.(?:com|org|net|stream|pro)\b/i,
		hints: ['xmr', 'miner', 'coinhive', 'coin-hive', 'nicehash', 'moneroocean', 'nanopool', '2miners', 'hashvault', 'c3pool'], signals: ['miner'],
		title: 'Refers to cryptocurrency mining software',
		what: 'Names a well-known miner or mining pool.',
		how: 'Hidden miners use your processor and power to earn money for someone else.',
		fix: REVIEW,
	},

	// Staying on the computer.
	{
		id: 'harm.persist.launchAgent', category: 'persistence', severity: 'medium', confidence: 'medium',
		pattern: /Library\/Launch(?:Agents|Daemons)\b/,
		hints: ['library/launch'], signals: ['persistence'],
		title: 'Installs something that starts with your Mac',
		what: 'Writes to the LaunchAgents or LaunchDaemons folder.',
		how: 'Programs placed there start every time you log in, so harmful code keeps running after the project is closed.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.persist.cron', category: 'persistence', severity: 'medium', confidence: 'medium',
		pattern: /\bcrontab[ \t]+-l\b[^\n]{0,200}\|[ \t]*crontab\b|\|[ \t]*crontab[ \t]+-(?![a-z])|\/etc\/cron(?:tab\b|\.(?:d|daily|hourly|weekly|monthly)\b)|\/var\/spool\/cron\b/,
		hints: ['crontab', '/etc/cron', '/var/spool/cron'], signals: ['persistence'],
		title: 'Adds a scheduled job (cron)',
		what: 'Adds a job to cron, the scheduler that runs commands on a timer.',
		how: 'The command keeps running on schedule, long after the project is closed.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.persist.windows', category: 'persistence', severity: 'medium', confidence: 'medium',
		pattern: /\\CurrentVersion\\{1,2}Run(?:Once)?\b|\bschtasks(?:\.exe)?\b[^\n]{0,40}\/create\b|\bRegister-ScheduledTask\b|\bNew-ScheduledTaskAction\b|\\Start Menu\\{1,2}Programs\\{1,2}Startup\b/i,
		hints: ['currentversion', 'schtasks', 'scheduledtask', 'startup'], signals: ['persistence'],
		title: 'Installs something that starts with Windows',
		what: 'Adds a Run registry key, a scheduled task or a Startup-folder entry.',
		how: 'The program starts every time you sign in, so harmful code keeps running.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.persist.shellRc', category: 'persistence', severity: 'medium', confidence: 'low',
		pattern: />>?[ \t]*(?:~|\$HOME|\$\{HOME\})\/\.(?:bashrc|zshrc|bash_profile|zprofile|profile|zshenv|bash_login)\b|\b(?:appendFile|appendFileSync|writeFile|writeFileSync|open)\s*\([^\n]{0,120}\.(?:bashrc|zshrc|bash_profile|zprofile|zshenv)\b/,
		hints: ['bashrc', 'zshrc', 'profile', 'zshenv', 'bash_login'], signals: ['persistence'],
		title: 'Changes your shell startup files',
		what: 'Writes to `.bashrc`, `.zshrc` or another file your shell runs when it starts.',
		how: 'Commands added there run in every new terminal, so harmful code keeps coming back.',
		fix: 'Check exactly what is added. Installers sometimes add a PATH line; anything else is suspicious.', cwe: 'CWE-506',
	},
	{
		id: 'harm.persist.service', category: 'persistence', severity: 'low', confidence: 'low',
		pattern: /\bsystemctl[ \t]+(?:--user[ \t]+)?enable\b|\/etc\/systemd\/system\/|\.config\/systemd\/user\/|\/etc\/rc\.local\b|\/etc\/init\.d\//,
		hints: ['systemctl', 'systemd', 'rc.local', 'init.d'], signals: ['persistence'],
		title: 'Installs a system service',
		what: 'Installs or enables a service that starts with the computer.',
		how: 'Services keep running in the background after the project is closed.',
		fix: 'Check what the service runs.',
	},

	// Turning off security tools.
	{
		id: 'harm.tamper.defender', category: 'securityTampering', severity: 'high', confidence: 'high',
		pattern: /\bSet-MpPreference\b[^\n]{0,80}-Disable\w{0,40}|\bAdd-MpPreference\b[^\n]{0,40}-Exclusion\w{0,20}|\bDisableAntiSpyware\b|\bDisableRealtimeMonitoring\b|\bsc(?:\.exe)?[ \t]+(?:stop|delete|config)[ \t]+WinDefend\b|\bnetsh[ \t]+advfirewall[ \t]+set\b[^\n]{0,40}\bstate[ \t]+off\b/i,
		hints: ['mppreference', 'antispyware', 'realtimemonitoring', 'windefend', 'advfirewall'], signals: ['tamper'],
		title: 'Turns off Windows security',
		what: 'Disables Microsoft Defender or the firewall, or excludes files from scanning.',
		how: 'With protection off, harmful files are no longer blocked or reported.',
		fix: REVIEW, cwe: 'CWE-693',
	},
	{
		id: 'harm.tamper.system', category: 'securityTampering', severity: 'high', confidence: 'medium',
		pattern: /\bspctl[ \t]+--(?:master|global)-disable\b|\bcsrutil[ \t]+disable\b|\bsetenforce[ \t]+0\b|\bufw[ \t]+disable\b|\bsystemctl[ \t]+(?:stop|disable)[ \t]+(?:firewalld|apparmor|auditd)\b/,
		hints: ['spctl', 'csrutil', 'setenforce', 'ufw', 'systemctl'], signals: ['tamper'],
		title: 'Turns off system protection',
		what: 'Disables Gatekeeper, System Integrity Protection, SELinux or the firewall.',
		how: 'These protections stop unknown programs from running or changing the system.',
		fix: REVIEW, cwe: 'CWE-693',
	},
	{
		id: 'harm.tamper.quarantine', category: 'securityTampering', severity: 'medium', confidence: 'low',
		pattern: /\bxattr\b[^\n]{0,40}\bcom\.apple\.quarantine\b|\bxattr[ \t]+-[a-z]{0,3}c[a-z]{0,3}[ \t]/,
		hints: ['xattr'], signals: ['tamper'],
		title: 'Removes the macOS download warning',
		what: 'Strips the quarantine mark that makes macOS check downloaded apps.',
		how: 'Without it, macOS opens downloaded programs without checking their signature or warning you.',
		fix: 'Only remove quarantine from apps you trust.', cwe: 'CWE-693',
	},
];

export const COMPOSITE_RULES: readonly CompositeRule[] = [
	{
		id: 'harm.combo.stealAndSend', all: ['sensitiveRead', 'exfil'], supersedes: ['harm.combo.stealAndNetwork'], category: 'exfiltration', severity: 'critical', confidence: 'high',
		title: 'Reads private files and sends them out',
		what: 'This file reads private data (keys, passwords, wallets or tokens) and also sends data to a webhook, paste site or raw IP address.',
		how: 'Together these steal your credentials: whoever receives them can log in as you, read your code or take your money.',
		fix: 'Don\'t install, build or trust this project. Delete it, and if any of it already ran, change the affected passwords and keys.', cwe: 'CWE-200',
	},
	{
		id: 'harm.combo.envAndSend', all: ['envHarvest', 'exfil'], supersedes: ['harm.combo.envAndNetwork'], category: 'exfiltration', severity: 'critical', confidence: 'high',
		title: 'Collects environment variables and sends them out',
		what: 'This file collects every environment variable and sends data to a webhook, paste site or raw IP address.',
		how: 'Environment variables often hold API keys and tokens; sent out, they give others access to your accounts.',
		fix: 'Don\'t install, build or trust this project. If it already ran, rotate the tokens in your environment.', cwe: 'CWE-200',
	},
	{
		id: 'harm.combo.stealAndNetwork', all: ['sensitiveRead', 'network'], category: 'exfiltration', severity: 'high', confidence: 'medium',
		title: 'Reads private files and uses the network',
		what: 'This file reads private data (keys, passwords, wallets or tokens) and also connects to the internet.',
		how: 'Code that does both can send your credentials to someone else.',
		fix: 'Check what is sent over the network before running anything from this project.', cwe: 'CWE-200',
	},
	{
		id: 'harm.combo.envAndNetwork', all: ['envHarvest', 'network'], category: 'exfiltration', severity: 'medium', confidence: 'medium',
		title: 'Collects environment variables and uses the network',
		what: 'This file collects every environment variable and also connects to the internet.',
		how: 'Code that does both can send your API keys and tokens to someone else.',
		fix: 'Check what is sent over the network.', cwe: 'CWE-200',
	},
	{
		id: 'harm.combo.downloadExec', all: ['download', 'exec'], supersedes: ['harm.combo.networkExec'], category: 'malicious', severity: 'high', confidence: 'medium',
		title: 'Downloads a file and runs it',
		what: 'This file downloads something from the internet and also runs programs.',
		how: 'A downloaded program that is run without checks can do anything you can.',
		fix: 'Check what is downloaded and pin it to a version or checksum.', cwe: 'CWE-494',
	},
	{
		id: 'harm.combo.fetchDecodeRun', all: ['network', 'decode', 'exec'], supersedes: ['harm.combo.networkExec'], category: 'malicious', severity: 'high', confidence: 'medium',
		title: 'Fetches, decodes and runs something',
		what: 'This file uses the network, decodes hidden data and runs programs.',
		how: 'This is how droppers work: they fetch a hidden payload, decode it and start it.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.combo.networkExec', all: ['network', 'exec'], category: 'malicious', severity: 'info', confidence: 'low',
		title: 'Uses the network and runs programs',
		what: 'This file connects to the internet and starts other programs.',
		how: 'Common in build tools; worth a look if you didn\'t expect it.',
	},
	{
		id: 'harm.combo.decodeRunHidden', all: ['decode', 'dynamicCode', 'obfuscated'], supersedes: ['harm.combo.decodeEval'], category: 'obfuscation', severity: 'high', confidence: 'medium',
		title: 'Runs hidden code from an obfuscated file',
		what: 'This file is obfuscated, decodes data and runs code built from strings.',
		how: 'All three together are how malware hides its real behavior from readers and scanners.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.combo.decodeEval', all: ['decode', 'dynamicCode'], category: 'obfuscation', severity: 'low', confidence: 'low',
		title: 'Decodes data and runs code from strings',
		what: 'This file decodes data and runs code built from strings.',
		how: 'Hidden code can be run this way; check what is decoded.',
	},
	{
		id: 'harm.combo.reverseShell', all: ['reverseShell', 'network'], supersedes: ['harm.combo.networkExec'], category: 'malicious', severity: 'high', confidence: 'high',
		title: 'Gives someone else a shell on your computer',
		what: 'This file opens a network connection and starts an interactive shell.',
		how: 'Whoever is on the other end can run any command on your computer.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.combo.persistDownload', all: ['persistence', 'download'], category: 'persistence', severity: 'high', confidence: 'medium',
		title: 'Downloads something and makes it start automatically',
		what: 'This file downloads from the internet and installs something that starts with your computer.',
		how: 'Downloaded code that starts on every login keeps running after the project is gone.',
		fix: REVIEW, cwe: 'CWE-506',
	},
	{
		id: 'harm.combo.minerRun', all: ['miner'], anyOf: ['exec', 'download'], supersedes: ['harm.combo.downloadExec', 'harm.combo.networkExec'], category: 'malicious', severity: 'high', confidence: 'medium',
		title: 'Downloads or starts a cryptocurrency miner',
		what: 'This file refers to mining software and also downloads or runs programs.',
		how: 'A hidden miner uses your processor and power for someone else.',
		fix: REVIEW,
	},
];
