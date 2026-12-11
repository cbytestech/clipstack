// extension/extension.js
// Clipboard History: a Windows-style (Win+V) clipboard history for GNOME Shell.
// Watches the clipboard (text and PNG images), keeps the last N items plus pinned ones,
// and shows a searchable popup at the mouse on Super+V. Picking an item puts it back on
// the clipboard and, if paste-on-select is on, presses Ctrl+V (Ctrl+Shift+V in terminals)
// in the window you were in.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const MAX_TEXT_BYTES = 1024 * 1024;        // don't keep text over 1 MB
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;  // or images over 15 MB
const PREVIEW_CHARS = 300;
const SAVE_DELAY_MS = 1500;
const PASSWORD_HINT = 'x-kde-passwordManagerHint';  // set by KeePassXC and others on secrets
// St.BoxLayout got 'orientation' in GNOME 48; older versions only have 'vertical'.
function vbox(params = {}) {
    try {
        return new St.BoxLayout({...params, orientation: Clutter.Orientation.VERTICAL});
    } catch {
        return new St.BoxLayout({...params, vertical: true});
    }
}

const TERMINAL_RE = /terminal|kitty|alacritty|wezterm|konsole|ptyxis|tilix|foot|ghostty|xterm|terminator|guake|tilda|blackbox|warp/i;

// ---------------------------------------------------------------------------------------------
// History: the list of items, saved as JSON with images as PNG files next to it.
// Item: {id, type: 'text'|'image', text?, image?, pinned, time}
// ---------------------------------------------------------------------------------------------
class History {
    constructor(settings) {
        this._settings = settings;
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'clipboard-history']);
        this._imageDir = GLib.build_filenamev([this._dir, 'images']);
        this._file = Gio.File.new_for_path(GLib.build_filenamev([this._dir, 'history.json']));
        this.items = [];
        this._saveId = 0;
        GLib.mkdir_with_parents(this._imageDir, 0o700);
        this._load();
    }

    _load() {
        try {
            const [ok, bytes] = this._file.load_contents(null);
            if (!ok)
                return;
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (Array.isArray(data?.items))
                this.items = data.items.filter(i => i.type === 'text' ? typeof i.text === 'string'
                    : i.type === 'image' && GLib.file_test(this.imagePath(i), GLib.FileTest.EXISTS));
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`clipboard-history: could not read history: ${e.message}`);
        }
    }

    imagePath(item) {
        return GLib.build_filenamev([this._imageDir, `${item.image}.png`]);
    }

    // Add a new text or image item (or move an equal one to the top). Returns true if the list changed.
    add(entry) {
        const same = this.items.findIndex(i => i.type === entry.type &&
            (entry.type === 'text' ? i.text === entry.text : i.image === entry.image));
        if (same === 0)
            return false;
        let item;
        if (same > 0)
            [item] = this.items.splice(same, 1);
        else
            item = {...entry, id: GLib.uuid_string_random(), pinned: false};
        item.time = Date.now();
        this.items.unshift(item);
        this._trim();
        this.changed();
        return true;
    }

    remove(id) {
        this.items = this.items.filter(i => i.id !== id);
        this._cleanImages();
        this.changed();
    }

    togglePin(id) {
        const item = this.items.find(i => i.id === id);
        if (item) {
            item.pinned = !item.pinned;
            this.changed();
        }
    }

    // Clear everything except pinned items.
    clear() {
        this.items = this.items.filter(i => i.pinned);
        this._cleanImages();
        this.changed();
    }

    _trim() {
        const max = this._settings.get_int('history-size');
        let unpinned = 0;
        this.items = this.items.filter(i => i.pinned || ++unpinned <= max);
        this._cleanImages();
    }

    // Delete image files no item points to.
    _cleanImages() {
        const keep = new Set(this.items.filter(i => i.type === 'image').map(i => `${i.image}.png`));
        try {
            const dir = Gio.File.new_for_path(this._imageDir);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null))) {
                if (!keep.has(info.get_name()))
                    dir.get_child(info.get_name()).delete(null);
            }
            en.close(null);
        } catch (e) {
            console.warn(`clipboard-history: image cleanup failed: ${e.message}`);
        }
    }

    // Save soon (several copies in a row cause one write).
    changed() {
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this.save();
            return GLib.SOURCE_REMOVE;
        });
    }

    save() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
        }
        const items = this._settings.get_boolean('save-history') ? this.items : this.items.filter(i => i.pinned);
        const bytes = new TextEncoder().encode(JSON.stringify({version: 1, items}));
        try {
            // history can hold copied secrets: owner-only file
            this._file.replace_contents(bytes, null, false, Gio.FileCreateFlags.PRIVATE, null);
        } catch (e) {
            console.warn(`clipboard-history: could not save history: ${e.message}`);
        }
    }

    destroy() {
        this.save();
        if (!this._settings.get_boolean('save-history')) {
            this.items = this.items.filter(i => i.pinned);
            this._cleanImages();
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Popup: search box, list of items, keyboard driven. Opens at the mouse, modal.
// ---------------------------------------------------------------------------------------------
class Popup {
    constructor(ext) {
        this._ext = ext;
        this._rows = [];
        this._selected = 0;
        this._grab = null;

        // full-screen catcher: a click outside the panel closes the popup
        this._backdrop = new St.Widget({reactive: true, x: 0, y: 0, style_class: 'clip-backdrop'});
        this._backdrop.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (x < px || y < py || x > px + pw || y > py + ph)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = vbox({style_class: 'clip-popup'});
        this._backdrop.add_child(this._panel);

        const header = new St.BoxLayout({style_class: 'clip-header'});
        this._entry = new St.Entry({
            style_class: 'clip-search', hint_text: _('Search clipboard'), can_focus: true, x_expand: true,
        });
        this._entry.clutter_text.connect('text-changed', () => this._fill());
        this._entry.clutter_text.connect('key-press-event', (_a, event) => this._onKey(event));
        header.add_child(this._entry);

        const clearBtn = new St.Button({
            style_class: 'clip-icon-button', can_focus: false,
            child: new St.Icon({icon_name: 'edit-clear-all-symbolic', icon_size: 16}),
        });
        clearBtn.connect('clicked', () => {
            this._ext.history.clear();
            this._fill();
        });
        header.add_child(clearBtn);
        this._panel.add_child(header);

        this._status = new St.Label({style_class: 'clip-status', visible: false});
        this._panel.add_child(this._status);

        this._list = vbox({style_class: 'clip-list'});
        this._scroll = new St.ScrollView({
            style_class: 'clip-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, y_expand: true,
        });
        this._scroll.set_child(this._list);
        this._panel.add_child(this._scroll);

        this._panel.add_child(new St.Label({
            style_class: 'clip-footer',
            text: _('Enter paste · Ctrl+P pin · Delete remove · Esc close'),
        }));
    }

    get isOpen() {
        return this._grab !== null;
    }

    open() {
        if (this.isOpen)
            return;
        this._target = global.display.focus_window;
        this._entry.text = '';
        this._selected = 0;
        this._fill();

        Main.layoutManager.uiGroup.add_child(this._backdrop);
        this._backdrop.set_size(global.stage.width, global.stage.height);
        this._place();

        this._grab = Main.pushModal(this._backdrop);
        if (!this._grab) {  // another modal (e.g. the lock screen) is up
            Main.layoutManager.uiGroup.remove_child(this._backdrop);
            return;
        }
        global.stage.set_key_focus(this._entry.clutter_text);
    }

    close() {
        if (!this.isOpen)
            return;
        Main.popModal(this._grab);
        this._grab = null;
        Main.layoutManager.uiGroup.remove_child(this._backdrop);
    }

    // Put the panel at the mouse, kept inside the monitor it's on.
    _place() {
        const [mx, my] = global.get_pointer();
        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        const [, natW] = this._panel.get_preferred_width(-1);
        const [, natH] = this._panel.get_preferred_height(natW);
        const x = Math.max(area.x + 8, Math.min(mx, area.x + area.width - natW - 8));
        const y = Math.max(area.y + 8, Math.min(my, area.y + area.height - natH - 8));
        this._panel.set_position(Math.round(x), Math.round(y));
    }

    _matches(item, query) {
        if (!query)
            return true;
        return item.type === 'text' && item.text.toLowerCase().includes(query);
    }

    // Rebuild the list from the history (pinned first, then newest first).
    _fill() {
        this._list.destroy_all_children();
        this._rows = [];
        const query = this._entry.text.trim().toLowerCase();
        const items = this._ext.history.items.filter(i => this._matches(i, query));
        const ordered = [...items.filter(i => i.pinned), ...items.filter(i => !i.pinned)];

        const paused = this._ext.settings.get_boolean('private-mode');
        this._status.visible = paused || ordered.length === 0;
        this._status.text = paused ? _('Private mode is on: new copies are not recorded')
            : query ? _('Nothing matches') : _('Copy something and it shows up here');

        for (const item of ordered)
            this._rows.push(this._makeRow(item));
        this._selected = Math.min(this._selected, Math.max(0, this._rows.length - 1));
        this._highlight();
    }

    _makeRow(item) {
        const row = new St.Button({style_class: 'clip-row', can_focus: false, x_expand: true});
        const box = new St.BoxLayout({x_expand: true});
        row.set_child(box);

        if (item.type === 'image') {
            const file = Gio.File.new_for_path(this._ext.history.imagePath(item));
            box.add_child(new St.Widget({
                style_class: 'clip-thumb',
                style: `background-image: url("${file.get_uri()}");`,
            }));
            box.add_child(new St.Label({text: _('Image'), style_class: 'clip-image-label', y_align: Clutter.ActorAlign.CENTER, x_expand: true}));
        } else {
            let text = item.text.length > PREVIEW_CHARS ? `${item.text.slice(0, PREVIEW_CHARS)}…` : item.text;
            text = text.replace(/\s+/g, ' ').trim() || _('(blank)');
            const label = new St.Label({text, style_class: 'clip-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.set_line_wrap(true);
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            label.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            box.add_child(label);
        }

        const pin = new St.Button({
            style_class: `clip-icon-button clip-pin${item.pinned ? ' pinned' : ''}`, can_focus: false,
            child: new St.Icon({icon_name: 'view-pin-symbolic', icon_size: 14}),
        });
        pin.connect('clicked', () => {
            this._ext.history.togglePin(item.id);
            this._fill();
        });
        const del = new St.Button({
            style_class: 'clip-icon-button', can_focus: false,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
        });
        del.connect('clicked', () => {
            this._ext.history.remove(item.id);
            this._fill();
        });
        box.add_child(pin);
        box.add_child(del);

        row.connect('clicked', () => this._pick(item));
        row.connect('notify::hover', () => {
            if (row.hover) {
                this._selected = this._rows.findIndex(r => r.row === row);
                this._highlight(false);
            }
        });
        this._list.add_child(row);
        return {row, item};
    }

    _highlight(scroll = true) {
        this._rows.forEach((r, i) => {
            if (i === this._selected)
                r.row.add_style_pseudo_class('selected');
            else
                r.row.remove_style_pseudo_class('selected');
        });
        const cur = this._rows[this._selected];
        if (cur && scroll)
            ensureActorVisibleInScrollView(this._scroll, cur.row);
    }

    _onKey(event) {
        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = state & Clutter.ModifierType.CONTROL_MASK;
        const cur = this._rows[this._selected];

        if (sym === Clutter.KEY_Escape || (sym === Clutter.KEY_v && state & Clutter.ModifierType.MOD4_MASK)) {
            this.close();
        } else if (sym === Clutter.KEY_Down || sym === Clutter.KEY_Tab) {
            if (this._rows.length)
                this._selected = (this._selected + 1) % this._rows.length;
            this._highlight();
        } else if (sym === Clutter.KEY_Up || sym === Clutter.KEY_ISO_Left_Tab) {
            if (this._rows.length)
                this._selected = (this._selected - 1 + this._rows.length) % this._rows.length;
            this._highlight();
        } else if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
            if (cur)
                this._pick(cur.item);
        } else if (sym === Clutter.KEY_Delete && cur && (ctrl || !this._entry.text)) {
            this._ext.history.remove(cur.item.id);
            this._fill();
        } else if (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P) && cur) {
            this._ext.history.togglePin(cur.item.id);
            this._fill();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _pick(item) {
        const target = this._target;
        this.close();
        this._ext.useItem(item, target);
    }

    destroy() {
        this.close();
        this._backdrop.destroy();
    }
}

// ---------------------------------------------------------------------------------------------
// Top bar icon
// ---------------------------------------------------------------------------------------------
const Indicator = GObject.registerClass(
class ClipboardHistoryIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, _('Clipboard History'));
        this._ext = ext;
        this._icon = new St.Icon({icon_name: 'edit-paste-symbolic', style_class: 'system-status-icon'});
        this.add_child(this._icon);

        const open = new PopupMenu.PopupMenuItem(_('Open clipboard history'));
        open.connect('activate', () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            ext.popup.open();
            return GLib.SOURCE_REMOVE;
        }));
        this.menu.addMenuItem(open);

        this._private = new PopupMenu.PopupSwitchMenuItem(_('Private mode (pause recording)'),
            ext.settings.get_boolean('private-mode'));
        this._private.connect('toggled', (_i, on) => ext.settings.set_boolean('private-mode', on));
        this.menu.addMenuItem(this._private);

        const clear = new PopupMenu.PopupMenuItem(_('Clear history (keeps pinned)'));
        clear.connect('activate', () => ext.history.clear());
        this.menu.addMenuItem(clear);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const prefs = new PopupMenu.PopupMenuItem(_('Settings'));
        prefs.connect('activate', () => ext.openPreferences());
        this.menu.addMenuItem(prefs);

        this._sync();
    }

    _sync() {
        const on = this._ext.settings.get_boolean('private-mode');
        this._private.setToggleState(on);
        this._icon.icon_name = on ? 'changes-prevent-symbolic' : 'edit-paste-symbolic';
    }
});

// ---------------------------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------------------------
export default class ClipboardHistoryExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.history = new History(this.settings);
        this.popup = new Popup(this);
        this._clipboard = St.Clipboard.get_default();
        this._indicator = null;
        this._settingsIds = [];

        this._selection = global.display.get_selection();
        this._ownerId = this._selection.connect('owner-changed', (_s, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._onClipboardChanged();
        });

        this._takeSuperV();
        Main.wm.addKeybinding('toggle-popup', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this.popup.isOpen ? this.popup.close() : this.popup.open());

        const watch = (key, fn) => this._settingsIds.push(this.settings.connect(`changed::${key}`, fn));
        watch('show-indicator', () => this._syncIndicator());
        watch('private-mode', () => this._indicator?._sync());
        watch('history-size', () => {
            this.history._trim();
            this.history.changed();
        });
        watch('clear-request', () => this.history.clear());
        watch('take-over-super-v', () => this.settings.get_boolean('take-over-super-v')
            ? this._takeSuperV() : this._giveBackSuperV());
        this._syncIndicator();
    }

    disable() {
        Main.wm.removeKeybinding('toggle-popup');
        this._giveBackSuperV();
        this._selection.disconnect(this._ownerId);
        this._settingsIds.forEach(id => this.settings.disconnect(id));
        this._indicator?.destroy();
        this.popup.destroy();
        this.history.destroy();
        this._indicator = this.popup = this.history = this._clipboard = this._selection = null;
        this._virtualKeyboard = null;
        this.settings = null;
    }

    _syncIndicator() {
        const want = this.settings.get_boolean('show-indicator');
        if (want && !this._indicator) {
            this._indicator = new Indicator(this);
            Main.panel.addToStatusArea(this.uuid, this._indicator);
        } else if (!want && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    // GNOME binds Super+V to the notification list. Take it while we're on; put it back on disable.
    _takeSuperV() {
        if (!this.settings.get_boolean('take-over-super-v'))
            return;
        const shellKeys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const current = shellKeys.get_strv('toggle-message-tray');
        const ours = this.settings.get_strv('toggle-popup').map(k => k.toLowerCase());
        const kept = current.filter(k => !ours.includes(k.toLowerCase()));
        if (kept.length === current.length)
            return;
        if (this.settings.get_strv('saved-message-tray-keys').length === 0)
            this.settings.set_strv('saved-message-tray-keys', current);
        shellKeys.set_strv('toggle-message-tray', kept);
    }

    _giveBackSuperV() {
        const saved = this.settings.get_strv('saved-message-tray-keys');
        if (saved.length === 0)
            return;
        const shellKeys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        shellKeys.set_strv('toggle-message-tray', saved);
        this.settings.set_strv('saved-message-tray-keys', []);
    }

    _excludedNow() {
        const win = global.display.focus_window;
        if (!win)
            return false;
        const names = [win.get_wm_class(), win.get_wm_class_instance(), win.get_gtk_application_id(), win.get_sandboxed_app_id()]
            .filter(Boolean).map(s => s.toLowerCase());
        return this.settings.get_strv('excluded-apps').some(ex => names.includes(ex.toLowerCase()));
    }

    _onClipboardChanged() {
        if (this.settings.get_boolean('private-mode') || this._excludedNow())
            return;
        const mimes = this._clipboard.get_mimetypes(CLIPBOARD) ?? [];
        if (mimes.includes(PASSWORD_HINT))
            return;

        if (mimes.includes('image/png') && this.settings.get_boolean('keep-images')) {
            this._clipboard.get_content(CLIPBOARD, 'image/png', (_c, bytes) => {
                if (!this.history || !bytes || bytes.get_size() === 0 || bytes.get_size() > MAX_IMAGE_BYTES)
                    return;
                const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
                const path = GLib.build_filenamev([GLib.get_user_data_dir(), 'clipboard-history', 'images', `${hash}.png`]);
                const file = Gio.File.new_for_path(path);
                if (!file.query_exists(null))
                    file.replace_contents(bytes.toArray(), null, false, Gio.FileCreateFlags.PRIVATE, null);
                this.history.add({type: 'image', image: hash});
            });
            return;
        }

        this._clipboard.get_text(CLIPBOARD, (_c, text) => {
            if (!this.history || !text || text.length > MAX_TEXT_BYTES || !text.trim())
                return;
            this.history.add({type: 'text', text});
        });
    }

    // Put the item back on the clipboard and paste it into the window the user was in.
    useItem(item, target) {
        if (item.type === 'image') {
            try {
                const [, contents] = Gio.File.new_for_path(this.history.imagePath(item)).load_contents(null);
                this._clipboard.set_content(CLIPBOARD, 'image/png', new GLib.Bytes(contents));
            } catch (e) {
                Main.notify(_('Clipboard History'), _('That image is no longer on disk.'));
                this.history.remove(item.id);
                return;
            }
        } else {
            this._clipboard.set_text(CLIPBOARD, item.text);
        }

        if (!this.settings.get_boolean('paste-on-select') || !target)
            return;
        target.activate(global.get_current_time());
        // give focus a moment to land back in the window, then press the paste keys
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._pasteInto(target);
            return GLib.SOURCE_REMOVE;
        });
    }

    _pasteInto(target) {
        if (!this._virtualKeyboard) {
            const seat = Clutter.get_default_backend().get_default_seat();
            this._virtualKeyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        const terminal = TERMINAL_RE.test(`${target.get_wm_class() ?? ''} ${target.get_gtk_application_id() ?? ''}`);
        const keys = terminal ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_v] : [Clutter.KEY_Control_L, Clutter.KEY_v];
        const kb = this._virtualKeyboard;
        const t = GLib.get_monotonic_time();
        keys.forEach(k => kb.notify_keyval(t, k, Clutter.KeyState.PRESSED));
        [...keys].reverse().forEach(k => kb.notify_keyval(t + 10, k, Clutter.KeyState.RELEASED));
    }
}
