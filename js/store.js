/**
 * Dictation Buddy · Local Persistence Store
 * Manages Word Lists, Mistake Bank, and User Preferences in localStorage.
 */

const KEYS = {
  LISTS: 'dictation_buddy_lists_v1',
  MISTAKES: 'dictation_buddy_mistakes_v1',
  PREFS: 'dictation_buddy_prefs_v1',
};

export const LANG_META = {
  'zh-HK': { label: '粵語', fullLabel: '粵語 (zh-HK)', badgeClass: 'badge-zh-HK' },
  'en': { label: '英文', fullLabel: '英文 (English)', badgeClass: 'badge-en' },
  'zh-CN': { label: '普通話', fullLabel: '普通話 (zh-CN)', badgeClass: 'badge-zh-CN' },
};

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

function safeWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage write failed:', err);
  }
}

export function generateId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadLists() {
  const lists = safeRead(KEYS.LISTS, null);
  if (!Array.isArray(lists) || lists.length === 0) {
    const initial = structuredClone(DEFAULT_LISTS);
    safeWrite(KEYS.LISTS, initial);
    return initial;
  }
  return lists;
}

export function saveLists(lists) {
  safeWrite(KEYS.LISTS, lists);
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

export function loadMistakes() {
  const items = safeRead(KEYS.MISTAKES, []);
  return Array.isArray(items) ? items : [];
}

export function saveMistakes(mistakes) {
  safeWrite(KEYS.MISTAKES, mistakes);
}

export function recordMistake(mistakes, { text, lang, sourceList }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return mistakes;
  const safeLang = LANG_META[lang] ? lang : 'zh-HK';
  const now = Date.now();

  const idx = mistakes.findIndex(
    (m) => m.text === cleanText && m.lang === safeLang
  );

  let next;
  if (idx >= 0) {
    next = [...mistakes];
    next[idx] = {
      ...next[idx],
      wrongCount: (next[idx].wrongCount || 1) + 1,
      mastered: false,
      lastWrongAt: now,
      sourceList: sourceList || next[idx].sourceList,
    };
  } else {
    next = [
      {
        id: generateId('err'),
        text: cleanText,
        lang: safeLang,
        sourceList: sourceList || '默書練習',
        wrongCount: 1,
        mastered: false,
        note: '',
        lastWrongAt: now,
      },
      ...mistakes,
    ];
  }
  saveMistakes(next);
  return next;
}

export function setMistakeMastered(mistakes, id, mastered) {
  const next = mistakes.map((m) => (m.id === id ? { ...m, mastered: Boolean(mastered) } : m));
  saveMistakes(next);
  return next;
}

export function markMistakeMasteredByText(mistakes, text, lang) {
  let changed = false;
  const next = mistakes.map((m) => {
    if (m.text === text && m.lang === lang && !m.mastered) {
      changed = true;
      return { ...m, mastered: true };
    }
    return m;
  });
  if (changed) saveMistakes(next);
  return { mistakes: next, changed };
}

export function updateMistakeNote(mistakes, id, note) {
  const next = mistakes.map((m) => (m.id === id ? { ...m, note: String(note || '').trim() } : m));
  saveMistakes(next);
  return next;
}

export function deleteMistake(mistakes, id) {
  const next = mistakes.filter((m) => m.id !== id);
  saveMistakes(next);
  return next;
}

export function clearMasteredMistakes(mistakes) {
  const next = mistakes.filter((m) => !m.mastered);
  saveMistakes(next);
  return next;
}

export function loadPrefs() {
  const saved = safeRead(KEYS.PREFS, {});
  return { ...DEFAULT_PREFS, ...saved, voicesByLang: { ...(saved?.voicesByLang || {}) } };
}

export function savePrefs(prefs) {
  safeWrite(KEYS.PREFS, prefs);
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
