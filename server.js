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
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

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
  stt: 'fun-asr-realtime',       // Fun-ASR: speech -> text (WebSocket, Beijing)
  tts: 'cosyvoice-v3.5-flash',   // CosyVoice v3.5-flash: text -> speech (Beijing)
};
// CosyVoice v3.5-flash has NO system voices: a voice must be created first
// by voice design / cloning. This one was designed 2026-12-08 (free) via
// POST /api/v1/services/audio/tts/customization, target_model
// cosyvoice-v3.5-flash, prompt "friendly young woman, patient English
// teacher, warm clear standard American accent, speaks slowly and gently".
// It is a public resource id in the user's account, not a secret. Override
// with env COSYVOICE_VOICE_ID if a different voice is designed later.
const TTS_VOICE = process.env.COSYVOICE_VOICE_ID || 'cosyvoice-v3.5-flash-vd-teacher-f9051eeb09854d43a8cf3cad6b0d9bd2';
const TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const ASR_WS_HOST = 'dashscope.aliyuncs.com';
const ASR_WS_PATH = '/api-ws/v1/inference';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

// PWA icons (2026-12-08): the GitHub snapshot push only accepts UTF-8
// text, so the PNG bytes live as base64 in icons-data.js (generated from
// icons/*.png by make-icons.py) and are served here at /icons/<name>.
const { ICONS } = require('./icons-data.js');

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

// ---------------------------------------------------------------------------
// Server-side voice (wired 2026-12-08, verified against the live APIs).
// Fun-ASR fun-asr-realtime (WebSocket) for speech -> text, CosyVoice
// cosyvoice-v3.5-flash (HTTP) for text -> speech. Both run on the Beijing
// node with the same DASHSCOPE_API_KEY, server-side only — the browser
// only sends/receives audio, never the key.
// Why a hand-rolled WebSocket client (Node built-ins only, still zero
// dependencies)? The global WebSocket constructor cannot send an
// Authorization header, and the Fun-ASR endpoint requires one. The client
// below does a plain TLS connect (tunneled through HTTPS_PROXY when one is
// set, e.g. in the dev sandbox; direct on Railway), the HTTP Upgrade
// handshake, masked text/binary frames and ping/pong. Verified 2026-12-08:
// a 2.88s CosyVoice clip transcribed back as exactly the sentence it spoke.
// ---------------------------------------------------------------------------

// TLS socket to host:443; via HTTP CONNECT when HTTPS_PROXY is set.
function connectTlsSocket(host) {
  return new Promise((resolve, reject) => {
    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
    const doTls = (raw) => {
      const s = tls.connect({ socket: raw, servername: host }, () => resolve(s));
      s.on('error', reject);
    };
    if (!proxy) {
      const raw = net.connect({ host, port: 443 });
      raw.on('error', reject);
      raw.on('connect', () => doTls(raw));
      return;
    }
    let pu;
    try { pu = new URL(proxy); } catch (e) { reject(e); return; }
    const raw = net.connect({ host: pu.hostname, port: Number(pu.port) || 3128 });
    raw.on('error', reject);
    let buf = Buffer.alloc(0);
    raw.on('connect', () => {
      const auth = Buffer.from(decodeURIComponent(pu.username || '') + ':' + decodeURIComponent(pu.password || '')).toString('base64');
      raw.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
    });
    raw.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const head = buf.subarray(0, idx).toString('utf8');
      if (!head.includes('200')) { reject(new Error('proxy CONNECT failed: ' + head.split('\r\n')[0])); return; }
      raw.removeAllListeners('data');
      if (buf.length > idx + 4) raw.unshift(buf.subarray(idx + 4));
      doTls(raw);
    });
  });
}

// One masked client WebSocket frame (opcode 1 = text, 2 = binary).
function wsFrame(opcode, data) {
  const mask = crypto.randomBytes(4);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.from(data);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

// Speech -> text with Fun-ASR realtime. pcmBuffer is 16 kHz, 16-bit, mono
// raw PCM (no WAV header). Returns { text, durationSec }.
// Cost: ¥0.00033/sec, free quota 36,000 sec (10 h) until 2027/03/09.
async function recognizeSpeech(pcmBuffer) {
  const taskId = crypto.randomBytes(16).toString('hex');
  const socket = await connectTlsSocket(ASR_WS_HOST);
  return new Promise((resolve, reject) => {
    let handshakeDone = false;
    let buf = Buffer.alloc(0);
    let finalText = '';
    let durationSec = null;
    let settled = false;
    const fail = (err) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (e) {}
      reject(err);
    };
    const done = (result) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      try { socket.end(); } catch (e) {}
      resolve(result);
    };
    const timer = setTimeout(() => fail(new Error('Fun-ASR timed out after 30s')), 30000);
    socket.on('error', (e) => fail(new Error('Fun-ASR socket error: ' + (e && e.message))));
    socket.on('close', () => { if (!settled) fail(new Error('Fun-ASR connection closed early')); });

    const handleMessage = (opcode, payload) => {
      if (opcode === 9) { socket.write(wsFrame(10, payload)); return; } // ping -> pong
      if (opcode !== 1) return;
      let msg;
      try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { return; }
      const event = msg.header && msg.header.event;
      if (event === 'task-started') {
        // Stream the PCM a little faster than real time (20 ms gaps).
        let off = 0;
        const sendTimer = setInterval(() => {
          if (off >= pcmBuffer.length) {
            clearInterval(sendTimer);
            socket.write(wsFrame(1, Buffer.from(JSON.stringify({
              header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
              payload: { input: {} },
            }))));
            return;
          }
          const end = Math.min(off + 3200, pcmBuffer.length);
          socket.write(wsFrame(2, pcmBuffer.subarray(off, end)));
          off = end;
        }, 20);
      } else if (event === 'result-generated') {
        const s = (msg.payload && msg.payload.output && msg.payload.output.sentence) || {};
        if (s.text) finalText = s.text;
        if (msg.payload && msg.payload.usage && msg.payload.usage.duration != null) {
          durationSec = msg.payload.usage.duration;
        }
      } else if (event === 'task-finished') {
        done({ text: (finalText || '').trim(), durationSec });
      } else if (event === 'task-failed') {
        fail(new Error('Fun-ASR task failed: ' + ((msg.header && msg.header.error_message) || 'unknown')));
      }
    };

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshakeDone) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('utf8');
        if (!head.includes('101')) { fail(new Error('Fun-ASR handshake failed: ' + head.split('\r\n')[0])); return; }
        handshakeDone = true;
        buf = buf.subarray(idx + 4);
        socket.write(wsFrame(1, Buffer.from(JSON.stringify({
          header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
          payload: {
            task_group: 'audio', task: 'asr', function: 'recognition', model: MODELS.stt,
            parameters: { sample_rate: 16000, format: 'pcm', language_hints: ['en', 'zh'] },
            input: {},
          },
        }))));
      }
      // Parse frames (server frames are unmasked; tolerate masked ones).
      for (;;) {
        if (buf.length < 2) return;
        const b0 = buf[0], b1 = buf[1];
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2); off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2)); off = 10;
        }
        if (b1 & 0x80) off += 4;
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 8) { fail(new Error('Fun-ASR closed the connection')); return; }
        handleMessage(opcode, payload);
      }
    });

    socket.write(
      `GET ${ASR_WS_PATH} HTTP/1.1\r\n` +
      `Host: ${ASR_WS_HOST}\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n` +
      `Sec-WebSocket-Version: 13\r\n` +
      `Authorization: Bearer ${API_KEY}\r\n` +
      `\r\n`);
  });
}

// Text -> speech with CosyVoice (HTTP, non-streaming). Returns
// { audio: Buffer (mp3), characters } — the API returns a 24h audio URL,
// which the server downloads and proxies so the browser stays same-origin.
// Cost: ¥0.8/10,000 chars, free quota 10,000 chars until 2027/03/09.
async function synthesizeSpeech(text) {
  let res;
  try {
    res = await fetch(TTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + API_KEY, 'Connection': 'close' },
      body: JSON.stringify({
        model: MODELS.tts,
        input: { text, voice: TTS_VOICE, format: 'mp3', language_hints: ['en'] },
      }),
    });
  } catch (e) {
    throw new Error('CosyVoice fetch failed: ' + String((e && e.cause && (e.cause.message || e.cause)) || (e && e.message) || e));
  }
  const body = await res.text();
  if (!res.ok) throw new Error('CosyVoice HTTP ' + res.status + ': ' + body.slice(0, 300));
  let data;
  try { data = JSON.parse(body); } catch (e) { throw new Error('CosyVoice returned non-JSON'); }
  const audioUrl = data.output && data.output.audio && data.output.audio.url;
  if (!audioUrl) throw new Error('CosyVoice returned no audio URL: ' + body.slice(0, 300));
  const audioRes = await fetch(audioUrl);
  if (!audioRes.ok) throw new Error('CosyVoice audio download HTTP ' + audioRes.status);
  const audio = Buffer.from(await audioRes.arrayBuffer());
  if (!audio.length) throw new Error('CosyVoice returned empty audio');
  return { audio, characters: (data.usage && data.usage.characters) || text.length };
}

// Read a request body as a raw Buffer (for /api/asr audio uploads).
function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) { req.destroy(); reject(new Error('body too large')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  // --- Static files ---
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
    return;
  }
  if (req.method === 'GET' && (pathname === '/style.css' || pathname === '/app.js' || pathname === '/sw.js' || pathname === '/manifest.json')) {
    const file = path.join(__dirname, pathname.slice(1));
    // The manifest must be served as application/manifest+json so the
    // browser accepts it for installation.
    const type = pathname === '/manifest.json' ? 'application/manifest+json' : (MIME[path.extname(file)] || 'text/plain');
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
    return;
  }
  // --- PWA icons: served from the base64 data in icons-data.js ---
  if (req.method === 'GET' && pathname.indexOf('/icons/') === 0) {
    const name = pathname.slice('/icons/'.length);
    if (ICONS[name]) {
      const buf = Buffer.from(ICONS[name], 'base64');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length });
      res.end(buf);
      return;
    }
    sendJson(res, 404, { error: 'not_found', path: pathname });
    return;
  }

  // --- Status: tells the front end whether to use mock or live mode ---
  if (req.method === 'GET' && pathname === '/api/status') {
    sendJson(res, 200, { mode: CONFIGURED ? 'live' : 'mock', configured: CONFIGURED, backends: BACKENDS, defaultBackend: DEFAULT_BACKEND, backendInfo: BACKEND_INFO, node: process.version, voice: { stt: MODELS.stt, tts: MODELS.tts } });
    return;
  }

  // --- ASR: 16 kHz 16-bit mono PCM audio -> text (Fun-ASR, server-side) ---
  // The browser records PCM with the Web Audio API and POSTs it raw.
  // Max ~2 MB (~60 s of speech). 503 without a key; 502 on recognition error.
  if (req.method === 'POST' && pathname === '/api/asr') {
    if (!CONFIGURED) { notConfigured(res, '/api/asr'); return; }
    if (pickBackend({ backend: url.searchParams.get('backend') }) !== 'qwen-split') {
      sendJson(res, 501, { error: 'backend_not_connected', message: 'Voice only works with the Qwen split backend.' });
      return;
    }
    let pcm;
    try { pcm = await readRawBody(req, 2 * 1024 * 1024); } catch (e) { sendJson(res, 400, { error: 'bad_audio', message: String((e && e.message) || e).slice(0, 200) }); return; }
    if (!pcm || pcm.length < 3200) { sendJson(res, 400, { error: 'audio_too_short', message: 'Recording too short — please speak for at least a moment.' }); return; }
    if (pcm.length % 2 !== 0) pcm = pcm.subarray(0, pcm.length - 1);
    try {
      const result = await recognizeSpeech(pcm);
      if (!result.text) { sendJson(res, 502, { error: 'asr_empty', message: 'Could not hear any words. Please try again or type.' }); return; }
      sendJson(res, 200, { text: result.text, durationSec: result.durationSec });
    } catch (e) {
      sendJson(res, 502, { error: 'asr_error', message: String((e && e.message) || e).slice(0, 300) });
    }
    return;
  }

  // --- TTS: text -> spoken audio (CosyVoice, server-side) ---
  // Returns audio/mpeg bytes. AI replies are 1-2 short sentences, so the
  // text is capped at 600 chars. 503 without a key; 502 on synthesis error.
  if (req.method === 'POST' && pathname === '/api/tts') {
    let body;
    try { body = await readBody(req); } catch (e) { sendJson(res, 400, { error: 'bad_json' }); return; }
    if (!CONFIGURED) { notConfigured(res, '/api/tts'); return; }
    if (pickBackend(body) !== 'qwen-split') {
      sendJson(res, 501, { error: 'backend_not_connected', message: 'Voice only works with the Qwen split backend.' });
      return;
    }
    const text = String((body && body.text) || '').trim();
    if (!text) { sendJson(res, 400, { error: 'empty_text' }); return; }
    if (text.length > 600) { sendJson(res, 400, { error: 'text_too_long', message: 'Text too long for one voice reply.' }); return; }
    try {
      const result = await synthesizeSpeech(text);
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': result.audio.length, 'X-TTS-Characters': String(result.characters) });
      res.end(result.audio);
    } catch (e) {
      sendJson(res, 502, { error: 'tts_error', message: String((e && e.message) || e).slice(0, 300) });
    }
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

// Exported for tests (merge safety net + summary parsing + voice):
// requiring this file does not start the server.
module.exports = { parseSummaryEntries, mergeSummaryEntries, pastTenseRuleKey, recognizeSpeech, synthesizeSpeech, TTS_VOICE };
