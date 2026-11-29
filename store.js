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

  // 8日より前の朝刊と答えを消す。
  function prune() {
    var cutoff = new Date(Date.parse(today() + 'T00:00:00Z') - KEEP_DAYS * 86400e3).toISOString().slice(0, 10);
    var old = [];
    for (var i = 0; i < storage.length; i++) {
      var m = /^daily-v1:(?:paper|answer):(\d{4}-\d{2}-\d{2})/.exec(storage.key(i) || '');
      if (m && m[1] < cutoff) old.push(storage.key(i));
    }
    old.forEach(function (k) { storage.removeItem(k); });
  }

  async function paper(date) {
    if (!config()) return {paper: null, error: 'config'};
    var r;
    try {
      r = await call('paper', {date: date});
    } catch (e) {
      var saved = read('paper:' + date);
      return saved ? {paper: saved, from: 'cache'} : {paper: null, error: 'offline'};
    }
    if (!r || !r.ok) return {paper: null, error: (r && r.error) || 'offline'};
    write('paper:' + date, r.paper);
    prune();
    return {paper: r.paper, from: 'net'};
  }

  function outbox() { return read('outbox') || []; }

  function answer(date, index, text) {
    var id = env.uuid();
    write('answer:' + date + ':' + index, {answer: text, result: null});
    write('outbox', outbox().concat([{id: id, date: date, index: index, answer: text}]));
    return id;
  }

  function result(date, index) { return read('answer:' + date + ':' + index); }

  function settle(item, patch) {
    var k = 'answer:' + item.date + ':' + item.index, cur = read(k);
    if (cur && cur.answer === item.answer) write(k, Object.assign(cur, patch));
    write('outbox', outbox().filter(function (x) { return x.id !== item.id; }));
  }

  // 送信待ちを古い順に送る。送れた件数を返す。
  async function flush() {
    if (flushing || !config()) return 0;
    flushing = true;
    var sent = 0;
    try {
      var items = outbox();
      for (var i = 0; i < items.length; i++) {
        var it = items[i], r;
        try {
          r = await call('correct', {id: it.id, date: it.date, index: it.index, answer: it.answer});
        } catch (e) {
          break; // つながらない。残りは次の機会に
        }
        if (r && r.ok) { settle(it, {result: r.result}); sent++; }
        else if (r && (r.error === 'bad' || r.error === 'none')) settle(it, {error: r.error}); // 何度送っても通らない
        else if (r && r.error === 'auth') break;
        // 'fail'（Claude の一時的な失敗）は残して、次の答えへ進む
      }
    } finally {
      flushing = false;
    }
    return sent;
  }

  return {
    config: config,
    setConfig: function (c) { write('config', {url: String(c.url || '').trim(), key: String(c.key || '').trim()}); },
    today: today,
    paper: paper,
    saved: function (date) { return read('paper:' + date); }, // 通信せず、保存済みだけを返す
    answer: answer,
    result: result,
    flush: flush,
    pending: function () { return outbox().length; }
  };
}

if (typeof module !== 'undefined') module.exports = createStore;
