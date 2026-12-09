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
		# The product is called LocalCode (v0.5.0 briefly showed the name Kernivro). nameShort stays
		# "LocalCode": it is the Electron app name, which names the user-data folder, the Keychain item
		# ("LocalCode Safe Storage") and the executable, so updates keep settings, API keys and installs.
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
	# Renamed from LocalCode (v0.5.0).
	text = text.replace('"Get started with LocalCode")', '"Get started with LocalCode")', 1).replace("'Set Up LocalCode')", "'Set Up LocalCode')", 1)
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


# ---- LocalCode Project Check: contrib/localCodeProjectCheck/ is LocalCode's own folder (the scan
# offered before trusting a new project, its report page and change watcher); register it. ----
def localcode_project_check_import(text):
	line = "import './contrib/localCodeProjectCheck/browser/localCodeProjectCheck.contribution.js';\n"
	if line in text:
		return text
	anchor = "import './contrib/localCodeSettings/browser/localCodeSettings.contribution.js';\n"
	return text.replace(anchor, anchor + line, 1)

edit('src/vs/workbench/workbench.common.main.ts', localcode_project_check_import)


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


# The response details line (which model answered, where, time, tokens) is always shown by
# contrib/localCodeShell/browser/media/localCodeShell.css since v0.5.0; remove the rule this script
# used to append to chat.css.
CHAT_DETAILS_CSS = """
/* LocalCode: always show the response details line (model, location, time, tokens). */
.interactive-item-container.interactive-response:not(.chat-response-loading) .chat-footer-toolbar .chat-footer-details {
	opacity: 1;
}
"""


def chat_details_unpatch(text):
	return text.replace(CHAT_DETAILS_CSS, '', 1) if CHAT_DETAILS_CSS in text else text


edit('src/vs/workbench/contrib/chat/browser/widget/media/chat.css', chat_details_unpatch)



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
	return re.sub(r'^(UpdatingVisualStudioCode=.*)$', lambda m: m.group(1).replace('Visual Studio Code', 'LocalCode').replace('LocalCode', 'LocalCode'), text, flags=re.M)


# Windows background updates: VS Code's update helper (inno_updater v0.26) only applies versioned
# updates (it looks for {app}\new_LocalCode.exe and failed with "New executable not found",
# leaving the install without its built-in extensions). The versioned layout needs Microsoft's own
# Electron build, so the setup applies an update staged in {app}\_ itself, with rollback.

LOCALCODE_STAGED_UPDATE_PASCAL = "// LocalCode: VS Code's inno_updater only applies versioned updates (new_<exe>.exe). LocalCode is not\n// versioned (that layout needs Microsoft's own Electron build), so a background update staged in\n// {app}\\_ is applied here once the app has quit: the current files move to {app}\\_old, the staged\n// ones move into place, and on any failure everything moves back, so the old version keeps working.\nfunction LocalCodeIsKeptEntry(Name: String): Boolean;\nvar\n  Lower: String;\nbegin\n  Lower := Lowercase(Name);\n  Result := (Lower = '_') or (Lower = '_old') or (Lower = 'tools') or (Lower = 'updating_version') or (Pos('unins', Lower) = 1);\nend;\n\nprocedure LocalCodeListEntries(Dir: String; SkipKept: Boolean; Names: TStringList);\nvar\n  FindRec: TFindRec;\nbegin\n  if FindFirst(Dir + '\\*', FindRec) then\n  try\n    repeat\n      if (FindRec.Name <> '.') and (FindRec.Name <> '..') and (not SkipKept or not LocalCodeIsKeptEntry(FindRec.Name)) then\n        Names.Add(FindRec.Name);\n    until not FindNext(FindRec);\n  finally\n    FindClose(FindRec);\n  end;\nend;\n\nfunction LocalCodeMoveEntries(Names: TStringList; FromDir: String; ToDir: String; Moved: TStringList): Boolean;\nvar\n  I: Integer;\nbegin\n  Result := True;\n  for I := 0 to Names.Count - 1 do\n  begin\n    if RenameFile(FromDir + '\\' + Names[I], ToDir + '\\' + Names[I]) then\n      Moved.Add(Names[I])\n    else\n    begin\n      Log('LocalCode update: could not move ' + FromDir + '\\' + Names[I] + ' to ' + ToDir);\n      Result := False;\n      Exit;\n    end;\n  end;\nend;\n\nprocedure LocalCodeMoveBack(Moved: TStringList; FromDir: String; ToDir: String);\nvar\n  I: Integer;\nbegin\n  for I := Moved.Count - 1 downto 0 do\n    if not RenameFile(FromDir + '\\' + Moved[I], ToDir + '\\' + Moved[I]) then\n      Log('LocalCode update: could not move back ' + FromDir + '\\' + Moved[I]);\nend;\n\nfunction LocalCodeApplyStagedUpdate(): Boolean;\nvar\n  App, Staged, Backup: String;\n  Current, CurrentMoved, Incoming, IncomingMoved: TStringList;\n  Attempt: Integer;\n  Ok: Boolean;\nbegin\n  Result := False;\n  App := ExpandConstant('{app}');\n  Staged := App + '\\_';\n  Backup := App + '\\_old';\n  if not DirExists(Staged) then\n  begin\n    Log('LocalCode update: no staged update in ' + Staged);\n    Exit;\n  end;\n  if DirExists(Backup) then\n    DelTree(Backup, True, True, True);\n  if not CreateDir(Backup) then\n  begin\n    Log('LocalCode update: could not create ' + Backup);\n    Exit;\n  end;\n  Current := TStringList.Create;\n  CurrentMoved := TStringList.Create;\n  Incoming := TStringList.Create;\n  IncomingMoved := TStringList.Create;\n  try\n    LocalCodeListEntries(App, True, Current);\n    LocalCodeListEntries(Staged, False, Incoming);\n    // Processes of the old version can take a moment to release their files.\n    Ok := False;\n    for Attempt := 1 to 10 do\n    begin\n      CurrentMoved.Clear;\n      if LocalCodeMoveEntries(Current, App, Backup, CurrentMoved) then\n      begin\n        Ok := True;\n        Break;\n      end;\n      LocalCodeMoveBack(CurrentMoved, Backup, App);\n      Sleep(1000);\n    end;\n    if not Ok then\n    begin\n      Log('LocalCode update: files of the current version are in use; the update was not applied');\n      DelTree(Backup, True, True, True);\n      Exit;\n    end;\n    if not LocalCodeMoveEntries(Incoming, Staged, App, IncomingMoved) then\n    begin\n      Log('LocalCode update: could not move the new version into place; restoring the current version');\n      LocalCodeMoveBack(IncomingMoved, App, Staged);\n      LocalCodeMoveBack(CurrentMoved, Backup, App);\n      Exit;\n    end;\n    RemoveDir(Staged);\n    // Files still locked stay in _old and are removed by the next update.\n    DelTree(Backup, True, True, True);\n    Result := True;\n  finally\n    Current.Free;\n    CurrentMoved.Free;\n    Incoming.Free;\n    IncomingMoved.Free;\n  end;\nend;\n\n"


def setup_apply_staged_update(text):
	if 'LocalCodeApplyStagedUpdate' in text:
		return text
	text = text.replace('procedure CurStepChanged(CurStep: TSetupStep);\n', LOCALCODE_STAGED_UPDATE_PASCAL + 'procedure CurStepChanged(CurStep: TSetupStep);\n', 1)
	call = """        Log('Invoking inno_updater for background update');
        Exec(ExpandConstant('{app}\\{#VersionedResourcesFolder}\\tools\\inno_updater.exe'), ExpandConstant('"{app}\\{#ExeBasename}.exe" ' + BoolToStr(LockFileExists()) + ' "{cm:UpdatingVisualStudioCode}"'), '', SW_SHOW, ewWaitUntilTerminated, UpdateResultCode);
"""
	replacement = """        if IsVersionedUpdate() then begin
          Log('Invoking inno_updater for background update');
          Exec(ExpandConstant('{app}\\{#VersionedResourcesFolder}\\tools\\inno_updater.exe'), ExpandConstant('"{app}\\{#ExeBasename}.exe" ' + BoolToStr(LockFileExists()) + ' "{cm:UpdatingVisualStudioCode}"'), '', SW_SHOW, ewWaitUntilTerminated, UpdateResultCode);
        end else begin
          // LocalCode: inno_updater can't apply an update staged in {app}\\_ (see LocalCodeApplyStagedUpdate).
          if LocalCodeApplyStagedUpdate() then
            Log('LocalCode update: applied the staged update')
          else
            Log('LocalCode update: the staged update was not applied');
        end;
"""
	assert call in text, 'inno_updater call not found in code.iss'
	return text.replace(call, replacement, 1)


edit('build/win32/code.iss', setup_apply_staged_update)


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


# ---- MCP tools in LocalCode's agent: extensions see a tool's tags but not its MCP annotations.
# Tag read-only MCP tools so ask mode and Learn mode can offer only those.

def mcp_read_only_tag(text):
	return text.replace(
		"\t\t\t\t\ttags: ['mcp'],\n",
		"\t\t\t\t\ttags: ['mcp', ...(tool.definition.annotations?.readOnlyHint ? ['mcp:readOnly'] : [])], // LocalCode\n", 1)


edit('src/vs/workbench/contrib/mcp/common/mcpLanguageModelToolContribution.ts', mcp_read_only_tag)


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
			return text.replace('"LocalCode: {0}"', '"LocalCode: {0}"', 1)  # renamed in v0.5.0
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

# ---- LocalCode window shell: contrib/localCodeShell/ is LocalCode's own folder (animation level,
# window-width classes, responsive side bars, and the styles of the calm redesign on top of VS
# Code's Modern UI); register it. Its few custom CSS properties are declared for stylelint.
def localcode_shell_import(text):
	line = "import './contrib/localCodeShell/browser/localCodeShell.contribution.js';\n"
	if line in text:
		return text
	anchor = "import './contrib/localCodeProjectCheck/browser/localCodeProjectCheck.contribution.js';\n"
	return text.replace(anchor, anchor + line, 1)


LOCALCODE_CSS_VARIABLES = ['--lc-duration-fast', '--lc-duration', '--lc-duration-slow', '--lc-ease', '--lc-rise', '--lc-radius', '--lc-radius-small']


def known_css_variables(text):
	data = json.loads(text, object_pairs_hook=OrderedDict)
	missing = [v for v in LOCALCODE_CSS_VARIABLES if v not in data['others']]
	if not missing:
		return text
	data['others'] = data['others'] + missing
	return json.dumps(data, indent='\t') + '\n'


edit('src/vs/workbench/workbench.common.main.ts', localcode_shell_import)
edit('build/lib/stylelint/vscode-known-variables.json', known_css_variables)


# ---- macOS app name: the Dock, Finder, Spotlight and the app switcher show CFBundleDisplayName,
# which gulp-electron takes from `productDisplayName` (else the Electron app name, nameShort).
# CFBundleName must stay nameShort: Electron finds its helper apps by it.
def mac_display_name(text):
	if 'productDisplayName' in text:
		return text
	return text.replace("\tproductAppName: product.nameLong,\n", "\tproductAppName: product.nameLong,\n\tproductDisplayName: product.nameLong, // LocalCode: Dock and Finder name\n", 1)


edit('build/lib/electron.ts', mac_display_name)


# ---- Settings editor labels: LocalCode's settings keep their `localcode.` keys (so existing
# settings.json files keep working), but the Settings editor shows the product name in their
# labels ("LocalCode › Ui: Animations" instead of "Localcode › Ui: Animations").
def settings_label_product_name(text):
	line = "knownTermMappings.set('localcode', 'LocalCode'); // LocalCode: settings keys keep the localcode prefix\n"
	if line in text:
		return text
	text = re.sub(r"knownTermMappings\.set\('localcode', '[^']*'\); // [^\n]*\n", '', text)  # an earlier product name
	anchor = "knownTermMappings.set('github', 'GitHub');\n"
	return text.replace(anchor, anchor + line, 1)


edit('src/vs/workbench/contrib/preferences/common/preferences.ts', settings_label_product_name)


# ---- Frosted glass (blurred menus, Command Palette and pop-ups) is off by default: blur costs GPU
# time on ordinary computers. It can still be turned on in LocalCode Settings → Appearance.
def frosted_glass_off(text):
	return re.sub(
		r"(\t\t\t\[LayoutSettings\.MODERN_UI_FROSTED_GLASS\]: \{\n\t\t\t\ttype: 'boolean',\n\t\t\t\tdefault: )true,",
		r"\1false, // LocalCode: blur costs GPU time", text, count=1)


edit('src/vs/workbench/browser/workbench.contribution.ts', frosted_glass_off)


# ---- Windows setup: v0.5.0 named the app's shortcuts "Kernivro"; from v0.5.1 they are "LocalCode"
# again. Remove the Kernivro shortcuts when updating, so Start menu and desktop don't show both.
OLD_SHORTCUTS = (
	'Type: files; Name: "{group}\\Kernivro.lnk"\n'
	'Type: files; Name: "{autodesktop}\\Kernivro.lnk"\n'
	'Type: files; Name: "{userappdata}\\Microsoft\\Internet Explorer\\Quick Launch\\Kernivro.lnk"\n'
)


def setup_remove_old_shortcuts(text):
	if '\\Kernivro.lnk"' in text:
		return text
	return text.replace('[InstallDelete]\n', '[InstallDelete]\n' + OLD_SHORTCUTS, 1)


edit('build/win32/code.iss', setup_remove_old_shortcuts)


# ---- Publisher: LocalCode's installer and executables name LocalCode as their publisher, not
# Microsoft (VS Code's code stays under Microsoft's MIT copyright, kept in the copyright line).
# Code signing (SignPath Foundation) checks these details.
REPO_URL = 'https://github.com/ShujaGraphy7/localcode'


def setup_publisher(text):
	text = text.replace('AppPublisher=Microsoft Corporation\n', 'AppPublisher=LocalCode\n', 1)
	for key in ('AppPublisherURL', 'AppSupportURL', 'AppUpdatesURL'):
		text = text.replace(f'{key}=https://code.visualstudio.com/\n', f'{key}={REPO_URL}\n', 1)
	return text


def exe_publisher(text):
	text = text.replace("\tcompanyName: 'Microsoft Corporation',\n", "\tcompanyName: 'LocalCode',\n", 1)
	return text.replace("\tcopyright: 'Copyright (C) 2026 Microsoft. All rights reserved',\n",
		"\tcopyright: 'Copyright (C) 2026 LocalCode contributors. Based on Visual Studio Code - Open Source, Copyright (C) Microsoft Corporation',\n", 1)


edit('build/win32/code.iss', setup_publisher)
edit('build/lib/electron.ts', exe_publisher)


# ---- Product name in messages: nameShort stays "LocalCode" (see product.json above), so messages
# that show it use nameLong ("LocalCode") instead. Only lines that build a localized message change.

def messages_use_long_name(text):
	return ''.join(line.replace('productService.nameShort', 'productService.nameLong') if 'localize(' in line else line for line in text.splitlines(keepends=True))


for rel in (
	'src/vs/workbench/contrib/workspace/browser/workspace.contribution.ts',
	'src/vs/workbench/contrib/workspace/browser/workspaceTrustEditor.ts',
	'src/vs/workbench/contrib/update/browser/update.ts',
	'src/vs/workbench/electron-browser/window.ts',
	'src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts',
	'src/vs/workbench/contrib/extensions/browser/extensionsActions.ts',
	'src/vs/code/electron-main/app.ts',
	'src/vs/platform/native/electron-main/nativeHostMainService.ts',
):
	edit(rel, messages_use_long_name)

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
