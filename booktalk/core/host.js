/* 북토킹 모듈 · 호스트 연결 설정
 * 북토킹을 다른 앱(예: 하루5분)에 넣을 때는 이 파일을 로드하기 "전에"
 * window.BookTalkHost = { ... } 를 정의해 필요한 값만 덮어쓴다.
 * 북이랑 단독 앱에서는 아래 기본값으로 동작한다.
 */
(function () {
  var defaults = {
    mode: 'standalone',            // 'standalone' | 'embedded'
    appName: '북이랑',
    tutorName: '도란이',
    apiBase: '',                   // 다른 도메인의 서버를 쓸 때만 지정 (예: https://bookirang.vercel.app)
    endpoint: '/api/booktalk',
    assetBase: '',                 // 도란이 이미지 등 booktalk/assets 위치 (다른 경로에 두면 지정, 끝에 / 포함)
    child: { id: 'local', name: '서윤', grade: '초5', level: 3 },   // 호스트가 로그인한 아이 정보로 교체
    features: { plan: true, rank: true },   // 호스트에 이미 랭킹이 있으면 rank:false
    storage: null,                 // { get(key), set(key, value) } — 없으면 localStorage
    onSessionComplete: null,       // function(session) — 호스트 DB 저장, 캐시·포인트 지급 등
    getAuthHeaders: null           // function() → { Authorization: 'Bearer …' } 호스트 로그인 토큰 전달
  };
  var h = window.BookTalkHost || {};
  var host = Object.assign({}, defaults, h);
  host.child = Object.assign({}, defaults.child, h.child || {});
  host.features = Object.assign({}, defaults.features, h.features || {});
  // 단독 앱에서는 '내 정보'에서 고친 값을 이 기기에 저장해 두고 쓴다 (하루5분 안에서는 호스트 값이 우선)
  var PKEY = 'booktalk.profile';
  if (host.mode === 'standalone') {
    try { Object.assign(host.child, JSON.parse(localStorage.getItem(PKEY) || '{}')); } catch (e) {}
  }
  // 튜터 이름: 아이가 '내 정보'에서 직접 지어 줄 수 있다 (한글·영문·숫자 8자까지, 비우면 기본 이름)
  var TKEY = 'booktalk.tutor', baseTutor = host.tutorName;
  function cleanTutor(v) { return String(v || '').replace(/[^가-힣a-zA-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 8); }
  if (host.mode === 'standalone') {
    try { var tv = cleanTutor(localStorage.getItem(TKEY)); if (tv) host.tutorName = tv; } catch (e) {}
  }
  window.BookTalk = window.BookTalk || {};
  window.BookTalk.host = host;
  // 튜터 이름에 조사를 붙인다: tn() 이름만, tn('ga') 이/가, tn('eun') 은/는, tn('wa') 와/과, tn('eul') 을/를
  window.BookTalk.tn = function (p) {
    var n = host.tutorName || baseTutor, c = n.charCodeAt(n.length - 1), end;
    if (c >= 0xAC00 && c <= 0xD7A3) end = (c - 0xAC00) % 28 !== 0;            // 받침이 있는지
    else end = /[bcdfgjklmnpqrstvxz013678]$/i.test(n);                        // 영문·숫자는 소리로 어림한다
    var J = { ga: ['이', '가'], eun: ['은', '는'], wa: ['과', '와'], eul: ['을', '를'] }[p];
    return J ? n + J[end ? 0 : 1] : n;
  };
  window.BookTalk.profile = {
    editable: host.mode === 'standalone',
    save: function (c) {
      if (host.mode !== 'standalone') return host.child;
      host.child.name = String(c.name || host.child.name).slice(0, 12);
      host.child.grade = c.grade || host.child.grade;
      host.child.level = Math.min(5, Math.max(1, Number(c.level) || host.child.level));
      try { localStorage.setItem(PKEY, JSON.stringify({ name: host.child.name, grade: host.child.grade, level: host.child.level })); } catch (e) {}
      return host.child;
    },
    tutorDefault: baseTutor,
    saveTutor: function (v) {
      if (host.mode !== 'standalone') return host.tutorName;
      var n = cleanTutor(v);
      host.tutorName = n || baseTutor;
      try { if (n && n !== baseTutor) localStorage.setItem(TKEY, n); else localStorage.removeItem(TKEY); } catch (e) {}
      return host.tutorName;
    }
  };
})();
