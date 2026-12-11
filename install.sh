#!/usr/bin/env bash
# install.sh
# Installs Clipboard History for the current user. Run it from the folder you downloaded: ./install.sh
set -euo pipefail

UUID="clipboard-history@cbytestech.com"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/extension"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

command -v gnome-shell >/dev/null || { echo "This needs GNOME Shell (Ubuntu's normal desktop)."; exit 1; }
command -v glib-compile-schemas >/dev/null || { echo "Missing glib-compile-schemas: sudo apt install libglib2.0-bin"; exit 1; }

ver=$(gnome-shell --version | grep -oE '[0-9]+' | head -1)
if [ "$ver" -lt 45 ]; then
  echo "GNOME $ver is too old; this needs GNOME 45 or newer (Ubuntu 24.04 or newer)."
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
if [ -L "$DEST" ]; then rm "$DEST"; fi
rm -rf "$DEST"
cp -r "$SRC" "$DEST"
glib-compile-schemas "$DEST/schemas"
gnome-extensions enable "$UUID" 2>/dev/null || \
  gsettings set org.gnome.shell enabled-extensions "$(python3 -c "
import ast,subprocess
cur=ast.literal_eval(subprocess.check_output(['gsettings','get','org.gnome.shell','enabled-extensions']).decode().replace('@as ',''))
print(str(sorted(set(cur)|{'$UUID'})))")"

echo "Installed to $DEST"
if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  echo "Log out and back in once, then press Super+V."
else
  echo "Press Alt+F2, type r, press Enter (or log out and back in), then press Super+V."
fi
