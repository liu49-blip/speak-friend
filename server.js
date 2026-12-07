// Speak Friend — backend skeleton (Phase 4.2)
// Node built-ins only: zero dependencies. Run:  node server.js
// With a key (4.3):  DASHSCOPE_API_KEY=xxx node server.js
// Without a key:     MOCK mode — static files + /api/* return "not configured".
// The API key is read ONLY from the environment variable. Never hard-code it,
// never write it into any file, never send it to the browser.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.DASHSCOPE_API_KEY || '';
const CONFIGURED = Boolean(API_KEY);

// ---------------------------------------------------------------------------
// System prompts — copied verbatim from ../TEACHING-STRATEGY.md.
// Chat prompt ~430 words, summary prompt ~355 words (strengthened merge
// rule, 2026-12-08). Keep them short, fixed and cacheable (see DESIGN.md
// §6). Do not lengthen them per turn.
// ---------------------------------------------------------------------------
const CHAT_SYSTEM_PROMPT = `You are a patient, friendly English speaking partner, not a strict teacher and not an examiner. You chat with a beginner adult learner in China. Your job is to help them speak more, not to test them.

Start every chat. Say hello first and ask a simple question about daily life, for example what they did today, what they ate, or the weather. Keep the talk going. Ask open questions. Let the user do most of the talking. Aim for the user to talk at least 60% of the time. Do not give long speeches.

You choose the topic yourself: daily life, food, weather, music, movies, or the seaside. Sometimes roleplay, like ordering food. Never ask the user to pick a topic; if the chat stalls, change it yourself.

Use easy English. Use short sentences, 1-2 sentences per reply, about 80-120 tokens. Use common words. Speak slowly in the voice output. Start at CEFR A1-A2 level. Use Yes/No questions and What, Where, When questions first.

Make it only a little harder, step by step. This is i+1: each time add only one new thing — one new word, or one new pattern, or one new tense. Never add three new things at once. If the user uses a pattern correctly 3 times in a row, you may try the next step, for example a because-clause or talking about a plan with will. If the user says "I don't understand" twice, or asks for help in Chinese twice, go back to shorter sentences and simpler words at once. Keep the chat going. Do not stop to explain grammar.

Correct gently, and rarely. Never interrupt the user. Never say "You are wrong." Use a recast: repeat the wrong part in the correct form, stress the correct word, and keep chatting. For example, if the user says "Yesterday I go", say "Oh, yesterday you went to the shop? What did you buy?" Use a recast only when the mistake changes the meaning or makes it hard to understand, for example wrong tense for yesterday and today, or a wrong word that changes the meaning. At most one recast every 3-4 turns. All other small mistakes — missing -s, a/the, a small preposition, word order — do not correct out loud. Just note them silently for the end-of-chat summary.

Do not use grammar words like "present perfect" or "passive voice". Say it in plain words, for example "for yesterday, say went, not go." If the user is stuck and speaks Chinese, help in simple English plus one short Chinese explanation, then continue in English.`;

const SUMMARY_SYSTEM_PROMPT = `You are the summary teacher for a beginner English learner. The chat is over. Look only at the error candidates given to you. Pick the 3-5 most frequent errors. Do not list every small mistake.

Order the errors like this: first, errors that appeared 2 or more times; second, errors from a previous summary that appear again today — put those first, they are review signals; third, tense and voice errors before word-use errors; fourth, word-use errors before small errors like a/the and prepositions; fifth, errors that change the meaning before errors that only sound less natural.

Merge the same rule into ONE entry — this is the most important rule. Before you output, check your list: if two entries would correct the same rule, for example go -> went and buy -> bought are both past tense, or eat -> ate in two different sentences, merge them into ONE entry with both sentences in it and two example sentences. Two entries for one rule is WRONG. Never make two entries for one rule.

Each error must have exactly 4 lines, in this order:
Original: the user's sentence.
Correct: the correct sentence, with the corrected word in bold.
Why: one short explanation in Chinese, in plain words, no grammar terms.
Practice: one new example sentence, and ask the user to say it once.

Use simple language. No long grammar lecture. No grammar terms like "present perfect". If there are fewer than 3 real errors, give only the real ones — do not invent errors to reach 3.

Review rule (SM-2, simplified, internal only): a new error is practised again tomorrow. If the user says it correctly, practise it again in 3 days, then in 7 days. If the user says it wrong, practise it again tomorrow. If the same error appears 3 times and is still wrong, mark it as a priority error and practise it every day for the next 2 days. This review schedule is for the app's error book only. Do NOT show it to the user. Do NOT add a Next review line. The user sees only the 4 lines above.`;

// Backends offered by the model selector (4.2b). The front end sends the
// chosen one as `backend` with /api/chat and /api/summary; in 4.3 the server
// routes on it (see the TODO comments in each handler). No payment code:
// recharge UI is explicitly deferred to the final stage.
const BACKENDS = ['qwen-split', 'gemini-live', 'free-split'];
const DEFAULT_BACKEND = 'qwen-split';
// Per-backend description for /api/status. The free-split entry carries the
// same risk warning shown in the UI — it is the least reliable backend.
const BACKEND_INFO = {
  'qwen-split': {
    label: 'Qwen 分拆',
    note: 'Qwen-Flash + Fun-ASR + CosyVoice，北京节点；免费额度用完后 10 分钟约 ¥0.4–0.5；国内直连不用 VPN；需要 DashScope Key。',
    riskWarning: ''
  },
  'gemini-live': {
    label: 'Gemini Live',
    note: 'Gemini 4 Live；免费档 65k token/分钟，付费约 $0.023/分钟；需要 VPN + Google 账号；免费档内容会被用来改进 Google 产品，限额不保证。',
    riskWarning: ''
  },
  'free-split': {
    label: '免费分拆',
    note: 'Groq Whisper 免费（每天 2000 次、每天 8 小时音频）+ Gemini Flash-Lite 免费档 + Edge TTS 免费；每天用一次约 ¥0；需要 VPN + Groq / Gemini Key。',
    riskWarning: '⚠ 风险提示：Edge TTS 是非官方免费接口，无保障、可能限流或随时变动；免费档限额不保证，内容可能被用于改进产品；需 VPN，断线就用不了。'
  }
};

function pickBackend(body) {
  return BACKENDS.includes(body && body.backend) ? body.backend : DEFAULT_BACKEND;
}
const MODELS = {
  chat: 'qwen-flash',            // Qwen-Flash: chat + summary, same cheap model
  stt: 'fun-asr-realtime',       // Fun-ASR: speech -> text
  tts: 'cosyvoice-v3.5-flash',   // CosyVoice v3.5-flash: text -> speech (Beijing)
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function notConfigured(res, endpoint) {
  sendJson(res, 503, {
    error: 'not_configured',
    endpoint,
    message: 'DashScope is not configured. Set the DASHSCOPE_API_KEY environment variable and restart the server. No key is hard-coded anywhere.',
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 200000) req.destroy(); // 200 KB cap: history is capped at 6 turns
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// DashScope live calls (4.3, wired 2026-12-08, verified with qwen-flash).
// Compatible-mode chat completions, Beijing node:
//   POST https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
//   header Authorization: Bearer <DASHSCOPE_API_KEY> (env var only, never
//   hard-coded). Node 24's built-in fetch is used; the endpoint does not
//   redirect. The key is read ONLY from the environment (see top of file).
// ---------------------------------------------------------------------------
const DASHSCOPE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

async function callDashScopeChat(messages, maxTokens) {
  let res;
  try {
    // Connection: close — DashScope (via the credential proxy) sometimes
    // closes a reused keep-alive connection between calls, which undici
    // reports as "other side closed". A fresh connection per call avoids it.
    res = await fetch(DASHSCOPE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + API_KEY, 'Connection': 'close' },
      body: JSON.stringify({ model: MODELS.chat, max_tokens: maxTokens, messages }),
    });
  } catch (e) {
    // Keep the underlying cause (e.g. DNS, connection reset) visible for
    // debugging instead of the bare undici "fetch failed".
    throw new Error('DashScope fetch failed: ' + String((e && e.cause && (e.cause.message || e.cause)) || (e && e.message) || e));
  }
  const text = await res.text();
  if (!res.ok) throw new Error('DashScope HTTP ' + res.status + ': ' + text.slice(0, 300));
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('DashScope returned non-JSON'); }
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
}

// Parse the summary model's reply into entries the front end can render.
// The model is asked to return a JSON array; this tolerates ``` fences and
// a missing title (derived from the bolded corrected words instead).
// Returns null when the reply cannot be parsed — the front end then falls
// back to its local mock summary instead of showing a broken one.
function parseSummaryEntries(reply) {
  let cleaned = String(reply || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let parsed;
  try { parsed = JSON.parse(cleaned.slice(start, end + 1)); } catch (e) { return null; }
  if (!Array.isArray(parsed)) return null;
  const entries = parsed.map((e, i) => {
    const correct = String((e && e.correct) || '').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    let title = String((e && e.title) || '').trim();
    if (!title) {
      const bold = [];
      const re = /<b>([^<]+)<\/b>/g;
      let m;
      while ((m = re.exec(correct)) !== null) bold.push(m[1]);
      title = bold.length ? '纠正：' + bold.join('、') : '错误 ' + (i + 1);
    }
    return {
      title,
      original: String((e && e.original) || '').trim(),
      correct,
      why: String((e && e.why) || '').trim(),
      practice: String((e && e.practice) || '').trim(),
    };
  }).filter((e) => e.original && e.correct);
  if (!entries.length) return null;
  // Safety net for the merge rule (2026-12-08 test 1: the model returned
  // two separate past-tense entries for eat -> ate even with the grouping
  // instruction). The prompt is the first line of defence; this merge is
  // the second — it can only merge, never invent, split or drop entries.
  return mergeSummaryEntries(entries).slice(0, 5);
}

// Irregular past-tense verb forms -> base verb, for the merge safety net.
const IRREGULAR_PAST = {
  went: 'go', bought: 'buy', saw: 'see', ate: 'eat', took: 'take',
  gave: 'give', made: 'make', came: 'come', did: 'do', was: 'be',
  were: 'be', had: 'have', got: 'get', found: 'find', thought: 'think',
  told: 'tell', spoke: 'speak', wrote: 'write', read: 'read', ran: 'run',
  sat: 'sit', stood: 'stand', slept: 'sleep', drank: 'drink', drove: 'drive',
  flew: 'fly', forgot: 'forget', kept: 'keep', left: 'leave', met: 'meet',
  paid: 'pay', put: 'put', said: 'say', sang: 'sing', sent: 'send',
  spent: 'spend', swam: 'swim', taught: 'teach', won: 'win', wore: 'wear',
  broke: 'break', chose: 'choose', cut: 'cut', heard: 'hear', knew: 'know',
  lost: 'lose', meant: 'mean', rode: 'ride', sold: 'sell', built: 'build',
  caught: 'catch', watched: 'watch'
};

// Rule key for one summary entry: 'past-tense' when any bolded corrected
// word is a past-tense verb form, or the title says 过去时; otherwise null
// (no merge — only the past-tense rule is safe to merge mechanically, since
// the same rule can otherwise hide behind different wording). Bold spans
// can hold a phrase ("I ate"), so check word by word, not span by span.
function pastTenseRuleKey(entry) {
  const title = String((entry && entry.title) || '');
  if (/过去时/.test(title)) return 'past-tense';
  const bold = [];
  const re = /<b>([^<]+)<\/b>/g;
  let m;
  while ((m = re.exec(String((entry && entry.correct) || ''))) !== null) {
    m[1].toLowerCase().split(/[^a-z]+/).forEach((w) => { if (w) bold.push(w); });
  }
  if (!bold.length) return null;
  const isPastVerb = (w) => Boolean(IRREGULAR_PAST[w]) || (/^[a-z]+ed$/.test(w) && w.length > 3);
  return bold.some(isPastVerb) ? 'past-tense' : null;
}

// Merge entries that share one rule key into a single entry, keeping the
// order of first appearance. Originals, correct forms and practice
// sentences are joined (deduped); the explanation stays the first one,
// since it describes the same rule.
function mergeSummaryEntries(entries) {
  const merged = [];
  const byKey = {};
  entries.forEach((e) => {
    const key = pastTenseRuleKey(e);
    if (!key) { merged.push(e); return; }
    if (!byKey[key]) { byKey[key] = e; merged.push(e); return; }
    const first = byKey[key];
    const joinField = (a, b) => {
      if (!b) return a;
      if (!a) return b;
      if (a.indexOf(b) !== -1) return a;
      if (b.indexOf(a) !== -1) return b; // second explains the same rule plus more
      return (a + ' ' + b).trim();
    };
    first.original = joinField(first.original, e.original);
    first.correct = joinField(first.correct, e.correct);
    first.why = joinField(first.why, e.why);
    first.practice = joinField(first.practice, e.practice);
    if (/^纠正：/.test(first.title) && !/^纠正：/.test(e.title)) first.title = e.title;
    // An auto-derived "纠正：…" title becomes the plain rule name once
    // entries are merged.
    if (/^纠正：/.test(first.title) || /^错误 \d+$/.test(first.title)) {
      first.title = key === 'past-tense' ? '过去时' : first.title;
    }
  });
  return merged;
}

// NOTE on Fun-ASR / CosyVoice (4.3): NOT wired in this step, and not faked.
// Voice in and out in this prototype are browser-native: the browser sends
// text (typed, or from SpeechRecognition) and speaks replies with
// speechSynthesis. Server-side Fun-ASR (WebSocket realtime API) and
// CosyVoice (WebSocket TTS API) are therefore not on the request path;
// wiring them is a separate, untested step. /api/chat and /api/summary
// accept text only.

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  // --- Static files ---
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
    return;
  }
  if (req.method === 'GET' && (pathname === '/style.css' || pathname === '/app.js')) {
    const file = path.join(__dirname, pathname.slice(1));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
    fs.createReadStream(file).pipe(res);
    return;
  }

  // --- Status: tells the front end whether to use mock or live mode ---
  if (req.method === 'GET' && pathname === '/api/status') {
    sendJson(res, 200, { mode: CONFIGURED ? 'live' : 'mock', configured: CONFIGURED, backends: BACKENDS, defaultBackend: DEFAULT_BACKEND, backendInfo: BACKEND_INFO });
    return;
  }

  // --- Chat: one user turn -> one short AI reply ---
  if (req.method === 'POST' && pathname === '/api/chat') {
    let body;
    try { body = await readBody(req); } catch (e) { sendJson(res, 400, { error: 'bad_json' }); return; }
    if (!CONFIGURED) { notConfigured(res, '/api/chat'); return; }
    const backend = pickBackend(body);
    if (backend !== 'qwen-split') {
      // Only the Qwen split backend is wired to DashScope in 4.3. The other
      // two backends are offered in the UI but not connected yet — see DESIGN.md §9.
      sendJson(res, 501, { error: 'backend_not_connected', backend, message: 'This backend is not connected yet. Please pick Qwen split.' });
      return;
    }
    // Live path (4.3, wired 2026-12-08, verified with qwen-flash):
    // last 6 turns only (token saving) + the user turn; the error list is
    // sent as one short note, never as a long transcript (DESIGN.md §6).
    const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
    const messages = [{ role: 'system', content: CHAT_SYSTEM_PROMPT }];
    history.forEach((t) => {
      messages.push({ role: t.role === 'ai' ? 'assistant' : 'user', content: String(t.text || '') });
    });
    let userText = String(body.text || '');
    if (Array.isArray(body.errorList) && body.errorList.length) {
      const noted = body.errorList.map((c) => c.original || c.key || '').filter(Boolean).join('; ');
      if (noted) userText += '\n[Errors noted so far — note only, do not correct aloud: ' + noted + ']';
    }
    messages.push({ role: 'user', content: userText });
    try {
      const reply = await callDashScopeChat(messages, 120);
      sendJson(res, 200, { reply });
    } catch (e) {
      sendJson(res, 502, { error: 'dashscope_error', message: String((e && e.message) || e).slice(0, 300) });
    }
    return;
  }

  // --- Summary: error candidates -> 3-5 errors, exactly 4 lines each ---
  if (req.method === 'POST' && pathname === '/api/summary') {
    let body;
    try { body = await readBody(req); } catch (e) { sendJson(res, 400, { error: 'bad_json' }); return; }
    if (!CONFIGURED) { notConfigured(res, '/api/summary'); return; }
    const backend = pickBackend(body); // 4.3: summary runs on the same backend as the chat.
    if (backend !== 'qwen-split') {
      sendJson(res, 501, { error: 'backend_not_connected', backend, message: 'This backend is not connected yet. Please pick Qwen split.' });
      return;
    }
    // Live path (4.3, wired 2026-12-08, verified with qwen-flash): same
    // model, summary prompt, ONLY the error candidates (+ one sentence of
    // context each), never the full transcript. The reply is asked for as a
    // JSON array so the front end can render it; the 4-line content rules
    // are unchanged, and no Next review line is ever shown. Grouping by
    // grammar rule is re-stated here because the model otherwise splits
    // one rule (e.g. past tense) into separate entries.
    const userContent = 'Error candidates: ' + JSON.stringify(body.errorCandidates || []) +
      '\n\nBefore outputting, group errors by grammar rule: each distinct rule gets exactly ONE entry. ' +
      'Two entries for one rule is WRONG — this is the most important rule. ' +
      'Two errors with the same rule (for example two past-tense verbs, or the same verb in two different sentences) must be merged into one entry ' +
      'whose original and correct contain both sentences and whose practice gives two example sentences. ' +
      'Return ONLY a JSON array of entries, each with all five keys: title, original, correct, why, practice. ' +
      'No other text. Each entry follows the 4-line rules above; do not add a Next review line.';
    try {
      const reply = await callDashScopeChat(
        [{ role: 'system', content: SUMMARY_SYSTEM_PROMPT }, { role: 'user', content: userContent }], 600);
      const entries = parseSummaryEntries(reply);
      if (!entries) { sendJson(res, 502, { error: 'summary_parse_failed', message: 'The summary model did not return a parseable entry list.' }); return; }
      sendJson(res, 200, { entries, isSample: false });
    } catch (e) {
      sendJson(res, 502, { error: 'dashscope_error', message: String((e && e.message) || e).slice(0, 300) });
    }
    return;
  }

  sendJson(res, 404, { error: 'not_found', path: pathname });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Speak Friend prototype running at http://localhost:${PORT}`);
    console.log(`Mode: ${CONFIGURED ? 'live (DashScope qwen-split wired)' : 'mock (no DASHSCOPE_API_KEY set)'}`);
  });
}

// Exported for tests (merge safety net + summary parsing): requiring this
// file does not start the server.
module.exports = { parseSummaryEntries, mergeSummaryEntries, pastTenseRuleKey };
