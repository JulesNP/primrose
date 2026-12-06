// Player preferences (colorblind symbols, sound, turbo). Kept in localStorage and
// synced to the server for logged-in players.

import type { Settings } from '../shared/api.ts';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../shared/rules.ts';

const KEY = 'primrose.settings';

const load = (): Settings => {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return sanitizeSettings(JSON.parse(raw));
  } catch {
    // storage may be unavailable in some web views
  }
  return { ...DEFAULT_SETTINGS };
};

export const prefs: Settings = load();

let onChange: (s: Settings) => void = () => {};
export const setPrefsListener = (fn: (s: Settings) => void) => {
  onChange = fn;
};

export const updatePrefs = (patch: Partial<Settings>, notify = true): void => {
  Object.assign(prefs, patch);
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
  if (notify) onChange({ ...prefs });
};
