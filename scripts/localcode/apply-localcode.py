#!/usr/bin/env python3
"""
Applies LocalCode's changes to upstream VS Code files. Idempotent: safe to run repeatedly
(e.g. after merging a newer upstream release). Run from anywhere:

    python3 scripts/localcode/apply-localcode.py
"""
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
changed = []


def edit(rel, fn):
	p = ROOT / rel
	if not p.exists():
		print(f'  ! missing {rel} (skipped)')
		return
	# newline='' keeps each file's line endings (scripts/code.bat must stay CRLF).
	with open(p, encoding='utf-8', newline='') as f:
		before = f.read()
	after = fn(before)
	if after != before:
		with open(p, 'w', encoding='utf-8', newline='') as f:
			f.write(after)
		changed.append(rel)


# ---- product.json: branding, no Copilot setup/sign-in, Open VSX marketplace ----------------
def product(text):
	data = json.loads(text, object_pairs_hook=OrderedDict)
	data.update({
		'nameShort': 'LocalCode',
		'nameLong': 'LocalCode',
		'applicationName': 'localcode',
		'dataFolderName': '.localcode',
		'sharedDataFolderName': '.localcode-shared',
		'serverApplicationName': 'localcode-server',
		'serverDataFolderName': '.localcode-server',
		'tunnelApplicationName': 'localcode-tunnel',
		'win32DirName': 'LocalCode',
		'win32NameVersion': 'LocalCode',
		'win32RegValueName': 'LocalCode',
		'win32AppUserModelId': 'LocalCode.LocalCode',
		'win32ShellNameShort': 'L&ocalCode',
		'win32MutexName': 'localcode',
		'darwinBundleIdentifier': 'app.localcode.editor',
		# LocalCode's own installer ids, so it never upgrades or replaces an installed Code - OSS.
		# Never change these after a release: Windows uses them to recognize upgrades.
		'win32x64AppId': '{{3C04858F-13E7-4BA9-B4D1-F372D4E54A34}',
		'win32arm64AppId': '{{DEED4825-B613-4056-AD5F-92A0545CBF05}',
		'win32x64UserAppId': '{{A32B701E-962A-4E0E-8180-88748411FDA3}',
		'win32arm64UserAppId': '{{D9CB2880-4589-4C9E-850A-593CA93D5629}',
		'linuxDesktopName': 'app.localcode.LocalCode',
		'linuxIconName': 'localcode',
		'urlProtocol': 'localcode',
		'reportIssueUrl': '',
		# Updates: a static feed attached to each GitHub release (see the update patches below).
		# Dev builds have no commit, so they never check.
		'quality': 'release',
		'updateUrl': 'https://github.com/ShujaGraphy7/localcode/releases/latest/download',
		# Windows: install updates in a version folder ({app}\<commit>\, new_LocalCode.exe), as VS Code's
		# own builds do. The update helper (inno_updater) only swaps versioned installs; without this
		# the setup writes the update to {app}\_ and the helper fails with "New executable not found".
		'win32VersionedUpdate': True,
		'extensionsGallery': {
			'serviceUrl': 'https://open-vsx.org/vscode/gallery',
			'itemUrl': 'https://open-vsx.org/vscode/item',
			'resourceUrlTemplate': 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}',
			'controlUrl': '',
			'nlsBaseUrl': '',
			'publisherUrl': '',
		},
	})
	# defaultChatAgent is a required product field (49 upstream files read it, many unguarded),
	# so keep it but point the chat extension at LocalCode's built-in extension. Chat setup then
	# sees the chat extension as installed and never offers to install or sign in to Copilot.
	agent = data.get('defaultChatAgent')
	if agent is not None:
		agent['extensionId'] = 'vscode.localcode-ai'
		agent['chatExtensionId'] = 'vscode.localcode-ai'
	return json.dumps(data, indent='\t', ensure_ascii=False) + '\n'


edit('product.json', product)


# ---- Build lists ---------------------------------------------------------------------------
# Note: extensions/copilot stays a pnpm workspace member so pnpm-lock.yaml remains valid (a
# changed workspace forces pnpm to re-resolve thousands of packages). It is skipped at install
# time with `--filter '!copilot-chat' --filter '!@vscode/chat-lib'` and left out of compile/watch.
# localcode-ai has no dependencies of its own, so it needs no workspace entry.

def gulp_extensions(text):
	if "'extensions/localcode-ai/tsconfig.json'" not in text:
		text = text.replace("\t'extensions/markdown-language-features/tsconfig.json',\n", "\t'extensions/localcode-ai/tsconfig.json',\n\t'extensions/markdown-language-features/tsconfig.json',\n", 1)
	return text


edit('build/gulpfile.extensions.ts', gulp_extensions)


# ---- Dev launcher: in a source checkout every folder under extensions/ is loaded, including the
# in-tree Copilot Chat extension (kept only so pnpm-lock.yaml stays valid). Disable it so its
# sign-in UI and walkthrough never appear. Release builds do not package it at all. ------------
def code_sh(text):
	if 'GitHub.copilot-chat' in text:
		return text
	return text.replace('exec "$CODE" . $DISABLE_TEST_EXTENSION "$@"', 'exec "$CODE" . $DISABLE_TEST_EXTENSION --disable-extension=GitHub.copilot-chat "$@"', 1)


edit('scripts/code.sh', code_sh)


def code_bat(text):
	if 'GitHub.copilot-chat' in text:
		return text
	return text.replace('%CODE% . %DISABLE_TEST_EXTENSION% %*', '%CODE% . %DISABLE_TEST_EXTENSION% --disable-extension=GitHub.copilot-chat %*', 1)


edit('scripts/code.bat', code_bat)


# ---- First-launch onboarding is a GitHub Copilot sign-in modal: off by default in LocalCode. ----
def getting_started(text):
	return text.replace(
		"\t\t'workbench.welcomePage.experimentalOnboarding': {\n\t\t\tscope: ConfigurationScope.APPLICATION,\n\t\t\ttype: 'boolean',\n\t\t\tdefault: true,",
		"\t\t'workbench.welcomePage.experimentalOnboarding': {\n\t\t\tscope: ConfigurationScope.APPLICATION,\n\t\t\ttype: 'boolean',\n\t\t\tdefault: false,", 1)


edit('src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.contribution.ts', getting_started)


# ---- Agent host: it only runs cloud agents (GitHub Copilot SDK, Claude, Codex) that need an
# account, and the chat panel defaulted new chats to it instead of the in-process chat where
# LocalCode's participants live. Keep it off on desktop and default the panel to local chat. ---
def agent_host_enablement(text):
	text = text.replace("import { isWeb } from '../../../base/common/platform.js';\n", '', 1)
	return text.replace(
		'\t\tsuper(!isWeb, configurationService, contextKeyService, managedSettingsService);',
		'\t\tsuper(false /* LocalCode: no agent host */, configurationService, contextKeyService, managedSettingsService);', 1)


def harness_defaults(text):
	for key in ('chat.editor.preferCopilotHarness', 'chat.defaultToCopilotHarness'):
		text = re.sub(r"(\t\t'" + re.escape(key) + r"': \{\n(?:\t\t\t[^\n]*\n)*?\t\t\tdefault: )true,", r"\1false,", text, count=1)
	return text


edit('src/vs/platform/agentHost/browser/agentHostEnablementService.ts', agent_host_enablement)
edit('src/vs/platform/agentHost/common/agentHostEnablementService.ts', harness_defaults)


# ---- Copilot branding: no Copilot sign-in button or status entry (LocalCode's extension shows
# its own model status), and a LocalCode step instead of Copilot setup in the walkthrough. ------
def chat_shared_contribution(text):
	text = re.sub(
		r"(\t\t\[ChatConfiguration\.TitleBarSignInEnabled\]: \{\n(?:\t\t\t[^\n]*\n)*?\t\t\tdefault: )true,",
		r"\1false,", text, count=1)
	text = text.replace("import { ChatStatusBarEntry } from './chatStatus/chatStatusEntry.js';\n", '', 1)
	return text.replace("registerWorkbenchContribution2(ChatStatusBarEntry.ID, ChatStatusBarEntry, WorkbenchPhase.BlockRestore);\n", '', 1)


def getting_started_content(text):
	step = """const LocalCodeAIStep: BuiltinGettingStartedStep = {
	id: 'localcodeAI',
	title: localize('gettingStarted.localcodeAI.title', "Code with AI on Your Computer"),
	description: localize({ key: 'gettingStarted.localcodeAI.description.interpolated', comment: ['{Locked="]({0})"}', '{Locked="]({1})"}'] }, "Chat, Agent and Tab autocomplete run on models installed on this computer through Ollama, LM Studio or another local server. Pick a model below the chat input, or [see all local models]({0}). Free online models are optional: [set them up]({1}).\\n{2}", 'command:localcode.showModels', 'command:localcode.online.manageProviders', Button(localize('gettingStarted.localcodeAI.openChat', "Open Chat"), 'command:workbench.action.chat.open')),
	media: {
		type: 'svg', altText: 'Multi-file edits in the chat panel', path: 'multi-file-edits.svg'
	},
};

"""
	setup_step = """const LocalCodeSetupStep: BuiltinGettingStartedStep = {
	id: 'localcodeSetup',
	title: localize('gettingStarted.localcodeSetup.title', "Personalize LocalCode"),
	description: localize('gettingStarted.localcodeSetup.description.interpolated', "Open the setup guide to choose the language for AI explanations, a theme, online or local-only models, a free local model to install, the battery mode, Learn mode and classroom sharing.\\n{0}", Button(localize('gettingStarted.localcodeSetup.button', "Open the Setup Guide"), 'command:localcode.setup')),
	completionEvents: ['onCommand:localcode.setup'],
	media: {
		type: 'svg', altText: 'LocalCode settings', path: 'settings.svg'
	},
};

"""
	if 'localcodeAI' in text:
		# Already patched: refresh the step so wording changes here reach the file.
		text = re.sub(r"const LocalCodeAIStep: BuiltinGettingStartedStep = \{.*?\n\};\n\n", lambda _: step, text, count=1, flags=re.S)
	else:
		start = text.index("const CopilotStepTitle = ")
		end = text.index("export const walkthroughs: GettingStartedWalkthroughContent = [")
		text = text[:start] + step + text[end:]
		text = text.replace('"Get started with VS Code")', '"Get started with LocalCode")', 1)
		text = text.replace("'Setup VS Code')", "'Set Up LocalCode')", 1)
		text = re.sub(r"(\t\t\t\tcreateCopilotSetupStep\([^\n]*\n)+", "\t\t\t\tLocalCodeAIStep,\n", text, count=1)
	# Second Setup step: the Set Up LocalCode wizard (language, online models, battery, Learn mode).
	if 'LocalCodeSetupStep' in text:
		return re.sub(r"const LocalCodeSetupStep: BuiltinGettingStartedStep = \{.*?\n\};\n\n", lambda _: setup_step, text, count=1, flags=re.S)
	text = text.replace(step, step + setup_step, 1)
	return text.replace("\t\t\t\tLocalCodeAIStep,\n", "\t\t\t\tLocalCodeAIStep,\n\t\t\t\tLocalCodeSetupStep,\n", 1)


edit('src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts', chat_shared_contribution)
edit('src/vs/workbench/contrib/welcomeGettingStarted/common/gettingStartedContent.ts', getting_started_content)


# ---- LocalCode onboarding modal: contrib/localCodeOnboarding/ is LocalCode's own folder (first-run
# setup guide, opened by `localcode.onboarding.show`); register it with the workbench and ship its
# theme preview in builds. ----------------------------------------------------------------------
def localcode_onboarding_import(text):
	line = "import './contrib/localCodeOnboarding/browser/localCodeOnboarding.contribution.js';\n"
	if line in text:
		return text
	anchor = "import './contrib/welcomeOnboarding/browser/welcomeOnboarding.contribution.js';\n"
	return text.replace(anchor, anchor + line, 1)


def localcode_onboarding_resources(text):
	line = "\t'vs/workbench/contrib/localCodeOnboarding/browser/media/*.svg',\n"
	anchor = "\t'vs/workbench/contrib/welcomeOnboarding/browser/media/*.svg',\n"
	if line in text:
		return text
	return text.replace(anchor, anchor + line)


edit('src/vs/workbench/workbench.common.main.ts', localcode_onboarding_import)
edit('build/next/resources.ts', localcode_onboarding_resources)


# ---- LocalCode Settings editor: contrib/localCodeSettings/ is LocalCode's own folder (the gear at
# the top right of the title bar, `localcode.settings.open`); register it with the workbench. ----
def localcode_settings_import(text):
	line = "import './contrib/localCodeSettings/browser/localCodeSettings.contribution.js';\n"
	if line in text:
		return text
	anchor = "import './contrib/localCodeOnboarding/browser/localCodeOnboarding.contribution.js';\n"
	return text.replace(anchor, anchor + line, 1)

edit('src/vs/workbench/workbench.common.main.ts', localcode_settings_import)


# ---- Agents window: it runs on the agent host, which LocalCode turns off, so hide its title-bar
# button and welcome-page banner. Welcome page tagline. -----------------------------------------
def agents_window_title_bar(text):
	return re.sub(
		r"(\t\t\[ChatConfiguration\.TitleBarOpenInAgentsWindowEnabled\]: \{\n(?:\t\t\t[^\n]*\n)*?\t\t\tdefault: )true,",
		r"\1false,", text, count=1)


def agents_window_banner(text):
	return re.sub(
		r"(\t\[ChatConfiguration\.AgentsWindowBannerEnabled\]: \{\n(?:\t\t[^\n]*\n)*?\t\tdefault: )true,",
		r"\1false,", text, count=1)


def welcome_tagline(text):
	return text.replace('"Editing evolved"))', '"Code with local AI"))', 1)


edit('src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts', agents_window_title_bar)
edit('src/vs/workbench/contrib/chat/browser/agentSessionsConfiguration.ts', agents_window_banner)
edit('src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts', welcome_tagline)


# The Codex provider also runs on the agent host; with it on, startup logged "Local agent host is
# not connected" while trying to refresh the Codex account.
def codex_agent_default(text):
	return re.sub(
		r"(\t\t\[AgentHostCodexAgentEnabledSettingId\]: \{\n(?:\t\t\t[^\n]*\n)*?\t\t\tdefault: )true,",
		r"\1false,", text, count=1)


edit('src/vs/platform/agentHost/common/agentHostStarter.config.contribution.ts', codex_agent_default)


# The Agents window runs on the agent host. Not registering its commands is how a build declares it
# unavailable (see isAgentsWindowAvailable): that hides the welcome page banner, including its
# "Sign in to GitHub" button, and every "Open in Agents Window" entry point.
AGENTS_WINDOW_ACTIONS = ['OpenWorkspaceInAgentsWindowAction', 'OpenWorkspaceInAgentsWindowChatTitleAction', 'OpenWorkspaceInAgentsWindowTitleBarAction', 'ToggleOpenInAgentsWindowTitleBarAction', 'OpenAgentsWindowAction', 'AgentsLauncherAction', 'OpenChatSessionInAgentsWindowAction']


def electron_chat_contribution(text):
	for name in AGENTS_WINDOW_ACTIONS:
		text = text.replace(f'registerAction2({name});\n', '', 1)
	m = re.search(r"import \{ ([^}]*) \} from './agentSessions/agentSessionsActions.js';", text)
	if m:
		names = [n.strip() for n in m.group(1).split(',') if n.strip() not in AGENTS_WINDOW_ACTIONS]
		text = text[:m.start(1)] + ', '.join(names) + text[m.end(1):]
	return text


edit('src/vs/workbench/contrib/chat/electron-browser/chat.contribution.ts', electron_chat_contribution)


# ---- Chat working indicator: LocalCode's animated mark instead of the VS Code logo -------------
# (src/vs/workbench/contrib/chat/browser/widget/localCodeWorkingLogo.ts is LocalCode's own file.)
def progress_content_part(text):
	text = text.replace("import { ChatWorkingProgressLogo } from '../chatWorkingLogo.js';", "import { LocalCodeWorkingLogo } from '../localCodeWorkingLogo.js';", 1)
	text = text.replace("private readonly workingLogo: ChatWorkingProgressLogo | undefined;", "private readonly workingLogo: LocalCodeWorkingLogo | undefined;", 1)
	return text.replace("this.workingLogo = this._register(instantiationService.createInstance(ChatWorkingProgressLogo, isInsiders ? 'insider' : 'stable'));", "this.workingLogo = this._register(new LocalCodeWorkingLogo());", 1)


edit('src/vs/workbench/contrib/chat/browser/widget/chatContentParts/chatProgressContentPart.ts', progress_content_part)


# Show the response details line (which model answered, where, time, tokens) on every finished
# response instead of only on hover: LocalCode users switch between local, shared and online models.
CHAT_DETAILS_CSS = """
/* LocalCode: always show the response details line (model, location, time, tokens). */
.interactive-item-container.interactive-response:not(.chat-response-loading) .chat-footer-toolbar .chat-footer-details {
	opacity: 1;
}
"""


def chat_details_visible(text):
	if 'LocalCode: always show the response details line' in text:
		return text
	return text.rstrip('\n') + '\n' + CHAT_DETAILS_CSS


edit('src/vs/workbench/contrib/chat/browser/widget/media/chat.css', chat_details_visible)



def root_package(text):
	data = json.loads(text, object_pairs_hook=OrderedDict)
	s = data['scripts']
	s['compile'] = 'npm-run-all2 -lp compile-client'
	s['watch'] = 'npm-run-all2 -lp watch-client-transpile watch-client watch-extensions'
	s['watch-transpile'] = 'npm-run-all2 -lp watch-client-transpile watch-extensions'
	return json.dumps(data, indent=2, ensure_ascii=False) + '\n'


edit('package.json', root_package)


# ---- Packaging (installers): the in-tree Copilot Chat extension is not installed or shipped, so
# the packaging tasks (`gulp vscode-<platform>-<arch>-min`) skip building it and skip preparing its
# ripgrep shim when it is absent. Used by .github/workflows/release.yml.

def packaging_without_copilot(text):
	text = text.replace('\t\t\tcompileNonNativeExtensionsBuildTask,\n\t\t\tcompileCopilotExtensionBuildTask,\n', '\t\t\tcompileNonNativeExtensionsBuildTask,\n', 1)
	text = text.replace(', cleanExtensionsBuildTask, compileCopilotExtensionBuildTask }', ', cleanExtensionsBuildTask }', 1)
	guard = "\t\tconst builtInCopilotExtensionDir = path.join(appBase, 'extensions', 'copilot');\n"
	if guard in text and 'LocalCode: Copilot Chat is not shipped' not in text:
		text = text.replace(guard, guard + "\t\tif (!fs.existsSync(builtInCopilotExtensionDir)) {\n\t\t\treturn; // LocalCode: Copilot Chat is not shipped\n\t\t}\n", 1)
	return text


edit('build/gulpfile.vscode.ts', packaging_without_copilot)


# Windows setup: the update progress text names the product ("Updating Visual Studio Code...").

def setup_update_message(text):
	return re.sub(r'^(UpdatingVisualStudioCode=.*)$', lambda m: m.group(1).replace('Visual Studio Code', 'LocalCode'), text, flags=re.M)


for messages in sorted((ROOT / 'build/win32/i18n').glob('messages.*.isl')):
	edit(str(messages.relative_to(ROOT)), setup_update_message)


# The Node.js compile cache (a startup optimization) is generated by launching the packaged app,
# which macOS on Apple silicon refuses before the app is signed (the workflow signs it ad hoc after
# packaging). Skip it on macOS; Windows keeps it.

def no_compile_cache_on_mac(text):
	if 'LocalCode: the unsigned app' in text:
		return text
	return text.replace(
		"\treturn platform === 'darwin' ? arch === 'arm64' : (platform === 'linux' || platform === 'win32') && arch === 'x64';\n",
		"\tif (platform === 'darwin') {\n\t\treturn false; // LocalCode: the unsigned app can't be launched to generate it\n\t}\n\n"
		"\treturn platform === 'darwin' ? arch === 'arm64' : (platform === 'linux' || platform === 'win32') && arch === 'x64';\n", 1)


edit('build/lib/nodeCompileCache.ts', no_compile_cache_on_mac)


# ---- Updates: VS Code asks an update server for anything newer than its commit. LocalCode has no
# server: each release attaches `update-<platform>.json` ({version: commit, productVersion, url,
# sha256hash, timestamp}), read through GitHub's `releases/latest/download/` redirect. The update
# services treat a feed with this build's own commit as "no update". Windows installs updates
# itself (Inno Setup); macOS uses the download-only service because Squirrel.Mac installs only
# apps signed with an Apple Developer ID.

def update_url(text):
	marker = '\t// LocalCode: a static feed'
	if marker in text:
		return text
	return text.replace(
		"\tconst url = new URL(`${baseUpdateUrl}/api/update/${platform}/${quality}/${commit}`);\n",
		marker + " attached to each GitHub release, e.g. update-win32-x64-user.json.\n"
		"\tif (baseUpdateUrl.includes('/releases/')) {\n"
		"\t\treturn `${baseUpdateUrl}/update-${platform}.json`;\n"
		"\t}\n"
		"\tconst url = new URL(`${baseUpdateUrl}/api/update/${platform}/${quality}/${commit}`);\n", 1)


def same_commit_is_no_update(text):
	return text.replace(
		'if (!update || !update.url || !update.version || !update.productVersion) {',
		'if (!update || !update.url || !update.version || !update.productVersion || update.version === this.productService.commit) { // LocalCode: the static feed lists the latest build', 1)


def same_commit_is_no_update_win32(text):
	# Windows checks again after downloading an update (`pendingCommit`), to replace it with a newer one.
	return text.replace(
		'if (!update || !update.url || !update.version || !update.productVersion) {',
		'if (!update || !update.url || !update.version || !update.productVersion || update.version === (pendingCommit ?? this.productService.commit)) { // LocalCode: the static feed lists the latest build', 1)


def linux_service_for_mac(text):
	return text.replace('`linux-${process.arch}`', "`${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch}`", 1)


def mac_download_only_updates(text):
	text = text.replace("import { DarwinUpdateService } from '../../platform/update/electron-main/updateService.darwin.js';\n", '', 1)
	return text.replace(
		"\t\t\t\tservices.set(IUpdateService, new SyncDescriptor(DarwinUpdateService));\n",
		"\t\t\t\t// LocalCode: unsigned builds can't be installed by Squirrel.Mac; offer the download instead.\n"
		"\t\t\t\tservices.set(IUpdateService, new SyncDescriptor(LinuxUpdateService));\n", 1)


edit('src/vs/platform/update/electron-main/abstractUpdateService.ts', update_url)
edit('src/vs/platform/update/electron-main/updateService.win32.ts', same_commit_is_no_update_win32)
edit('src/vs/platform/update/electron-main/updateService.linux.ts', same_commit_is_no_update)
edit('src/vs/platform/update/electron-main/updateService.linux.ts', linux_service_for_mac)
edit('src/vs/code/electron-main/app.ts', mac_download_only_updates)


# ---- About box: LocalCode's own version (product.json `localCodeVersion`, set from the release tag
# by .github/workflows/release.yml) above VS Code's. A separate string, so language packs that
# translate VS Code's `aboutDetail` keep working.

def product_localcode_version(text):
	if 'localCodeVersion' in text:
		return text
	return text.replace(
		'\treadonly commit?: string;\n',
		'\treadonly commit?: string;\n\t/** LocalCode: its own version, e.g. `0.2.0`, set from the release tag when building a release. */\n\treadonly localCodeVersion?: string;\n', 1)


def about_localcode_version(details_fn):
	def patch(text):
		if 'localCodeVersion' in text:
			return text
		return text.replace(
			f'\tconst details = {details_fn}(true);\n\tconst detailsToCopy = {details_fn}(false);\n',
			'\t// LocalCode: its own version above VS Code\'s.\n'
			'\tconst localCodeVersion = localize(\'localCodeVersion\', "LocalCode: {0}", productService.localCodeVersion ?? localize(\'localCodeDevelopmentBuild\', "Development Build"));\n'
			f'\tconst details = `${{localCodeVersion}}\\n${{{details_fn}(true)}}`;\n'
			f'\tconst detailsToCopy = `${{localCodeVersion}}\\n${{{details_fn}(false)}}`;\n', 1)
	return patch


edit('src/vs/base/common/product.ts', product_localcode_version)
edit('src/vs/platform/dialogs/electron-browser/dialog.ts', about_localcode_version('getDetails'))
edit('src/vs/workbench/browser/parts/dialogs/dialog.ts', about_localcode_version('detailString'))

# ---- App icons ------------------------------------------------------------------------------
# Generated by `python3 scripts/localcode/make-icon.py --all` (and the macOS .icns) into
# resources/localcode/; copied over VS Code's assets for every platform.
import shutil
ASSETS = {'localcode.icns': 'darwin/code.icns', 'linux/code.png': 'linux/code.png', 'win32/code.ico': 'win32/code.ico', 'win32/code_70x70.png': 'win32/code_70x70.png', 'win32/code_150x150.png': 'win32/code_150x150.png'}
for scale in (100, 125, 150, 175, 200, 225, 250):
	for kind in ('small', 'big'):
		ASSETS[f'win32/inno-{kind}-{scale}.bmp'] = f'win32/inno-{kind}-{scale}.bmp'
for src_rel, dst_rel in ASSETS.items():
	src, dst = ROOT / 'resources/localcode' / src_rel, ROOT / 'resources' / dst_rel
	if src.exists() and dst.parent.exists() and (not dst.exists() or dst.read_bytes() != src.read_bytes()):
		shutil.copyfile(src, dst)
		changed.append(f'resources/{dst_rel}')

print('LocalCode patches applied.' if changed else 'LocalCode patches already applied.')
for c in changed:
	print(f'  * {c}')
sys.exit(0)
