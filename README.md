# Clipboard History for Ubuntu (GNOME)

Windows has Win+V: a list of the last things you copied, so you can paste something from ten minutes ago. Ubuntu doesn't. This adds it.

Press **Super+V** (the Windows key + V) and a list pops up at your mouse with the last 50 things you copied, text and images. Pick one and it pastes into the window you were in.

![The clipboard history popup](docs/popup.png)

## What it does

- Keeps the last 50 copies (you can set 5 to 500), text and images.
- **Pin** the things you paste all the time. Pinned items stay at the top and survive "Clear".
- **Search** by typing as soon as it opens.
- **Pastes for you** into the app you were in. Terminals get Ctrl+Shift+V automatically.
- **Private mode** pauses recording (top bar icon > Private mode).
- **Skips passwords.** Copies from KeePassXC (and other managers that mark copies as secret) are never saved, and you can list apps to ignore.
- Saves history to `~/.local/share/clipboard-history`, readable only by you. You can turn off keeping it across logouts.

## Install

Needs Ubuntu 24.04 or newer (GNOME 45 to 50). Tested on Ubuntu 26.04 (GNOME 50, Wayland); older versions should work but haven't been tested yet, so please open an issue if something breaks.

1. Download this repository: the green **Code** button > **Download ZIP**, then unzip it. Or:
   ```bash
   git clone https://github.com/cbytestech/clipboard-history.git
   ```
2. In a terminal, in that folder:
   ```bash
   ./install.sh
   ```
3. **Log out and back in** (on Wayland, GNOME only loads new extensions at login).
4. Press **Super+V**.

## Use it

| Key | Does |
|---|---|
| Super+V | Open or close the list |
| Type | Search |
| Up / Down (or Tab) | Move |
| Enter or click | Paste it |
| Ctrl+P | Pin or unpin |
| Delete | Remove it |
| Esc or click outside | Close |

The top bar icon has Private mode, Clear history and Settings.

**Settings** (top bar icon > Settings, or the Extensions app): how many items to keep, keep history after logout, keep images, paste when picked, top bar icon, shortcut, private mode, apps to ignore.

## About Super+V

GNOME already uses Super+V to open the notification list. While this extension is on, it takes Super+V and leaves **Super+M** for notifications. Turn the extension off or uninstall it and Super+V goes back to GNOME. If you'd rather keep GNOME's Super+V, turn off "Use Super+V" in Settings and set your own shortcut.

## Uninstall

```bash
./uninstall.sh
```

Then log out and back in. Your saved history stays in `~/.local/share/clipboard-history`; delete that folder if you want it gone too.

## Good to know

- Only GNOME Shell can watch the clipboard on Wayland, which is why this is a GNOME extension and not a normal app.
- Images are kept as PNG. Files copied in the file manager are not kept (only text and images).
- It's a clipboard history, so it can hold things you copied by accident. Use Private mode, the ignore list, or Clear when it matters.

## Troubleshooting

- **Super+V still opens notifications:** log out and back in once after installing. Check it's on: `gnome-extensions info clipboard-history@cbytestech.com`.
- **Picking an item doesn't paste:** some apps ignore simulated key presses. The item is still on your clipboard; press Ctrl+V yourself. Or turn off "Paste when picked" in Settings.
- **Errors:** `journalctl --user -b | grep -i clipboard-history`

## License

GPL-2.0-or-later, the same license as GNOME Shell. Made by [CookieBytes Technologies](https://github.com/cbytestech).
