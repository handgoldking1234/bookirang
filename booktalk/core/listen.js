/* 북토킹 모듈 · 아이 말 알아듣기
 * 서버에 OPENAI_API_KEY가 있으면: 녹음 → OpenAI 음성 인식 (영어·한국어·섞어 말하기 모두, 아이 발음에 강함)
 *   · 말하는 동안 소리를 OpenAI로 바로 보내 실시간으로 받아 적는다 (말이 끝나면 곧바로 글자가 나온다).
 *   · 실시간 길이 안 되거나 늦으면 예전처럼 녹음 파일을 올려서 바꾼다 (둘 중 먼저 된 것을 쓴다).
 * 없거나 녹음이 안 되는 브라우저면: 브라우저 음성 인식(영어만)
 *
 * BookTalk.listen.start({ words, onText, onError, onState })  — 말하기 시작
 * BookTalk.listen.stop()                                         — 다 말했어요 (녹음 끝 → 글자로)
 * BookTalk.listen.cancel()                                       — 녹음을 보내지 않고 버린다
 * start 옵션 auto:true — 저절로 켠 마이크. waitMs 동안 말이 없으면 보내지 않고 onQuiet()을 부른다
 * 녹음은 글자로 바꾼 뒤 바로 버린다 (아이 목소리를 저장하지 않음).
 */
(function () {
  var BT = window.BookTalk;
  var serverStt = null;
  var rec = null, chunks = [], stream = null, timer = null, sr = null, opts = null, startedAt = 0;
  var MAX_MS = 30000;
  var info = {};   // 마지막 녹음 정보 (마이크 테스트 화면에서 보여 준다)

  // 서버 설정 확인: 성공한 결과만 기억한다 (네트워크 실패는 다음에 다시 확인)
  function check() {
    if (serverStt !== null) return Promise.resolve(serverStt);
    return BT.api.call({ task: 'config' })
      .then(function (c) { serverStt = !!c.stt; return serverStt; })
      .catch(function () { return false; });
  }
  setTimeout(check, 0); // 첫 버튼을 누르기 전에 미리 확인해 둔다

  function canRecord() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  function pickMime() {
    var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    for (var i = 0; i < list.length; i++) { try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {} }
    return '';
  }

  function toBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).split(',')[1] || ''); };
      fr.onerror = function () { reject(new Error('녹음을 읽지 못했어요')); };
      fr.readAsDataURL(blob);
    });
  }

  // 말이 끝나면 자동으로 녹음을 마친다: 소리 크기를 보고, 말한 뒤 0.9초 조용하면 끝 (8초 동안 아무 말 없으면 끝)
  var vad = null, actx = null;
  // 휴대폰은 누른 순간에 만든 AudioContext만 소리를 읽을 수 있어서, 버튼을 누를 때 미리 만들어 깨워 둔다
  function wakeAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!actx || actx.state === 'closed') actx = new AC();
      if (actx.state === 'suspended' && actx.resume) actx.resume().catch(function () {});
      return actx;
    } catch (e) { return null; }
  }
  function watchSilence(stream) {
    try {
      var ctx = wakeAudio();
      if (!ctx) return;
      var src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
      an.fftSize = 1024; src.connect(an);
      var buf = new Uint8Array(an.fftSize), spoke = false, quietSince = Date.now(), start = Date.now(), floor = 0, run = 0;
      vad = { src: src, iv: setInterval(function () {
        an.getByteTimeDomainData(buf);
        var sum = 0; for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
        var rms = Math.sqrt(sum / buf.length), now = Date.now();
        if (opts && opts.onLevel) opts.onLevel(Math.min(1, rms * 8));
        info.level = Math.max(info.level || 0, Math.min(1, rms * 8));
        if (now - start < 400) { floor = Math.min(0.04, Math.max(floor, rms)); return; }   // 처음 0.4초로 주변 소음 크기를 잰다 (바로 말해도 너무 높게 잡지 않게)
        var loud = rms > Math.max(0.02, floor * 2.2);
        var auto = !!(opts && opts.auto);
        // 저절로 켜진 마이크는 잠깐 난 소리(문 닫는 소리 등)에 속지 않게, 0.3초 넘게 이어진 소리만 말로 본다
        run = loud ? run + 1 : 0;
        if (loud) { quietSince = now; if (!auto || run >= 3) spoke = true; }
        if (spoke && now - quietSince > 900) BT.listen.stop();
        else if (!spoke && now - start > ((opts && opts.waitMs) || 8000)) {
          if (auto) quiet(); else BT.listen.stop();
        }
      }, 100) };
    } catch (e) { vad = null; }
  }
  function stopVad() {
    if (!vad) return;
    clearInterval(vad.iv);
    try { vad.src.disconnect(); } catch (e) {}
    vad = null;
  }

  /* ---------- 실시간 받아 적기 ---------- */
  var LIVE_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
  var token = null, tokenP = null, liveFails = 0, live = null;

  // 받아 적기 전용 임시 열쇠 (10분짜리, 한 번 쓰고 버린다). 미리 받아 두면 마이크를 누르자마자 연결할 수 있다.
  function fetchToken(words, lang) {
    var key = (lang || '') + '#' + (words || []).join('|');
    if (token && token.key === key && token.expiresAt - Date.now() > 60000) return Promise.resolve(token);
    if (tokenP && tokenP.key === key) return tokenP;
    var p = BT.api.call({ task: 'sttToken', words: words || [], lang: lang || '' }).then(function (r) {
      token = { value: r.value, model: r.model, expiresAt: r.expiresAt || Date.now() + 540000, key: key };
      tokenP = null; return token;
    }, function (e) { tokenP = null; liveFails++; throw e; });
    p.key = key; tokenP = p;
    return p;
  }

  function liveOk() { return liveFails < 2 && !!window.WebSocket; }

  function startLive(s, words, lang) {
    if (!liveOk()) { info.live = '꺼짐'; return; }
    var ctx = wakeAudio();
    if (!ctx || !ctx.createScriptProcessor) { info.live = '지원 안 함'; return; }
    var L = live = { q: [], ws: null, ready: false, dead: false, note: '', committed: false, text: null, waiting: null, nodes: null };
    var send = function (o) { try { L.ws.send(JSON.stringify(o)); } catch (e) { L.dead = true; L.note = '보내기 실패'; } };
    var ready = function () { if (L.ready) return; L.ready = true; L.q.forEach(function (a) { send({ type: 'input_audio_buffer.append', audio: a }); }); L.q = []; };
    var settle = function () {
      if (!L.waiting) return;
      if (L.text !== null) { var w = L.waiting; L.waiting = null; w.resolve(L.text); }
      else if (L.dead) { var w2 = L.waiting; L.waiting = null; w2.reject(new Error(L.note || '연결 끊김')); }
    };
    L.settle = settle; L.send = send;

    // 마이크 소리를 24kHz 16비트로 바꿔 조금씩 보낸다 (연결되기 전 소리는 모아 두었다가 한꺼번에 보낸다)
    try {
      var src = ctx.createMediaStreamSource(s), proc = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
      mute.gain.value = 0;
      var ratio = ctx.sampleRate / 24000, phase = 0, sum = 0, cnt = 0;
      proc.onaudioprocess = function (e) {
        if (L.dead || L.committed) return;
        var inp = e.inputBuffer.getChannelData(0), out = [];
        for (var i = 0; i < inp.length; i++) {
          sum += inp[i]; cnt++; phase += 1;
          if (phase >= ratio) { var v = Math.max(-1, Math.min(1, sum / cnt)); out.push(v < 0 ? v * 32768 : v * 32767); sum = 0; cnt = 0; phase -= ratio; }
        }
        if (!out.length) return;
        var bytes = new Uint8Array(new Int16Array(out).buffer), bin = '';
        for (var j = 0; j < bytes.length; j += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(j, j + 8192));
        var b64 = btoa(bin);
        if (L.ready) send({ type: 'input_audio_buffer.append', audio: b64 });
        else if (L.q.length < 400) L.q.push(b64);
      };
      src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
      L.nodes = [src, proc, mute];
    } catch (e) { live = null; info.live = '소리 읽기 실패'; return; }

    fetchToken(words, lang).then(function (t) {
      if (live !== L || L.dead) return;
      token = null;   // 한 번 쓴 열쇠는 다시 쓰지 않는다
      var ws = L.ws = new WebSocket(LIVE_URL, ['realtime', 'openai-insecure-api-key.' + t.value]);
      var update = function () { send({ type: 'session.update', session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: t.model }, turn_detection: null } } } }); };
      var nudge = null;
      ws.onopen = function () { nudge = setTimeout(function () { if (!L.ready && !L.dead) update(); }, 800); };   // 시작 알림이 안 오면 설정을 직접 보낸다
      ws.onmessage = function (m) {
        var ev; try { ev = JSON.parse(m.data); } catch (e) { return; }
        var ty = ev.type || '';
        if (/session\.created$/.test(ty)) {
          var tr = ev.session && ev.session.type === 'transcription' && ev.session.audio && ev.session.audio.input && ev.session.audio.input.transcription;
          if (tr && tr.model) { clearTimeout(nudge); ready(); } else { clearTimeout(nudge); update(); }
        } else if (/session\.updated$/.test(ty)) { clearTimeout(nudge); ready(); }
        else if (ty === 'conversation.item.input_audio_transcription.completed') { if (L.committed) { L.text = String(ev.transcript || '').trim(); settle(); } }
        else if (ty === 'conversation.item.input_audio_transcription.failed' || ty === 'error') {
          L.note = (ev.error && ev.error.message) || ty;
          if (ty !== 'error' || L.committed || !L.ready) { L.dead = true; settle(); }
        }
      };
      ws.onerror = function () { L.note = L.note || '연결 오류'; };
      ws.onclose = function () { clearTimeout(nudge); if (L.text === null) { L.dead = true; L.note = L.note || '연결 끊김'; settle(); } };
    }).catch(function (e) { L.dead = true; L.note = '열쇠 실패: ' + (e && e.message || ''); settle(); });
  }

  // 말이 끝났다: 남은 소리를 확정(commit)하고 최종 글자를 기다린다. 실시간 길이 준비되지 않았으면 null
  function finishLive() {
    var L = live;
    if (!L) return null;
    if (L.nodes) { try { L.nodes[1].onaudioprocess = null; L.nodes.forEach(function (n) { n.disconnect(); }); } catch (e) {} L.nodes = null; }
    if (L.dead || !L.ready || !L.ws || L.ws.readyState !== 1) { info.liveNote = L.note || (L.ws ? '연결이 늦음' : '열쇠가 늦음'); closeLive(); return null; }
    return new Promise(function (resolve, reject) {
      L.waiting = { resolve: resolve, reject: reject };
      L.committed = true;
      L.send({ type: 'input_audio_buffer.commit' });
      L.settle();
    });
  }
  function closeLive() {
    var L = live; live = null;
    if (!L) return;
    L.dead = true;
    if (L.nodes) { try { L.nodes[1].onaudioprocess = null; L.nodes.forEach(function (n) { n.disconnect(); }); } catch (e) {} }
    if (L.ws) { try { L.ws.onclose = L.ws.onmessage = L.ws.onerror = null; L.ws.close(); } catch (e) {} }
  }

  function cleanup() {
    clearTimeout(timer); timer = null;
    stopVad();
    if (sr) { try { sr.onend = sr.onresult = sr.onerror = null; sr.abort(); } catch (e) {} sr = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    rec = null; chunks = [];
  }

  function state(s) { opts && opts.onState && opts.onState(s); }
  // 녹음을 보내지 않고 버린다 (자동 듣기에서 아무 말이 없었거나, 화면을 떠났을 때)
  function discard() {
    if (rec) { try { rec.onstop = null; rec.ondataavailable = null; if (rec.state !== 'inactive') rec.stop(); } catch (e) {} }
    cleanup(); closeLive(); state('idle');
  }
  function quiet() { var o = opts; discard(); o && o.onQuiet && o.onQuiet(); }
  function fail(msg) { cleanup(); closeLive(); state('idle'); opts && opts.onError && opts.onError(msg); }

  function startRecording() {
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (s) {
        stream = s;
        var mime = pickMime();
        rec = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s);
        chunks = [];
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = function () {
          var type = (rec && rec.mimeType) || mime || 'audio/webm';
          var blob = new Blob(chunks, { type: type });
          var dur = startedAt ? Date.now() - startedAt : 0;
          info = { path: 'server', mime: type, bytes: blob.size, ms: dur, level: info.level || 0, live: info.live || '' };
          var liveP = finishLive();   // 실시간으로 받아 적던 것 마무리 (준비 안 됐으면 null)
          var o = opts, words = o.words || [];
          cleanup();
          if (blob.size < 1200) { closeLive(); state('idle'); o.onError && o.onError('잘 듣지 못했어요. 조금 더 크게 말해 볼까?'); return; }
          state('thinking');
          var t0 = Date.now(), settled = false, uploading = false, livePending = !!liveP, uploadErr = null;
          var done = function (text, path) {
            if (settled) return; settled = true;
            closeLive();
            info.sttMs = Date.now() - t0; info.path = path;   // 말 → 글자 바꾸는 데 걸린 시간, 쓴 길
            if (path === 'live') { info.liveMs = dur; liveFails = 0; }
            if (o.live !== false && liveOk() && serverStt) fetchToken(words, o.lang || '').catch(function () {});   // 다음 차례에 쓸 열쇠를 미리 받아 둔다
            state('idle');
            if (!text) { o.onError && o.onError('잘 듣지 못했어요. 다시 말해 볼까?'); return; }
            o.onText && o.onText(text);
          };
          var giveUp = function (er) { if (settled) return; settled = true; fail('말을 글자로 바꾸지 못했어요: ' + ((er && er.message) || '')); };
          var upload = function () {
            if (uploading || settled) return; uploading = true;
            toBase64(blob)
              .then(function (b64) { return BT.api.call({ task: 'transcribe', audio: b64, mime: type, words: words, durationMs: dur, lang: o.lang || '' }); })
              .then(function (r) { if (livePending) liveFails++; done(r.text, 'server'); })
              .catch(function (er) { uploadErr = er; if (!livePending) giveUp(er); else setTimeout(function () { giveUp(er); }, 3000); });
          };
          if (!liveP) { upload(); return; }
          liveP.then(function (text) {
            livePending = false;
            if (text) done(text, 'live'); else if (uploadErr) giveUp(uploadErr); else { info.liveNote = '빈 결과'; upload(); }   // 아무 글자도 없으면 녹음 파일로 한 번 더 확인
          }, function (er) {
            livePending = false; liveFails++; info.liveNote = (er && er.message) || '실패';
            if (uploadErr) giveUp(uploadErr); else upload();
          });
          setTimeout(upload, 700);   // 실시간 결과가 0.7초 안에 안 오면 녹음 파일도 올려서 먼저 된 것을 쓴다
        };
        rec.start();
        startedAt = Date.now();
        state('listening');
        timer = setTimeout(function () { BT.listen.stop(); }, MAX_MS);
        watchSilence(s);
        if (opts.live !== false) startLive(s, opts.words || [], opts.lang || ''); else info.live = '안 씀';
      })
      .catch(function (e) {
        var n = e && e.name;
        fail(n === 'NotAllowedError' || n === 'SecurityError' ? '마이크 사용이 막혀 있어요. 주소창 왼쪽 자물쇠 → 권한 → 마이크를 「허용」으로 바꿔 주세요.'
          : n === 'NotFoundError' ? '마이크를 찾지 못했어요.'
          : n === 'NotReadableError' ? '다른 앱이 마이크를 쓰고 있어요. 통화나 녹음 앱을 끄고 다시 눌러 주세요.'
          : '마이크를 켜지 못했어요 (' + (n || '알 수 없음') + ')');
      });
  }

  function startBrowser() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { fail('이 브라우저는 음성 인식을 지원하지 않아요. 아래 칸에 써 주세요.'); return; }
    sr = new SR();
    sr.lang = opts.lang === 'ko' ? 'ko-KR' : 'en-US'; sr.interimResults = false; sr.maxAlternatives = 1;
    var got = false;
    info = { path: 'browser' };
    sr.onresult = function (ev) { got = true; var t = ev.results[0][0].transcript; cleanup(); state('idle'); opts.onText && opts.onText(t); };
    sr.onerror = function (ev) { fail(ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? '마이크 사용을 허용해 주세요.' : '잘 듣지 못했어요. 다시 말해 볼까?'); };
    sr.onend = function () { if (!got) { cleanup(); state('idle'); } };
    state('listening');
    timer = setTimeout(function () { fail('잘 듣지 못했어요. 다시 눌러서 말해 볼까?'); }, 15000); // 끝 신호가 안 와도 버튼이 멈추지 않게
    try { sr.start(); } catch (e) { fail('음성 인식을 시작하지 못했어요. 아래 칸에 써 주세요.'); }
  }

  BT.listen = {
    start: function (o) {
      opts = o || {};
      if (rec || sr) cleanup(); // 이전 녹음이 끝나지 않고 남아 있으면 정리하고 새로 시작
      closeLive();
      if (BT.voice) BT.voice.stop();
      info = {};
      wakeAudio();
      // 이미 확인된 경우에는 기다리지 않고 바로 시작한다 (누른 순간에 마이크를 켜야 휴대폰에서 잘 된다)
      if (serverStt === true && canRecord()) { startRecording(); return; }
      check().then(function (ok) { if (ok && canRecord()) startRecording(); else startBrowser(); });
    },
    stop: function () {
      stopVad();
      if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) { fail('녹음을 멈추지 못했어요'); } return; }
      if (sr) { try { sr.stop(); } catch (e) {} }
    },
    cancel: function () { if (rec || sr) discard(); },
    isActive: function () { return !!(rec || sr); },
    // 곧 말할 차례면 받아 적기 열쇠를 미리 받아 둔다 (마이크를 누르자마자 연결되게)
    prepare: function (words, lang) { check().then(function (ok) { if (ok && canRecord() && liveOk()) fetchToken(words || [], lang || '').catch(function () {}); }); },
    info: function () { return info; },
    mode: function () { return serverStt === true && canRecord() ? 'server' : 'browser'; },
    isNatural: function () { return serverStt === true; },
    canRecord: canRecord,
    hasBrowserStt: function () { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
  };
})();
