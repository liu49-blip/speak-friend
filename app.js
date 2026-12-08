// Speak Friend — prototype front end (Phase 4.2)
// MOCK mode is default: no API key, no real model. Canned easy-English replies
// + the sample summary from TEACHING-STRATEGY.md so the whole flow can be
// clicked through. In 4.3, when /api/status says configured:true, chat and
// summary go through /api/chat and /api/summary instead.
(function () {
  'use strict';

  var BOOK_KEY = 'speak-error-book-v1';
  var BACKEND_KEY = 'speak-backend-v1';
  var liveMode = false; // set from /api/status; true only when a key is configured

  // ---- Model selector (4.2b) ----
  // 3 backends (2026-12-08: user kept Qwen split + Gemini Live + free split
  // with a risk warning; only Qwen Omni was dropped). In MOCK mode the
  // choice only changes the badge/note and which mock note is shown — it
  // never calls a real API. In live mode (4.3) the choice is sent as
  // `backend` with /api/chat and /api/summary so the server can route to
  // the right provider. No payment code here: recharge UI is explicitly
  // deferred to the final stage.
  var BACKENDS = {
    'qwen-split': {
      short: 'Qwen 分拆',
      mockNote: 'MOCK 模式：只演示流程，不调真模型。真接时走 Qwen-Flash + Fun-ASR + CosyVoice（北京）。',
      liveNote: 'LIVE 模式：正在用真模型 Qwen-Flash（北京）聊天和总结。'
    },
    'gemini-live': {
      short: 'Gemini Live（需 VPN）',
      mockNote: 'MOCK 模式：只演示流程，不调真模型。真接时走 Gemini 4 Live，需要 VPN + Google 账号。',
      liveNote: '未接通：Gemini Live 还没连上，真模型用不了。请用 Qwen 分拆。'
    },
    'free-split': {
      short: '免费分拆（需 VPN）',
      mockNote: 'MOCK 模式：只演示流程，不调真模型。真接时走 Groq Whisper + Gemini Flash-Lite + Edge TTS。⚠ 风险提示：Edge TTS 是非官方免费接口，无保障、可能限流或随时变动；免费档限额不保证，内容可能被用于改进产品；需 VPN，断线就用不了。',
      liveNote: '未接通：免费分拆还没连上，真模型用不了。请用 Qwen 分拆。'
    }
  };
  var DEFAULT_BACKEND = 'qwen-split';

  function loadBackend() {
    try {
      var saved = localStorage.getItem(BACKEND_KEY);
      if (saved && BACKENDS[saved]) return saved;
    } catch (e) { /* storage blocked: fall back to default */ }
    return DEFAULT_BACKEND;
  }
  var selectedBackend = loadBackend();

  function updateBackendUI() {
    var badge = $('backendBadge');
    if (badge) badge.textContent = '后端：' + BACKENDS[selectedBackend].short;
    var note = $('mockBackendNote');
    // LIVE 时显示真模型提示；只有真正的 mock 模式才显示 MOCK 提示
    // （2026-12-08 修：以前 liveMode 下也一直显示 mockNote）。
    if (note) note.textContent = liveMode ? BACKENDS[selectedBackend].liveNote : BACKENDS[selectedBackend].mockNote;
    var radios = document.querySelectorAll('input[name="backend"]');
    radios.forEach(function (r) { r.checked = (r.value === selectedBackend); });
  }

  function setBackend(value) {
    if (!BACKENDS[value]) return;
    selectedBackend = value;
    try { localStorage.setItem(BACKEND_KEY, value); } catch (e) { /* storage blocked: choice lasts this session only */ }
    updateBackendUI();
  }

  // ---- DOM ----
  function $(id) { return document.getElementById(id); }
  var views = ['homeView', 'chatView', 'summaryView', 'bookView', 'practiceView'];
  var transcriptEl = $('transcript');
  var textInput = $('textInput');

  function showView(id) {
    views.forEach(function (v) { $(v).classList.toggle('hidden', v !== id); });
    window.scrollTo(0, 0);
  }

  // ---- State ----
  var history = []; // {role:'user'|'ai', text}
  var errorCandidates = []; // {key, original}
  var mockStep = 0;
  var returnTo = 'homeView';

  var MOCK_REPLIES = [
    'Nice! What did you eat yesterday?',
    'Good. Tell me more. What else did you do?',
    'I see. Do you like apples?',
    'Great! What do you want to do tomorrow?'
  ];
  // The AI chooses the topic itself (user decision 2026-12-08): no topic
  // picker in the UI. Openers rotate across easy topics so each chat
  // starts somewhere different, just as the live model would.
  var OPENINGS = [
    'Hello! What did you do yesterday?',
    'Hello! What did you eat today?',
    'Hello! How is the weather today?',
    'Hello! What music do you like?',
    'Hello! Do you like movies?',
    'Hello! Do you like the seaside?'
  ];
  var openingIndex = 0;
  function nextOpening() {
    var opening = OPENINGS[openingIndex % OPENINGS.length];
    openingIndex++;
    return opening;
  }

  // ---- Voice (live: server CosyVoice; mock: browser built-in) ----
  // Live mode: AI replies are spoken by CosyVoice on the server
  // (cosyvoice-v3.5-flash, a designed friendly teacher voice) and played
  // back as mp3 — a real human-like voice, not the phone's mechanical
  // speechSynthesis. Mock mode keeps browser speechSynthesis (demo only).
  var voiceAudio = null; // HTMLAudioElement for CosyVoice mp3
  var voiceMuted = false;

  function stopVoice() {
    if (voiceAudio) {
      try { voiceAudio.pause(); } catch (e) {}
      try { voiceAudio.removeAttribute('src'); voiceAudio.load(); } catch (e) {}
    }
    if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) {} }
  }

  // CosyVoice reads text aloud: strip markdown bold and emoji first.
  function cleanForTts(text) {
    return String(text || '')
      .replace(/\*\*/g, '')
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .trim();
  }

  function speak(text) {
    stopVoice();
    if (voiceMuted) return;
    text = cleanForTts(text);
    if (!text) return;
    if (liveMode) {
      fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backend: selectedBackend, text: text })
      }).then(function (r) {
        if (!r.ok) throw new Error('tts ' + r.status);
        return r.blob();
      }).then(function (blob) {
        if (!voiceAudio) voiceAudio = new Audio();
        voiceAudio.src = URL.createObjectURL(blob);
        voiceAudio.play().catch(function () { /* autoplay blocked: text still shows */ });
      }).catch(function () { /* voice is nice-to-have; text still shows */ });
    } else if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-US'; u.rate = 0.85;
        window.speechSynthesis.speak(u);
      } catch (e) { /* voice is nice-to-have; text still shows */ }
    }
  }

  // ---- Transcript ----
  function addMsg(who, text) {
    var div = document.createElement('div');
    div.className = 'msg ' + (who === 'AI' ? 'ai' : 'user');
    var whoEl = document.createElement('span');
    whoEl.className = 'who';
    whoEl.textContent = who === 'AI' ? 'AI · 朋友' : 'You · 你';
    var textEl = document.createElement('span');
    textEl.textContent = text;
    div.appendChild(whoEl);
    div.appendChild(textEl);
    transcriptEl.appendChild(div);
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  }

  // ---- Error detection (mock only: simple keyword rules) ----
  // Real detection happens in the summary model in 4.3; here we just catch
  // the demo sentences so the summary matches what the user actually said.
  function noteErrors(text) {
    var t = text.toLowerCase();
    function add(key, original) {
      if (!errorCandidates.some(function (c) { return c.key === key; })) {
        errorCandidates.push({ key: key, original: original });
      }
    }
    if (/yesterday/.test(t) && /\bgo\b/.test(t)) add('past-go', text);
    if (/yesterday/.test(t) && /\bbuy\b/.test(t)) add('past-buy', text);
    if (/\bapples is\b/.test(t)) add('are', text);
  }

  // ---- Mock chat reply (easy English, 1-2 short sentences) ----
  // Cycle through the replies instead of sticking on the last one forever.
  function mockReply() {
    var reply = MOCK_REPLIES[mockStep % MOCK_REPLIES.length];
    mockStep++;
    return reply;
  }

  // ---- Send a user turn ----
  function sendUserText(text) {
    text = (text || '').trim();
    if (!text) return;
    addMsg('You', text);
    history.push({ role: 'user', text: text });
    noteErrors(text);

    if (liveMode) {
      // 4.3 live path: server returns 503 until a key is configured.
      fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backend: selectedBackend, text: text, history: history.slice(-6), errorList: errorCandidates })
      }).then(function (r) { return r.json(); }).then(function (data) {
        var reply = data.reply || mockReply();
        addMsg('AI', reply);
        history.push({ role: 'ai', text: reply });
        speak(reply);
      }).catch(function () {
        var reply = mockReply();
        addMsg('AI', reply);
        history.push({ role: 'ai', text: reply });
        speak(reply);
      });
    } else {
      var reply = mockReply();
      addMsg('AI', reply);
      history.push({ role: 'ai', text: reply });
      speak(reply);
    }
  }

  // ---- Summary: exactly 4 lines per error ----
  // Sample from TEACHING-STRATEGY.md §3.2: go->went and buy->bought are ONE
  // rule (past tense), so the sample summary has 2 entries, not 3.
  var SAMPLE_SUMMARY = [
    {
      title: '过去时：go → went，buy → bought',
      original: 'Yesterday I go to the market. I buy many apples.',
      correct: 'Yesterday I <b>went</b> to the market. I <b>bought</b> many apples.',
      why: '说昨天的事，动词要用过去式，go 变成 went，buy 变成 bought。',
      practice: 'Yesterday I went to school. I bought a book yesterday.（你跟着说一遍。）'
    },
    {
      title: '主谓一致：is → are',
      original: 'The apples is very sweet.',
      correct: 'The apples <b>are</b> very sweet.',
      why: 'apples 是很多个，要用 are，不用 is。',
      practice: 'The apples are red.（你跟着说一遍。）'
    }
  ];

  // Build the correct form from the user's own sentence (escape first,
  // then bold only the corrected word). One message can contain both
  // go and buy, so both replacements are applied to each sentence.
  function correctPastSentence(escaped) {
    return escaped.replace(/\bgo\b/i, '<b>went</b>').replace(/\bbuy\b/i, '<b>bought</b>');
  }
  function correctAreSentence(escaped) {
    return escaped.replace(/\bis\b/i, '<b>are</b>');
  }

  function buildSummary() {
    var pastCandidates = errorCandidates.filter(function (c) { return c.key === 'past-go' || c.key === 'past-buy'; });
    var areCandidate = null;
    errorCandidates.forEach(function (c) { if (c.key === 'are') areCandidate = c; });
    if (!pastCandidates.length && !areCandidate) return { entries: SAMPLE_SUMMARY, isSample: true };
    var entries = [];
    if (pastCandidates.length) {
      // Dedupe: one message can add both past-go and past-buy with the
      // same original text, so only use each original sentence once.
      var seen = {};
      var originals = [];
      pastCandidates.forEach(function (c) {
        if (!seen[c.original]) { seen[c.original] = true; originals.push(c.original); }
      });
      entries.push({
        title: '过去时：go → went，buy → bought',
        original: originals.join(' '),
        correct: originals.map(function (o) { return correctPastSentence(escapeHtml(o)); }).join(' '),
        why: '说昨天的事，动词要用过去式，go 变成 went，buy 变成 bought。',
        practice: 'Yesterday I went to school. I bought a book yesterday.（你跟着说一遍。）'
      });
    }
    if (areCandidate) {
      entries.push({
        title: '主谓一致：is → are',
        original: areCandidate.original,
        correct: correctAreSentence(escapeHtml(areCandidate.original)),
        why: 'apples 是很多个，要用 are，不用 is。',
        practice: 'The apples are red.（你跟着说一遍。）'
      });
    }
    return { entries: entries, isSample: false };
  }

  // Render a list of summary entries (shared by the mock summary and the
  // live server summary). `correct` may contain <b> tags; the other fields
  // are escaped.
  function renderEntries(entries, isSample) {
    var list = $('summaryList');
    list.innerHTML = '';
    if (isSample) {
      var note = document.createElement('p');
      note.className = 'summary-note';
      note.textContent = '示例总结（这次聊天没有抓到典型错误，先看例子）：';
      list.appendChild(note);
    }
    entries.forEach(function (e, i) {
      var card = document.createElement('div');
      card.className = 'error-card';
      card.innerHTML =
        '<h3>' + (i + 1) + '. ' + escapeHtml(e.title || '') + '</h3>' +
        '<p><span class="label">Original 你说的：</span>' + escapeHtml(e.original) + '</p>' +
        '<p class="correct"><span class="label">Correct 正确的：</span>' + e.correct + '</p>' +
        '<p><span class="label">Why 为什么：</span>' + escapeHtml(e.why) + '</p>' +
        '<p><span class="label">Practice 再练一句：</span>' + escapeHtml(e.practice) + '</p>';
      list.appendChild(card);
    });
    // Only save real errors to the book. A sample summary is just an
    // example — saving it would pollute the book with errors the user
    // never made.
    if (!isSample) saveToBook(entries);
  }

  function renderSummary() {
    var result = buildSummary();
    renderEntries(result.entries, result.isSample);
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ---- Error book (localStorage; review date is internal only, never shown) ----
  function loadBook() {
    try { return JSON.parse(localStorage.getItem(BOOK_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveToBook(entries) {
    var book = loadBook();
    var today = new Date().toISOString().slice(0, 10);
    // nextReview is stored for the app's own scheduling only; it is never rendered.
    var tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    entries.forEach(function (e) {
      if (!book.some(function (b) { return b.title === e.title; })) {
        // Keep the practice sentence and the corrected words so the
        // practice mode can ask for them later (5.3). Keywords are the
        // words that were bolded in the correct sentence.
        var kws = [];
        var re = /<b>([^<]+)<\/b>/g;
        var m;
        while ((m = re.exec(e.correct || '')) !== null) { kws.push(m[1].toLowerCase()); }
        book.push({ title: e.title, correct: e.correct.replace(/<[^>]+>/g, ''), practice: (e.practice || '').replace(/<[^>]+>/g, ''), keywords: kws, firstSeen: today, timesCorrect: 0, nextReview: tomorrow });
      }
    });
    try { localStorage.setItem(BOOK_KEY, JSON.stringify(book)); } catch (e) { /* storage full/blocked: summary still shows */ }
  }
  function renderBook() {
    var book = loadBook();
    var list = $('bookList');
    list.innerHTML = '';
    if (!book.length) {
      var p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = '还没有错题。聊一次天，总结就会出现在这里。';
      list.appendChild(p);
      return;
    }
    book.forEach(function (b) {
      var div = document.createElement('div');
      div.className = 'book-item';
      div.innerHTML = '<div><b>' + escapeHtml(b.title) + '</b></div>' +
        '<div>' + escapeHtml(b.correct) + '</div>' +
        '<div class="date">' + escapeHtml(b.firstSeen) + ' · 已练对 ' + (b.timesCorrect || 0) + ' 次</div>';
      list.appendChild(div);
    });
  }

  // ---- Practice my errors (5.3, mock only) ----
  // From the error book: the AI asks the user to say a sentence using the
  // correct form, checks the corrected words, and moves to the next error.
  // No review date is shown anywhere — it stays in the book, internal only.
  var practiceQueue = [];
  var practiceIndex = 0;
  var practiceScore = 0;
  var practiceTries = 0;
  var practiceActive = false;

  function saveBook(book) {
    try { localStorage.setItem(BOOK_KEY, JSON.stringify(book)); } catch (e) { /* storage blocked: score still shows */ }
  }
  function practiceKeywords(entry) {
    if (entry.keywords && entry.keywords.length) return entry.keywords;
    // Older book entries (saved before 5.3) have no keywords: derive them
    // from the correct sentence. The mock only produces these two error
    // types, so the known list is enough.
    var text = (entry.correct || '').toLowerCase();
    return ['went', 'bought', 'are'].filter(function (w) { return new RegExp('\\b' + w + '\\b').test(text); });
  }
  function practiceTarget(entry) {
    var t = entry.practice || entry.correct || '';
    return t.replace(/（[^）]*）/g, '').trim();
  }
  function blankTarget(target, keywords) {
    var out = target;
    keywords.forEach(function (w) {
      out = out.replace(new RegExp('\\b' + w + '\\b', 'gi'), '___');
    });
    return out;
  }
  function addPracticeMsg(who, text) {
    var el = $('practiceTranscript');
    var div = document.createElement('div');
    div.className = 'msg ' + (who === 'AI' ? 'ai' : 'user');
    var whoEl = document.createElement('span');
    whoEl.className = 'who';
    whoEl.textContent = who === 'AI' ? 'AI · 朋友' : 'You · 你';
    var textEl = document.createElement('span');
    textEl.textContent = text;
    div.appendChild(whoEl);
    div.appendChild(textEl);
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
  }
  function askPractice() {
    var entry = practiceQueue[practiceIndex];
    practiceTries = 0;
    var target = practiceTarget(entry);
    var blanked = blankTarget(target, practiceKeywords(entry));
    addPracticeMsg('AI', 'Practice ' + (practiceIndex + 1) + ' of ' + practiceQueue.length + ': ' + entry.title + '\nSay: ' + blanked);
    speak(target); // hear the correct sentence, then say it yourself
  }
  function nextPractice() {
    practiceIndex++;
    if (practiceIndex >= practiceQueue.length) {
      practiceActive = false;
      addPracticeMsg('AI', 'Done! You got ' + practiceScore + ' of ' + practiceQueue.length + ' correct. Great job! 练完了，你答对了 ' + practiceScore + ' / ' + practiceQueue.length + '。');
      speak('Done! Great job!');
    } else {
      askPractice();
    }
  }
  function checkPracticeAnswer(text) {
    text = (text || '').trim();
    if (!text || !practiceActive) return;
    addPracticeMsg('You', text);
    var entry = practiceQueue[practiceIndex];
    var kws = practiceKeywords(entry);
    var lower = text.toLowerCase();
    var missing = kws.filter(function (w) { return lower.indexOf(w) === -1; });
    if (!missing.length) {
      practiceScore++;
      var book = loadBook();
      var found = null;
      book.forEach(function (b) { if (b.title === entry.title) found = b; });
      if (found) { found.timesCorrect = (found.timesCorrect || 0) + 1; saveBook(book); }
      addPracticeMsg('AI', 'Great! Correct! ✅ ' + practiceTarget(entry));
      speak('Great! Correct!');
      nextPractice();
    } else if (practiceTries === 0) {
      practiceTries++;
      addPracticeMsg('AI', 'Almost! Try again. Hint: the word is "' + missing[0] + '". 再试一次，提示：这个词是 ' + missing[0] + '。');
    } else {
      addPracticeMsg('AI', 'Good try! The correct sentence is: ' + practiceTarget(entry) + ' 下次再练。');
      nextPractice();
    }
  }
  function startPractice() {
    var book = loadBook();
    var note = $('bookPracticeNote');
    if (!book.length) {
      if (note) note.textContent = '还没有错题，先聊一次天吧！No errors yet. Chat once first, then come back to practice.';
      return;
    }
    if (note) note.textContent = '';
    practiceQueue = book.slice();
    practiceIndex = 0;
    practiceScore = 0;
    practiceTries = 0;
    practiceActive = true;
    $('practiceTranscript').innerHTML = '';
    showView('practiceView');
    askPractice();
  }

  // ---- Buttons ----
  $('startBtn').addEventListener('click', function () {
    transcriptEl.innerHTML = '';
    history = []; errorCandidates = []; mockStep = 0;
    showView('chatView');
    var opening = nextOpening();
    addMsg('AI', opening);
    history.push({ role: 'ai', text: opening });
    speak(opening);
    textInput.focus();
  });

  $('sendBtn').addEventListener('click', function () {
    sendUserText(textInput.value);
    textInput.value = '';
    textInput.focus();
  });
  textInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { sendUserText(textInput.value); textInput.value = ''; }
  });

  $('endBtn').addEventListener('click', function () {
    stopVoice();
    if (liveMode) {
      // Live summary (4.3, fixed 2026-12-08): send the user's own turns
      // as the candidates, so the summary model sees what was actually
      // said. The keyword detector (noteErrors) only knows the demo
      // sentences (go / buy / apples is) and finds nothing for real
      // speech like "i eat berger" — with only those candidates the
      // summary would fall back to a sample. The model picks the real
      // errors; the server merges same-rule entries as a safety net.
      var seenTurns = {};
      var liveCandidates = [];
      history.forEach(function (t, i) {
        if (t.role === 'user' && t.text && !seenTurns[t.text]) {
          seenTurns[t.text] = true;
          liveCandidates.push({ key: 'turn-' + i, original: t.text });
        }
      });
      fetch('/api/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backend: selectedBackend, errorCandidates: liveCandidates })
      }).then(function (r) { return r.json(); }).then(function (data) {
        // Live summary from the server (4.3). If it has no usable entries
        // (e.g. the model reply could not be parsed), fall back to the
        // local mock summary instead of showing a broken one.
        if (data && data.entries && data.entries.length) renderEntries(data.entries, false);
        else renderSummary();
        showView('summaryView');
      })
        .catch(function () { renderSummary(); showView('summaryView'); });
    } else {
      renderSummary();
      showView('summaryView');
    }
  });

  $('againBtn').addEventListener('click', function () { $('startBtn').click(); });
  $('homeBtn').addEventListener('click', function () {
    stopVoice();
    showView('homeView');
  });
  $('bookBackBtn').addEventListener('click', function () { showView(returnTo); });
  $('viewBookBtn').addEventListener('click', function () { returnTo = 'homeView'; renderBook(); showView('bookView'); });
  $('bookBtn2').addEventListener('click', function () { returnTo = 'summaryView'; renderBook(); showView('bookView'); });
  $('clearBookBtn').addEventListener('click', function () {
    if (window.confirm('Clear all errors? 清空错题本？')) {
      try { localStorage.removeItem(BOOK_KEY); } catch (e) {}
      renderBook();
    }
  });

  // ---- Practice mode buttons (5.3) ----
  $('practiceBtn').addEventListener('click', function () { startPractice(); });
  $('practiceSendBtn').addEventListener('click', function () {
    checkPracticeAnswer($('practiceInput').value);
    $('practiceInput').value = '';
    $('practiceInput').focus();
  });
  $('practiceInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { checkPracticeAnswer($('practiceInput').value); $('practiceInput').value = ''; }
  });
  $('practiceEndBtn').addEventListener('click', function () {
    stopVoice();
    practiceActive = false;
    renderBook();
    showView('bookView');
  });

  // ---- Microphone: record 16 kHz mono PCM -> /api/asr (live) ----
  // Phone browsers often have no SpeechRecognition at all (that is why
  // voice input did not work on the user's phone), so in live mode we do
  // NOT rely on it: we capture raw audio with the Web Audio API, resample
  // to 16 kHz in JS and POST the PCM to the server, where Fun-ASR turns it
  // into text. ScriptProcessor is deprecated but works in every phone
  // WebView. Tap once to start, tap again to stop (auto-stop at 30 s).
  // Mock mode keeps the old browser SpeechRecognition (demo only).
  function makeRecorder(btn, hintEl, onText) {
    var rec = null; // { stream, ctx, proc, samples, timer }
    function setBtn(recording) {
      btn.classList.toggle('listening', recording);
      btn.textContent = recording ? '🔴 Stop 停止' : '🎤 Speak 说话';
    }
    function stopAndSend() {
      var r = rec; rec = null;
      if (!r) return;
      try { clearTimeout(r.timer); } catch (e) {}
      try { r.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      try { r.proc.disconnect(); } catch (e) {}
      try { r.ctx.close(); } catch (e) {}
      setBtn(false);
      if (!r.samples.length) {
        hintEl.textContent = 'Too short. Please try again or type. 太短了，再试一次或打字。';
        return;
      }
      hintEl.textContent = 'Heard you, thinking… 听到了，正在转文字…';
      var pcm = new Int16Array(r.samples);
      fetch('/api/asr?backend=' + encodeURIComponent(selectedBackend), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: pcm.buffer
      }).then(function (res) { return res.json(); }).then(function (data) {
        if (data && data.text) { hintEl.textContent = ''; onText(data.text); }
        else { hintEl.textContent = 'Did not hear you. Please try again or type. 没听清，再试一次或打字。'; }
      }).catch(function () {
        hintEl.textContent = 'Voice failed. Please type. 语音失败，请打字。';
      });
    }
    function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        hintEl.textContent = 'This browser cannot use the mic. Please type. 这个浏览器不能用麦克风，请打字。';
        return;
      }
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then(function (stream) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        var ctx = new Ctx({ sampleRate: 16000 });
        var src = ctx.createMediaStreamSource(stream);
        var proc = ctx.createScriptProcessor(4096, 1, 1);
        var samples = [];
        var inRate = ctx.sampleRate || 16000;
        var step = inRate / 16000;
        var srcPos = 0;
        proc.onaudioprocess = function (ev) {
          var input = ev.inputBuffer.getChannelData(0);
          while (srcPos < input.length) {
            var i0 = Math.floor(srcPos);
            var i1 = Math.min(i0 + 1, input.length - 1);
            var frac = srcPos - i0;
            var v = input[i0] * (1 - frac) + input[i1] * frac;
            var s = Math.max(-1, Math.min(1, v));
            samples.push(s < 0 ? s * 0x8000 : s * 0x7FFF);
            srcPos += step;
          }
          srcPos -= input.length;
        };
        // ScriptProcessor only runs when connected; a zero-gain node
        // keeps it silent (no feedback into the mic).
        var silent = ctx.createGain();
        silent.gain.value = 0;
        src.connect(proc);
        proc.connect(silent);
        silent.connect(ctx.destination);
        rec = { stream: stream, ctx: ctx, proc: proc, samples: samples, timer: setTimeout(stopAndSend, 30000) };
        setBtn(true);
        hintEl.textContent = 'Recording… 正在录音，再点一次结束';
      }).catch(function () {
        hintEl.textContent = 'Mic blocked. Please allow it or type. 麦克风被拦了，请允许或打字。';
      });
    }
    return { toggle: function () { if (rec) stopAndSend(); else start(); } };
  }

  // Browser SpeechRecognition, mock mode only (desktop demo).
  function startBrowserRecognition(btn, hintEl, onText) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      hintEl.textContent = 'This browser cannot listen. Please type. 这个浏览器不能听，请打字。';
      return;
    }
    var recError = false;
    var rec = new SR();
    rec.lang = 'en-US'; rec.interimResults = false; rec.maxAlternatives = 1;
    btn.classList.add('listening');
    btn.textContent = '🔴 Listening… 说吧';
    hintEl.textContent = 'Listening… 正在听，请说话';
    rec.onresult = function (ev) {
      var text = ev.results[0][0].transcript;
      hintEl.textContent = '';
      onText(text);
    };
    rec.onerror = function () { recError = true; hintEl.textContent = 'Did not hear you. Please try again or type. 没听清，再试一次或打字。'; };
    rec.onend = function () {
      btn.classList.remove('listening');
      btn.textContent = '🎤 Speak 说话';
      // onend also fires after an error — do not wipe the error message.
      if (!recError) hintEl.textContent = '';
    };
    try { rec.start(); } catch (e) {
      btn.classList.remove('listening');
      btn.textContent = '🎤 Speak 说话';
      hintEl.textContent = 'Mic failed. Please type. 麦克风失败，请打字。';
    }
  }

  // ---- Chat microphone ----
  var micBtn = $('micBtn');
  var hint = $('listeningHint');
  var chatRecorder = makeRecorder(micBtn, hint, function (text) { sendUserText(text); });
  micBtn.addEventListener('click', function () {
    if (liveMode) chatRecorder.toggle();
    else startBrowserRecognition(micBtn, hint, function (text) { sendUserText(text); });
  });

  // ---- Practice microphone (same recorder; mock mode uses SpeechRecognition) ----
  var practiceMicBtn = $('practiceMicBtn');
  var practiceHint = $('practiceHint');
  var practiceRecorder = makeRecorder(practiceMicBtn, practiceHint, function (text) { checkPracticeAnswer(text); });
  practiceMicBtn.addEventListener('click', function () {
    if (!practiceActive) return;
    if (liveMode) practiceRecorder.toggle();
    else startBrowserRecognition(practiceMicBtn, practiceHint, function (text) { checkPracticeAnswer(text); });
  });

  // ---- Mute toggle (stops the current voice and silences the next ones) ----
  var muteBtn = $('muteBtn');
  if (muteBtn) {
    muteBtn.addEventListener('click', function () {
      voiceMuted = !voiceMuted;
      if (voiceMuted) stopVoice();
      muteBtn.textContent = voiceMuted ? '🔇 声音：关' : '🔊 声音：开';
    });
  }

  // ---- Model selector wiring (4.2b) ----
  document.querySelectorAll('input[name="backend"]').forEach(function (r) {
    r.addEventListener('change', function () { setBackend(r.value); });
  });
  updateBackendUI();

  // ---- PWA: service worker + install button (added 2026-12-08) ----
  // Register only over http(s): opening the file directly (file:// mock)
  // or the single-file mock has no service worker. The worker caches
  // only the app shell; /api/* always goes to the network.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () { /* offline shell is nice-to-have */ });
    });
  }
  // Chrome/Android fires beforeinstallprompt when the app is installable;
  // show the install button only then. Tapping it shows the system
  // install prompt. iOS Safari has no such event — install from
  // Share → Add to Home Screen instead (see V1-OPEN.md).
  var installBtn = $('installBtn');
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    if (installBtn) installBtn.classList.remove('hidden');
  });
  if (installBtn) {
    installBtn.addEventListener('click', function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () { deferredPrompt = null; installBtn.classList.add('hidden'); }).catch(function () {});
    });
  }
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (installBtn) installBtn.classList.add('hidden');
  });

  // ---- Server mode check (does not block mock use) ----
  fetch('/api/status').then(function (r) { return r.json(); }).then(function (data) {
    if (data && data.configured) {
      liveMode = true;
      var badge = $('modeBadge');
      badge.textContent = 'LIVE 模式 · 已接 DashScope';
      badge.classList.add('live');
      updateBackendUI(); // 刷新聊天页的后端提示，别再显示 MOCK
    }
  }).catch(function () { /* opened as a plain file: stay in mock mode */ });
})();
