/**
 * Dictation Buddy · Main Application Controller
 * Integrates Bilingual UI (zh-HK / English), Firebase Parent Login & Firestore Real-Time Sync,
 * Live Cross-Tab/PWA Sync, Multilingual TTS with Punctuation, Dual Modes, Mistake Bank,
 * Offline QR Share/Scan (Single + Sync-All Bundle), and High-Contrast Bilingual OCR.
 */

import {
  LANG_META,
  SAMPLE_IDS,
  setStorageNamespace,
  subscribeCrossTabSync,
  loadLists,
  saveLists,
  upsertList,
  deleteList,
  mergeLists,
  loadMistakes,
  saveMistakes,
  mergeMistakes,
  recordMistake,
  setMistakeMastered,
  markMistakeMasteredByText,
  updateMistakeNote,
  deleteMistake,
  clearMasteredMistakes,
  loadPrefs,
  savePrefs,
  exportAllData,
} from './store.js';
import { t, setUiLang, getUiLang, getAudioLangLabel, applyI18nToDOM } from './i18n.js';
import {
  isFirebaseConfigured,
  getCustomFirebaseConfig,
  saveCustomFirebaseConfig,
  clearCustomFirebaseConfig,
} from './firebase-config.js';
import { CloudSyncManager } from './cloud-sync.js';
import { DictationTTS, formatSpokenBreakdown } from './tts.js';
import { evaluateAnswer, renderDiffHTML, escapeHTML } from './diff.js';
import {
  encodeBundlePayload,
  renderShareCardCanvas,
  renderBundleShareCardCanvas,
  decodeListPayload,
  scanQrFromImageFile,
  OfflineCameraQrScanner,
} from './qr-share.js';
import {
  OCR_PRESETS,
  renderEnhancedImage,
  postProcessOcrText,
  runBilingualOcr,
} from './ocr.js';

// ============================================================================
// Application State
// ============================================================================

const tts = new DictationTTS();
const cloud = new CloudSyncManager();

const state = {
  view: 'practice',
  lists: loadLists(),
  mistakes: loadMistakes(),
  prefs: loadPrefs(),

  // Cloud / Account state
  cloudUser: null,
  cloudStatus: 'unconfigured', // 'unconfigured'|'signed_out'|'connecting'|'syncing'|'synced'|'error'
  cloudLastSyncedAt: null,
  didInitialCloudMerge: false,
  guestListsBeforeLogin: null,
  guestMistakesBeforeLogin: null,

  // Active dictation session
  session: {
    isMistakeReview: false,
    listId: '',
    title: '',
    lang: 'zh-HK',
    items: [],
    index: 0,
    revealed: false,
    autoRunning: false,
    countdownTimer: null,
    countdownLeft: 0,
    results: {},
    summaryOpen: false,
  },

  // Filters
  listFilter: 'all',
  listSearch: '',
  mistakeStatusFilter: 'pending',
  mistakeLangFilter: 'all',

  // QR share / import state
  currentShareUrl: '',
  currentShareTitle: '',
  pendingImport: null, // { type: 'single', list } | { type: 'bundle', lists }
  qrScanner: null,

  // OCR studio state
  ocr: {
    sourceImg: null,
    preset: 'high-contrast',
    rotation: 0,
    contrast: 55,
    brightness: 15,
    threshold: 1,
    grayscale: true,
    sharpen: true,
    showOriginal: false,
    running: false,
    lastRawText: '',
  },

  deferredInstallPrompt: null,
};

// ============================================================================
// DOM Helpers & Toast
// ============================================================================

const $ = (id) => document.getElementById(id);

function showToast(message, type = 'default', duration = 3200) {
  const stack = $('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type !== 'default' ? type : ''}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, duration);
}

function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
}

function formatShortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatTimeShort(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ============================================================================
// UI Language Switching (Independent from Dictation Audio Language!)
// ============================================================================

function applyUiLanguage(uiLang, { persist = true } = {}) {
  const normalized = setUiLang(uiLang);
  state.prefs.uiLang = normalized;
  if (persist) {
    savePrefs(state.prefs);
    cloud.pushPrefs(state.prefs).catch(() => {});
  }

  applyI18nToDOM(document);
  $('ui-lang-toggle-label').textContent = normalized === 'en' ? '中文' : 'EN';

  // Refresh dynamic views so every label, badge, and status reflects the chosen UI language
  syncOnlineStatusPill();
  renderAccountUI();
  populatePracticeListSelect();
  populateVoiceSelect();
  updateOcrSlidersUI();
  renderPracticeStage();
  renderListsView();
  renderMistakesView();
}

// ============================================================================
// Navigation & Badges
// ============================================================================

function switchView(viewName) {
  if (state.view === 'tools' && viewName !== 'tools') {
    stopQrCamera();
  }
  state.view = viewName;

  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'lists') renderListsView();
  if (viewName === 'mistakes') renderMistakesView();
  if (viewName === 'practice') renderPracticeStage();
}

function updateMistakeBadges() {
  const pending = state.mistakes.filter((m) => !m.mastered).length;
  for (const id of ['badge-mistakes-desktop', 'badge-mistakes-mobile']) {
    const el = $(id);
    if (!el) continue;
    el.dataset.count = String(pending);
    el.textContent = pending > 0 ? String(pending) : '';
  }
}

// ============================================================================
// Parent Account & Firebase Cloud Sync UI
// ============================================================================

function renderAccountUI() {
  const btn = $('btn-open-account');
  const avatar = $('header-account-avatar');
  const label = $('header-account-label');
  const storageBox = $('account-storage-box');
  const storageDesc = $('account-storage-desc');
  const signedInPanel = $('account-signed-in-panel');
  const signInPanel = $('account-signin-panel');
  const unconfBanner = $('firebase-unconfigured-banner');
  const authControls = $('firebase-auth-controls');

  const configured = isFirebaseConfigured();
  const user = state.cloudUser;

  if (user) {
    const displayName = user.displayName || user.email?.split('@')[0] || 'Parent';
    const initial = displayName.trim().charAt(0).toUpperCase() || 'P';
    btn.classList.add('signed-in');
    avatar.textContent = initial;
    label.textContent =
      state.cloudStatus === 'syncing' ? t('header.cloudSyncing') : displayName.slice(0, 12);

    storageBox.classList.add('cloud');
    storageDesc.textContent = t('account.storageCloud', { email: user.email || displayName });

    signedInPanel.classList.remove('hidden');
    signInPanel.classList.add('hidden');
    $('account-user-name').textContent = t('account.signedInAs', {
      name: `${displayName}${user.email ? ` (${user.email})` : ''}`,
    });
    $('account-last-synced').textContent = state.cloudLastSyncedAt
      ? t('account.lastSynced', { time: formatTimeShort(state.cloudLastSyncedAt) })
      : t('header.cloudSynced');
  } else {
    btn.classList.remove('signed-in');
    avatar.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
    label.textContent = t('header.accountGuest');

    storageBox.classList.remove('cloud');
    storageDesc.textContent = t('account.storageLocal');

    signedInPanel.classList.add('hidden');
    signInPanel.classList.remove('hidden');
    unconfBanner.classList.toggle('hidden', configured);
    authControls.classList.toggle('hidden', !configured);

    const customCfg = getCustomFirebaseConfig();
    if (customCfg && !$('input-firebase-config').value) {
      $('input-firebase-config').value = JSON.stringify(customCfg, null, 2);
    }
  }
}

function setupCloudSyncCallbacks() {
  cloud.onStatusChange = (status, ts) => {
    state.cloudStatus = status;
    if (ts) state.cloudLastSyncedAt = ts;
    renderAccountUI();
  };

  cloud.onAuthChange = (user) => {
    const prevUid = state.cloudUser?.uid || null;
    const nextUid = user?.uid || null;
    state.cloudUser = user;

    if (nextUid && nextUid !== prevUid) {
      // Snapshot custom guest lists before switching namespace so first-time sign-in never loses local work
      state.guestListsBeforeLogin = state.lists.filter((l) => !SAMPLE_IDS.has(l.id));
      state.guestMistakesBeforeLogin = [...state.mistakes];
      state.didInitialCloudMerge = false;

      setStorageNamespace(nextUid);
      state.lists = loadLists({ seedIfEmpty: true });
      state.mistakes = loadMistakes();
      const loadedPrefs = loadPrefs();
      // Keep current UI language choice intact
      loadedPrefs.uiLang = state.prefs.uiLang;
      state.prefs = loadedPrefs;

      populatePracticeListSelect();
      loadListIntoSession(state.prefs.activeListId, { applyListDefaults: false });
      renderListsView();
      renderMistakesView();
      closeModal('modal-account');
      showToast(t('toast.signedIn'), 'success');
    } else if (!nextUid && prevUid) {
      setStorageNamespace('guest');
      state.didInitialCloudMerge = false;
      state.lists = loadLists({ seedIfEmpty: true });
      state.mistakes = loadMistakes();
      const guestPrefs = loadPrefs();
      guestPrefs.uiLang = state.prefs.uiLang;
      state.prefs = guestPrefs;

      populatePracticeListSelect();
      loadListIntoSession(state.prefs.activeListId, { applyListDefaults: false });
      renderListsView();
      renderMistakesView();
      showToast(t('toast.signedOut'));
    }

    renderAccountUI();
  };

  cloud.onListsSnapshot = async (remoteLists) => {
    if (!state.cloudUser) return;

    // First snapshot after login: seed cloud if empty or merge any custom local guest lists
    if (!state.didInitialCloudMerge) {
      state.didInitialCloudMerge = true;
      const customGuest = state.guestListsBeforeLogin || [];
      state.guestListsBeforeLogin = null;

      if (remoteLists.length === 0) {
        const seedLists = customGuest.length > 0 ? mergeLists(state.lists, customGuest) : state.lists;
        state.lists = seedLists;
        saveLists(seedLists, { silent: true });
        cloud.syncAllToCloud(state.lists, state.mistakes, state.prefs).catch(() => {});
      } else {
        const merged = customGuest.length > 0 ? mergeLists(remoteLists, customGuest) : remoteLists;
        const hadNewLocal = merged.length > remoteLists.length;
        state.lists = merged;
        saveLists(merged, { silent: true });
        if (hadNewLocal) {
          cloud.syncAllToCloud(state.lists, state.mistakes, state.prefs).catch(() => {});
        }
      }
    } else if (remoteLists.length > 0) {
      state.lists = remoteLists;
      saveLists(remoteLists, { silent: true });
    }

    // Refresh UI cleanly without disrupting active dictation mid-word
    populatePracticeListSelect();
    if (!state.session.isMistakeReview) {
      const stillExists = state.lists.find((l) => l.id === state.session.listId);
      if (!stillExists && state.lists[0]) {
        loadListIntoSession(state.lists[0].id, { applyListDefaults: false });
      }
    }
    if (state.view === 'lists') renderListsView();
  };

  cloud.onMistakesSnapshot = (remoteMistakes) => {
    if (!state.cloudUser) return;
    const guestMistakes = state.guestMistakesBeforeLogin || [];
    state.guestMistakesBeforeLogin = null;

    if (guestMistakes.length > 0) {
      const merged = mergeMistakes(remoteMistakes, guestMistakes);
      state.mistakes = merged;
      saveMistakes(merged, { silent: true });
      if (merged.length > remoteMistakes.length) {
        cloud.syncAllToCloud(state.lists, state.mistakes, state.prefs).catch(() => {});
      }
    } else {
      state.mistakes = remoteMistakes;
      saveMistakes(remoteMistakes, { silent: true });
    }
    updateMistakeBadges();
    if (state.view === 'mistakes') renderMistakesView();
  };

  cloud.onPrefsSnapshot = (remotePrefs) => {
    if (!remotePrefs) return;
    if (remotePrefs.uiLang && remotePrefs.uiLang !== getUiLang()) {
      applyUiLanguage(remotePrefs.uiLang, { persist: false });
    }
  };
}

// ============================================================================
// Voices & Speech Controls
// ============================================================================

function populateVoiceSelect() {
  const select = $('select-voice');
  const hint = $('voice-status-hint');
  if (!select) return;

  const lang = state.prefs.lang;
  const voices = tts.getVoicesForLang(lang);
  const savedURI = state.prefs.voicesByLang[lang] || '';

  select.innerHTML = '';
  if (!tts.isSupported()) {
    const opt = document.createElement('option');
    opt.textContent = t('practice.voiceUnsupported');
    select.appendChild(opt);
    hint.textContent = t('practice.voiceUnsupportedHint');
    return;
  }

  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent =
    voices.length > 0
      ? t('practice.voiceAuto', { name: voices[0].name })
      : t('practice.voiceSystemDefault');
  select.appendChild(autoOpt);

  voices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === savedURI) opt.selected = true;
    select.appendChild(opt);
  });

  const langLabel = getAudioLangLabel(lang);
  if (voices.length > 0) {
    const chosen = tts.resolveVoice(lang, savedURI);
    hint.textContent = t('practice.voiceFoundHint', {
      count: voices.length,
      lang: langLabel,
      name: chosen ? chosen.name : voices[0].name,
    });
  } else if (tts.voices.length === 0) {
    hint.textContent = t('practice.voiceWaitingHint');
  } else {
    hint.textContent = t('practice.voiceMissingHint', { lang: langLabel });
  }
}

function updateSpeakingUI(isSpeaking, statusMessage = null) {
  const btn = $('btn-play-main');
  const icon = $('icon-play-main');
  const statusWrap = $('speaking-status');
  const statusText = $('speaking-status-text');

  const active = isSpeaking || state.session.autoRunning;
  btn.classList.toggle('speaking', active);
  statusWrap.classList.toggle('active', isSpeaking);

  if (active) {
    icon.innerHTML =
      '<rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect>';
  } else {
    icon.innerHTML = '<polygon points="6 4 20 12 6 20 6 4"></polygon>';
  }

  if (statusMessage) {
    statusText.textContent = statusMessage;
  } else if (!isSpeaking && !state.session.autoRunning) {
    statusText.textContent = t('stage.ready');
  }
}

function clearCountdown() {
  if (state.session.countdownTimer) {
    clearInterval(state.session.countdownTimer);
    state.session.countdownTimer = null;
  }
  state.session.countdownLeft = 0;
  $('countdown-chip').classList.add('hidden');
}

function stopPlayback(resetMessage = true) {
  state.session.autoRunning = false;
  clearCountdown();
  tts.stop();
  updateSpeakingUI(false, resetMessage ? t('stage.paused') : null);
}

// ============================================================================
// Practice Session Logic (Paper & Typing Dual Modes)
// ============================================================================

function populatePracticeListSelect() {
  const select = $('practice-list-select');
  if (!select) return;
  select.innerHTML = '';

  state.lists.forEach((list) => {
    const opt = document.createElement('option');
    opt.value = list.id;
    opt.textContent = `${list.title} (${getAudioLangLabel(list.lang)} · ${t('lists.itemCount', { count: list.items.length })})`;
    if (!state.session.isMistakeReview && list.id === state.prefs.activeListId) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });

  if (state.session.isMistakeReview) {
    const opt = document.createElement('option');
    opt.value = '__mistake_review__';
    opt.textContent = `★ ${state.session.title} (${t('lists.itemCount', { count: state.session.items.length })})`;
    opt.selected = true;
    select.prepend(opt);
  }
}

function loadListIntoSession(listId, { applyListDefaults = true } = {}) {
  stopPlayback(false);
  const list = state.lists.find((l) => l.id === listId) || state.lists[0];
  if (!list) return;

  state.prefs.activeListId = list.id;
  if (applyListDefaults) {
    state.prefs.lang = list.lang;
    state.prefs.speakPunctuation = list.speakPunctuation !== false;
  }
  savePrefs(state.prefs);

  const rawItems = list.items.map((text) => ({
    text,
    lang: state.prefs.lang,
    sourceList: list.title,
  }));

  state.session = {
    isMistakeReview: false,
    listId: list.id,
    title: list.title,
    lang: state.prefs.lang,
    items: state.prefs.shuffle ? shuffleArray(rawItems) : rawItems,
    index: 0,
    revealed: false,
    autoRunning: false,
    countdownTimer: null,
    countdownLeft: 0,
    results: {},
    summaryOpen: false,
  };

  syncConfigControlsFromPrefs();
  populatePracticeListSelect();
  renderPracticeStage();
}

function startMistakeReviewSession(mode = 'paper') {
  const pending = state.mistakes.filter((m) => {
    if (m.mastered) return false;
    if (state.mistakeLangFilter !== 'all' && m.lang !== state.mistakeLangFilter) return false;
    return true;
  });

  if (pending.length === 0) {
    showToast(t('toast.noPendingMistakes'), 'success');
    return;
  }

  stopPlayback(false);
  state.prefs.mode = mode;
  state.prefs.lang = pending[0].lang;
  savePrefs(state.prefs);

  const items = pending.map((m) => ({
    text: m.text,
    lang: m.lang,
    sourceList: m.sourceList || t('mistakes.title'),
  }));

  state.session = {
    isMistakeReview: true,
    listId: '__mistake_review__',
    title: t('mistakes.sessionTitle'),
    lang: pending[0].lang,
    items: state.prefs.shuffle ? shuffleArray(items) : items,
    index: 0,
    revealed: false,
    autoRunning: false,
    countdownTimer: null,
    countdownLeft: 0,
    results: {},
    summaryOpen: false,
  };

  syncConfigControlsFromPrefs();
  populatePracticeListSelect();
  switchView('practice');
  showToast(t('toast.loadedMistakes', { count: items.length }), 'success');
}

function getCurrentItem() {
  return state.session.items[state.session.index] || null;
}

function syncConfigControlsFromPrefs() {
  $('mode-btn-paper').classList.toggle('active', state.prefs.mode === 'paper');
  $('mode-btn-typing').classList.toggle('active', state.prefs.mode === 'typing');

  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.prefs.lang);
  });

  $('toggle-speak-punctuation').checked = Boolean(state.prefs.speakPunctuation);
  $('range-speech-rate').value = String(state.prefs.rate);
  $('speech-rate-value').textContent = `${Number(state.prefs.rate).toFixed(2)}x`;
  $('select-repeat-count').value = String(state.prefs.repeatCount);
  $('select-pause-seconds').value = String(state.prefs.pauseSeconds);
  $('toggle-shuffle-order').checked = Boolean(state.prefs.shuffle);
  $('chk-strict-punct').checked = Boolean(state.prefs.strictPunctuation);
  $('chk-case-sensitive').checked = Boolean(state.prefs.caseSensitive);

  populateVoiceSelect();
}

function renderPracticeStage() {
  const s = state.session;
  const item = getCurrentItem();
  const total = s.items.length;

  $('stage-list-title').textContent = s.title || '';
  const itemLang = item?.lang || state.prefs.lang;
  const langMeta = LANG_META[itemLang] || LANG_META['zh-HK'];
  const langBadge = $('stage-lang-badge');
  langBadge.className = `badge ${langMeta.badgeClass}`;
  langBadge.textContent = getAudioLangLabel(itemLang);

  $('stage-mode-badge').textContent =
    state.prefs.mode === 'paper' ? t('practice.modePaper') : t('practice.modeTyping');

  $('btn-practice-edit-list').disabled = s.isMistakeReview;
  $('btn-practice-share-qr').disabled = s.isMistakeReview;

  $('stage-active-body').classList.toggle('hidden', s.summaryOpen);
  $('stage-summary-body').classList.toggle('hidden', !s.summaryOpen);

  if (s.summaryOpen) {
    renderSummarySheet();
    return;
  }

  if (!item) {
    $('stage-counter-pill').textContent = t('stage.noItems');
    $('stage-progress-fill').style.width = '0%';
    return;
  }

  $('stage-counter-pill').textContent = t('stage.counter', { current: s.index + 1, total });
  $('stage-progress-fill').style.width = `${Math.round(((s.index + 1) / Math.max(1, total)) * 100)}%`;

  $('btn-prev-item').disabled = s.index <= 0;
  $('btn-next-item').disabled = s.index >= total - 1;

  const breakdown = formatSpokenBreakdown(item.text, itemLang, state.prefs.speakPunctuation);
  const punctBar = $('punct-preview-bar');
  if (state.prefs.speakPunctuation && breakdown) {
    punctBar.classList.remove('hidden');
    $('punct-preview-text').textContent = s.revealed ? breakdown : t('stage.punctHasHint');
  } else if (state.prefs.speakPunctuation) {
    punctBar.classList.remove('hidden');
    $('punct-preview-text').textContent = t('stage.punctNoneHint');
  } else {
    punctBar.classList.add('hidden');
  }

  const isPaper = state.prefs.mode === 'paper';
  $('panel-paper-mode').classList.toggle('hidden', !isPaper);
  $('panel-typing-mode').classList.toggle('hidden', isPaper);

  if (isPaper) {
    $('paper-answer-masked').classList.toggle('hidden', s.revealed);
    $('paper-answer-revealed').classList.toggle('hidden', !s.revealed);
    $('paper-answer-text').textContent = item.text;
    $('paper-spoken-breakdown').textContent = breakdown ? t('stage.spokenBreakdown', { text: breakdown }) : '';
    $('btn-paper-next-cta').textContent =
      s.index >= total - 1 ? t('stage.paperLastNext') : t('stage.paperNext');
  } else {
    const existingResult = s.results[s.index];
    const input = $('typing-answer-input');
    const diffCard = $('typing-diff-card');

    if (existingResult && existingResult.evalData) {
      input.value = existingResult.typed || '';
      renderTypingDiffCard(existingResult.evalData);
    } else {
      if (document.activeElement !== input) {
        input.value = existingResult?.typed || '';
      }
      diffCard.classList.add('hidden');
    }
    $('btn-typing-next').textContent =
      s.index >= total - 1 ? t('stage.typingLastNext') : t('stage.typingNext');
  }

  if (!tts.speaking && !state.session.autoRunning) {
    $('speaking-status-text').textContent = t('stage.ready');
  }
}

function renderTypingDiffCard(evalData) {
  const card = $('typing-diff-card');
  card.classList.remove('hidden', 'correct', 'incorrect');
  card.classList.add(evalData.isCorrect ? 'correct' : 'incorrect');

  $('typing-diff-verdict').textContent = evalData.isCorrect
    ? t('stage.verdictCorrect')
    : t('stage.verdictWrong');
  $('typing-diff-accuracy').textContent = t('stage.accuracy', { pct: evalData.accuracy });
  $('typing-diff-tokens').innerHTML = renderDiffHTML(evalData.ops);

  const breakdown = formatSpokenBreakdown(evalData.expected, state.prefs.lang, state.prefs.speakPunctuation);
  $('typing-diff-expected').innerHTML = `${escapeHTML(t('stage.expectedAnswer'))}<strong>${escapeHTML(evalData.expected)}</strong>${
    breakdown
      ? `<div style="margin-top:4px;font-size:0.8rem;color:var(--ink-muted);">${escapeHTML(t('stage.punctReadLabel'))}${escapeHTML(breakdown)}</div>`
      : ''
  }`;
}

async function speakCurrentItem({ slow = false, autoContinue = false, repeatOverride = null } = {}) {
  const item = getCurrentItem();
  if (!item) return;

  clearCountdown();
  const lang = state.session.isMistakeReview ? item.lang : state.prefs.lang;
  const rate = slow ? Math.max(0.55, Number(state.prefs.rate) - 0.22) : Number(state.prefs.rate);
  const repeatCount = repeatOverride ?? (slow ? 1 : Number(state.prefs.repeatCount));

  state.session.autoRunning = autoContinue;
  updateSpeakingUI(
    true,
    slow ? t('stage.readingSlow') : t('stage.readingItem', { num: state.session.index + 1 })
  );

  const completed = await tts.speakItem(item.text, {
    lang,
    voiceURI: state.prefs.voicesByLang[lang] || '',
    rate,
    speakPunctuation: state.prefs.speakPunctuation,
    repeatCount,
    onRepeatProgress: (rep, total) => {
      updateSpeakingUI(
        true,
        total > 1 ? t('stage.readingRepeat', { rep, total }) : t('stage.reading')
      );
    },
  });

  if (!completed) return;

  const pauseSecs = Number(state.prefs.pauseSeconds);
  if (autoContinue && state.prefs.mode === 'paper' && pauseSecs > 0) {
    if (state.session.index < state.session.items.length - 1) {
      startAdvanceCountdown(pauseSecs);
    } else {
      state.session.autoRunning = false;
      updateSpeakingUI(false, t('stage.allDone'));
      showToast(t('toast.allSpoken'), 'success');
    }
  } else {
    state.session.autoRunning = false;
    updateSpeakingUI(false, t('stage.itemDone'));
  }
}

function startAdvanceCountdown(seconds) {
  clearCountdown();
  state.session.countdownLeft = seconds;
  const chip = $('countdown-chip');
  chip.classList.remove('hidden');
  chip.textContent = t('stage.countdownChip', { sec: seconds });
  updateSpeakingUI(false, t('stage.countdownStatus', { sec: seconds }));

  state.session.countdownTimer = setInterval(() => {
    state.session.countdownLeft -= 1;
    if (state.session.countdownLeft <= 0) {
      clearCountdown();
      if (state.session.autoRunning && state.session.index < state.session.items.length - 1) {
        state.session.index += 1;
        state.session.revealed = false;
        renderPracticeStage();
        speakCurrentItem({ autoContinue: true });
      }
    } else {
      chip.textContent = t('stage.countdownChip', { sec: state.session.countdownLeft });
      updateSpeakingUI(false, t('stage.countdownStatus', { sec: state.session.countdownLeft }));
    }
  }, 1000);
}

function goToItem(nextIndex, { autoSpeak = false } = {}) {
  const total = state.session.items.length;
  if (nextIndex < 0 || nextIndex >= total) return;
  stopPlayback(false);
  state.session.index = nextIndex;
  state.session.revealed = false;
  renderPracticeStage();

  if (state.prefs.mode === 'typing') {
    $('typing-answer-input').focus();
  }
  if (autoSpeak) {
    speakCurrentItem({
      autoContinue: state.prefs.mode === 'paper' && Number(state.prefs.pauseSeconds) > 0,
    });
  }
}

function submitTypingAnswer({ skipAsWrong = false } = {}) {
  const item = getCurrentItem();
  if (!item) return;

  const input = $('typing-answer-input');
  const typed = skipAsWrong ? '' : input.value;
  if (!skipAsWrong && !typed.trim()) {
    showToast(t('toast.enterAnswerFirst'));
    input.focus();
    return;
  }

  const lang = state.session.isMistakeReview ? item.lang : state.prefs.lang;
  const evalData = evaluateAnswer(item.text, typed, {
    lang,
    strictPunctuation: state.prefs.strictPunctuation,
    caseSensitive: state.prefs.caseSensitive,
  });

  state.session.results[state.session.index] = {
    status: evalData.isCorrect ? 'right' : 'wrong',
    typed,
    accuracy: evalData.accuracy,
    evalData,
  };

  if (evalData.isCorrect) {
    if (state.session.isMistakeReview) {
      const res = markMistakeMasteredByText(state.mistakes, item.text, lang);
      state.mistakes = res.mistakes;
      if (res.item) cloud.pushMistake(res.item).catch(() => {});
      updateMistakeBadges();
      if (res.changed) showToast(t('toast.autoMastered'), 'success');
    }
  } else {
    const rec = recordMistake(state.mistakes, {
      text: item.text,
      lang,
      sourceList: item.sourceList || state.session.title,
    });
    state.mistakes = rec.mistakes;
    if (rec.item) cloud.pushMistake(rec.item).catch(() => {});
    updateMistakeBadges();
  }

  renderTypingDiffCard(evalData);
}

// ============================================================================
// Self-Check Sheet & Session Summary
// ============================================================================

function openSummarySheet() {
  stopPlayback(false);
  state.session.items.forEach((_, idx) => {
    if (!state.session.results[idx]) {
      state.session.results[idx] = { status: 'right' };
    }
  });
  state.session.summaryOpen = true;
  renderPracticeStage();
}

function renderSummarySheet() {
  const items = state.session.items;
  const results = state.session.results;

  let rightCount = 0;
  let wrongCount = 0;
  items.forEach((_, idx) => {
    if (results[idx]?.status === 'wrong') wrongCount += 1;
    else rightCount += 1;
  });

  const pct = items.length ? Math.round((rightCount / items.length) * 100) : 0;
  $('summary-score-pct').textContent = `${pct}%`;

  const stamp = $('summary-stamp');
  stamp.classList.toggle('perfect', pct === 100);
  $('summary-score-label').textContent =
    pct === 100
      ? t('summary.perfect')
      : pct >= 80
        ? t('summary.great')
        : pct >= 60
          ? t('summary.good')
          : t('summary.retry');

  $('summary-heading').textContent =
    state.prefs.mode === 'paper' ? t('summary.titlePaper') : t('summary.titleTyping');
  $('summary-subtext').textContent = t('summary.sub', {
    total: items.length,
    right: rightCount,
    wrong: wrongCount,
  });

  const container = $('summary-check-list');
  container.innerHTML = '';

  items.forEach((item, idx) => {
    const isWrong = results[idx]?.status === 'wrong';
    const row = document.createElement('div');
    row.className = `check-item ${isWrong ? 'is-wrong' : 'is-right'}`;
    row.innerHTML = `
      <span style="font-family:var(--font-mono);font-size:0.8rem;color:var(--ink-muted);min-width:26px;">${idx + 1}.</span>
      <div class="check-item-text">${escapeHTML(item.text)}</div>
      <div class="check-item-actions">
        <button class="btn btn-sm ${!isWrong ? 'btn-forest' : 'btn-secondary'}" data-mark-idx="${idx}" data-mark-val="right" type="button">${escapeHTML(t('summary.markRight'))}</button>
        <button class="btn btn-sm ${isWrong ? 'btn-primary' : 'btn-secondary'}" data-mark-idx="${idx}" data-mark-val="wrong" type="button">${escapeHTML(t('summary.markWrong'))}</button>
      </div>
    `;
    container.appendChild(row);
  });

  $('btn-summary-save-mistakes').classList.toggle('hidden', wrongCount === 0);
}

function commitSummaryToMistakeBank({ launchRetry = false } = {}) {
  const items = state.session.items;
  const results = state.session.results;
  const wrongItems = [];

  items.forEach((item, idx) => {
    const lang = state.session.isMistakeReview ? item.lang : state.prefs.lang;
    const isWrong = results[idx]?.status === 'wrong';

    if (isWrong) {
      wrongItems.push({ ...item, lang });
      if (state.prefs.mode === 'paper' || !results[idx]?.evalData) {
        const rec = recordMistake(state.mistakes, {
          text: item.text,
          lang,
          sourceList: item.sourceList || state.session.title,
        });
        state.mistakes = rec.mistakes;
        if (rec.item) cloud.pushMistake(rec.item).catch(() => {});
      }
    } else if (state.session.isMistakeReview) {
      const res = markMistakeMasteredByText(state.mistakes, item.text, lang);
      state.mistakes = res.mistakes;
      if (res.item) cloud.pushMistake(res.item).catch(() => {});
    }
  });

  updateMistakeBadges();

  if (launchRetry && wrongItems.length > 0) {
    state.session = {
      isMistakeReview: true,
      listId: '__mistake_review__',
      title: `${t('mistakes.sessionTitle')} (${wrongItems.length})`,
      lang: wrongItems[0].lang,
      items: wrongItems,
      index: 0,
      revealed: false,
      autoRunning: false,
      countdownTimer: null,
      countdownLeft: 0,
      results: {},
      summaryOpen: false,
    };
    populatePracticeListSelect();
    renderPracticeStage();
    showToast(t('toast.loadedMistakes', { count: wrongItems.length }), 'success');
  } else {
    state.session.summaryOpen = false;
    state.session.index = 0;
    state.session.revealed = false;
    state.session.results = {};
    renderPracticeStage();
    showToast(
      wrongItems.length > 0
        ? t('toast.summarySaved', { count: wrongItems.length })
        : t('toast.summaryPerfect'),
      'success'
    );
  }
}

// ============================================================================
// Word Lists Management View
// ============================================================================

function renderListsView() {
  const grid = $('lists-grid');
  if (!grid) return;

  const query = state.listSearch.trim().toLowerCase();
  const filtered = state.lists.filter((list) => {
    if (state.listFilter !== 'all' && list.lang !== state.listFilter) return false;
    if (query) {
      const hay = `${list.title} ${list.items.join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1 / -1;">
        <div class="empty-state-icon">📖</div>
        <h3>${escapeHTML(t('lists.emptyTitle'))}</h3>
        <p>${escapeHTML(t('lists.emptyDesc'))}</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered
    .map((list) => {
      const meta = LANG_META[list.lang] || LANG_META['zh-HK'];
      const preview = list.items.slice(0, 4).join(' · ');
      return `
        <article class="list-card">
          <div>
            <div class="list-card-top">
              <h3 class="list-card-title">${escapeHTML(list.title)}</h3>
              <span class="badge ${meta.badgeClass}">${escapeHTML(getAudioLangLabel(list.lang))}</span>
            </div>
            <p class="list-card-preview">${escapeHTML(preview)}</p>
            <div class="list-card-meta" style="margin-top:10px;">
              <span>${escapeHTML(t('lists.itemCount', { count: list.items.length }))}</span>
              <span>•</span>
              <span>${escapeHTML(list.speakPunctuation ? t('lists.punctOn') : t('lists.punctOff'))}</span>
              <span>•</span>
              <span>${escapeHTML(t('lists.updatedAt', { date: formatShortDate(list.updatedAt) }))}</span>
            </div>
          </div>
          <div class="list-card-actions">
            <button class="btn btn-primary btn-sm" data-list-action="practice" data-id="${escapeHTML(list.id)}" type="button">${escapeHTML(t('lists.startPractice'))}</button>
            <button class="btn btn-secondary btn-sm" data-list-action="qr" data-id="${escapeHTML(list.id)}" type="button">${escapeHTML(t('practice.shareQr'))}</button>
            <button class="btn btn-soft btn-sm" data-list-action="edit" data-id="${escapeHTML(list.id)}" type="button">${escapeHTML(t('lists.edit'))}</button>
            <button class="btn btn-danger-soft btn-sm" data-list-action="delete" data-id="${escapeHTML(list.id)}" type="button">${escapeHTML(t('lists.delete'))}</button>
          </div>
        </article>
      `;
    })
    .join('');
}

function openListEditor(list = null) {
  $('modal-list-title').textContent = list ? t('editor.editTitle') : t('editor.newTitle');
  $('editor-list-id').value = list ? list.id : '';
  $('editor-list-name').value = list ? list.title : '';
  $('editor-list-lang').value = list ? list.lang : state.prefs.lang;
  $('editor-list-punct').value = list ? String(list.speakPunctuation !== false) : 'true';
  $('editor-list-items').value = list ? list.items.join('\n') : '';
  updateEditorItemCount();
  openModal('modal-list-editor');
  setTimeout(() => $('editor-list-name').focus(), 60);
}

function updateEditorItemCount() {
  const count = $('editor-list-items')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean).length;
  $('editor-item-count').textContent = t('lists.itemCount', { count });
}

// ============================================================================
// Mistake Bank View
// ============================================================================

function renderMistakesView() {
  const pendingCount = state.mistakes.filter((m) => !m.mastered).length;
  const masteredCount = state.mistakes.filter((m) => m.mastered).length;

  $('stat-mistakes-pending').textContent = String(pendingCount);
  $('stat-mistakes-mastered').textContent = String(masteredCount);
  $('stat-mistakes-total').textContent = String(state.mistakes.length);
  updateMistakeBadges();

  const filtered = state.mistakes.filter((m) => {
    if (state.mistakeStatusFilter === 'pending' && m.mastered) return false;
    if (state.mistakeStatusFilter === 'mastered' && !m.mastered) return false;
    if (state.mistakeLangFilter !== 'all' && m.lang !== state.mistakeLangFilter) return false;
    return true;
  });

  const container = $('mistakes-list');
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">✨</div>
        <h3>${escapeHTML(state.mistakeStatusFilter === 'pending' ? t('mistakes.emptyPending') : t('mistakes.emptyAll'))}</h3>
        <p>${escapeHTML(t('mistakes.emptyDesc'))}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((m) => {
      const meta = LANG_META[m.lang] || LANG_META['zh-HK'];
      return `
        <div class="mistake-card ${m.mastered ? 'mastered' : ''}">
          <div class="mistake-main">
            <div class="mistake-word">${escapeHTML(m.text)}</div>
            <div class="mistake-meta">
              <span class="badge ${meta.badgeClass}">${escapeHTML(getAudioLangLabel(m.lang))}</span>
              <span class="badge badge-ochre">${escapeHTML(t('mistakes.wrongCount', { count: m.wrongCount || 1 }))}</span>
              <span>${escapeHTML(t('mistakes.source', { name: m.sourceList || t('nav.practice') }))}</span>
              <span>• ${formatShortDate(m.lastWrongAt)}</span>
            </div>
            ${m.note ? `<div class="mistake-note">${escapeHTML(t('mistakes.notePrefix', { note: m.note }))}</div>` : ''}
          </div>
          <div class="mistake-actions">
            <button class="btn btn-soft btn-sm" data-mistake-action="speak" data-id="${escapeHTML(m.id)}" type="button">${escapeHTML(t('mistakes.speak'))}</button>
            <button class="btn btn-secondary btn-sm" data-mistake-action="note" data-id="${escapeHTML(m.id)}" type="button">${escapeHTML(t('mistakes.noteBtn'))}</button>
            <button class="btn ${m.mastered ? 'btn-secondary' : 'btn-forest'} btn-sm" data-mistake-action="toggle" data-id="${escapeHTML(m.id)}" type="button">${escapeHTML(m.mastered ? t('mistakes.restorePending') : t('mistakes.markMastered'))}</button>
            <button class="btn btn-danger-soft btn-sm" data-mistake-action="delete" data-id="${escapeHTML(m.id)}" type="button">${escapeHTML(t('mistakes.remove'))}</button>
          </div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// Offline QR Code Share & Scan (Single List + Sync-All Bundle)
// ============================================================================

async function openQrShareModal(list) {
  if (!list) return;
  openModal('modal-qr-share');
  $('qr-share-meta').textContent = t('qrModal.generating');

  try {
    const payload = await renderShareCardCanvas($('qr-share-canvas'), list);
    state.currentShareUrl = payload.shareUrl;
    state.currentShareTitle = list.title;
    $('qr-share-meta').textContent =
      getUiLang() === 'en'
        ? `Encoded offline (${payload.isCompressed ? 'Deflate' : 'UTF-8'} · ${payload.byteLength} bytes · ${list.items.length} items)`
        : `已本地離線編碼（${payload.isCompressed ? 'Deflate 壓縮' : 'UTF-8'} · ${payload.byteLength} bytes · 共 ${list.items.length} 題），同學掃碼即可離線匯入。`;
  } catch (err) {
    $('qr-share-meta').textContent = err.message;
    showToast(err.message, 'error');
  }
}

async function openSyncAllQrModal() {
  closeModal('modal-account');
  openModal('modal-qr-share');
  $('qr-share-meta').textContent = t('qrModal.generating');

  try {
    const payload = await renderBundleShareCardCanvas($('qr-share-canvas'), state.lists);
    state.currentShareUrl = payload.shareUrl;
    state.currentShareTitle = 'DictationBuddy-SyncAll';
    $('qr-share-meta').textContent =
      getUiLang() === 'en'
        ? `Sync-All Bundle (${state.lists.length} lists · ${payload.byteLength} bytes). Scan inside installed PWA to sync.`
        : `全部題庫同步包（共 ${state.lists.length} 個題庫 · ${payload.byteLength} bytes），於已安裝 PWA 掃碼即可離線匯入。`;
  } catch (err) {
    $('qr-share-meta').textContent = err.message;
    showToast(err.message, 'error', 4200);
  }
}

async function handleDecodedQrText(rawText) {
  try {
    const decoded = await decodeListPayload(rawText);
    state.pendingImport = decoded;
    const previewEl = $('qr-import-preview');
    const confirmBtn = $('btn-confirm-qr-import');

    if (decoded.type === 'bundle') {
      confirmBtn.textContent = t('qrImport.confirmBundle');
      previewEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-zh-CN">Sync-All Bundle</span>
          <strong>${escapeHTML(getUiLang() === 'en' ? `${decoded.lists.length} Word Lists` : `共 ${decoded.lists.length} 個默書題庫`)}</strong>
        </div>
        <div class="ruled-pad" style="padding:12px 14px;max-height:240px;overflow-y:auto;line-height:1.85;">
          ${decoded.lists
            .map(
              (l, idx) =>
                `<div><span style="font-family:var(--font-mono);font-size:0.8rem;color:var(--ink-muted);">${idx + 1}.</span> <strong>${escapeHTML(l.title)}</strong> <span class="badge ${LANG_META[l.lang]?.badgeClass || 'badge-neutral'}">${escapeHTML(getAudioLangLabel(l.lang))}</span> · ${escapeHTML(t('lists.itemCount', { count: l.items.length }))}</div>`
            )
            .join('')}
        </div>
      `;
    } else {
      const list = decoded.list;
      const meta = LANG_META[list.lang] || LANG_META['zh-HK'];
      confirmBtn.textContent = t('qrImport.confirm');
      previewEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong style="font-family:var(--font-serif);font-size:1.15rem;">${escapeHTML(list.title)}</strong>
          <span class="badge ${meta.badgeClass}">${escapeHTML(getAudioLangLabel(list.lang))}</span>
          <span class="badge badge-neutral">${escapeHTML(t('lists.itemCount', { count: list.items.length }))}</span>
        </div>
        <div class="ruled-pad" style="padding:12px 14px;max-height:220px;overflow-y:auto;font-family:var(--font-serif);line-height:1.9;">
          ${list.items.map((item, i) => `<div><span style="color:var(--ink-muted);font-family:var(--font-mono);font-size:0.8rem;">${i + 1}.</span> ${escapeHTML(item)}</div>`).join('')}
        </div>
      `;
    }

    openModal('modal-qr-import');
    const fb = $('qr-scan-feedback');
    if (fb) {
      fb.classList.remove('hidden');
      fb.textContent =
        decoded.type === 'bundle'
          ? `✓ Decoded Sync-All Bundle (${decoded.lists.length} lists)`
          : `✓ Decoded "${decoded.list.title}" (${decoded.list.items.length} items)`;
    }
  } catch (err) {
    const fb = $('qr-scan-feedback');
    if (fb) {
      fb.classList.remove('hidden');
      fb.textContent = err.message;
    }
    showToast(err.message, 'error');
  }
}

async function startQrCamera() {
  const video = $('qr-video');
  if (!state.qrScanner) {
    state.qrScanner = new OfflineCameraQrScanner(video);
  }
  try {
    await state.qrScanner.start(
      (data) => {
        stopQrCamera();
        handleDecodedQrText(data);
      },
      (err) => console.warn('QR scan frame error:', err)
    );
    video.classList.remove('hidden');
    $('qr-reticle').classList.remove('hidden');
    $('qr-camera-placeholder').classList.add('hidden');
    $('btn-start-qr-camera').classList.add('hidden');
    $('btn-stop-qr-camera').classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'error', 4200);
  }
}

function stopQrCamera() {
  if (state.qrScanner) state.qrScanner.stop();
  $('qr-video')?.classList.add('hidden');
  $('qr-reticle')?.classList.add('hidden');
  $('qr-camera-placeholder')?.classList.remove('hidden');
  $('btn-start-qr-camera')?.classList.remove('hidden');
  $('btn-stop-qr-camera')?.classList.add('hidden');
}

async function checkUrlHashImport() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#share=')) return;
  try {
    await handleDecodedQrText(hash);
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch {}
}

// ============================================================================
// High-Contrast Enhancement + Tesseract.js Bilingual OCR Studio
// ============================================================================

function updateOcrSlidersUI() {
  $('ocr-range-contrast').value = String(state.ocr.contrast);
  $('ocr-val-contrast').textContent = `${state.ocr.contrast >= 0 ? '+' : ''}${state.ocr.contrast}%`;

  $('ocr-range-brightness').value = String(state.ocr.brightness);
  $('ocr-val-brightness').textContent = `${state.ocr.brightness >= 0 ? '+' : ''}${state.ocr.brightness}`;

  $('ocr-range-threshold').value = String(state.ocr.threshold);
  $('ocr-val-threshold').textContent =
    state.ocr.threshold === 0
      ? t('tools.ocrThresholdOff')
      : state.ocr.threshold === 1
        ? t('tools.ocrThresholdAuto')
        : String(state.ocr.threshold);

  document.querySelectorAll('[data-ocr-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ocrPreset === state.ocr.preset);
  });
}

function redrawOcrCanvas() {
  if (!state.ocr.sourceImg) return;
  const canvas = $('ocr-canvas');
  const info = renderEnhancedImage(canvas, state.ocr.sourceImg, {
    rotation: state.ocr.rotation,
    grayscale: state.ocr.grayscale,
    contrast: state.ocr.contrast,
    brightness: state.ocr.brightness,
    threshold: state.ocr.threshold,
    sharpen: state.ocr.sharpen,
    showOriginal: state.ocr.showOriginal,
  });

  canvas.classList.remove('hidden');
  $('ocr-empty-placeholder').classList.add('hidden');
  $('ocr-canvas-bar').classList.remove('hidden');
  $('btn-run-ocr').disabled = state.ocr.running;

  const threshLabel = info.computedThreshold ? ` · T=${info.computedThreshold}` : '';
  $('ocr-image-dim').textContent = `${info.width}×${info.height}px${state.ocr.showOriginal ? ' (Original)' : threshLabel}`;
}

function loadOcrImageFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    state.ocr.sourceImg = img;
    state.ocr.rotation = 0;
    state.ocr.showOriginal = false;
    redrawOcrCanvas();
    showToast(
      getUiLang() === 'en' ? 'Photo loaded with high-contrast enhancement' : '相片已載入並套用高對比增強',
      'success'
    );
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast(getUiLang() === 'en' ? 'Failed to load image' : '無法讀取相片，請重試', 'error');
  };
  img.src = url;
}

function applyOcrPostProcessingToTextarea() {
  if (!state.ocr.lastRawText) return;
  const items = postProcessOcrText(state.ocr.lastRawText, {
    splitMode: $('ocr-split-mode').value,
    stripNumbers: $('ocr-chk-strip-numbers').checked,
  });
  $('ocr-result-textarea').value = items.join('\n');
}

async function handleRunOcr() {
  if (!state.ocr.sourceImg || state.ocr.running) return;

  state.ocr.running = true;
  state.ocr.showOriginal = false;
  redrawOcrCanvas();

  const btn = $('btn-run-ocr');
  btn.disabled = true;
  $('ocr-progress-box').classList.remove('hidden');
  $('ocr-progress-status').textContent = 'Starting Tesseract.js...';
  $('ocr-progress-pct').textContent = '0%';
  $('ocr-progress-fill').style.width = '5%';

  const langSpec = $('ocr-lang-select').value;
  try {
    const res = await runBilingualOcr($('ocr-canvas'), langSpec, ({ statusText, progress }) => {
      $('ocr-progress-status').textContent = statusText;
      $('ocr-progress-pct').textContent = `${progress}%`;
      $('ocr-progress-fill').style.width = `${Math.max(6, progress)}%`;
    });

    state.ocr.lastRawText = res.text;
    applyOcrPostProcessingToTextarea();

    $('ocr-confidence-badge').textContent =
      getUiLang() === 'en' ? `Confidence ${res.confidence}%` : `辨識信心度 ${res.confidence}%`;
    $('ocr-result-box').classList.remove('hidden');

    const now = new Date();
    if (!$('ocr-save-title').value.trim()) {
      $('ocr-save-title').value =
        getUiLang() === 'en'
          ? `Scanned Dictation ${now.getMonth() + 1}/${now.getDate()}`
          : `拍紙默書 ${now.getMonth() + 1}月${now.getDate()}日`;
    }
    $('ocr-save-lang').value = langSpec === 'eng' ? 'en' : 'zh-HK';

    showToast(
      getUiLang() === 'en' ? 'Bilingual OCR complete! Review and save.' : '雙語 OCR 文字辨識完成！請檢查後存入題庫',
      'success'
    );
  } catch (err) {
    showToast(err.message, 'error', 4500);
  } finally {
    state.ocr.running = false;
    btn.disabled = false;
  }
}

// ============================================================================
// PWA Service Worker & Offline Status
// ============================================================================

function syncOnlineStatusPill() {
  const pill = $('offline-status-pill');
  const label = $('offline-status-text');
  if (!pill || !label) return;
  const online = navigator.onLine;
  pill.classList.toggle('offline', !online);
  label.textContent = online ? t('header.offlineReady') : t('header.offlineMode');
}

function setupPwaAndOffline() {
  syncOnlineStatusPill();
  window.addEventListener('online', syncOnlineStatusPill);
  window.addEventListener('offline', syncOnlineStatusPill);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then(() => syncOnlineStatusPill())
      .catch((err) => console.warn('SW registration skipped:', err));
  }

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (!isStandalone) {
      $('btn-install-pwa').classList.remove('hidden');
      if (!sessionStorage.getItem('pwa_banner_dismissed')) {
        $('pwa-banner').classList.remove('hidden');
      }
    }
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
    $('pwa-banner').classList.add('hidden');
    showToast(
      getUiLang() === 'en' ? 'Dictation Buddy installed!' : '已成功安裝「默書小幫手」到裝置！',
      'success'
    );
  });

  if (isIOS && !isStandalone) {
    $('btn-install-pwa').classList.remove('hidden');
  }

  const triggerInstall = async () => {
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('pwa-banner').classList.add('hidden');
    } else {
      openModal('modal-ios-guide');
    }
  };

  $('btn-install-pwa').addEventListener('click', triggerInstall);
  $('btn-banner-install').addEventListener('click', triggerInstall);
  $('btn-banner-dismiss').addEventListener('click', () => {
    sessionStorage.setItem('pwa_banner_dismissed', '1');
    $('pwa-banner').classList.add('hidden');
  });
}

// ============================================================================
// Event Bindings
// ============================================================================

function bindEvents() {
  // UI Language Toggle (zh-HK <-> en, independent from Dictation Audio Lang)
  $('btn-ui-lang-toggle').addEventListener('click', () => {
    const next = getUiLang() === 'en' ? 'zh-HK' : 'en';
    applyUiLanguage(next, { persist: true });
  });

  // Account & Cloud Sync Modal Trigger
  $('btn-open-account').addEventListener('click', () => {
    $('auth-error-msg').classList.add('hidden');
    renderAccountUI();
    openModal('modal-account');
  });

  // Google Sign-In
  $('btn-google-signin').addEventListener('click', async () => {
    const errEl = $('auth-error-msg');
    errEl.classList.add('hidden');
    try {
      await cloud.signInWithGoogle();
    } catch (err) {
      errEl.textContent = err.message || 'Google Sign-In failed';
      errEl.classList.remove('hidden');
    }
  });

  // Email Sign-In
  $('form-email-auth').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('auth-error-msg');
    errEl.classList.add('hidden');
    try {
      await cloud.signInWithEmail($('auth-email').value, $('auth-password').value);
    } catch (err) {
      errEl.textContent = err.message || 'Sign-in failed';
      errEl.classList.remove('hidden');
    }
  });

  // Email Register
  $('btn-email-register').addEventListener('click', async () => {
    const errEl = $('auth-error-msg');
    errEl.classList.add('hidden');
    const email = $('auth-email').value.trim();
    const pass = $('auth-password').value;
    if (!email || pass.length < 6) {
      errEl.textContent =
        getUiLang() === 'en'
          ? 'Please enter a valid email and a password of at least 6 characters.'
          : '請輸入有效電郵及至少 6 位密碼。';
      errEl.classList.remove('hidden');
      return;
    }
    try {
      await cloud.registerWithEmail(email, pass);
    } catch (err) {
      errEl.textContent = err.message || 'Registration failed';
      errEl.classList.remove('hidden');
    }
  });

  // Cloud Sign-Out & Sync Now
  $('btn-cloud-signout').addEventListener('click', async () => {
    await cloud.signOutUser();
    renderAccountUI();
  });

  $('btn-cloud-sync-now').addEventListener('click', async () => {
    try {
      await cloud.syncAllToCloud(state.lists, state.mistakes, state.prefs);
      showToast(t('toast.cloudSyncedNow'), 'success');
    } catch (err) {
      showToast(err.message || 'Sync failed', 'error');
    }
  });

  // Admin Firebase Config Override
  $('btn-save-firebase-config').addEventListener('click', async () => {
    try {
      saveCustomFirebaseConfig($('input-firebase-config').value);
      showToast(t('toast.configSaved'), 'success');
      await cloud.init();
      renderAccountUI();
    } catch {
      showToast(t('toast.configInvalid'), 'error', 4200);
    }
  });

  $('btn-clear-firebase-config').addEventListener('click', () => {
    clearCustomFirebaseConfig();
    $('input-firebase-config').value = '';
    renderAccountUI();
    showToast(getUiLang() === 'en' ? 'Cleared custom Firebase config' : '已清除自訂 Firebase 設定');
  });

  // No-Login Sync-All Bridge (Web <-> Installed PWA)
  $('btn-sync-all-qr').addEventListener('click', openSyncAllQrModal);
  $('btn-sync-all-link').addEventListener('click', async () => {
    try {
      const payload = await encodeBundlePayload(state.lists);
      await navigator.clipboard.writeText(payload.shareUrl);
      showToast(t('toast.copiedSyncLink'), 'success', 4200);
    } catch {
      openSyncAllQrModal();
    }
  });

  // Navigation tabs (desktop & mobile)
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Modal close buttons & backdrop clicks
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  // Practice Config Controls
  $('practice-list-select').addEventListener('change', (e) => {
    if (e.target.value !== '__mistake_review__') {
      loadListIntoSession(e.target.value, { applyListDefaults: true });
    }
  });

  $('btn-practice-edit-list').addEventListener('click', () => {
    const list = state.lists.find((l) => l.id === state.session.listId);
    if (list) openListEditor(list);
  });

  $('btn-practice-share-qr').addEventListener('click', () => {
    const list = state.lists.find((l) => l.id === state.session.listId);
    if (list) openQrShareModal(list);
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopPlayback(false);
      state.prefs.mode = btn.dataset.mode;
      savePrefs(state.prefs);
      cloud.pushPrefs(state.prefs).catch(() => {});
      syncConfigControlsFromPrefs();
      renderPracticeStage();
    });
  });

  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopPlayback(false);
      state.prefs.lang = btn.dataset.lang;
      state.session.lang = btn.dataset.lang;
      savePrefs(state.prefs);
      cloud.pushPrefs(state.prefs).catch(() => {});
      syncConfigControlsFromPrefs();
      renderPracticeStage();
    });
  });

  $('toggle-speak-punctuation').addEventListener('change', (e) => {
    state.prefs.speakPunctuation = e.target.checked;
    savePrefs(state.prefs);
    cloud.pushPrefs(state.prefs).catch(() => {});
    renderPracticeStage();
  });

  $('range-speech-rate').addEventListener('input', (e) => {
    state.prefs.rate = Number(e.target.value);
    $('speech-rate-value').textContent = `${state.prefs.rate.toFixed(2)}x`;
    savePrefs(state.prefs);
  });

  $('select-repeat-count').addEventListener('change', (e) => {
    state.prefs.repeatCount = Number(e.target.value);
    savePrefs(state.prefs);
  });

  $('select-pause-seconds').addEventListener('change', (e) => {
    state.prefs.pauseSeconds = Number(e.target.value);
    savePrefs(state.prefs);
  });

  $('toggle-shuffle-order').addEventListener('change', (e) => {
    state.prefs.shuffle = e.target.checked;
    savePrefs(state.prefs);
    if (!state.session.isMistakeReview) {
      loadListIntoSession(state.session.listId, { applyListDefaults: false });
    }
  });

  $('select-voice').addEventListener('change', (e) => {
    state.prefs.voicesByLang[state.prefs.lang] = e.target.value;
    savePrefs(state.prefs);
    populateVoiceSelect();
  });

  $('btn-test-voice').addEventListener('click', () => {
    const sample =
      state.prefs.lang === 'en'
        ? 'Hello, are you ready for dictation?'
        : state.prefs.lang === 'zh-CN'
          ? '你好，準備好開始默書了嗎？'
          : '早晨，準備好開始默書未呀？';
    tts.speakItem(sample, {
      lang: state.prefs.lang,
      voiceURI: state.prefs.voicesByLang[state.prefs.lang] || '',
      rate: state.prefs.rate,
      speakPunctuation: state.prefs.speakPunctuation,
      repeatCount: 1,
    });
  });

  // Audio Deck Controls
  $('btn-play-main').addEventListener('click', () => {
    if (tts.speaking || state.session.autoRunning) {
      stopPlayback(true);
    } else {
      const autoContinue = state.prefs.mode === 'paper' && Number(state.prefs.pauseSeconds) > 0;
      speakCurrentItem({ autoContinue });
    }
  });

  $('btn-repeat-item').addEventListener('click', () => {
    speakCurrentItem({ slow: false, autoContinue: false, repeatOverride: 1 });
  });

  $('btn-slow-read').addEventListener('click', () => {
    speakCurrentItem({ slow: true, autoContinue: false, repeatOverride: 1 });
  });

  $('btn-prev-item').addEventListener('click', () => goToItem(state.session.index - 1));
  $('btn-next-item').addEventListener('click', () => goToItem(state.session.index + 1));

  $('btn-restart-session').addEventListener('click', () => {
    if (state.session.isMistakeReview) {
      stopPlayback(false);
      state.session.index = 0;
      state.session.revealed = false;
      state.session.results = {};
      state.session.summaryOpen = false;
      renderPracticeStage();
    } else {
      loadListIntoSession(state.session.listId, { applyListDefaults: false });
    }
    showToast(t('toast.restarted'));
  });

  $('btn-finish-check').addEventListener('click', openSummarySheet);

  // Paper Mode Actions
  $('btn-peek-answer').addEventListener('click', () => {
    state.session.revealed = true;
    renderPracticeStage();
  });

  $('btn-hide-answer').addEventListener('click', () => {
    state.session.revealed = false;
    renderPracticeStage();
  });

  $('btn-paper-mark-mistake').addEventListener('click', () => {
    const item = getCurrentItem();
    if (!item) return;
    const lang = state.session.isMistakeReview ? item.lang : state.prefs.lang;
    state.session.results[state.session.index] = { status: 'wrong' };
    const rec = recordMistake(state.mistakes, {
      text: item.text,
      lang,
      sourceList: item.sourceList || state.session.title,
    });
    state.mistakes = rec.mistakes;
    if (rec.item) cloud.pushMistake(rec.item).catch(() => {});
    updateMistakeBadges();
    showToast(t('toast.markedMistake'), 'success');
  });

  $('btn-paper-next-cta').addEventListener('click', () => {
    if (state.session.index >= state.session.items.length - 1) {
      openSummarySheet();
    } else {
      goToItem(state.session.index + 1, { autoSpeak: true });
    }
  });

  // Typing Mode Actions
  $('chk-strict-punct').addEventListener('change', (e) => {
    state.prefs.strictPunctuation = e.target.checked;
    savePrefs(state.prefs);
  });

  $('chk-case-sensitive').addEventListener('change', (e) => {
    state.prefs.caseSensitive = e.target.checked;
    savePrefs(state.prefs);
  });

  $('btn-typing-submit').addEventListener('click', () => submitTypingAnswer({ skipAsWrong: false }));
  $('btn-typing-skip').addEventListener('click', () => submitTypingAnswer({ skipAsWrong: true }));

  $('btn-typing-retry').addEventListener('click', () => {
    delete state.session.results[state.session.index];
    $('typing-diff-card').classList.add('hidden');
    const input = $('typing-answer-input');
    input.value = '';
    input.focus();
    speakCurrentItem({ autoContinue: false, repeatOverride: 1 });
  });

  $('btn-typing-next').addEventListener('click', () => {
    if (state.session.index >= state.session.items.length - 1) {
      openSummarySheet();
    } else {
      goToItem(state.session.index + 1, { autoSpeak: true });
    }
  });

  $('typing-answer-input').addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitTypingAnswer({ skipAsWrong: false });
    }
  });

  // Summary Sheet Events
  $('summary-check-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mark-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.markIdx);
    const val = btn.dataset.markVal;
    state.session.results[idx] = { ...(state.session.results[idx] || {}), status: val };
    renderSummarySheet();
  });

  $('btn-summary-back').addEventListener('click', () => {
    state.session.summaryOpen = false;
    renderPracticeStage();
  });

  $('btn-summary-save-mistakes').addEventListener('click', () =>
    commitSummaryToMistakeBank({ launchRetry: true })
  );
  $('btn-summary-done').addEventListener('click', () =>
    commitSummaryToMistakeBank({ launchRetry: false })
  );

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (state.view !== 'practice' || state.session.summaryOpen) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!document.querySelector('.modal-backdrop:not(.hidden)')) {
      if (e.code === 'Space') {
        e.preventDefault();
        $('btn-play-main').click();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        $('btn-repeat-item').click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToItem(state.session.index - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToItem(state.session.index + 1);
      }
    }
  });

  // Word Lists View Events
  $('btn-new-list').addEventListener('click', () => openListEditor(null));
  $('editor-list-items').addEventListener('input', updateEditorItemCount);

  $('form-list-editor').addEventListener('submit', (e) => {
    e.preventDefault();
    const items = $('editor-list-items')
      .value.split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) {
      showToast(getUiLang() === 'en' ? 'Please enter at least one item' : '請至少輸入一題默書內容', 'error');
      return;
    }

    const res = upsertList(state.lists, {
      id: $('editor-list-id').value || null,
      title: $('editor-list-name').value,
      lang: $('editor-list-lang').value,
      speakPunctuation: $('editor-list-punct').value === 'true',
      items,
    });
    state.lists = res.lists;
    cloud.pushList(res.list).catch(() => {});

    closeModal('modal-list-editor');
    populatePracticeListSelect();
    renderListsView();

    if (state.session.listId === res.list.id || !$('editor-list-id').value) {
      loadListIntoSession(res.list.id, { applyListDefaults: true });
    }
    showToast(t('toast.savedList', { title: res.list.title }), 'success');
  });

  document.querySelectorAll('[data-list-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.listFilter = btn.dataset.listFilter;
      document.querySelectorAll('[data-list-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderListsView();
    });
  });

  $('input-list-search').addEventListener('input', (e) => {
    state.listSearch = e.target.value;
    renderListsView();
  });

  $('lists-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-list-action]');
    if (!btn) return;
    const action = btn.dataset.listAction;
    const list = state.lists.find((l) => l.id === btn.dataset.id);
    if (!list) return;

    if (action === 'practice') {
      loadListIntoSession(list.id, { applyListDefaults: true });
      switchView('practice');
    } else if (action === 'qr') {
      openQrShareModal(list);
    } else if (action === 'edit') {
      openListEditor(list);
    } else if (action === 'delete') {
      if (state.lists.length <= 1) {
        showToast(t('toast.keepOneList'), 'error');
        return;
      }
      if (confirm(t('confirm.deleteList', { title: list.title }))) {
        state.lists = deleteList(state.lists, list.id);
        cloud.removeList(list.id).catch(() => {});
        if (state.session.listId === list.id) {
          loadListIntoSession(state.lists[0].id, { applyListDefaults: true });
        } else {
          populatePracticeListSelect();
        }
        renderListsView();
        showToast(t('toast.deletedList'));
      }
    }
  });

  $('btn-export-json').addEventListener('click', () => {
    const json = exportAllData(state.lists, state.mistakes);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dictation-buddy-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(getUiLang() === 'en' ? 'Exported JSON backup' : '已匯出題庫與錯字庫備份', 'success');
  });

  $('btn-import-json').addEventListener('click', () => $('input-import-json').click());
  $('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data.lists) ? data.lists : Array.isArray(data) ? data : [];
      if (incoming.length === 0) throw new Error('No word lists found in JSON');
      let added = 0;
      incoming.forEach((l) => {
        if (l && Array.isArray(l.items) && l.items.length > 0) {
          const res = upsertList(state.lists, {
            title: l.title || 'Imported List',
            lang: l.lang || 'zh-HK',
            speakPunctuation: l.speakPunctuation !== false,
            items: l.items,
          });
          state.lists = res.lists;
          cloud.pushList(res.list).catch(() => {});
          added += 1;
        }
      });
      populatePracticeListSelect();
      renderListsView();
      showToast(t('toast.importedBundle', { count: added }), 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Mistake Bank View Events
  document.querySelectorAll('[data-mistake-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeStatusFilter = btn.dataset.mistakeStatus;
      document
        .querySelectorAll('[data-mistake-status]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderMistakesView();
    });
  });

  document.querySelectorAll('[data-mistake-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeLangFilter = btn.dataset.mistakeLang;
      document
        .querySelectorAll('[data-mistake-lang]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderMistakesView();
    });
  });

  $('btn-review-mistakes-paper').addEventListener('click', () => startMistakeReviewSession('paper'));
  $('btn-review-mistakes-typing').addEventListener('click', () => startMistakeReviewSession('typing'));

  $('btn-clear-mastered').addEventListener('click', () => {
    const res = clearMasteredMistakes(state.mistakes);
    state.mistakes = res.mistakes;
    res.removedIds.forEach((id) => cloud.removeMistake(id).catch(() => {}));
    renderMistakesView();
    showToast(
      res.removedIds.length > 0
        ? getUiLang() === 'en'
          ? `Cleared ${res.removedIds.length} mastered item(s)`
          : `已清除 ${res.removedIds.length} 條已掌握詞條`
        : getUiLang() === 'en'
          ? 'No mastered items to clear'
          : '目前沒有已掌握的詞條'
    );
  });

  $('mistakes-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mistake-action]');
    if (!btn) return;
    const action = btn.dataset.mistakeAction;
    const m = state.mistakes.find((item) => item.id === btn.dataset.id);
    if (!m) return;

    if (action === 'speak') {
      tts.speakItem(m.text, {
        lang: m.lang,
        voiceURI: state.prefs.voicesByLang[m.lang] || '',
        rate: state.prefs.rate,
        speakPunctuation: state.prefs.speakPunctuation,
        repeatCount: 1,
      });
    } else if (action === 'note') {
      const nextNote = prompt(t('prompt.mistakeNote'), m.note || '');
      if (nextNote !== null) {
        const res = updateMistakeNote(state.mistakes, m.id, nextNote);
        state.mistakes = res.mistakes;
        if (res.item) cloud.pushMistake(res.item).catch(() => {});
        renderMistakesView();
      }
    } else if (action === 'toggle') {
      const res = setMistakeMastered(state.mistakes, m.id, !m.mastered);
      state.mistakes = res.mistakes;
      if (res.item) cloud.pushMistake(res.item).catch(() => {});
      renderMistakesView();
    } else if (action === 'delete') {
      state.mistakes = deleteMistake(state.mistakes, m.id);
      cloud.removeMistake(m.id).catch(() => {});
      renderMistakesView();
      showToast(getUiLang() === 'en' ? 'Removed from Mistake Bank' : '已從錯字庫移除');
    }
  });

  // QR Share Modal Buttons
  $('btn-qr-copy-link').addEventListener('click', async () => {
    if (!state.currentShareUrl) return;
    try {
      await navigator.clipboard.writeText(state.currentShareUrl);
      showToast(t('toast.copiedLink'), 'success');
    } catch {
      showToast(getUiLang() === 'en' ? 'Copy failed — download the QR card instead' : '無法自動複製，請下載 QR 分享卡', 'error');
    }
  });

  $('btn-qr-download').addEventListener('click', () => {
    const canvas = $('qr-share-canvas');
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    const safeName = (state.currentShareTitle || 'dictation-qr').replace(/[^\w\u4e00-\u9fff-]+/g, '_');
    a.download = `${safeName}-QR.png`;
    a.click();
    showToast(t('toast.downloadedQr'), 'success');
  });

  $('btn-confirm-qr-import').addEventListener('click', () => {
    if (!state.pendingImport) return;
    const pending = state.pendingImport;
    state.pendingImport = null;
    closeModal('modal-qr-import');

    if (pending.type === 'bundle') {
      const merged = mergeLists(state.lists, pending.lists);
      state.lists = merged;
      saveLists(merged);
      cloud.syncAllToCloud(state.lists, state.mistakes, state.prefs).catch(() => {});
      populatePracticeListSelect();
      renderListsView();
      switchView('lists');
      showToast(t('toast.importedBundle', { count: pending.lists.length }), 'success');
    } else {
      const res = upsertList(state.lists, pending.list);
      state.lists = res.lists;
      cloud.pushList(res.list).catch(() => {});
      loadListIntoSession(res.list.id, { applyListDefaults: true });
      switchView('practice');
      showToast(t('toast.importedList', { title: res.list.title }), 'success');
    }
  });

  // Offline QR Scanner Controls
  $('btn-start-qr-camera').addEventListener('click', startQrCamera);
  $('btn-stop-qr-camera').addEventListener('click', stopQrCamera);

  const handleQrFile = async (file) => {
    if (!file) return;
    try {
      const data = await scanQrFromImageFile(file);
      await handleDecodedQrText(data);
    } catch (err) {
      const fb = $('qr-scan-feedback');
      fb.classList.remove('hidden');
      fb.textContent = err.message;
      showToast(err.message, 'error');
    }
  };

  $('input-qr-image').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    handleQrFile(file);
  });

  const dropzone = $('qr-upload-dropzone');
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleQrFile(file);
  });

  // OCR Studio Controls
  $('input-ocr-camera').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    loadOcrImageFile(file);
  });
  $('input-ocr-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    loadOcrImageFile(file);
  });

  document.querySelectorAll('[data-ocr-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.ocrPreset;
      const preset = OCR_PRESETS[key];
      if (!preset) return;
      state.ocr.preset = key;
      state.ocr.grayscale = preset.grayscale;
      state.ocr.contrast = preset.contrast;
      state.ocr.brightness = preset.brightness;
      state.ocr.threshold = preset.threshold;
      state.ocr.sharpen = preset.sharpen;
      updateOcrSlidersUI();
      redrawOcrCanvas();
    });
  });

  $('ocr-range-contrast').addEventListener('input', (e) => {
    state.ocr.contrast = Number(e.target.value);
    updateOcrSlidersUI();
    redrawOcrCanvas();
  });

  $('ocr-range-brightness').addEventListener('input', (e) => {
    state.ocr.brightness = Number(e.target.value);
    updateOcrSlidersUI();
    redrawOcrCanvas();
  });

  $('ocr-range-threshold').addEventListener('input', (e) => {
    state.ocr.threshold = Number(e.target.value);
    if (state.ocr.threshold > 0) state.ocr.grayscale = true;
    updateOcrSlidersUI();
    redrawOcrCanvas();
  });

  $('btn-ocr-rotate').addEventListener('click', () => {
    state.ocr.rotation = (state.ocr.rotation + 90) % 360;
    redrawOcrCanvas();
  });

  const compareBtn = $('btn-ocr-compare');
  const setCompare = (showOrig) => {
    state.ocr.showOriginal = showOrig;
    redrawOcrCanvas();
  };
  compareBtn.addEventListener('pointerdown', () => setCompare(true));
  compareBtn.addEventListener('pointerup', () => setCompare(false));
  compareBtn.addEventListener('pointerleave', () => {
    if (state.ocr.showOriginal) setCompare(false);
  });

  $('btn-run-ocr').addEventListener('click', handleRunOcr);
  $('ocr-split-mode').addEventListener('change', applyOcrPostProcessingToTextarea);
  $('ocr-chk-strip-numbers').addEventListener('change', applyOcrPostProcessingToTextarea);

  $('btn-ocr-save-list').addEventListener('click', () => {
    const items = $('ocr-result-textarea')
      .value.split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) {
      showToast(getUiLang() === 'en' ? 'OCR result is empty' : '辨識內容為空，請先辨識或輸入題目', 'error');
      return;
    }
    const res = upsertList(state.lists, {
      title: $('ocr-save-title').value || (getUiLang() === 'en' ? 'Scanned List' : '拍紙默書題庫'),
      lang: $('ocr-save-lang').value,
      speakPunctuation: true,
      items,
    });
    state.lists = res.lists;
    cloud.pushList(res.list).catch(() => {});
    loadListIntoSession(res.list.id, { applyListDefaults: true });
    switchView('practice');
    showToast(t('toast.savedList', { title: res.list.title }), 'success');
  });

  tts.onVoicesChanged = () => populateVoiceSelect();
  window.addEventListener('hashchange', checkUrlHashImport);
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  bindEvents();
  setupCloudSyncCallbacks();

  // Apply persisted UI language (zh-HK or en) independently of dictation audio language
  applyUiLanguage(state.prefs.uiLang || 'zh-HK', { persist: false });

  updateOcrSlidersUI();
  updateMistakeBadges();
  loadListIntoSession(state.prefs.activeListId, { applyListDefaults: false });
  setupPwaAndOffline();
  checkUrlHashImport();

  // Live same-browser Web <-> Installed PWA sync via storage / BroadcastChannel / focus
  subscribeCrossTabSync(() => {
    state.lists = loadLists({ seedIfEmpty: true });
    state.mistakes = loadMistakes();
    populatePracticeListSelect();
    updateMistakeBadges();
    if (state.view === 'lists') renderListsView();
    if (state.view === 'mistakes') renderMistakesView();
    showToast(t('toast.syncUpdated'), 'success');
  });

  // Connect Firebase Cloud Sync automatically if configured
  cloud.init().then(() => renderAccountUI());
}

init();
