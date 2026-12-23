// スマホ側の保存・送信待ち・通信。画面（app.js）はここを通してだけデータに触る。
// ブラウザでも Node（試験用）でも同じファイルが動く。

function createStore(env) {
  var storage = env.storage, P = 'daily-v1:', KEEP_DAYS = 7, flushing = false;

  function read(k) { try { return JSON.parse(storage.getItem(P + k)); } catch (e) { return null; } }
  function write(k, v) { storage.setItem(P + k, JSON.stringify(v)); }
  function today() { return new Date(env.now() + 9 * 3600e3).toISOString().slice(0, 10); }

  function config() {
    var c = read('config');
    return c && c.url && c.key ? c : null;
  }

  // サーバーに1回たのむ。通信できない・JSON でない時は例外を投げる。
  async function call(action, fields) {
    var c = config();
    var res = await env.fetch(c.url, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify(Object.assign({key: c.key, action: action}, fields))
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  // 通信できれば保存して返し、できなければ保存済みを返す。朝刊と予定の一覧で同じ動き。
  async function fetchSaved(action, fields, saveKey, field) {
    var out = {};
    if (!config()) { out[field] = null; out.error = 'config'; return out; }
    var r;
    try {
      r = await call(action, fields);
    } catch (e) {
      var saved = read(saveKey);
      out[field] = saved;
      if (saved) out.from = 'cache'; else out.error = 'offline';
      return out;
    }
    if (!r || !r.ok) { out[field] = null; out.error = (r && r.error) || 'offline'; return out; }
    write(saveKey, r[field]);
    out[field] = r[field]; out.from = 'net';
    return out;
  }

  // ---------- 朝刊 ----------

  // 8日より前の朝刊・答え・時間割を消す。
  function prune() {
    var cutoff = new Date(Date.parse(today() + 'T00:00:00Z') - KEEP_DAYS * 86400e3).toISOString().slice(0, 10);
    var old = [];
    for (var i = 0; i < storage.length; i++) {
      var m = /^daily-v1:(?:paper|answer|day|drill):(\d{4}-\d{2}-\d{2})/.exec(storage.key(i) || '');
      if (m && m[1] < cutoff) old.push(storage.key(i));
    }
    old.forEach(function (k) { storage.removeItem(k); });
  }

  async function paper(date) {
    var r = await fetchSaved('paper', {date: date}, 'paper:' + date, 'paper');
    if (r.from === 'net') prune();
    return r;
  }

  // ---------- 送信待ち ----------

  function outbox() { return read('outbox') || []; }
  function enqueue(item) { write('outbox', outbox().concat([item])); }
  function dequeue(id) { write('outbox', outbox().filter(function (x) { return x.id !== id; })); }

  function answer(date, index, text) {
    var id = env.uuid();
    write('answer:' + date + ':' + index, {answer: text, result: null});
    enqueue({kind: 'correct', id: id, date: date, index: index, answer: text});
    return id;
  }

  function result(date, index) { return read('answer:' + date + ':' + index); }

  function settleAnswer(item, patch) {
    var k = 'answer:' + item.date + ':' + item.index, cur = read(k);
    if (cur && cur.answer === item.answer) write(k, Object.assign(cur, patch));
  }

  // 送信待ちの種類ごとに、送る中身と、通った時・捨てる時にやること。
  var KINDS = {
    correct: {
      fields: function (it) { return {id: it.id, date: it.date, index: it.index, answer: it.answer}; },
      ok: function (it, r) { settleAnswer(it, {result: r.result}); },
      drop: function (it, error) { settleAnswer(it, {error: error}); }
    },
    parse: {
      fields: function (it) { return {text: it.text}; },
      ok: function (it, r) {
        write('drafts', drafts().concat((r.drafts || []).map(function (d) { return Object.assign({id: env.uuid()}, d); })));
      }
    },
    add: {plan: true, fields: function (it) { return {events: it.events}; }},
    update: {plan: true, fields: function (it) {
      var f = {eventKey: it.eventKey, event: it.event};
      if (it.series) f.series = true; // くり返しの「すべての回」
      return f;
    }},
    delete: {plan: true, fields: function (it) { return {eventKey: it.eventKey}; }},
    setPresets: {fields: function (it) { return {presets: it.presets}; }},
    tick: {fields: function (it) { return {date: it.date, blockId: it.blockId, on: it.on}; }},
    review: {fields: function (it) { return {date: it.date, actual: it.actual, memo: it.memo}; }},
    entry: {fields: function (it) { return {entry: it.entry}; }, ok: function (it, r) { if (r.data) write('ledger', r.data); }},
    delEntry: {fields: function (it) { return {id: it.entryId}; }, ok: function (it, r) { if (r.data) write('ledger', r.data); }},
    setMemo: {fields: function (it) { return {memo: it.memo}; }},
    drillAnswer: {fields: function (it) { return {id: it.itemId, ok: it.ok}; }},
    mealOp: {fields: function (it) { return {op: it.op}; }, ok: function (it, r) { if (r.data) write('meal', r.data); }},
    whyAdd: {fields: function (it) { return {id: it.whyId, q: it.q, guess: it.guess}; }, ok: function (it, r) { if (r.data) write('why', r.data); }},
    whyDel: {fields: function (it) { return {id: it.whyId}; }, ok: function (it, r) { if (r.data) write('why', r.data); }},
    whyRetry: {fields: function (it) { return {id: it.whyId}; }, ok: function (it, r) { if (r.data) write('why', r.data); }}
  };

  // 送信待ちを古い順に送る。送れた件数を返す。
  async function flush() {
    if (flushing || !config()) return 0;
    flushing = true;
    var sent = 0, planChanged = false;
    try {
      var items = outbox();
      for (var i = 0; i < items.length; i++) {
        var it = items[i], kind = it.kind || 'correct', k = KINDS[kind], r;
        try {
          r = await call(kind, k.fields(it));
        } catch (e) {
          break; // つながらない。残りは次の機会に
        }
        if (r && r.ok) {
          if (k.ok) k.ok(it, r);
          dequeue(it.id); sent++;
          if (k.plan) planChanged = true;
        } else if (r && (r.error === 'bad' || r.error === 'none')) { // 何度送っても通らない
          if (k.drop) k.drop(it, r.error);
          dequeue(it.id);
          if (k.plan) planChanged = true;
        } else if (r && r.error === 'auth') {
          break;
        }
        // 'fail'（一時的な失敗）は残して、次へ進む
      }
      if (planChanged) await events(); // カレンダーが変わったので、一覧を取り直す
    } finally {
      flushing = false;
    }
    return sent;
  }

  // ---------- スケジュール ----------

  // まだ送っていないチェックと記録を、取ってきた中身に重ねる（取り直しで消えないように）。
  function overlay(date, data) {
    outbox().forEach(function (it) {
      if (it.date !== date) return;
      if (it.kind === 'tick') { if (it.on) data.schedule.ticks[it.blockId] = true; else delete data.schedule.ticks[it.blockId]; }
      if (it.kind === 'review') data.review = {date: date, actual: it.actual, memo: it.memo};
    });
    return data;
  }

  async function day(date) {
    var r = await fetchSaved('schedule', {date: date}, 'day:' + date, 'data');
    if (r.from === 'net') { r.data = overlay(date, r.data); write('day:' + date, r.data); prune(); }
    return r;
  }

  function savedDay(date) { return read('day:' + date); }

  // 同じもの（same が true を返すもの）が送信待ちにあれば、新しいもので置きかえる。
  function replaceQueued(same, item) {
    write('outbox', outbox().filter(function (x) { return !same(x); }).concat([item]));
  }

  function tick(date, blockId, on) {
    var d = savedDay(date);
    if (d) {
      if (on) d.schedule.ticks[blockId] = true; else delete d.schedule.ticks[blockId];
      write('day:' + date, d);
    }
    replaceQueued(function (x) { return x.kind === 'tick' && x.date === date && x.blockId === blockId; },
                  {kind: 'tick', id: env.uuid(), date: date, blockId: blockId, on: on});
  }

  function review(date, actual, memo) {
    var d = savedDay(date);
    if (d) { d.review = {date: date, actual: actual, memo: memo}; write('day:' + date, d); }
    replaceQueued(function (x) { return x.kind === 'review' && x.date === date; },
                  {kind: 'review', id: env.uuid(), date: date, actual: actual, memo: memo});
  }

  // 今の時刻から組み直してもらう。チェックが届いていないと古い内容で組まれるので、先に送る。
  async function replan() {
    if (!config()) return {data: null, error: 'config'};
    await flush();
    var r;
    try { r = await call('replan', {}); } catch (e) { return {data: null, error: 'offline'}; }
    if (!r || !r.ok) return {data: null, error: (r && r.error) || 'offline'};
    write('day:' + r.data.date, overlay(r.data.date, r.data));
    return {data: r.data, from: 'net'};
  }

  function settings() { return fetchSaved('config', {}, 'settings', 'config'); }

  // 設定の保存は、通信できた時だけ（時間割と通知の予約に関わるので、ためておかない）。
  async function saveSettings(cfg) {
    if (!config()) return {ok: false, error: 'config'};
    var r;
    try { r = await call('setConfig', {config: cfg}); } catch (e) { return {ok: false, error: 'offline'}; }
    if (!r || !r.ok) return {ok: false, error: (r && r.error) || 'offline'};
    write('settings', cfg);
    return {ok: true};
  }

  // ---------- メモ ----------

  // 手元のメモをすぐ書きかえ、あとで丸ごと送る（最後に送ったものが残る）。
  function memoList() { return read('memo') || []; }
  async function memo() {
    await flush();
    if (outbox().some(function (x) { return x.kind === 'setMemo'; })) return {memo: memoList(), from: 'cache'};   // まだ送れていない分を優先
    var r = await fetchSaved('memo', {}, 'memo', 'memo');
    if (!r.memo) r.memo = memoList();
    return r;
  }
  function setMemo(list) {
    write('memo', list);
    replaceQueued(function (x) { return x.kind === 'setMemo'; }, {kind: 'setMemo', id: env.uuid(), memo: list});
  }

  // ---------- 英語の復習 ----------

  async function drill() {
    await flush();
    var key = 'drill:' + today(), r = await fetchSaved('drill', {}, key, 'drill');
    if (r.drill) r.drill = dropAnswered(r.drill);
    return r;
  }
  function dropAnswered(d) {
    var done = outbox().filter(function (x) { return x.kind === 'drillAnswer'; }).map(function (x) { return x.itemId; });
    return Object.assign({}, d, {items: d.items.filter(function (x) { return done.indexOf(x.id) < 0; })});
  }
  function drillAnswer(id, ok) {
    var key = 'drill:' + today(), d = read(key);
    if (d) write(key, Object.assign({}, d, {items: d.items.filter(function (x) { return x.id !== id; }), answered: (d.answered || 0) + 1}));
    replaceQueued(function (x) { return x.kind === 'drillAnswer' && x.itemId === id; }, {kind: 'drillAnswer', id: env.uuid(), itemId: id, ok: ok});
  }

  // ---------- レシート ----------

  // 写真を読み取ってもらう（つながっている時だけ）。返すのは記録の下書き。
  async function receipt(image, mime) {
    if (!config()) return {draft: null, error: 'config'};
    var r;
    try { r = await call('receipt', {image: image, mime: mime}); } catch (e) { return {draft: null, error: 'offline'}; }
    if (!r || !r.ok) return {draft: null, error: (r && r.error) || 'offline'};
    return {draft: r.draft};
  }

  // ---------- 家計簿 ----------

  function entryOps() { return outbox().filter(function (x) { return x.kind === 'entry' || x.kind === 'delEntry'; }); }

  // まだ送っていない記録を、保存済みの一覧に重ねる。資産のまとめ（view）は、送れてから新しくなる。
  function overlayLedger(d) {
    if (!d) return null;
    var out = Object.assign({}, d, {entries: d.entries.slice()}), ops = entryOps();
    ops.forEach(function (x) {
      var id = x.kind === 'entry' ? x.entry.id : x.entryId;
      out.entries = out.entries.filter(function (e) { return e.id !== id; });
      if (x.kind === 'entry') out.entries.unshift(x.entry);
    });
    out.entries.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
    out.pending = ops.length;
    return out;
  }

  async function ledger() {
    await flush();
    var r = await fetchSaved('ledger', {}, 'ledger', 'data');
    if (r.data) r.data = overlayLedger(r.data);
    return r;
  }

  function sameEntry(id) { return function (x) { return (x.kind === 'entry' && x.entry.id === id) || (x.kind === 'delEntry' && x.entryId === id); }; }
  function addEntry(e) { replaceQueued(sameEntry(e.id), {kind: 'entry', id: env.uuid(), entry: e}); }
  function delEntry(id) { replaceQueued(sameEntry(id), {kind: 'delEntry', id: env.uuid(), entryId: id}); }

  // 家計簿の設定（勘定・固定費）は、つながっている時だけ保存する。
  async function saveLedger(cfg) {
    if (!config()) return {ok: false, error: 'config'};
    var r;
    try { r = await call('setLedger', {ledger: cfg}); } catch (e) { return {ok: false, error: 'offline'}; }
    if (!r || !r.ok) return {ok: false, error: (r && r.error) || 'offline'};
    write('ledger', r.data);
    return {ok: true, data: overlayLedger(r.data)};
  }

  // ---------- ごはん ----------

  function mealOps() { return outbox().filter(function (x) { return x.kind === 'mealOp'; }); }

  // まだ送っていない変更を、保存済みの中身に重ねる。
  function overlayMeal(d) {
    if (!d) return null;
    var out = JSON.parse(JSON.stringify(d)), ops = mealOps();
    ops.forEach(function (x) { createStore.mealApply(out, x.op); });
    out.pending = ops.length;
    return out;
  }

  async function meal() {
    await flush();
    var r = await fetchSaved('meal', {}, 'meal', 'data');
    if (r.data) r.data = overlayMeal(r.data);
    return r;
  }

  // チェック・値段・作った回数・評価・好み。同じ相手への変更は、新しいもの1つにまとめる。
  function mealOp(op) {
    var tag = op.type + ':' + (op.id || '');
    replaceQueued(function (x) { return x.kind === 'mealOp' && x.op.type + ':' + (x.op.id || '') === tag; }, {kind: 'mealOp', id: env.uuid(), op: op});
  }

  // 献立づくり・別のにする（つながっている時だけ）。先に送信待ちを送ってから頼む。
  async function mealAsk(action, fields) {
    if (!config()) return {data: null, error: 'config'};
    while (flushing) await new Promise(function (ok) { setTimeout(ok, 100); }); // 送っている最中なら、送り終わるのを待つ
    await flush();
    var r;
    try { r = await call(action, Object.assign({week: mealWeek()}, fields)); }
    catch (e) {
      // 答えが JSON でない（時間切れでエラーのページが返った）・HTTP のエラーは「作れなかった」。それ以外は電波。
      return {data: null, error: e instanceof SyntaxError || /^HTTP/.test(String(e && e.message)) ? 'fail' : 'offline'};
    }
    if (!r || !r.ok) return {data: null, error: (r && r.error) || 'offline'};
    write('meal', r.data);
    return {data: overlayMeal(r.data)};
  }
  function mealWeek() { var t = today(); return new Date(Date.parse(t + 'T00:00:00Z') - new Date(t + 'T00:00:00Z').getUTCDay() * 86400e3).toISOString().slice(0, 10); }

  // ---------- 予定 ----------

  function events() { return fetchSaved('events', {}, 'events', 'events'); }
  function savedEvents() { return read('events'); }

  function sortEvents(list) {
    return list.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.allDay ? '' : a.start) < (b.allDay ? '' : b.start) ? -1 : 1;
    });
  }

  function drafts() { return read('drafts') || []; }

  function addDraft(ev) {
    var id = env.uuid();
    write('drafts', drafts().concat([Object.assign({id: id}, ev)]));
    return id;
  }

  // 下書きの欄を変える。null を渡した欄は消す（problem: null で「分からない」印を外す）。
  function setDraft(id, patch) {
    write('drafts', drafts().map(function (d) {
      if (d.id !== id) return d;
      var next = Object.assign({}, d, patch);
      Object.keys(next).forEach(function (k) { if (next[k] == null) delete next[k]; });
      return next;
    }));
  }

  function dropDraft(id) { write('drafts', drafts().filter(function (d) { return d.id !== id; })); }

  function readText(text) { enqueue({kind: 'parse', id: env.uuid(), text: text}); }

  // 登録できる下書きか。分からない所がなく、候補つきなら1つ選んである。
  function ready(d) {
    return !d.problem && (!d.candidates || (Number.isInteger(d.chosen) && !!d.candidates[d.chosen]));
  }

  function eventOf(d) {
    var c = d.candidates ? d.candidates[d.chosen] : null;
    var ev = c ? {title: d.title, date: c.date, start: c.start, end: c.end, allDay: false, location: d.location || ''}
               : {title: d.title, date: d.date, start: d.start, end: d.end, allDay: !!d.allDay, location: d.location || ''};
    if (d.repeat) { ev.repeat = d.repeat; ev.until = d.until || ''; }
    return ev;
  }

  // そろった下書きだけを、1回の登録として送信待ちへ移す。移した件数を返す。
  function register() {
    var all = drafts(), go = all.filter(ready);
    if (!go.length) return 0;
    var list = go.map(function (d) { return Object.assign({id: d.id}, eventOf(d)); });
    enqueue({kind: 'add', id: env.uuid(), events: list});
    write('drafts', all.filter(function (d) { return !ready(d); }));
    // 登録が通る前でも一覧に出す（通ったら、取り直したもので置きかわる）
    write('events', sortEvents((savedEvents() || []).concat(list.map(function (e) {
      var x = Object.assign({}, e, {key: 'local:' + e.id, editable: false});
      delete x.id;
      return x;
    }))));
    return go.length;
  }

  // opts.seriesKey を渡すと、くり返しの予定の「すべての回」を対象にする。
  // その時は日付を変えず、題名・時刻・場所だけを全部の回に当てる。
  function change(key, ev, opts) {
    var seriesKey = opts && opts.seriesKey;
    var item = {kind: 'update', id: env.uuid(), eventKey: seriesKey || key, event: ev};
    if (seriesKey) item.series = true;
    enqueue(item);
    write('events', sortEvents((savedEvents() || []).map(function (x) {
      if (seriesKey) {
        return x.seriesKey === seriesKey
          ? Object.assign({}, x, {title: ev.title, start: ev.start, end: ev.end, allDay: ev.allDay, location: ev.location}) : x;
      }
      return x.key === key ? Object.assign({}, x, ev) : x;
    })));
  }

  function remove(key, opts) {
    var seriesKey = opts && opts.seriesKey;
    enqueue({kind: 'delete', id: env.uuid(), eventKey: seriesKey || key});
    write('events', (savedEvents() || []).filter(function (x) { return seriesKey ? x.seriesKey !== seriesKey : x.key !== key; }));
  }

  // 同じ日の、時刻が重なる予定の題名。終日の予定は重なりに数えない。
  function clashes(ev, list) {
    if (!ev || ev.allDay || !ev.start || !ev.end) return [];
    return (list || []).filter(function (x) {
      return !x.allDay && x.date === ev.date && (!ev.key || x.key !== ev.key) && x.start < ev.end && x.end > ev.start;
    }).map(function (x) { return x.title; });
  }

  async function presets() {
    var queued = outbox().some(function (x) { return x.kind === 'setPresets'; });
    if (!queued && config()) {
      try {
        var r = await call('presets', {});
        if (r && r.ok) { write('presets', r.presets); return r.presets; }
      } catch (e) {}
    }
    return read('presets') || []; // まだ送っていない変更がある時は、手元のものが新しい
  }

  function setPresets(list) {
    write('presets', list);
    write('outbox', outbox().filter(function (x) { return x.kind !== 'setPresets'; }));
    enqueue({kind: 'setPresets', id: env.uuid(), presets: list});
  }

  // ---------- なぜ ----------

  // まだ送っていない追加・消す・もう一度を、保存済みの中身に重ねる。
  function overlayWhy(d) {
    var ops = outbox().filter(function (x) { return x.kind === 'whyAdd' || x.kind === 'whyDel' || x.kind === 'whyRetry'; });
    if (!d && !ops.length) return null;
    var out = JSON.parse(JSON.stringify(d || {wait: [], cards: [], kinds: []}));
    ops.forEach(function (x) {
      var id = x.whyId, known = out.wait.concat(out.cards).some(function (w) { return w.id === id; });
      if (x.kind === 'whyAdd' && !known) out.wait.push({id: id, q: x.q, guess: x.guess, at: x.at, state: 'wait'});
      if (x.kind === 'whyRetry') out.wait.forEach(function (w) { if (w.id === id) w.state = 'wait'; });
      if (x.kind === 'whyDel') {
        out.wait = out.wait.filter(function (w) { return w.id !== id; });
        out.cards = out.cards.filter(function (w) { return w.id !== id; });
      }
    });
    var count = {}, order = [];
    out.cards.forEach(function (c) {
      var n = c.card && c.card.kind && c.card.kind.name;
      if (!n) return;
      if (!count[n]) { count[n] = 0; order.push(n); }
      count[n]++;
    });
    out.kinds = order.map(function (n, i) { return {name: n, n: count[n], i: i}; })
      .sort(function (a, b) { return b.n - a.n || a.i - b.i; }).map(function (k) { return {name: k.name, n: k.n}; });
    out.pending = ops.length;
    return out;
  }

  async function why() {
    await flush();
    var r = await fetchSaved('why', {}, 'why', 'data');
    r.data = overlayWhy(r.data);
    if (r.data && r.error === 'offline') { delete r.error; r.from = 'cache'; }
    return r;
  }

  function whyAdd(q, guess) {
    var id = env.uuid();
    enqueue({kind: 'whyAdd', id: env.uuid(), whyId: id, q: String(q).trim(), guess: String(guess).trim(), at: env.now()});
    return id;
  }

  // まだ送っていない「書きとめる」「もう一度」は送るのをやめる。そのうえで、消す依頼は必ず送る
  // （ちょうど送っている最中だと、サーバーには届いているため。サーバーに無ければ 'none' で捨てられる）。
  function whyDel(id) {
    write('outbox', outbox().filter(function (x) { return x.whyId !== id; }));
    enqueue({kind: 'whyDel', id: env.uuid(), whyId: id});
  }

  function whyRetry(id) {
    replaceQueued(function (x) { return x.kind === 'whyRetry' && x.whyId === id; }, {kind: 'whyRetry', id: env.uuid(), whyId: id});
  }

  return {
    why: why,
    savedWhy: function () { return overlayWhy(read('why')); },
    whyAdd: whyAdd,
    whyDel: whyDel,
    whyRetry: whyRetry,
    meal: meal,
    savedMeal: function () { return overlayMeal(read('meal')); },
    mealOp: mealOp,
    mealPlan: function () { return mealAsk('mealPlan', {}); },
    mealSwap: function (cook, index) { return mealAsk('mealSwap', {cook: cook, index: index}); },
    mealWeek: mealWeek,
    memo: memo,
    savedMemo: memoList,
    setMemo: setMemo,
    drill: drill,
    savedDrill: function () { var d = read('drill:' + today()); return d ? dropAnswered(d) : null; },
    drillAnswer: drillAnswer,
    receipt: receipt,
    ledger: ledger,
    savedLedger: function () { return overlayLedger(read('ledger')); },
    pref: function (name, value) { if (value === undefined) return read('pref:' + name); write('pref:' + name, value); },
    addEntry: addEntry,
    delEntry: delEntry,
    saveLedger: saveLedger,
    config: config,
    setConfig: function (c) { write('config', {url: String(c.url || '').trim(), key: String(c.key || '').trim()}); },
    today: today,
    paper: paper,
    saved: function (date) { return read('paper:' + date); }, // 通信せず、保存済みだけを返す
    answer: answer,
    result: result,
    flush: flush,
    pending: function () { return outbox().length; },
    waiting: function (kind) { return outbox().filter(function (x) { return (x.kind || 'correct') === kind; }).length; },
    events: events,
    savedEvents: savedEvents,
    drafts: drafts,
    addDraft: addDraft,
    setDraft: setDraft,
    dropDraft: dropDraft,
    readText: readText,
    ready: ready,
    eventOf: eventOf,
    register: register,
    change: change,
    remove: remove,
    clashes: clashes,
    presets: presets,
    savedPresets: function () { return read('presets') || []; },
    setPresets: setPresets,
    day: day,
    savedDay: savedDay,
    tick: tick,
    review: review,
    replan: replan,
    settings: settings,
    savedSettings: function () { return read('settings'); },
    saveSettings: saveSettings
  };
}

// 期間 [from, to] に使った額を費目ごとに（返金は引く）。収入の合計も。
// methods は払い方（支出の貸方＝現金・口座・カード）ごとの額。返金は戻った払い方から引く。
createStore.spend = function (entries, accounts, from, to) {
  var type = {}, name = {}, budget = {}, amt = {}, pay = {}, income = 0;
  accounts.forEach(function (a) { type[a.id] = a.type; name[a.id] = a.name; budget[a.id] = a.budget || 0; });
  entries.forEach(function (e) {
    if (e.date < from || e.date > to) return;
    if (type[e.debit] === 'expense') { amt[e.debit] = (amt[e.debit] || 0) + e.amount; pay[e.credit] = (pay[e.credit] || 0) + e.amount; }
    if (type[e.credit] === 'expense') { amt[e.credit] = (amt[e.credit] || 0) - e.amount; pay[e.debit] = (pay[e.debit] || 0) - e.amount; }
    if (type[e.credit] === 'income') income += e.amount;
  });
  var cats = Object.keys(amt).filter(function (id) { return amt[id] > 0; })
    .map(function (id) { return {id: id, name: name[id], amount: amt[id], budget: budget[id]}; })
    .sort(function (a, b) { return b.amount - a.amount; });
  var methods = Object.keys(pay).filter(function (id) { return pay[id] > 0; })
    .map(function (id) { return {id: id, name: name[id] || id, type: type[id] || '', amount: pay[id]}; })
    .sort(function (a, b) { return b.amount - a.amount; });
  return {total: cats.reduce(function (s, c) { return s + c.amount; }, 0), income: income, cats: cats, methods: methods};
};

// spend の1項目ぶんの記録（合計がグラフの額と合うよう、返金も入れる）。by は 'cat'（費目）か 'pay'（払い方）。
createStore.spendItems = function (entries, accounts, from, to, by, id) {
  var type = {};
  accounts.forEach(function (a) { type[a.id] = a.type; });
  return entries.filter(function (e) {
    if (e.date < from || e.date > to) return false;
    var out = type[e.debit] === 'expense', back = type[e.credit] === 'expense';
    if (by === 'cat') return (out && e.debit === id) || (back && e.credit === id);
    return (out && e.credit === id) || (back && e.debit === id);
  });
};

// その日を含む週の月曜日。
createStore.weekStart = function (date) {
  var t = Date.parse(date + 'T00:00:00Z'), wd = new Date(t).getUTCDay();
  return new Date(t - ((wd + 6) % 7) * 86400e3).toISOString().slice(0, 10);
};

// 長いタスクの終わる見込み。from の日から、曜日ごとの分（日曜が0番）を足して left 分に届く日。
// short は until までに足りない分（until がなければ 0）。365日×3 で届かなければ finish は ''。
createStore.pace = function (minutes, from, until, left) {
  var t = Date.parse(from + 'T00:00:00Z'), sum = 0, byUntil = 0, finish = '';
  if (left <= 0) return {finish: from, short: 0};
  for (var i = 0; i < 1095 && !finish; i++) {
    var d = new Date(t + i * 86400e3), ds = d.toISOString().slice(0, 10);
    sum += minutes[d.getUTCDay()] || 0;
    if (!until || ds <= until) byUntil = sum;
    if (sum >= left) finish = ds;
  }
  if (until && !finish) byUntil = Math.min(byUntil, sum);
  return {finish: finish, short: until ? Math.max(0, left - byUntil) : (finish ? 0 : left)};
};

// ごはんの変更1件を、手元の中身に当てる（サーバーの mealApply と同じ動き。送る前に画面へ出すため）。
createStore.mealApply = function (d, op) {
  if (!d || !op) return false;
  var before = JSON.stringify(d), find = function (list, id) { return (list || []).filter(function (x) { return x.id === id; })[0]; };
  var num = function (v) { var s = String(v === undefined || v === null ? '' : v).replace(/[,，円¥]/g, '').trim(); return /^\d+(\.\d+)?$/.test(s) ? Math.round(Number(s)) : null; };
  if (op.type === 'check') { var c = find(d.shop, op.id); if (c) c.done = op.done === true; }
  if (op.type === 'price') {
    var p = num(op.price), it = find(d.shop, op.id);
    if (p === null || p > 100000 || !it) return false;
    it.price = p;
    var known = (d.prices || []).filter(function (x) { return x.name === it.name; })[0];
    if (known) known.price = p; else (d.prices = d.prices || []).push({name: it.name, price: p, updated: ''});
  }
  if (op.type === 'made') { var m = find(d.recipes, op.id), n = num(op.made); if (m && n !== null) m.made = n; }
  if (op.type === 'rate') { var r = find(d.recipes, op.id); if (r) ['tasty', 'easy', 'again'].forEach(function (k) { if (k in op) r[k] = op[k] === true; }); }
  if (op.type === 'settings' && d.settings) {
    var v = op.values || {}, s = d.settings;
    if ('goal' in v) s.goal = v.goal;
    if ('avoid' in v) s.avoid = String(v.avoid);
    if ('budget' in v && num(v.budget)) s.budget = num(v.budget);
    if ('watt' in v && num(v.watt)) s.watt = num(v.watt);
    if ('cookDays' in v) {
      var W = ['日', '月', '火', '水', '木', '金', '土'];
      var days = String(v.cookDays).split(/[,、\s]+/).filter(function (x) { return W.indexOf(x) >= 0; }).sort(function (a, b) { return W.indexOf(a) - W.indexOf(b); });
      if (days.length) s.cookDays = days;
    }
  }
  d.total = (d.shop || []).reduce(function (t, x) { return t + (Number(x.price) || 0); }, 0);
  return JSON.stringify(d) !== before;
};

if (typeof module !== 'undefined') module.exports = createStore;
