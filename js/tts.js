/**
 * Dictation Buddy · Multilingual TTS & Punctuation Vocalization Engine
 * Supports Cantonese (zh-HK), English (en-GB / en-US), and Mandarin (zh-CN / zh-TW)
 * with explicit punctuation reading and natural dictation pauses.
 */

const MULTI_CHAR_PUNCT = [
  { token: '……', key: 'ellipsis' },
  { token: '...', key: 'ellipsis' },
  { token: '——', key: 'dash' },
  { token: '--', key: 'dash' },
];

const SINGLE_CHAR_PUNCT = {
  '，': 'comma',
  ',': 'comma',
  '。': 'period',
  '.': 'period',
  '？': 'question',
  '?': 'question',
  '！': 'exclamation',
  '!': 'exclamation',
  '、': 'enumComma',
  '：': 'colon',
  ':': 'colon',
  '；': 'semicolon',
  ';': 'semicolon',
  '「': 'openQuote',
  '」': 'closeQuote',
  '『': 'openDoubleQuote',
  '』': 'closeDoubleQuote',
  '“': 'openQuote',
  '”': 'closeQuote',
  '‘': 'openSingleQuote',
  '’': 'closeSingleQuote',
  '《': 'openBook',
  '》': 'closeBook',
  '（': 'openParen',
  '）': 'closeParen',
  '(': 'openParen',
  ')': 'closeParen',
  '—': 'dash',
  '…': 'ellipsis',
};

const PUNCT_SPOKEN = {
  'zh-HK': {
    comma: '逗號',
    period: '句號',
    question: '問號',
    exclamation: '感嘆號',
    enumComma: '頓號',
    colon: '冒號',
    semicolon: '分號',
    openQuote: '開引號',
    closeQuote: '閂引號',
    openDoubleQuote: '開雙引號',
    closeDoubleQuote: '閂雙引號',
    openSingleQuote: '開單引號',
    closeSingleQuote: '閂單引號',
    openBook: '開書名號',
    closeBook: '閂書名號',
    openParen: '開括號',
    closeParen: '閂括號',
    dash: '破折號',
    ellipsis: '省略號',
  },
  'zh-CN': {
    comma: '逗号',
    period: '句号',
    question: '问号',
    exclamation: '感叹号',
    enumComma: '顿号',
    colon: '冒号',
    semicolon: '分号',
    openQuote: '开引号',
    closeQuote: '关引号',
    openDoubleQuote: '开双引号',
    closeDoubleQuote: '关双引号',
    openSingleQuote: '开单引号',
    closeSingleQuote: '关单引号',
    openBook: '开书名号',
    closeBook: '关书名号',
    openParen: '开括号',
    closeParen: '关括号',
    dash: '破折号',
    ellipsis: '省略号',
  },
  'en': {
    comma: 'comma',
    period: 'full stop',
    question: 'question mark',
    exclamation: 'exclamation mark',
    enumComma: 'comma',
    colon: 'colon',
    semicolon: 'semicolon',
    openQuote: 'open quote',
    closeQuote: 'close quote',
    openDoubleQuote: 'open quote',
    closeDoubleQuote: 'close quote',
    openSingleQuote: 'open single quote',
    closeSingleQuote: 'close single quote',
    openBook: 'open title mark',
    closeBook: 'close title mark',
    openParen: 'open bracket',
    closeParen: 'close bracket',
    dash: 'dash',
    ellipsis: 'ellipsis',
  },
};

/**
 * Tokenize a dictation sentence into alternating text and spoken punctuation segments.
 * Handles straight ASCII quotes ("...") by alternating open/close, and preserves
 * decimal points (e.g. 3.14) and abbreviations/contractions cleanly.
 */
export function buildSpokenSegments(rawText, lang = 'zh-HK', speakPunctuation = true) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  if (!speakPunctuation) {
    return [{ text, isPunct: false }];
  }

  const dict = PUNCT_SPOKEN[lang] || PUNCT_SPOKEN['zh-HK'];
  const segments = [];
  let buffer = '';
  let straightDoubleOpen = true;
  let i = 0;

  const flushBuffer = () => {
    const trimmed = buffer.trim();
    if (trimmed) {
      segments.push({ text: trimmed, isPunct: false });
    }
    buffer = '';
  };

  while (i < text.length) {
    // 1. Check multi-character punctuation first (……, ..., ——, --)
    let matchedMulti = null;
    for (const item of MULTI_CHAR_PUNCT) {
      if (text.startsWith(item.token, i)) {
        matchedMulti = item;
        break;
      }
    }
    if (matchedMulti) {
      flushBuffer();
      segments.push({ text: dict[matchedMulti.key], isPunct: true, raw: matchedMulti.token });
      i += matchedMulti.token.length;
      continue;
    }

    const ch = text[i];

    // 2. Straight ASCII double quote: alternate open/close
    if (ch === '"') {
      flushBuffer();
      const key = straightDoubleOpen ? 'openQuote' : 'closeQuote';
      straightDoubleOpen = !straightDoubleOpen;
      segments.push({ text: dict[key], isPunct: true, raw: ch });
      i += 1;
      continue;
    }

    // 3. Decimal numbers like 3.5 -> keep '.' inside text
    if (ch === '.' && i > 0 && i < text.length - 1 && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
      buffer += ch;
      i += 1;
      continue;
    }

    // 4. Single-char mapped punctuation
    const punctKey = SINGLE_CHAR_PUNCT[ch];
    if (punctKey && dict[punctKey]) {
      // Avoid speaking curly apostrophe inside English contractions like don’t
      if (
        (ch === '’' || ch === '‘') &&
        i > 0 &&
        i < text.length - 1 &&
        /[A-Za-z]/.test(text[i - 1]) &&
        /[A-Za-z]/.test(text[i + 1])
      ) {
        buffer += ch;
        i += 1;
        continue;
      }
      flushBuffer();
      segments.push({ text: dict[punctKey], isPunct: true, raw: ch });
      i += 1;
      continue;
    }

    buffer += ch;
    i += 1;
  }

  flushBuffer();
  return segments;
}

/**
 * Formats a human-readable breakdown showing how punctuation will be announced.
 */
export function formatSpokenBreakdown(rawText, lang = 'zh-HK', speakPunctuation = true) {
  const segs = buildSpokenSegments(rawText, lang, speakPunctuation);
  const hasPunct = segs.some((s) => s.isPunct);
  if (!speakPunctuation || !hasPunct) return '';
  return segs.map((s) => (s.isPunct ? `〔${s.text}〕` : s.text)).join(' ');
}

/**
 * Voice selection & Web Speech API manager
 */
export class DictationTTS {
  constructor() {
    this.synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
    this.voices = [];
    this.speaking = false;
    this.sessionToken = 0;
    this.onVoicesChanged = null;
    this.onStateChange = null;

    if (this.synth) {
      this.refreshVoices();
      if (typeof this.synth.addEventListener === 'function') {
        this.synth.addEventListener('voiceschanged', () => this.refreshVoices());
      } else {
        this.synth.onvoiceschanged = () => this.refreshVoices();
      }
    }
  }

  isSupported() {
    return Boolean(this.synth);
  }

  refreshVoices() {
    if (!this.synth) return [];
    const list = this.synth.getVoices() || [];
    if (list.length > 0) {
      this.voices = list;
      if (this.onVoicesChanged) this.onVoicesChanged(this.voices);
    }
    return this.voices;
  }

  /**
   * Filter and rank available voices for a target language group ('zh-HK' | 'en' | 'zh-CN').
   */
  getVoicesForLang(lang) {
    const all = this.voices.length ? this.voices : this.refreshVoices();
    const scoreVoice = (v) => {
      const code = (v.lang || '').toLowerCase().replace('_', '-');
      const name = (v.name || '').toLowerCase();

      if (lang === 'zh-HK') {
        if (code === 'zh-hk' || code.startsWith('yue')) {
          let s = 100;
          if (/sin-?ji|hiumaan|hiugaai|wanlung|cantonese|廣東|粵|香港/.test(name)) s += 20;
          if (v.localService) s += 5;
          return s;
        }
        if (/cantonese|hong kong|粵|廣東/.test(name)) return 95;
        return 0;
      }

      if (lang === 'en') {
        if (code.startsWith('en-gb')) {
          let s = 100;
          if (/daniel|serena|martha|sonia|libby|google uk/.test(name)) s += 15;
          return s;
        }
        if (code.startsWith('en-us')) {
          let s = 95;
          if (/samantha|alex|aria|jenny|google us/.test(name)) s += 15;
          return s;
        }
        if (code.startsWith('en')) return 80;
        return 0;
      }

      if (lang === 'zh-CN') {
        if (code === 'zh-cn' || code === 'zh-hans' || code === 'cmn-hans-cn') {
          let s = 100;
          if (/ting-?ting|xiaoxiao|yunxi|google 普通话|mandarin/.test(name)) s += 15;
          return s;
        }
        if (code === 'zh-tw' || code === 'zh-hant') return 82;
        if (code.startsWith('zh') && code !== 'zh-hk') return 70;
        return 0;
      }

      return 0;
    };

    return all
      .map((voice) => ({ voice, score: scoreVoice(voice) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.voice);
  }

  resolveVoice(lang, preferredURI) {
    const candidates = this.getVoicesForLang(lang);
    if (preferredURI) {
      const exact = this.voices.find((v) => v.voiceURI === preferredURI);
      if (exact) return exact;
    }
    return candidates[0] || null;
  }

  getFallbackLangCode(lang) {
    if (lang === 'zh-HK') return 'zh-HK';
    if (lang === 'en') return 'en-GB';
    return 'zh-CN';
  }

  stop() {
    this.sessionToken += 1;
    this.speaking = false;
    if (this.synth) {
      try {
        this.synth.cancel();
      } catch {
        // Ignore browser quirks on cancel
      }
    }
    if (this.onStateChange) this.onStateChange(false);
  }

  delay(ms, token) {
    return new Promise((resolve) => {
      if (token !== this.sessionToken) return resolve(false);
      setTimeout(() => resolve(token === this.sessionToken), ms);
    });
  }

  speakSingleUtterance(text, { lang, voiceURI, rate, pitch = 1.0 }, token) {
    return new Promise((resolve) => {
      if (!this.synth || token !== this.sessionToken) return resolve(false);

      const utter = new SpeechSynthesisUtterance(text);
      const voice = this.resolveVoice(lang, voiceURI);
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
      } else {
        utter.lang = this.getFallbackLangCode(lang);
      }
      utter.rate = Math.min(2, Math.max(0.5, Number(rate) || 0.85));
      utter.pitch = pitch;

      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        resolve(ok && token === this.sessionToken);
      };

      // Safety timeout in case a headless/mobile Web Speech engine drops onend
      const estMs = Math.max(4500, text.length * 420 + 2500);
      const safetyTimer = setTimeout(() => done(true), estMs);

      utter.onend = () => done(true);
      utter.onerror = () => done(false);

      try {
        this.synth.speak(utter);
      } catch {
        done(false);
      }
    });
  }

  /**
   * Speak a dictation item (optionally announcing punctuation and repeating N times).
   * Returns true if completed cleanly without being cancelled.
   */
  async speakItem(text, options = {}) {
    const {
      lang = 'zh-HK',
      voiceURI = '',
      rate = 0.85,
      speakPunctuation = true,
      repeatCount = 1,
      repeatGapMs = 1100,
      onRepeatProgress = null,
    } = options;

    this.stop();
    if (!this.synth) return false;

    const token = this.sessionToken;
    const segments = buildSpokenSegments(text, lang, speakPunctuation);
    if (segments.length === 0) return false;

    this.speaking = true;
    if (this.onStateChange) this.onStateChange(true);

    // Small settle delay after cancel() for Safari/Chrome reliability
    if (!(await this.delay(45, token))) return false;

    const totalRepeats = Math.max(1, Number(repeatCount) || 1);

    for (let rep = 1; rep <= totalRepeats; rep += 1) {
      if (token !== this.sessionToken) return false;
      if (onRepeatProgress) onRepeatProgress(rep, totalRepeats);

      for (let idx = 0; idx < segments.length; idx += 1) {
        const seg = segments[idx];
        if (token !== this.sessionToken) return false;

        if (seg.isPunct && idx > 0) {
          if (!(await this.delay(150, token))) return false;
        }

        const segRate = seg.isPunct ? Math.min(1.05, Math.max(0.85, Number(rate) || 0.9)) : rate;
        await this.speakSingleUtterance(seg.text, { lang, voiceURI, rate: segRate }, token);
        if (token !== this.sessionToken) return false;

        if (seg.isPunct && idx < segments.length - 1) {
          if (!(await this.delay(220, token))) return false;
        }
      }

      if (rep < totalRepeats) {
        if (!(await this.delay(repeatGapMs, token))) return false;
      }
    }

    if (token === this.sessionToken) {
      this.speaking = false;
      if (this.onStateChange) this.onStateChange(false);
      return true;
    }
    return false;
  }
}
