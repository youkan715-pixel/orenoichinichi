// 画面の描画と操作。データは store.js を通してだけ触る。
// 外から来た文字（ニュースの見出しなど）は必ず textContent で出す。innerHTML には入れない。
(function () {
  'use strict';

  var store = createStore({
    storage: localStorage,
    fetch: function (u, o) { return fetch(u, o); },
    now: function () { return Date.now(); },
    uuid: function () { return crypto.randomUUID(); }
  });

  var TABS = [['paper', '朝刊'], ['plan', '予定'], ['schedule', 'スケジュール'], ['money', '家計簿'], ['settings', '設定']];
  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  var KEEP_DAYS = 7;
  var MESSAGES = {
    config: '設定で URL と合言葉を入れてください',
    auth: '合言葉が違います',
    none: 'この日の朝刊はまだありません',
    bad: 'この日の朝刊は読めません',
    offline: '電波がないため読めません'
  };

  var state = {
    tab: 'paper',
    date: store.today(),
    region: '国内',
    paper: null,      // 今出している朝刊
    from: null,       // 'net' | 'cache'
    error: null,      // MESSAGES の名前
    loading: false,
    drafts: {},       // 書きかけの答え（描き直しても消えないように）
    saved: false      // 設定を保存した直後の表示用
  };
  var loadToken = 0;

  // ---------- 部品 ----------

  function el(tag, props) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') node.className = props[k];
      else if (k === 'text') node.textContent = props[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), props[k]);
      else if (props[k] === true) node.setAttribute(k, '');
      else if (props[k] !== false && props[k] != null) node.setAttribute(k, props[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var kid = arguments[i];
      if (kid == null || kid === false) continue;
      node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    }
    return node;
  }

  function card(title) {
    var c = el('section', {class: 'card'}, el('h2', {text: title}));
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) c.appendChild(arguments[i]);
    return c;
  }

  function shiftDate(date, days) {
    return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400e3).toISOString().slice(0, 10);
  }

  function title(date) {
    var d = new Date(date + 'T00:00:00Z');
    return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日（' + WEEK[d.getUTCDay()] + '）の朝刊';
  }

  // ---------- 朝刊を取る ----------

  function load() {
    var token = ++loadToken, date = state.date;
    var saved = store.saved(date);
    state.paper = saved; state.from = null; state.error = null; state.loading = true;
    render();
    store.paper(date).then(function (r) {
      if (token !== loadToken) return; // 取っている間に日付が変わった
      state.loading = false;
      var same = r.paper && saved && JSON.stringify(r.paper) === JSON.stringify(saved);
      state.paper = r.paper; state.from = r.from || null; state.error = r.error || null;
      if (!same || r.from === 'cache') render(); // 中身が同じなら描き直さない（書きかけを邪魔しない）
    });
  }

  function flush() {
    // 設定の入力中に描き直すと入力が消えるので、朝刊を出している時だけ描き直す。
    store.flush().then(function (n) { if (n > 0 && state.tab === 'paper') render(); });
  }

  // ---------- 朝刊 ----------

  function weatherCard(p) {
    var c = card('天気', el('p', {class: 'umbrella', text: '☂ ' + p.umbrella}));
    p.weather.forEach(function (w) {
      var rain = el('div', {class: 'rain'});
      w.rain.forEach(function (r) {
        rain.appendChild(el('span', {class: r.pop >= 50 ? 'wet' : ''}, r.band + ' ', el('b', {text: r.pop + '%'})));
      });
      c.appendChild(el('div', {class: 'wrow'},
        el('strong', {text: w.city}), el('span', {text: w.label}),
        el('span', {class: 'temp'}, w.tmax + '°', el('small', {text: ' / ' + w.tmin + '°'})),
        rain));
    });
    return c;
  }

  function eventsCard(p) {
    var c = card('今日の予定');
    if (!p.events.length) { c.appendChild(el('p', {class: 'none', text: '予定はありません'})); return c; }
    p.events.forEach(function (e) {
      c.appendChild(el('div', {class: 'ev'},
        el('span', {class: 'time', text: e.allDay ? '終日' : e.start + (e.end ? '–' + e.end : '')}),
        el('span', null, e.title, e.location ? el('span', {class: 'place', text: e.location}) : null)));
    });
    return c;
  }

  function newsCard(p) {
    var seg = el('div', {class: 'seg'});
    ['国内', '国外'].forEach(function (r) {
      seg.appendChild(el('button', {type: 'button', 'aria-pressed': String(state.region === r), text: r,
        onclick: function () { state.region = r; render(); }}));
    });
    var c = card('ニュース', seg);
    p.news.filter(function (n) { return n.region === state.region; }).forEach(function (n) {
      var safe = /^https?:\/\//.test(n.url);
      c.appendChild(el('div', {class: 'news'},
        el('span', {class: 'chip', text: n.genre}),
        safe ? el('a', {href: n.url, target: '_blank', rel: 'noopener', text: n.title}) : el('strong', {text: n.title}),
        el('p', {text: n.summary})));
    });
    return c;
  }

  function phrasesCard(p) {
    var c = card('今日の英語フレーズ');
    p.phrases.forEach(function (x) {
      c.appendChild(el('div', {class: 'phrase'},
        el('div', {class: 'en', lang: 'en', text: x.en}),
        el('div', {text: x.ja}),
        el('div', {class: 'scene', text: x.scene}),
        el('p', {class: 'ex', lang: 'en', text: x.example})));
    });
    return c;
  }

  function row(dl, label, text, lang) {
    dl.appendChild(el('dt', {text: label}));
    dl.appendChild(el('dd', {lang: lang || null, text: text}));
  }

  function challengeCard(p) {
    var c = card('英作文チャレンジ');
    p.challenges.forEach(function (q, i) {
      var box = el('div', {class: 'q'}, el('p', {class: 'ja', text: (i + 1) + '. ' + q.ja}));
      var a = store.result(p.date, i);
      if (!a) {
        var key = p.date + ':' + i;
        var ta = el('textarea', {lang: 'en', autocapitalize: 'sentences', spellcheck: 'false', maxlength: '500',
          'aria-label': (i + 1) + '問目の答え', placeholder: '英語で書いてみる',
          oninput: function () { state.drafts[key] = ta.value; btn.disabled = !ta.value.trim(); }});
        ta.value = state.drafts[key] || '';
        var btn = el('button', {type: 'button', class: 'btn', text: '答える', disabled: !ta.value.trim(),
          onclick: function () {
            store.answer(p.date, i, ta.value.trim());
            delete state.drafts[key];
            render();
            flush();
          }});
        box.appendChild(ta); box.appendChild(btn);
      } else {
        var dl = el('dl'), ans = el('div', {class: 'ans'}, dl);
        row(dl, 'あなた', a.answer, 'en');
        if (a.result) {
          row(dl, '直すと', a.result.corrected, 'en');
          row(dl, '自然に', a.result.natural, 'en');
          row(dl, '模範', q.model, 'en');
          ans.appendChild(el('p', {class: 'cmt', text: a.result.comment}));
        } else if (a.error) {
          row(dl, '模範', q.model, 'en');
          ans.appendChild(el('p', {class: 'wait', text: '添削できませんでした'}));
        } else {
          ans.appendChild(el('p', {class: 'wait', text: 'つながったら添削します'}));
        }
        box.appendChild(ans);
      }
      c.appendChild(box);
    });
    return c;
  }

  function paperView() {
    var today = store.today(), oldest = shiftDate(today, -KEEP_DAYS);
    function go(days) { return function () { state.date = shiftDate(state.date, days); load(); }; }
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', {class: 'head'},
      el('button', {type: 'button', class: 'nav', 'aria-label': '前の日', text: '‹', disabled: state.date <= oldest, onclick: go(-1)}),
      el('h1', {text: title(state.date)}),
      el('button', {type: 'button', class: 'nav', 'aria-label': '次の日', text: '›', disabled: state.date >= today, onclick: go(1)})));

    var p = state.paper;
    if (!p) {
      frag.appendChild(el('p', {class: 'msg', text: state.loading ? '読み込み中…' : MESSAGES[state.error] || MESSAGES.offline}));
      return frag;
    }
    if (state.from === 'cache') frag.appendChild(el('span', {class: 'badge', text: '保存済みを表示中'}));
    frag.appendChild(weatherCard(p));
    frag.appendChild(eventsCard(p));
    frag.appendChild(newsCard(p));
    frag.appendChild(phrasesCard(p));
    frag.appendChild(challengeCard(p));
    return frag;
  }

  // ---------- 設定・準備中 ----------

  function settingsView() {
    var cfg = store.config() || {url: '', key: ''};
    var url = el('input', {id: 'cfg-url', type: 'url', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false'});
    var key = el('input', {id: 'cfg-key', type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false'});
    url.value = cfg.url; key.value = cfg.key;
    var form = el('form', {class: 'form', onsubmit: function (e) {
      e.preventDefault();
      store.setConfig({url: url.value, key: key.value});
      state.saved = true; state.tab = 'paper'; state.date = store.today();
      load(); flush();
    }},
      el('label', {for: 'cfg-url', text: 'URL（Google Apps Script のウェブアプリ）'}), url,
      el('label', {for: 'cfg-key', text: '合言葉'}), key,
      el('button', {type: 'submit', class: 'btn', text: '保存'}));
    var n = store.pending();
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: '設定'})));
    frag.appendChild(card('つなぎ先', form,
      el('p', {class: 'note', text: 'URL と合言葉は、このスマホの中にだけ保存されます。'})));
    frag.appendChild(card('送信待ち', el('p', {class: 'none', text: n ? n + '件（つながった時に送ります）' : 'ありません'})));
    return frag;
  }

  function soonView(name) {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: name})));
    frag.appendChild(el('p', {class: 'msg', text: '準備中'}));
    return frag;
  }

  // ---------- 全体 ----------

  function render() {
    var view = document.getElementById('view'), tabs = document.getElementById('tabs');
    var keep = document.activeElement && document.activeElement.getAttribute('aria-label');
    view.replaceChildren(
      state.tab === 'paper' ? paperView() :
      state.tab === 'settings' ? settingsView() :
      soonView(TABS.filter(function (t) { return t[0] === state.tab; })[0][1]));
    tabs.replaceChildren.apply(tabs, TABS.map(function (t) {
      return el('button', {type: 'button', 'aria-current': state.tab === t[0] ? 'page' : null, text: t[1],
        onclick: function () {
          state.tab = t[0];
          if (t[0] === 'paper') { state.date = store.today(); load(); } else render();
          window.scrollTo(0, 0);
        }});
    }));
    if (keep) { // 描き直しても、入力中の場所を保つ
      var again = view.querySelector('[aria-label="' + keep + '"]');
      if (again) again.focus();
    }
  }

  window.addEventListener('online', function () { flush(); if (state.tab === 'paper' && state.from !== 'net') load(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    flush();
    // 日をまたいで開き直した時は、今日の朝刊に切り替える
    if (state.tab === 'paper' && state.paper && state.paper.date !== store.today() && state.date === state.paper.date
        && shiftDate(state.date, 1) === store.today()) { state.date = store.today(); load(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

  load();
  flush();
})();
