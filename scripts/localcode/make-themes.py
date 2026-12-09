#!/usr/bin/env python3
"""
Generates LocalCode's color themes (extensions/theme-localcode/themes/*.json) from one palette, so
the dark and light themes always use the same roles. Edit the palettes or the token map here,
then run:

    python3 scripts/localcode/make-themes.py

Design: "clean and calm". The window background (shell) sits a step darker (or, in light, a step
greyer) than the floating cards of the Modern UI layout (surface); the editor is the brightest
surface; one indigo accent marks focus, selection and primary actions. No translucent panels.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'extensions/theme-localcode/themes'

PALETTES = {
	'dark': {
		'shell': '#0b0c0f',
		'surface': '#15161c',
		'editor': '#17181f',
		'raised': '#1b1d25',        # menus, widgets, quick input, notifications
		'inset': '#101116',         # inputs on surfaces
		'hover': '#ffffff0d',
		'active': '#ffffff14',
		'selection': '#2a2f4a',
		'selectionInactive': '#22242e',
		'border': '#23252e',
		'borderStrong': '#2c2f3a',
		'fg': '#c9cad3',
		'fgStrong': '#eceef5',
		'fgMuted': '#868996',
		'fgFaint': '#575a67',
		'accent': '#6f7bf7',
		'accentHover': '#828cf9',
		'accentButton': '#5b65e8',
		'accentSoft': '#6f7bf733',
		'accentFaint': '#6f7bf71f',
		'focus': '#7e89f8',
		'link': '#7cc4dc',
		'success': '#4fb37a',
		'warning': '#d9a54a',
		'error': '#e5605a',
		'shadow': '#00000066',
		'lineHighlight': '#1c1d25',
		'onAccent': '#ffffff',
	},
	'light': {
		'shell': '#e9ebf0',
		'surface': '#f6f7f9',
		'editor': '#ffffff',
		'raised': '#ffffff',
		'inset': '#ffffff',
		'hover': '#1a1d2b0d',
		'active': '#1a1d2b14',
		'selection': '#dfe2fb',
		'selectionInactive': '#e8e9ef',
		'border': '#dcdfe6',
		'borderStrong': '#c9cdd6',
		'fg': '#33353f',
		'fgStrong': '#14151b',
		'fgMuted': '#6b6e7b',
		'fgFaint': '#a2a5b0',
		'accent': '#4f5bd5',
		'accentHover': '#424dc4',
		'accentButton': '#4f5bd5',
		'accentSoft': '#4f5bd526',
		'accentFaint': '#4f5bd514',
		'focus': '#5a66dc',
		'link': '#1f73b8',
		'success': '#2f8a55',
		'warning': '#a86b00',
		'error': '#c93c37',
		'shadow': '#1a1d2b26',
		'lineHighlight': '#f3f4f8',
		'onAccent': '#ffffff',
	},
}

# Theme color id → palette role (or a literal color for role-independent values).
TOKENS = {
	# Base
	'focusBorder': 'focus',
	'foreground': 'fg',
	'descriptionForeground': 'fgMuted',
	'disabledForeground': 'fgFaint',
	'errorForeground': 'error',
	'icon.foreground': 'fgMuted',
	'widget.border': 'border',
	'widget.shadow': 'shadow',
	'selection.background': 'accentSoft',
	'sash.hoverBorder': 'accent',
	'scrollbar.shadow': '#00000000',
	'scrollbarSlider.background': 'hover',
	'scrollbarSlider.hoverBackground': 'active',
	'scrollbarSlider.activeBackground': 'accentSoft',
	'textLink.foreground': 'link',
	'textLink.activeForeground': 'accentHover',
	'progressBar.background': 'accent',
	'toolbar.hoverBackground': 'hover',
	'toolbar.activeBackground': 'active',

	# Modern UI shell and cards
	'modernUI.shellBackground': 'shell',
	'modernUI.inactiveShellBackground': 'shell',
	'surface.background': 'surface',
	'surface.foreground': 'fg',
	'surface.border': 'border',
	'modernSideBar.background': 'surface',
	'modernSideBar.foreground': 'fg',
	'modernSideBar.border': 'border',
	'modernPanel.border': 'border',
	'modernActivityBar.background': 'shell',
	'modernActivityBar.border': '#00000000',
	'modernActivityBarItem.activeBackground': 'active',
	'modernActivityBarItem.activeForeground': 'fgStrong',
	'modernActivityBarItem.hoverBackground': 'hover',
	'modernActivityBarItem.hoverForeground': 'fgStrong',
	'modernEditorTab.activeBackground': 'editor',
	'modernEditorTab.activeForeground': 'fgStrong',
	'modernEditorTab.hoverBackground': 'hover',
	'modernEditorTab.hoverForeground': 'fgStrong',
	'modernEditorTab.inactiveBackground': '#00000000',
	'modernTab.activeBackground': 'active',
	'modernTab.activeForeground': 'fgStrong',
	'modernTab.hoverBackground': 'hover',
	'modernTab.hoverForeground': 'fgStrong',
	'modernSash.gripForeground': 'borderStrong',

	# Title bar and command center
	'titleBar.activeBackground': 'shell',
	'titleBar.inactiveBackground': 'shell',
	'titleBar.activeForeground': 'fg',
	'titleBar.inactiveForeground': 'fgMuted',
	'titleBar.border': '#00000000',
	'commandCenter.background': 'surface',
	'commandCenter.activeBackground': 'raised',
	'commandCenter.border': 'border',
	'commandCenter.activeBorder': 'borderStrong',
	'commandCenter.foreground': 'fgMuted',
	'commandCenter.activeForeground': 'fg',

	# Activity bar (top)
	'activityBar.background': 'shell',
	'activityBar.foreground': 'fgStrong',
	'activityBar.inactiveForeground': 'fgMuted',
	'activityBar.border': '#00000000',
	'activityBar.activeBorder': 'accent',
	'activityBar.activeBackground': '#00000000',
	'activityBarBadge.background': 'accentButton',
	'activityBarBadge.foreground': 'onAccent',
	'activityBarTop.foreground': 'fgStrong',
	'activityBarTop.inactiveForeground': 'fgMuted',
	'activityBarTop.activeBorder': 'accent',

	# Side bar
	'sideBar.background': 'surface',
	'sideBar.foreground': 'fg',
	'sideBar.border': 'border',
	'sideBarTitle.foreground': 'fgMuted',
	'sideBarSectionHeader.background': 'surface',
	'sideBarSectionHeader.foreground': 'fg',
	'sideBarSectionHeader.border': 'border',

	# Lists
	'list.activeSelectionBackground': 'selection',
	'list.activeSelectionForeground': 'fgStrong',
	'list.inactiveSelectionBackground': 'selectionInactive',
	'list.hoverBackground': 'hover',
	'list.focusOutline': 'focus',
	'list.highlightForeground': 'accentHover',
	'list.dropBackground': 'accentSoft',
	'tree.indentGuidesStroke': 'border',

	# Editor groups and tabs
	'editorGroupHeader.tabsBackground': 'surface',
	'editorGroupHeader.tabsBorder': '#00000000',
	'editorGroupHeader.noTabsBackground': 'editor',
	'editorGroup.border': 'border',
	'editorGroup.emptyBackground': 'editor',
	'tab.activeBackground': 'editor',
	'tab.activeForeground': 'fgStrong',
	'tab.activeBorderTop': '#00000000',
	'tab.activeBorder': '#00000000',
	'tab.inactiveBackground': 'surface',
	'tab.inactiveForeground': 'fgMuted',
	'tab.hoverBackground': 'hover',
	'tab.border': '#00000000',
	'tab.unfocusedActiveForeground': 'fg',
	'breadcrumb.background': 'editor',
	'breadcrumb.foreground': 'fgMuted',
	'breadcrumb.focusForeground': 'fgStrong',

	# Editor
	'editor.background': 'editor',
	'editor.foreground': 'fgStrong',
	'editorLineNumber.foreground': 'fgFaint',
	'editorLineNumber.activeForeground': 'fg',
	'editorCursor.foreground': 'fgStrong',
	'editor.lineHighlightBackground': 'lineHighlight',
	'editor.lineHighlightBorder': '#00000000',
	'editor.selectionBackground': 'accentSoft',
	'editor.inactiveSelectionBackground': 'accentFaint',
	'editor.selectionHighlightBackground': 'accentFaint',
	'editor.wordHighlightBackground': 'hover',
	'editorIndentGuide.background1': 'border',
	'editorIndentGuide.activeBackground1': 'borderStrong',
	'editorWhitespace.foreground': 'border',
	'editorRuler.foreground': 'border',
	'editorBracketMatch.background': 'active',
	'editorBracketMatch.border': '#00000000',
	'editorGhostText.foreground': 'fgFaint',
	'editorGutter.addedBackground': 'success',
	'editorGutter.modifiedBackground': 'accent',
	'editorGutter.deletedBackground': 'error',
	'editorWidget.background': 'raised',
	'editorWidget.border': 'borderStrong',
	'editorSuggestWidget.background': 'raised',
	'editorSuggestWidget.border': 'borderStrong',
	'editorSuggestWidget.selectedBackground': 'selection',
	'editorHoverWidget.background': 'raised',
	'editorHoverWidget.border': 'borderStrong',
	'editorOverviewRuler.border': '#00000000',
	'editorLink.activeForeground': 'link',

	# Panel and terminal
	'panel.background': 'surface',
	'panel.border': 'border',
	'panelTitle.activeForeground': 'fgStrong',
	'panelTitle.inactiveForeground': 'fgMuted',
	'panelTitle.activeBorder': 'accent',
	'terminal.background': 'surface',
	'terminal.foreground': 'fg',
	'terminalCursor.foreground': 'fgStrong',

	# Status bar: quiet; colors only for states that need attention
	'statusBar.background': 'shell',
	'statusBar.foreground': 'fgMuted',
	'statusBar.border': '#00000000',
	'statusBar.noFolderBackground': 'shell',
	'statusBar.debuggingBackground': 'accentButton',
	'statusBar.debuggingForeground': 'onAccent',
	'statusBarItem.hoverBackground': 'hover',
	'statusBarItem.remoteBackground': 'shell',
	'statusBarItem.remoteForeground': 'fg',
	'statusBarItem.warningBackground': '#00000000',
	'statusBarItem.warningForeground': 'warning',
	'statusBarItem.errorBackground': '#00000000',
	'statusBarItem.errorForeground': 'error',

	# Inputs and controls
	'input.background': 'inset',
	'input.border': 'borderStrong',
	'input.foreground': 'fgStrong',
	'input.placeholderForeground': 'fgFaint',
	'inputOption.activeBorder': 'accent',
	'inputOption.activeBackground': 'accentSoft',
	'inputValidation.errorBorder': 'error',
	'dropdown.background': 'inset',
	'dropdown.border': 'borderStrong',
	'dropdown.listBackground': 'raised',
	'checkbox.background': 'inset',
	'checkbox.border': 'borderStrong',
	'button.background': 'accentButton',
	'button.foreground': 'onAccent',
	'button.hoverBackground': 'accentHover',
	'button.border': '#00000000',
	'button.secondaryBackground': 'active',
	'button.secondaryForeground': 'fgStrong',
	'button.secondaryHoverBackground': 'borderStrong',
	'badge.background': 'active',
	'badge.foreground': 'fgStrong',
	'keybindingLabel.background': 'hover',
	'keybindingLabel.border': 'borderStrong',
	'keybindingLabel.bottomBorder': 'borderStrong',
	'keybindingLabel.foreground': 'fg',

	# Pop-ups
	'quickInput.background': 'raised',
	'quickInput.foreground': 'fgStrong',
	'quickInputList.focusBackground': 'selection',
	'pickerGroup.border': 'border',
	'pickerGroup.foreground': 'accentHover',
	'menu.background': 'raised',
	'menu.foreground': 'fgStrong',
	'menu.selectionBackground': 'selection',
	'menu.border': 'borderStrong',
	'menu.separatorBackground': 'border',
	'notifications.background': 'raised',
	'notifications.border': 'borderStrong',
	'notificationCenterHeader.background': 'raised',

	# Source control
	'gitDecoration.modifiedResourceForeground': 'warning',
	'gitDecoration.untrackedResourceForeground': 'success',
	'gitDecoration.deletedResourceForeground': 'error',
	'gitDecoration.ignoredResourceForeground': 'fgFaint',
	'gitDecoration.conflictingResourceForeground': 'error',
	'diffEditor.insertedTextBackground': ('success', '26'),
	'diffEditor.removedTextBackground': ('error', '26'),
	'diffEditor.insertedLineBackground': ('success', '14'),
	'diffEditor.removedLineBackground': ('error', '14'),
	'editor.findMatchBackground': ('warning', '88'),
	'editor.findMatchHighlightBackground': ('warning', '38'),

	# Chat
	'chat.requestBubbleBackground': 'accentFaint',
	'chat.requestBubbleHoverBackground': 'accentSoft',
	'chat.requestCodeBorder': 'accentSoft',
	'chat.checkpointSeparator': 'border',
	'interactive.activeCodeBorder': 'accent',
	'interactive.inactiveCodeBorder': 'border',
	'inlineChat.background': 'raised',
	'inlineChat.border': 'borderStrong',
	'inlineChatInput.background': 'inset',
	'inlineChatInput.border': 'borderStrong',
	'inlineChatInput.focusBorder': 'focus',

	# Welcome
	'welcomePage.tileBackground': 'raised',
	'welcomePage.tileHoverBackground': 'selectionInactive',
	'welcomePage.tileBorder': 'border',
	'walkThrough.embeddedEditorBackground': 'surface',
}

SYNTAX = {
	'dark': {
		'comment': '#6a7080', 'keyword': '#8fa8ff', 'operator': '#a3aab8', 'string': '#e3b779',
		'escape': '#d7ba7d', 'number': '#f0a07a', 'function': '#e7b0fb', 'type': '#87d7c8',
		'variable': '#d6d7e0', 'parameter': '#e8c9a0', 'property': '#a8c7fa', 'attribute': '#c3a6ff',
		'invalid': '#e5605a',
	},
	'light': {
		'comment': '#7a7f8c', 'keyword': '#3846c8', 'operator': '#4d5160', 'string': '#a1530b',
		'escape': '#8a5a00', 'number': '#b5461e', 'function': '#8a3fb8', 'type': '#0f7a6b',
		'variable': '#23252e', 'parameter': '#8b5a1c', 'property': '#1f5fa8', 'attribute': '#6c3fc4',
		'invalid': '#c93c37',
	},
}


def token_colors(s):
	rule = lambda scope, color, style=None: {'scope': scope, 'settings': {'foreground': color, **({'fontStyle': style} if style else {})}}
	return [
		rule(['comment', 'punctuation.definition.comment'], s['comment'], 'italic'),
		rule(['keyword', 'storage.type', 'storage.modifier', 'keyword.control'], s['keyword']),
		rule(['keyword.operator', 'punctuation'], s['operator']),
		rule(['string', 'string.quoted', 'string.template'], s['string']),
		rule(['constant.character.escape', 'string.regexp'], s['escape']),
		rule(['constant.numeric', 'constant.language', 'constant.language.boolean'], s['number']),
		rule(['entity.name.function', 'support.function', 'meta.function-call entity.name.function'], s['function']),
		rule(['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'entity.other.inherited-class'], s['type']),
		rule(['variable', 'meta.definition.variable'], s['variable']),
		rule(['variable.parameter'], s['parameter']),
		rule(['variable.other.property', 'meta.object-literal.key', 'support.type.property-name'], s['property']),
		rule(['entity.name.tag'], s['keyword']),
		rule(['entity.other.attribute-name'], s['attribute']),
		rule(['markup.heading', 'entity.name.section'], s['keyword'], 'bold'),
		{'scope': ['markup.bold'], 'settings': {'fontStyle': 'bold'}},
		{'scope': ['markup.italic'], 'settings': {'fontStyle': 'italic'}},
		rule(['markup.inline.raw', 'markup.fenced_code'], s['string']),
		rule(['invalid'], s['invalid']),
	]


def build(kind, name):
	p = PALETTES[kind]
	colors = {}
	for key, role in TOKENS.items():
		if isinstance(role, tuple):
			colors[key] = p[role[0]][:7] + role[1]
		else:
			colors[key] = role if role.startswith('#') else p[role]
	s = SYNTAX[kind]
	return {
		'$schema': 'vscode://schemas/color-theme',
		'name': name,
		'type': kind,
		'semanticHighlighting': True,
		'colors': colors,
		'tokenColors': token_colors(s),
		'semanticTokenColors': {
			'parameter': s['parameter'], 'property': s['property'], 'function': s['function'], 'method': s['function'],
			'class': s['type'], 'interface': s['type'], 'type': s['type'], 'enumMember': s['number'],
		},
	}


for kind, file, name in (('dark', 'localcode-dark-color-theme.json', 'LocalCode Dark'), ('light', 'localcode-light-color-theme.json', 'LocalCode Light')):
	text = json.dumps(build(kind, name), indent='\t') + '\n'
	(OUT / file).write_text(text, encoding='utf-8')
	print(f'wrote {file} ({len(TOKENS)} colors)')
