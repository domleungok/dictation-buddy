/**
 * Dictation Buddy · Red-Pen Diff & Grading Engine
 * Evaluates typed answers against expected dictation text with character-level
 * (for Chinese/mixed) or word-level (for pure English) LCS diff.
 */

const PUNCT_REGEX = /[，。？！、：；「」『』“”‘’《》（）()—….,?!:;'"\-]/g;

function normalizePunctuationFullwidth(str) {
  return str
    .replace(/,/g, '，')
    .replace(/\./g, '。')
    .replace(/\?/g, '？')
    .replace(/!/g, '！')
    .replace(/:/g, '：')
    .replace(/;/g, '；')
    .replace(/\(/g, '（')
    .replace(/\)/g, '）');
}

function normalizeForComparison(str, { lang, strictPunctuation, caseSensitive }) {
  let s = String(str || '').trim().replace(/\s+/g, ' ');
  const isCJK = lang === 'zh-HK' || lang === 'zh-CN' || /[\u4e00-\u9fff]/.test(s);

  if (isCJK) {
    // Collapse accidental spaces around Chinese characters
    s = s.replace(/\s+/g, '');
    s = normalizePunctuationFullwidth(s);
  }

  if (!strictPunctuation) {
    s = s.replace(PUNCT_REGEX, '').replace(/\s+/g, isCJK ? '' : ' ').trim();
  }

  if (!caseSensitive) {
    s = s.toLowerCase();
  }

  return s;
}

function tokenize(str, isEnglishOnly) {
  if (isEnglishOnly) {
    // Split keeping punctuation and words separate for clean red-pen feedback
    return str.match(/[A-Za-z0-9'’-]+|[^\sA-Za-z0-9'’]+|\s+/g) || [];
  }
  return Array.from(str);
}

/**
 * Standard LCS diff returning ops: { type: 'eq' | 'del' | 'ins', text }
 * 'del' = typed by user but wrong/extra
 * 'ins' = expected by answer but missing
 */
function computeLCSDiff(expectedTokens, actualTokens, compareFn) {
  const m = expectedTokens.length;
  const n = actualTokens.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (compareFn(expectedTokens[i], actualTokens[j])) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  let matched = 0;

  while (i < m && j < n) {
    if (compareFn(expectedTokens[i], actualTokens[j])) {
      ops.push({ type: 'eq', text: actualTokens[j] });
      matched += 1;
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'ins', text: expectedTokens[i] });
      i += 1;
    } else {
      ops.push({ type: 'del', text: actualTokens[j] });
      j += 1;
    }
  }

  while (i < m) {
    ops.push({ type: 'ins', text: expectedTokens[i] });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: 'del', text: actualTokens[j] });
    j += 1;
  }

  return { ops, matched, total: Math.max(m, n, 1) };
}

export function evaluateAnswer(expected, actual, options = {}) {
  const {
    lang = 'zh-HK',
    strictPunctuation = true,
    caseSensitive = false,
  } = options;

  const normExpected = normalizeForComparison(expected, { lang, strictPunctuation, caseSensitive });
  const normActual = normalizeForComparison(actual, { lang, strictPunctuation, caseSensitive });
  const isCorrect = normExpected.length > 0 && normExpected === normActual;

  const isEnglishOnly = lang === 'en' && !/[\u4e00-\u9fff]/.test(expected);

  const expDisplay = strictPunctuation
    ? String(expected || '').trim()
    : String(expected || '').trim().replace(PUNCT_REGEX, '').trim();
  const actDisplay = strictPunctuation
    ? String(actual || '').trim()
    : String(actual || '').trim().replace(PUNCT_REGEX, '').trim();

  const expTokens = tokenize(expDisplay, isEnglishOnly);
  const actTokens = tokenize(actDisplay, isEnglishOnly);

  const tokenEqual = (a, b) => {
    const na = normalizeForComparison(a, { lang, strictPunctuation: true, caseSensitive });
    const nb = normalizeForComparison(b, { lang, strictPunctuation: true, caseSensitive });
    return na === nb;
  };

  const { ops, matched, total } = computeLCSDiff(expTokens, actTokens, tokenEqual);
  const accuracy = isCorrect ? 100 : Math.round((matched / total) * 100);

  return {
    isCorrect,
    accuracy,
    ops,
    expected: String(expected || '').trim(),
    actual: String(actual || '').trim(),
  };
}

export function escapeHTML(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderDiffHTML(ops) {
  return ops
    .map((op) => {
      const safe = escapeHTML(op.text);
      if (op.type === 'eq') return `<span class="diff-eq">${safe}</span>`;
      if (op.type === 'del') return `<span class="diff-del" title="多寫或寫錯">${safe}</span>`;
      return `<span class="diff-ins" title="漏寫或正確寫法">${safe}</span>`;
    })
    .join('');
}
