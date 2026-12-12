/**
 * Dictation Buddy · Main Application Controller
 */

import {
  LANG_META,
  loadLists,
  saveLists,
  upsertList,
  deleteList,
  loadMistakes,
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
import { DictationTTS, formatSpokenBreakdown } from './tts.js';
import { evaluateAnswer, renderDiffHTML, escapeHTML } from './diff.js';
import {
  renderShareCardCanvas,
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

const state = {
  view: 'practice',
  lists: loadLists(),
  mistakes: loadMistakes(),
  prefs: loadPrefs(),

  // Active dictation session
  session: {
    isMistakeReview: false,
    listId: '',
    title: '',
    lang: 'zh-HK',
    items: [], // [{ text, lang, sourceList }]
    index: 0,
    revealed: false,
    autoRunning: false,
    countdownTimer: null,
    countdownLeft: 0,
    results: {}, // index -> { status: 'right'|'wrong', typed?: string, accuracy?: number }
    summaryOpen: false,
  },

  // List & Mistake view filters
  listFilter: 'all',
  listSearch: '',
  mistakeStatusFilter: 'pending',
  mistakeLangFilter: 'all',

  // QR share / import state
  currentShareUrl: '',
  currentShareTitle: '',
  pendingImportList: null,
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

  // PWA install state
  deferredInstallPrompt: null,
};

// ============================================================================
// DOM Helpers & Toast
// ============================================================================

const $ = (id) => document.getElementById(id);

function showToast(message, type = 'default', duration = 3000) {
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

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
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
    opt.textContent = '此瀏覽器不支援語音朗讀';
    select.appendChild(opt);
    hint.textContent = '請使用 Chrome、Safari 或 Edge 開啟以啟用語音朗讀。';
    return;
  }

  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = voices.length > 0 ? `自動推薦（${voices[0].name}）` : '系統預設語音';
  select.appendChild(autoOpt);

  voices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === savedURI) opt.selected = true;
    select.appendChild(opt);
  });

  if (voices.length > 0) {
    const chosen = tts.resolveVoice(lang, savedURI);
    hint.textContent = `已偵測 ${voices.length} 把${LANG_META[lang].label}聲線，目前使用：${chosen ? chosen.name : voices[0].name}`;
  } else if (tts.voices.length === 0) {
    hint.textContent = '等待系統載入語音聲線（部分瀏覽器會在首次按播放後載入）。';
  } else {
    hint.textContent = `未在裝置偵測到原生${LANG_META[lang].label}聲線，將以系統預設引擎嘗試朗讀。建議在裝置設定下載粵語／中文語音包。`;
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
    icon.innerHTML = '<rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect>';
  } else {
    icon.innerHTML = '<polygon points="6 4 20 12 6 20 6 4"></polygon>';
  }

  if (statusMessage) {
    statusText.textContent = statusMessage;
  } else if (!isSpeaking && !state.session.autoRunning) {
    statusText.textContent = '準備就緒，按播放開始朗讀';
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
  updateSpeakingUI(false, resetMessage ? '已暫停朗讀' : null);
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
    opt.textContent = `${list.title} (${LANG_META[list.lang]?.label || list.lang} · ${list.items.length}題)`;
    if (!state.session.isMistakeReview && list.id === state.prefs.activeListId) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });

  if (state.session.isMistakeReview) {
    const opt = document.createElement('option');
    opt.value = '__mistake_review__';
    opt.textContent = `★ ${state.session.title} (${state.session.items.length}題)`;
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
    showToast('目前沒有待重默的錯字！', 'success');
    return;
  }

  stopPlayback(false);
  state.prefs.mode = mode;
  // Default session language to the first mistake's language
  state.prefs.lang = pending[0].lang;
  savePrefs(state.prefs);

  const items = pending.map((m) => ({
    text: m.text,
    lang: m.lang,
    sourceList: m.sourceList || '錯字重默庫',
  }));

  state.session = {
    isMistakeReview: true,
    listId: '__mistake_review__',
    title: '錯字重默特訓',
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
  showToast(`已載入 ${items.length} 條錯字，準備重默！`, 'success');
}

function getCurrentItem() {
  return state.session.items[state.session.index] || null;
}

function syncConfigControlsFromPrefs() {
  // Mode buttons
  $('mode-btn-paper').classList.toggle('active', state.prefs.mode === 'paper');
  $('mode-btn-typing').classList.toggle('active', state.prefs.mode === 'typing');

  // Language buttons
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

  $('stage-list-title').textContent = s.title || '未選擇題庫';
  const itemLang = item?.lang || state.prefs.lang;
  const langMeta = LANG_META[itemLang] || LANG_META['zh-HK'];
  const langBadge = $('stage-lang-badge');
  langBadge.className = `badge ${langMeta.badgeClass}`;
  langBadge.textContent = langMeta.label;

  $('stage-mode-badge').textContent = state.prefs.mode === 'paper' ? '紙筆默書' : '即時輸入';

  // Edit / Share buttons hidden when in virtual Mistake Review list
  $('btn-practice-edit-list').disabled = s.isMistakeReview;
  $('btn-practice-share-qr').disabled = s.isMistakeReview;

  // Summary vs Active toggle
  $('stage-active-body').classList.toggle('hidden', s.summaryOpen);
  $('stage-summary-body').classList.toggle('hidden', !s.summaryOpen);

  if (s.summaryOpen) {
    renderSummarySheet();
    return;
  }

  if (!item) {
    $('stage-counter-pill').textContent = '無題目';
    $('stage-progress-fill').style.width = '0%';
    return;
  }

  $('stage-counter-pill').textContent = `第 ${s.index + 1} / ${total} 題`;
  $('stage-progress-fill').style.width = `${Math.round(((s.index + 1) / Math.max(1, total)) * 100)}%`;

  $('btn-prev-item').disabled = s.index <= 0;
  $('btn-next-item').disabled = s.index >= total - 1;

  // Punctuation hint bar
  const breakdown = formatSpokenBreakdown(item.text, itemLang, state.prefs.speakPunctuation);
  const punctBar = $('punct-preview-bar');
  if (state.prefs.speakPunctuation && breakdown) {
    punctBar.classList.remove('hidden');
    $('punct-preview-text').textContent = s.revealed
      ? breakdown
      : '本題包含標點符號，朗讀時將自動讀出標點（顯示答案後可檢視拆解）';
  } else if (state.prefs.speakPunctuation) {
    punctBar.classList.remove('hidden');
    $('punct-preview-text').textContent = '已開啟標點朗讀（本題無標點符號）';
  } else {
    punctBar.classList.add('hidden');
  }

  // Toggle Paper vs Typing panels
  const isPaper = state.prefs.mode === 'paper';
  $('panel-paper-mode').classList.toggle('hidden', !isPaper);
  $('panel-typing-mode').classList.toggle('hidden', isPaper);

  if (isPaper) {
    $('paper-answer-masked').classList.toggle('hidden', s.revealed);
    $('paper-answer-revealed').classList.toggle('hidden', !s.revealed);
    $('paper-answer-text').textContent = item.text;
    $('paper-spoken-breakdown').textContent = breakdown ? `朗讀拆解：${breakdown}` : '';
    $('btn-paper-next-cta').textContent = s.index >= total - 1 ? '最後一題，前往紅筆核對 ✓' : '寫好了，下一題 →';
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
    $('btn-typing-next').textContent = s.index >= total - 1 ? '查看默書成績單 ✓' : '下一題 →';
  }
}

function renderTypingDiffCard(evalData) {
  const card = $('typing-diff-card');
  card.classList.remove('hidden', 'correct', 'incorrect');
  card.classList.add(evalData.isCorrect ? 'correct' : 'incorrect');

  $('typing-diff-verdict').textContent = evalData.isCorrect
    ? '✓ 完全正確！寫得非常好'
    : '✗ 有錯漏字，已自動記低到錯字重默庫';
  $('typing-diff-accuracy').textContent = `準確度 ${evalData.accuracy}%`;
  $('typing-diff-tokens').innerHTML = renderDiffHTML(evalData.ops);

  const breakdown = formatSpokenBreakdown(evalData.expected, state.prefs.lang, state.prefs.speakPunctuation);
  $('typing-diff-expected').innerHTML = `標準答案：<strong>${escapeHTML(evalData.expected)}</strong>${
    breakdown ? `<div style="margin-top:4px;font-size:0.8rem;color:var(--ink-muted);">標點朗讀：${escapeHTML(breakdown)}</div>` : ''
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
  updateSpeakingUI(true, slow ? '慢速朗讀中...' : `正在朗讀第 ${state.session.index + 1} 題...`);

  const completed = await tts.speakItem(item.text, {
    lang,
    voiceURI: state.prefs.voicesByLang[lang] || '',
    rate,
    speakPunctuation: state.prefs.speakPunctuation,
    repeatCount,
    onRepeatProgress: (rep, total) => {
      updateSpeakingUI(true, total > 1 ? `朗讀中（第 ${rep} / ${total} 次）...` : '正在朗讀...');
    },
  });

  if (!completed) return;

  // Auto-advance only in Paper Mode when pauseSeconds > 0
  const pauseSecs = Number(state.prefs.pauseSeconds);
  if (autoContinue && state.prefs.mode === 'paper' && pauseSecs > 0) {
    if (state.session.index < state.session.items.length - 1) {
      startAdvanceCountdown(pauseSecs);
    } else {
      state.session.autoRunning = false;
      updateSpeakingUI(false, '全部題目已朗讀完畢！可點擊「完成並核對」');
      showToast('全部題目已朗讀完畢，可以核對答案！', 'success');
    }
  } else {
    state.session.autoRunning = false;
    updateSpeakingUI(false, '本題朗讀完成');
  }
}

function startAdvanceCountdown(seconds) {
  clearCountdown();
  state.session.countdownLeft = seconds;
  const chip = $('countdown-chip');
  chip.classList.remove('hidden');
  chip.textContent = `停頓寫字中 · ${seconds}s 後下一題`;
  updateSpeakingUI(false, `請寫字，${seconds} 秒後自動讀下一題`);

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
      chip.textContent = `停頓寫字中 · ${state.session.countdownLeft}s 後下一題`;
      updateSpeakingUI(false, `請寫字，${state.session.countdownLeft} 秒後自動讀下一題`);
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
    speakCurrentItem({ autoContinue: state.prefs.mode === 'paper' && Number(state.prefs.pauseSeconds) > 0 });
  }
}

function submitTypingAnswer({ skipAsWrong = false } = {}) {
  const item = getCurrentItem();
  if (!item) return;

  const input = $('typing-answer-input');
  const typed = skipAsWrong ? '' : input.value;
  if (!skipAsWrong && !typed.trim()) {
    showToast('請先輸入默書答案，或點擊「不會寫，看答案」');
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
      updateMistakeBadges();
      if (res.changed) showToast('答對了！已自動標記為「已掌握」', 'success');
    }
  } else {
    state.mistakes = recordMistake(state.mistakes, {
      text: item.text,
      lang,
      sourceList: item.sourceList || state.session.title,
    });
    updateMistakeBadges();
  }

  renderTypingDiffCard(evalData);
}

// ============================================================================
// Self-Check Sheet & Session Summary
// ============================================================================

function openSummarySheet() {
  stopPlayback(false);
  // Pre-fill unmarked items in Paper Mode as 'right' so user only taps mistakes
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
    pct === 100 ? '滿分通過' : pct >= 80 ? '表現優秀' : pct >= 60 ? '繼續加油' : '建議重默';

  $('summary-heading').textContent = state.prefs.mode === 'paper' ? '紙筆默書 · 紅筆核對表' : '即時輸入 · 默書成績單';
  $('summary-subtext').textContent = `共 ${items.length} 題 · 正確 ${rightCount} 題 · 錯字 ${wrongCount} 題。點擊每題右側按鈕可切換對錯。`;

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
        <button class="btn btn-sm ${!isWrong ? 'btn-forest' : 'btn-secondary'}" data-mark-idx="${idx}" data-mark-val="right" type="button">✓ 對</button>
        <button class="btn btn-sm ${isWrong ? 'btn-primary' : 'btn-secondary'}" data-mark-idx="${idx}" data-mark-val="wrong" type="button">✗ 錯字</button>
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
      // Avoid double counting if Typing Mode already recorded this index
      if (state.prefs.mode === 'paper' || !results[idx]?.evalData) {
        state.mistakes = recordMistake(state.mistakes, {
          text: item.text,
          lang,
          sourceList: item.sourceList || state.session.title,
        });
      }
    } else if (state.session.isMistakeReview) {
      const res = markMistakeMasteredByText(state.mistakes, item.text, lang);
      state.mistakes = res.mistakes;
    }
  });

  updateMistakeBadges();

  if (launchRetry && wrongItems.length > 0) {
    state.session = {
      isMistakeReview: true,
      listId: '__mistake_review__',
      title: `即時重默錯字（${wrongItems.length}題）`,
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
    showToast(`已收錄 ${wrongItems.length} 條錯字，開始重默！`, 'success');
  } else {
    state.session.summaryOpen = false;
    state.session.index = 0;
    state.session.revealed = false;
    state.session.results = {};
    renderPracticeStage();
    showToast(
      wrongItems.length > 0
        ? `已完成核對！${wrongItems.length} 條錯字已存入錯字重默庫`
        : '滿分完成！太棒了！',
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
        <h3>找不到符合條件的題庫</h3>
        <p>試試切換語言篩選，或點擊右上角「新增題庫」建立你的第一份默書範圍。</p>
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
              <span class="badge ${meta.badgeClass}">${meta.label}</span>
            </div>
            <p class="list-card-preview">${escapeHTML(preview)}</p>
            <div class="list-card-meta" style="margin-top:10px;">
              <span>共 ${list.items.length} 題</span>
              <span>•</span>
              <span>${list.speakPunctuation ? '預設讀出標點' : '純詞語朗讀'}</span>
              <span>•</span>
              <span>更新於 ${formatShortDate(list.updatedAt)}</span>
            </div>
          </div>
          <div class="list-card-actions">
            <button class="btn btn-primary btn-sm" data-list-action="practice" data-id="${escapeHTML(list.id)}" type="button">開始默書</button>
            <button class="btn btn-secondary btn-sm" data-list-action="qr" data-id="${escapeHTML(list.id)}" type="button">QR 分享</button>
            <button class="btn btn-soft btn-sm" data-list-action="edit" data-id="${escapeHTML(list.id)}" type="button">編輯</button>
            <button class="btn btn-danger-soft btn-sm" data-list-action="delete" data-id="${escapeHTML(list.id)}" type="button">刪除</button>
          </div>
        </article>
      `;
    })
    .join('');
}

function openListEditor(list = null) {
  $('modal-list-title').textContent = list ? '編輯默書題庫' : '新增默書題庫';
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
  $('editor-item-count').textContent = `共 ${count} 題`;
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
        <h3>${state.mistakeStatusFilter === 'pending' ? '暫時沒有待重默的錯字' : '錯字庫還是空的'}</h3>
        <p>在紙筆默書「紅筆核對」或「即時輸入」模式答錯的詞語句子，都會自動整理到這裡方便反覆重默。</p>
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
              <span class="badge ${meta.badgeClass}">${meta.label}</span>
              <span class="badge badge-ochre">錯 ${m.wrongCount || 1} 次</span>
              <span>來源：${escapeHTML(m.sourceList || '默書練習')}</span>
              <span>• ${formatShortDate(m.lastWrongAt)}</span>
            </div>
            ${m.note ? `<div class="mistake-note">📝 備忘：${escapeHTML(m.note)}</div>` : ''}
          </div>
          <div class="mistake-actions">
            <button class="btn btn-soft btn-sm" data-mistake-action="speak" data-id="${escapeHTML(m.id)}" type="button">朗讀</button>
            <button class="btn btn-secondary btn-sm" data-mistake-action="note" data-id="${escapeHTML(m.id)}" type="button">備忘</button>
            <button class="btn ${m.mastered ? 'btn-secondary' : 'btn-forest'} btn-sm" data-mistake-action="toggle" data-id="${escapeHTML(m.id)}" type="button">${m.mastered ? '恢復重默' : '標記掌握'}</button>
            <button class="btn btn-danger-soft btn-sm" data-mistake-action="delete" data-id="${escapeHTML(m.id)}" type="button">移除</button>
          </div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// Offline QR Code Share & Scan
// ============================================================================

async function openQrShareModal(list) {
  if (!list) return;
  openModal('modal-qr-share');
  $('qr-share-meta').textContent = '正在本地生成高清晰 QR 分享卡...';

  try {
    const payload = await renderShareCardCanvas($('qr-share-canvas'), list);
    state.currentShareUrl = payload.shareUrl;
    state.currentShareTitle = list.title;
    $('qr-share-meta').textContent = `已本地離線編碼（${payload.isCompressed ? 'Deflate 壓縮' : 'UTF-8'} · ${payload.byteLength} bytes · 共 ${list.items.length} 題），同學掃碼即可離線匯入。`;
  } catch (err) {
    $('qr-share-meta').textContent = err.message || '生成 QR 碼失敗';
    showToast(err.message || '生成 QR 碼失敗', 'error');
  }
}

async function handleDecodedQrText(rawText) {
  try {
    const decoded = await decodeListPayload(rawText);
    state.pendingImportList = decoded;
    const meta = LANG_META[decoded.lang] || LANG_META['zh-HK'];
    const previewEl = $('qr-import-preview');
    previewEl.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <strong style="font-family:var(--font-serif);font-size:1.15rem;">${escapeHTML(decoded.title)}</strong>
        <span class="badge ${meta.badgeClass}">${meta.label}</span>
        <span class="badge badge-neutral">共 ${decoded.items.length} 題</span>
      </div>
      <div class="ruled-pad" style="padding:12px 14px;max-height:220px;overflow-y:auto;font-family:var(--font-serif);line-height:1.9;">
        ${decoded.items.map((item, i) => `<div><span style="color:var(--ink-muted);font-family:var(--font-mono);font-size:0.8rem;">${i + 1}.</span> ${escapeHTML(item)}</div>`).join('')}
      </div>
    `;
    openModal('modal-qr-import');
    const fb = $('qr-scan-feedback');
    if (fb) {
      fb.classList.remove('hidden');
      fb.textContent = `✓ 成功離線解碼「${decoded.title}」（共 ${decoded.items.length} 題）`;
    }
  } catch (err) {
    const fb = $('qr-scan-feedback');
    if (fb) {
      fb.classList.remove('hidden');
      fb.textContent = `無法解析 QR 碼：${err.message}`;
    }
    showToast(err.message || '無法解析此 QR 碼', 'error');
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
    showToast(err.message || '無法開啟鏡頭，請檢查權限或改用上傳圖片', 'error', 4200);
  }
}

function stopQrCamera() {
  if (state.qrScanner) {
    state.qrScanner.stop();
  }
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
  } catch {
    // Error toast already shown inside handleDecodedQrText
  }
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
    state.ocr.threshold === 0 ? '關閉' : state.ocr.threshold === 1 ? '自動 Otsu' : String(state.ocr.threshold);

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

  const threshLabel = info.computedThreshold ? ` · 門檻 ${info.computedThreshold}` : '';
  $('ocr-image-dim').textContent = `${info.width}×${info.height}px${state.ocr.showOriginal ? '（原圖對照）' : threshLabel}`;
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
    showToast('相片已載入並套用高對比增強', 'success');
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast('無法讀取相片，請重試', 'error');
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
  $('ocr-progress-status').textContent = '正在啟動 Tesseract.js 繁英雙語引擎...';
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

    $('ocr-confidence-badge').textContent = `辨識信心度 ${res.confidence}%`;
    $('ocr-result-box').classList.remove('hidden');

    // Suggest sensible default title and speech language
    const now = new Date();
    if (!$('ocr-save-title').value.trim()) {
      $('ocr-save-title').value = `拍紙默書 ${now.getMonth() + 1}月${now.getDate()}日`;
    }
    $('ocr-save-lang').value = langSpec === 'eng' ? 'en' : 'zh-HK';

    showToast('雙語 OCR 文字辨識完成！請檢查後存入題庫', 'success');
  } catch (err) {
    showToast(err.message || 'OCR 辨識失敗，請確認首次使用時網絡正常', 'error', 4500);
  } finally {
    state.ocr.running = false;
    btn.disabled = false;
  }
}

// ============================================================================
// PWA Service Worker & Offline Status
// ============================================================================

function setupPwaAndOffline() {
  const pill = $('offline-status-pill');
  const label = $('offline-status-text');

  const syncOnline = () => {
    const online = navigator.onLine;
    pill.classList.toggle('offline', !online);
    label.textContent = online ? '離線就緒' : '離線模式';
  };
  syncOnline();
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then(() => {
        if (navigator.onLine) label.textContent = '離線就緒';
      })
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
    showToast('已成功安裝「默書小幫手」到裝置！', 'success');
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

  // Mode toggle
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopPlayback(false);
      state.prefs.mode = btn.dataset.mode;
      savePrefs(state.prefs);
      syncConfigControlsFromPrefs();
      renderPracticeStage();
    });
  });

  // Language toggle
  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopPlayback(false);
      state.prefs.lang = btn.dataset.lang;
      state.session.lang = btn.dataset.lang;
      savePrefs(state.prefs);
      syncConfigControlsFromPrefs();
      renderPracticeStage();
    });
  });

  $('toggle-speak-punctuation').addEventListener('change', (e) => {
    state.prefs.speakPunctuation = e.target.checked;
    savePrefs(state.prefs);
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
    showToast('已重新開始本輪默書');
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
    state.mistakes = recordMistake(state.mistakes, {
      text: item.text,
      lang,
      sourceList: item.sourceList || state.session.title,
    });
    updateMistakeBadges();
    showToast('已記低到錯字重默庫', 'success');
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

  $('btn-summary-save-mistakes').addEventListener('click', () => commitSummaryToMistakeBank({ launchRetry: true }));
  $('btn-summary-done').addEventListener('click', () => commitSummaryToMistakeBank({ launchRetry: false }));

  // Global keyboard shortcuts (Practice view only, outside inputs)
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
      showToast('請至少輸入一題默書內容', 'error');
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
    closeModal('modal-list-editor');
    populatePracticeListSelect();
    renderListsView();

    if (state.session.listId === res.list.id || !$('editor-list-id').value) {
      loadListIntoSession(res.list.id, { applyListDefaults: true });
    }
    showToast(`已儲存題庫「${res.list.title}」`, 'success');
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
        showToast('請至少保留一個默書題庫', 'error');
        return;
      }
      if (confirm(`確定要刪除題庫「${list.title}」嗎？`)) {
        state.lists = deleteList(state.lists, list.id);
        if (state.session.listId === list.id) {
          loadListIntoSession(state.lists[0].id, { applyListDefaults: true });
        } else {
          populatePracticeListSelect();
        }
        renderListsView();
        showToast('已刪除題庫');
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
    showToast('已匯出題庫與錯字庫備份', 'success');
  });

  $('btn-import-json').addEventListener('click', () => $('input-import-json').click());
  $('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data.lists) ? data.lists : Array.isArray(data) ? data : [];
      if (incoming.length === 0) throw new Error('JSON 檔案內找不到題庫資料');
      let added = 0;
      incoming.forEach((l) => {
        if (l && Array.isArray(l.items) && l.items.length > 0) {
          const res = upsertList(state.lists, {
            title: l.title || '匯入題庫',
            lang: l.lang || 'zh-HK',
            speakPunctuation: l.speakPunctuation !== false,
            items: l.items,
          });
          state.lists = res.lists;
          added += 1;
        }
      });
      populatePracticeListSelect();
      renderListsView();
      showToast(`已成功匯入 ${added} 個題庫`, 'success');
    } catch (err) {
      showToast(`匯入失敗：${err.message}`, 'error');
    }
  });

  // Mistake Bank View Events
  document.querySelectorAll('[data-mistake-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeStatusFilter = btn.dataset.mistakeStatus;
      document.querySelectorAll('[data-mistake-status]').forEach((b) => b.classList.toggle('active', b === btn));
      renderMistakesView();
    });
  });

  document.querySelectorAll('[data-mistake-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeLangFilter = btn.dataset.mistakeLang;
      document.querySelectorAll('[data-mistake-lang]').forEach((b) => b.classList.toggle('active', b === btn));
      renderMistakesView();
    });
  });

  $('btn-review-mistakes-paper').addEventListener('click', () => startMistakeReviewSession('paper'));
  $('btn-review-mistakes-typing').addEventListener('click', () => startMistakeReviewSession('typing'));

  $('btn-clear-mastered').addEventListener('click', () => {
    const before = state.mistakes.length;
    state.mistakes = clearMasteredMistakes(state.mistakes);
    const removed = before - state.mistakes.length;
    renderMistakesView();
    showToast(removed > 0 ? `已清除 ${removed} 條已掌握詞條` : '目前沒有已掌握的詞條');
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
      const nextNote = prompt('輸入記字口訣或容易寫錯的筆劃提示（留空可清除）：', m.note || '');
      if (nextNote !== null) {
        state.mistakes = updateMistakeNote(state.mistakes, m.id, nextNote);
        renderMistakesView();
      }
    } else if (action === 'toggle') {
      state.mistakes = setMistakeMastered(state.mistakes, m.id, !m.mastered);
      renderMistakesView();
    } else if (action === 'delete') {
      state.mistakes = deleteMistake(state.mistakes, m.id);
      renderMistakesView();
      showToast('已從錯字庫移除');
    }
  });

  // QR Share Modal Buttons
  $('btn-qr-copy-link').addEventListener('click', async () => {
    if (!state.currentShareUrl) return;
    try {
      await navigator.clipboard.writeText(state.currentShareUrl);
      showToast('已複製分享連結！', 'success');
    } catch {
      showToast('無法自動複製，請下載 QR 分享卡傳送給同學', 'error');
    }
  });

  $('btn-qr-download').addEventListener('click', () => {
    const canvas = $('qr-share-canvas');
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    const safeName = (state.currentShareTitle || 'dictation-qr').replace(/[^\w\u4e00-\u9fff-]+/g, '_');
    a.download = `${safeName}-QR.png`;
    a.click();
    showToast('已下載暖紙 QR 分享卡 (PNG)', 'success');
  });

  $('btn-confirm-qr-import').addEventListener('click', () => {
    if (!state.pendingImportList) return;
    const res = upsertList(state.lists, state.pendingImportList);
    state.lists = res.lists;
    state.pendingImportList = null;
    closeModal('modal-qr-import');
    loadListIntoSession(res.list.id, { applyListDefaults: true });
    switchView('practice');
    showToast(`已成功匯入「${res.list.title}」！`, 'success');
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
      showToast('辨識內容為空，請先辨識或輸入題目', 'error');
      return;
    }
    const res = upsertList(state.lists, {
      title: $('ocr-save-title').value || '拍紙默書題庫',
      lang: $('ocr-save-lang').value,
      speakPunctuation: true,
      items,
    });
    state.lists = res.lists;
    loadListIntoSession(res.list.id, { applyListDefaults: true });
    switchView('practice');
    showToast(`已建立題庫「${res.list.title}」（共 ${items.length} 題）`, 'success');
  });

  // Voice list ready callback
  tts.onVoicesChanged = () => populateVoiceSelect();
  window.addEventListener('hashchange', checkUrlHashImport);
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  bindEvents();
  updateOcrSlidersUI();
  updateMistakeBadges();
  loadListIntoSession(state.prefs.activeListId, { applyListDefaults: false });
  setupPwaAndOffline();
  checkUrlHashImport();
}

init();
