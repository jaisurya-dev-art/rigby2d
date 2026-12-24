# Preferences

*Edit ▸ Preferences* (**Ctrl+,**) holds the editor's settings. They apply to every project and are
saved as you change them. **Reset page** puts the settings of the page you are on back to their
defaults.

## General

| Setting | What it does |
| --- | --- |
| Language | The interface language: English, 日本語, 简体中文, 繁體中文 (Taiwan), 한국어, Español, Português (Brasil), Русский, Italiano or Bahasa Indonesia. *System* follows your computer. 简体中文, 繁體中文, Русский and Italiano cover the editor translation catalog, including tutorials. Missing translations fall back to English. |
| Welcome screen | Shows the [welcome screen](interface.md#the-welcome-screen) at startup: new projects, recent work, examples, news and lessons. *Help ▸ Welcome screen* opens it any time. |
| Splash animation | Desktop: plays an animation on the splash screen (the release's own, or one made by the community and credited to its artist), and the editor opens when you click **Start** (or press Enter). Off: the logo shows and the editor opens by itself. |
| Check for updates | Looks for a new version when the editor starts and every few hours, and shows **Update available** in the menu bar (desktop app). See [Installation](installation.md#updates). |

## Interface

| Setting | What it does |
| --- | --- |
| Interface scale | Size of all text and controls, from 75% to 200% in 5% steps (desktop app). In the browser, use the browser's zoom. |
| Theme | The editor's colours: Rigby Dark (the default), Mammoth, Mantis, Rigby Light or one of your own. **Themes…** opens the Themes window, where you make, import and export themes. See [Themes](interface.md#themes). |
| Keyboard shortcuts | Keys like Spine's (the default), keys that follow Blender, or your own (**Customize…**). See [Shortcuts](shortcuts.md#your-own-shortcuts). |
| Viewport drawing | WebGL, or Canvas 2D for graphics drivers that have trouble with WebGL. |
| New projects | The workspace (Game or Film) that *File ▸ New* starts in. |

## Editing

| Setting | What it does |
| --- | --- |
| Undo steps | How many steps *Edit ▸ Undo* can go back (20 to 1000, 200 by default). More steps use more memory on large projects. |
| Curve of new keys | The curve a new bone key starts with: *Linear* (default), *Ease in-out* or *Stepped*. Change any key later in the dopesheet or the graph. |

## Files and recovery

| Setting | What it does |
| --- | --- |
| Backup versions | How many previous versions Save keeps next to the file (0 to 9, 1 by default): `walk.rigby1`, `walk.rigby2` … |
| Auto-save | Keeps a copy of unsaved work, offered back after a crash. |
| Auto-save every | How often, in minutes (2 by default). |
| Reopen the last project | Opens the most recent project when the editor starts (desktop app). |

See [Saving and recovery](recovery.md) for how backups and auto-saves work.

## Add-ons

Installs, enables, disables and removes [add-ons](addons.md):

- **Install from file…** takes an add-on `.zip` or `.py` file and enables it.
- The checkbox turns an add-on on or off. Its tools appear in, or leave, the **Scripts** menu.
- **Remove** deletes the add-on.

An add-on that fails to load is shown in red, with the reason (the details are in *View ▸ Log*).

## Where preferences are kept

Preferences are stored with the editor's own data: on the desktop in the app's data, in the browser
in the site's storage for this browser. Clearing the browser's site data resets them.
