// extension/prefs.js
// Settings window (Extensions app > Clipboard History > Settings).

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class ClipboardHistoryPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        // History
        const history = new Adw.PreferencesGroup({title: _('History')});
        page.add(history);

        const size = new Adw.SpinRow({
            title: _('Items to keep'),
            subtitle: _('Pinned items are kept on top of this'),
            adjustment: new Gtk.Adjustment({lower: 5, upper: 500, step_increment: 5, page_increment: 25}),
        });
        settings.bind('history-size', size, 'value', Gio.SettingsBindFlags.DEFAULT);
        history.add(size);

        history.add(this._switch(settings, 'save-history', _('Keep history after logout'),
            _('Off: only pinned items survive a logout or restart')));
        history.add(this._switch(settings, 'keep-images', _('Keep copied images')));

        const clear = new Adw.ActionRow({title: _('Clear history'), subtitle: _('Pinned items stay')});
        const clearBtn = new Gtk.Button({label: _('Clear'), valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        clearBtn.connect('clicked', () => settings.set_int('clear-request', settings.get_int('clear-request') + 1));
        clear.add_suffix(clearBtn);
        history.add(clear);

        // Behavior
        const behavior = new Adw.PreferencesGroup({title: _('Behavior')});
        page.add(behavior);
        behavior.add(this._switch(settings, 'paste-on-select', _('Paste when picked'),
            _('Off: picking an item only copies it')));
        behavior.add(this._switch(settings, 'show-indicator', _('Show icon in the top bar')));
        behavior.add(this._switch(settings, 'take-over-super-v', _('Use Super+V'),
            _('GNOME normally opens notifications with Super+V; Super+M still does. Turned back when this is off.')));

        const shortcut = new Adw.EntryRow({
            title: _('Shortcut (for example <Super>v or <Ctrl><Alt>h)'),
            text: settings.get_strv('toggle-popup')[0] ?? '',
            show_apply_button: true,
        });
        shortcut.connect('apply', () => {
            const accel = shortcut.text.trim();
            const [ok] = Gtk.accelerator_parse(accel);
            if (ok && accel)
                settings.set_strv('toggle-popup', [accel]);
            else
                shortcut.text = settings.get_strv('toggle-popup')[0] ?? '';
        });
        behavior.add(shortcut);

        // Privacy
        const privacy = new Adw.PreferencesGroup({
            title: _('Privacy'),
            description: _('Passwords copied from KeePassXC and other managers that mark them as secret are never recorded.'),
        });
        page.add(privacy);
        privacy.add(this._switch(settings, 'private-mode', _('Private mode'), _('Pause recording until you turn this off')));

        const excluded = new Adw.EntryRow({
            title: _('Never record from these apps (comma separated window classes)'),
            text: settings.get_strv('excluded-apps').join(', '),
            show_apply_button: true,
        });
        excluded.connect('apply', () => settings.set_strv('excluded-apps',
            excluded.text.split(',').map(s => s.trim()).filter(Boolean)));
        privacy.add(excluded);
    }

    _switch(settings, key, title, subtitle = null) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
