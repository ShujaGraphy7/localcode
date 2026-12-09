# Appearance

LocalCode's look is calm and quiet: a slightly darker window background, the side bar, editor, chat and bottom panel as rounded cards on top of it, and one indigo accent for focus, selection and main buttons. It is built on VS Code's Modern UI layout, so it stays fast: nothing is blurred or see-through by default, and animations only fade or move things for a fraction of a second.

Change everything here in **LocalCode Settings → Appearance** (`Cmd/Ctrl+Shift+J`).

## Themes

| Theme | |
|---|---|
| **LocalCode Dark** | The default. Dark grey window, cards a step lighter, the editor brightest. |
| **LocalCode Light** | The same layout in light greys with a white editor. |

Turn on **Match the System** to switch between LocalCode Dark and LocalCode Light when your computer switches between dark and light mode (setting `window.autoDetectColorScheme`). Every other VS Code theme works too: **Browse** next to the theme list opens them all.

## Layout

| Option | Setting | What it does |
|---|---|---|
| **Window Layout** | | **Agent** puts the chat in front with the files hidden; **Editor** shows files and code with the chat beside them. |
| **Floating Panels** | `workbench.experimental.modernUI` | Side bars and the bottom panel as rounded cards with small gaps. Turn it off for VS Code's classic flat layout. |
| **Spacing** | `window.density.layout` | **Compact** removes the gaps between panels and tightens their spacing, to fit more on small screens. |
| **Editor Tabs** | `workbench.experimental.modernUIEditorTabStyle` | Tabs connected to the editor, or separate pills. |
| **Make Room in Small Windows** | `localcode.ui.autoCollapse` | When the window gets narrow (below about 900 pixels), the chat hides; when it gets very narrow (below about 640), the side bar too. They come back when the window is wider again. If you open one yourself in a narrow window, it stays open. |

LocalCode's own screens adapt to small windows too: LocalCode Settings moves its page list into a strip above the options, and the setup guide and Project Check switch to one column.

## Motion and effects

| Option | Setting | What it does |
|---|---|---|
| **Animations** | `localcode.ui.animations` | **Automatic** (default): full animations, reduced to fades while reduced motion is on or while [battery and heat mode](features.md) saves power. **Full**, **Reduced (Fades Only)** or **Off** set it yourself. |
| **Frosted Glass** | `workbench.modernUIFrostedGlass` | Blurred, see-through backgrounds for menus and pop-ups. Off by default: blur uses more graphics power, which older computers notice. |

Reduced motion (VS Code's `workbench.reduceMotion`, or **Reduce motion** in your computer's accessibility settings) always wins: with it on, nothing slides or loops, whatever **Animations** says.

## Why it stays light

- Animations change only opacity and position, which the graphics chip handles without redrawing the page. They last 0.1 to 0.2 seconds.
- Nothing loops except the small "working" mark while the AI answers, and it stops with reduced motion or in battery mode.
- No blur by default, and no glowing or animated shadows.
