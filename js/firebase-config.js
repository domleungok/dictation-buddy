/**
 * Dictation Buddy · Firebase Cloud Configuration
 *
 * To enable multi-parent Google / Email Login and real-time Web <-> Installed PWA sync
 * for everyone using your GitHub Pages site:
 *   1. Follow the 3-minute steps in FIREBASE_SETUP.md
 *   2. Paste your Firebase Web App config values below and commit to main.
 *
 * Note: Firebase Web API keys are public identifiers by design. Data privacy between
 * parents is strictly enforced by your Cloud Firestore Security Rules (firestore.rules).
 */

export const DEFAULT_FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

const CUSTOM_CONFIG_KEY = 'dictation_buddy_firebase_config_v1';

export function isValidFirebaseConfig(cfg) {
  return Boolean(
    cfg &&
      typeof cfg === 'object' &&
      typeof cfg.apiKey === 'string' &&
      cfg.apiKey.trim().length > 8 &&
      typeof cfg.authDomain === 'string' &&
      cfg.authDomain.trim().length > 3 &&
      typeof cfg.projectId === 'string' &&
      cfg.projectId.trim().length > 2
  );
}

export function getCustomFirebaseConfig() {
  try {
    const raw = localStorage.getItem(CUSTOM_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidFirebaseConfig(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function getEffectiveFirebaseConfig() {
  const custom = getCustomFirebaseConfig();
  if (custom) return custom;
  if (isValidFirebaseConfig(DEFAULT_FIREBASE_CONFIG)) return DEFAULT_FIREBASE_CONFIG;
  return null;
}

export function isFirebaseConfigured() {
  return Boolean(getEffectiveFirebaseConfig());
}

export function saveCustomFirebaseConfig(rawInput) {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    // Allow pasting either strict JSON or a JS object literal from Firebase Console
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const normalized = trimmed
        .replace(/^const\s+\w+\s*=\s*/, '')
        .replace(/;+\s*$/, '')
        .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
        .replace(/'/g, '"')
        .replace(/,\s*}/g, '}');
      parsed = JSON.parse(normalized);
    }
  }
  if (!isValidFirebaseConfig(parsed)) {
    throw new Error('Invalid Firebase configuration');
  }
  const clean = {
    apiKey: parsed.apiKey.trim(),
    authDomain: parsed.authDomain.trim(),
    projectId: parsed.projectId.trim(),
    storageBucket: (parsed.storageBucket || '').trim(),
    messagingSenderId: (parsed.messagingSenderId || '').trim(),
    appId: (parsed.appId || '').trim(),
  };
  localStorage.setItem(CUSTOM_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function clearCustomFirebaseConfig() {
  localStorage.removeItem(CUSTOM_CONFIG_KEY);
}
