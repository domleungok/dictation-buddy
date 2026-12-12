/**
 * Dictation Buddy · Local Persistence Store & Live Cross-Tab/PWA Sync
 * Supports isolated per-account localStorage caching (guest vs Firebase uid),
 * conflict-safe cloud merging, and live BroadcastChannel / storage / visibility sync.
 */

const BASE_KEYS = {
  LISTS: 'dictation_buddy_lists_v1',
  MISTAKES: 'dictation_buddy_mistakes_v1',
  PREFS: 'dictation_buddy_prefs_v1',
};

let activeNamespace = 'guest';
const syncChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('dictation_buddy_sync_v1') : null;

export function setStorageNamespace(uid) {
  activeNamespace = uid ? String(uid) : 'guest';
}

export function getStorageNamespace() {
  return activeNamespace;
}

function getKey(kind) {
  if (activeNamespace === 'guest') return BASE_KEYS[kind];
  return `dictation_buddy_u_${activeNamespace}_${kind.toLowerCase()}_v1`;
}

export const LANG_META = {
  'zh-HK': { label: '粵語', fullLabel: '粵語 (zh-HK)', badgeClass: 'badge-zh-HK' },
  en: { label: '英文', fullLabel: '英文 (English)', badgeClass: 'badge-en' },
  'zh-CN': { label: '普通話', fullLabel: '普通話 (zh-CN)', badgeClass: 'badge-zh-CN' },
};

export const SAMPLE_IDS = new Set(['sample-zh-hk-1', 'sample-en-1', 'sample-zh-cn-1']);

const DEFAULT_LISTS = [
  {
    id: 'sample-zh-hk-1',
    title: '中文默書 · 詞語與標點練習',
    lang: 'zh-HK',
    speakPunctuation: true,
    items: [
      '清晨的陽光灑在窗台上，微風輕輕吹過。',
      '「請問圖書館在哪裏？」小明禮貌地問。',
      '書包裏有鉛筆、橡皮擦、尺子和練習簿。',
      '只要堅持不懈，我們一定能夠克服困難！',
      '聚精會神',
      '一絲不苟',
      '循序漸進',
      '學無止境',
    ],
    createdAt: Date.now() - 86400000 * 3,
    updatedAt: Date.now() - 86400000 * 3,
  },
  {
    id: 'sample-en-1',
    title: 'English Dictation · Vocab & Sentences',
    lang: 'en',
    speakPunctuation: true,
    items: [
      'environment',
      'responsibility',
      'neighbourhood',
      'Wednesday, 14th October',
      'Please remember to bring your dictionary, ruler, and notebook.',
      '"Would you like to join the reading club?" asked Emily.',
      'Practice makes perfect!',
    ],
    createdAt: Date.now() - 86400000 * 2,
    updatedAt: Date.now() - 86400000 * 2,
  },
  {
    id: 'sample-zh-cn-1',
    title: '普通話默書 · 課文與成語',
    lang: 'zh-CN',
    speakPunctuation: true,
    items: [
      '春風拂面，花兒綻放出燦爛的笑容。',
      '勤奮學習、樂於助人，是好學生的美德。',
      '「你今天準備好默書了嗎？」老師微笑着問。',
      '持之以恆',
      '全神貫注',
    ],
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 86400000,
  },
];

const DEFAULT_PREFS = {
  uiLang: 'zh-HK', // 'zh-HK' | 'en' (independent of dictation audio lang!)
  activeListId: 'sample-zh-hk-1',
  mode: 'paper', // 'paper' | 'typing'
  lang: 'zh-HK',
  speakPunctuation: true,
  rate: 0.85,
  repeatCount: 2,
  pauseSeconds: 7,
  shuffle: false,
  strictPunctuation: true,
  caseSensitive: false,
  voicesByLang: {},
};

function safeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWrite(key, value, { silent = false } = {}) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    if (!silent && syncChannel) {
      syncChannel.postMessage({ type: 'storage_updated', namespace: activeNamespace, key, ts: Date.now() });
    }
  } catch (err) {
    console.warn('localStorage write failed:', err);
  }
}

export function subscribeCrossTabSync(onExternalUpdate) {
  if (typeof window === 'undefined') return () => {};

  let lastSignature = '';
  const notifyIfChanged = () => {
    const listsKey = getKey('LISTS');
    const mistakesKey = getKey('MISTAKES');
    const sig = `${localStorage.getItem(listsKey) || ''}|${localStorage.getItem(mistakesKey) || ''}`;
    if (sig !== lastSignature) {
      lastSignature = sig;
      onExternalUpdate();
    }
  };

  // Capture initial signature
  lastSignature = `${localStorage.getItem(getKey('LISTS')) || ''}|${localStorage.getItem(getKey('MISTAKES')) || ''}`;

  const onStorage = (e) => {
    if (e.key === getKey('LISTS') || e.key === getKey('MISTAKES') || e.key === getKey('PREFS')) {
      notifyIfChanged();
    }
  };

  const onBroadcast = (e) => {
    if (e.data?.namespace === activeNamespace) {
      notifyIfChanged();
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      notifyIfChanged();
    }
  };

  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onVisibility);
  if (syncChannel) syncChannel.addEventListener('message', onBroadcast);

  return () => {
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onVisibility);
    if (syncChannel) syncChannel.removeEventListener('message', onBroadcast);
  };
}

export function generateId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function getDefaultSampleLists() {
  return structuredClone(DEFAULT_LISTS);
}

export function loadLists({ seedIfEmpty = true } = {}) {
  const key = getKey('LISTS');
  const lists = safeRead(key, null);
  if (!Array.isArray(lists) || lists.length === 0) {
    if (!seedIfEmpty) return [];
    const initial = getDefaultSampleLists();
    safeWrite(key, initial, { silent: true });
    return initial;
  }
  return lists;
}

export function saveLists(lists, opts) {
  safeWrite(getKey('LISTS'), lists, opts);
}

export function upsertList(lists, payload) {
  const cleanItems = (payload.items || [])
    .map((s) => String(s).trim())
    .filter(Boolean);
  const now = Date.now();
  const existingIdx = payload.id ? lists.findIndex((l) => l.id === payload.id) : -1;

  if (existingIdx >= 0) {
    const updated = {
      ...lists[existingIdx],
      title: payload.title.trim() || '未命名題庫',
      lang: LANG_META[payload.lang] ? payload.lang : 'zh-HK',
      speakPunctuation: Boolean(payload.speakPunctuation),
      items: cleanItems,
      updatedAt: now,
    };
    const next = [...lists];
    next[existingIdx] = updated;
    saveLists(next);
    return { lists: next, list: updated };
  }

  const created = {
    id: generateId('list'),
    title: payload.title.trim() || '未命名題庫',
    lang: LANG_META[payload.lang] ? payload.lang : 'zh-HK',
    speakPunctuation: payload.speakPunctuation !== undefined ? Boolean(payload.speakPunctuation) : true,
    items: cleanItems,
    createdAt: now,
    updatedAt: now,
  };
  const next = [created, ...lists];
  saveLists(next);
  return { lists: next, list: created };
}

export function deleteList(lists, id) {
  const next = lists.filter((l) => l.id !== id);
  saveLists(next);
  return next;
}

/**
 * Conflict-safe merge for lists (keeps newest updatedAt per id, deduplicates identical titles+items).
 */
export function mergeLists(baseLists, incomingLists) {
  const byId = new Map();
  for (const list of baseLists || []) {
    if (list?.id) byId.set(list.id, list);
  }
  for (const list of incomingLists || []) {
    if (!list || !Array.isArray(list.items) || list.items.length === 0) continue;
    const id = list.id || generateId('list');
    const existing = byId.get(id);
    if (!existing || (list.updatedAt || 0) >= (existing.updatedAt || 0)) {
      byId.set(id, { ...list, id });
    }
  }
  return Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function loadMistakes() {
  const items = safeRead(getKey('MISTAKES'), []);
  return Array.isArray(items) ? items : [];
}

export function saveMistakes(mistakes, opts) {
  safeWrite(getKey('MISTAKES'), mistakes, opts);
}

export function mergeMistakes(baseMistakes, incomingMistakes) {
  const byKey = new Map();
  const keyOf = (m) => `${m.lang}::${m.text}`;
  for (const m of baseMistakes || []) {
    if (m?.text) byKey.set(keyOf(m), m);
  }
  for (const m of incomingMistakes || []) {
    if (!m?.text) continue;
    const k = keyOf(m);
    const existing = byKey.get(k);
    if (!existing || (m.lastWrongAt || 0) >= (existing.lastWrongAt || 0)) {
      byKey.set(k, {
        ...m,
        id: existing?.id || m.id || generateId('err'),
        wrongCount: Math.max(existing?.wrongCount || 1, m.wrongCount || 1),
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => (b.lastWrongAt || 0) - (a.lastWrongAt || 0));
}

export function recordMistake(mistakes, { text, lang, sourceList }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { mistakes, item: null };
  const safeLang = LANG_META[lang] ? lang : 'zh-HK';
  const now = Date.now();

  const idx = mistakes.findIndex((m) => m.text === cleanText && m.lang === safeLang);

  let next;
  let item;
  if (idx >= 0) {
    next = [...mistakes];
    item = {
      ...next[idx],
      wrongCount: (next[idx].wrongCount || 1) + 1,
      mastered: false,
      lastWrongAt: now,
      sourceList: sourceList || next[idx].sourceList,
    };
    next[idx] = item;
  } else {
    item = {
      id: generateId('err'),
      text: cleanText,
      lang: safeLang,
      sourceList: sourceList || '默書練習',
      wrongCount: 1,
      mastered: false,
      note: '',
      lastWrongAt: now,
    };
    next = [item, ...mistakes];
  }
  saveMistakes(next);
  return { mistakes: next, item };
}

export function setMistakeMastered(mistakes, id, mastered) {
  let updatedItem = null;
  const next = mistakes.map((m) => {
    if (m.id === id) {
      updatedItem = { ...m, mastered: Boolean(mastered) };
      return updatedItem;
    }
    return m;
  });
  saveMistakes(next);
  return { mistakes: next, item: updatedItem };
}

export function markMistakeMasteredByText(mistakes, text, lang) {
  let changed = false;
  let updatedItem = null;
  const next = mistakes.map((m) => {
    if (m.text === text && m.lang === lang && !m.mastered) {
      changed = true;
      updatedItem = { ...m, mastered: true };
      return updatedItem;
    }
    return m;
  });
  if (changed) saveMistakes(next);
  return { mistakes: next, changed, item: updatedItem };
}

export function updateMistakeNote(mistakes, id, note) {
  let updatedItem = null;
  const next = mistakes.map((m) => {
    if (m.id === id) {
      updatedItem = { ...m, note: String(note || '').trim() };
      return updatedItem;
    }
    return m;
  });
  saveMistakes(next);
  return { mistakes: next, item: updatedItem };
}

export function deleteMistake(mistakes, id) {
  const next = mistakes.filter((m) => m.id !== id);
  saveMistakes(next);
  return next;
}

export function clearMasteredMistakes(mistakes) {
  const removedIds = mistakes.filter((m) => m.mastered).map((m) => m.id);
  const next = mistakes.filter((m) => !m.mastered);
  saveMistakes(next);
  return { mistakes: next, removedIds };
}

export function loadPrefs() {
  const saved = safeRead(getKey('PREFS'), {});
  // Preserve UI language across guest/signed-in transitions if not yet set
  const globalUiLang = safeRead('dictation_buddy_ui_lang_v1', null);
  return {
    ...DEFAULT_PREFS,
    ...(globalUiLang ? { uiLang: globalUiLang } : {}),
    ...saved,
    voicesByLang: { ...(saved?.voicesByLang || {}) },
  };
}

export function savePrefs(prefs, opts) {
  if (prefs?.uiLang) {
    safeWrite('dictation_buddy_ui_lang_v1', prefs.uiLang, { silent: true });
  }
  safeWrite(getKey('PREFS'), prefs, opts);
}

export function exportAllData(lists, mistakes) {
  return JSON.stringify(
    {
      app: 'dictation-buddy',
      version: 1,
      exportedAt: new Date().toISOString(),
      lists,
      mistakes,
    },
    null,
    2
  );
}
