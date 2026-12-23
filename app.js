// 画面の描画と操作。データは store.js を通してだけ触る。
// 外から来た文字（ニュースの見出し、予定の題名など）は必ず textContent で出す。innerHTML には入れない。
(function () {
  'use strict';

  var store = createStore({
    storage: localStorage,
    fetch: function (u, o) { return fetch(u, o); },
    now: function () { return Date.now(); },
    uuid: function () { return crypto.randomUUID(); }
  });

  var TABS = [['paper', '朝刊'], ['plan', '予定'], ['schedule', 'スケジュール'], ['money', '家計簿'], ['meal', 'ごはん'], ['why', 'なぜ'], ['settings', '設定']];
  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  var KEEP_DAYS = 7;
  var MESSAGES = {
    config: '設定で URL と合言葉を入れてください',
    auth: '合言葉が違います',
    none: 'この日の朝刊はまだありません',
    bad: 'この日の朝刊は読めません',
    offline: '電波がないため読めません'
  };
  var REPEATS = [['', 'くり返さない'], ['daily', '毎日'], ['weekdays', '平日（月〜金）'], ['weekly', '毎週'], ['biweekly', '隔週'], ['monthly', '毎月'], ['yearly', '毎年']];
  var PROBLEMS = {date: '日付が分かりません', title: '題名がありません', nofree: '空きが見つかりません'};

  var state = {
    tab: 'paper',
    date: store.today(),
    region: '国内',
    paper: null,      // 今出している朝刊
    from: null,       // 'net' | 'cache'
    error: null,      // MESSAGES の名前
    loading: false,
    drafts: {},       // 書きかけの英作文（描き直しても消えないように）
    planText: '',     // 書きかけの予定の言葉
    events: store.savedEvents(),
    eventsFrom: null,
    eventsError: null,
    presets: store.savedPresets(),
    editPresets: false,
    sending: false,
    day: {data: null, from: null, error: null, loading: false},   // 今日のスケジュール
    replanning: false,
    dayNote: '',
    reviewDraft: {},  // 書きかけのふりかえり
    settings: store.savedSettings(),
    settingsFrom: null,
    money: {data: store.savedLedger(), from: null, error: null, loading: false},   // 家計簿
    moneyDraft: null,   // 書きかけの記録
    moneyPeriod: null,  // グラフの期間
    moneyBy: 'cat',     // グラフの分け方（費目 cat／払い方 pay）
    moneyMore: false,
    memo: store.savedMemo(), memoText: '',
    drill: store.savedDrill(), drillShown: null,
    receiptBusy: false,
    meal: {data: store.savedMeal(), from: null, error: null, loading: false},   // ごはん
    mealSub: 'week', mealBusy: '', mealNote: '', mealOpen: {}, mealPref: null,
    why: {data: store.savedWhy(), from: null, error: null, loading: false},   // なぜ
    whyQ: '', whyGuess: '', whyField: '', whyKind: '', whyFind: '', whyArm: null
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

  // 12/1(火)
  function dayLabel(date) {
    var d = new Date(date + 'T00:00:00Z');
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '(' + WEEK[d.getUTCDay()] + ')';
  }

  // 毎週（12/31(木)まで）
  function repeatLabel(e) {
    if (!e.repeat) return '';
    var name = REPEATS.filter(function (r) { return r[0] === e.repeat; })[0];
    return (name ? name[1] : '') + (e.until ? '（' + dayLabel(e.until) + 'まで）' : '');
  }

  function timeLabel(e) { return e.allDay ? '終日' : e.start + (e.end ? '–' + e.end : ''); }

  function addMinutes(hm, min) {
    var m = Math.min(Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) + min, 23 * 60 + 59);
    return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
  }

  // ---------- 取ってくる ----------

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
    if (date === store.today()) loadEvents(); // 朝刊の「今日の予定」を今の中身にする
    if (date === store.today()) store.meal().then(function (r) { if (r.from === 'net' && state.tab === 'paper' && state.date === store.today()) render(); });
    if (date === store.today()) store.why().then(function (r) { if (r.from === 'net' && state.tab === 'paper' && state.date === store.today()) render(); });
  }

  function loadEvents() {
    var before = JSON.stringify(state.events);
    return store.events().then(function (r) {
      if (r.events) state.events = r.events;
      state.eventsFrom = r.from || null; state.eventsError = r.error || null;
      if (state.tab === 'plan' || (state.tab === 'paper' && JSON.stringify(state.events) !== before)) render();
    });
  }

  function loadPlan() {
    state.events = store.savedEvents(); state.presets = store.savedPresets(); state.memo = store.savedMemo();
    loadMemo();
    render();
    loadEvents();
    store.presets().then(function (list) {
      var changed = JSON.stringify(list) !== JSON.stringify(state.presets);
      state.presets = list;
      if (changed && state.tab === 'plan') render();
    });
  }

  function flush() {
    // 設定の入力中に描き直すと入力が消えるので、朝刊か予定を出している時だけ描き直す。
    state.sending = true; // 「読み取り中」と「つながったら…」を出し分けるための印
    return store.flush().then(function (n) {
      state.sending = false;
      state.events = store.savedEvents();
      if (state.tab === 'plan' || (n > 0 && (state.tab === 'paper' || state.tab === 'schedule'))) render();
    });
  }

  // ---------- 朝刊 ----------

  function weatherCard(p) {
    var c = card('天気', el('p', {class: 'umbrella', text: '☂ ' + p.umbrella}));
    p.weather.forEach(function (w) {
      if (w.failed) { c.appendChild(el('div', {class: 'wrow'}, el('strong', {text: w.city}), el('span', {class: 'none', text: '天気を取れませんでした'}))); return; }
      var rain = el('div', {class: 'rain'});
      w.rain.forEach(function (r) {
        rain.appendChild(el('span', {class: r.pop >= 50 ? 'wet' : ''}, r.band + ' ', el('b', {text: r.pop + '%'})));
      });
      c.appendChild(el('div', {class: 'wrow'},
        el('strong', {text: w.city}), el('span', {text: w.label}),
        el('span', {class: 'temp'}, (w.tmax == null ? '—' : w.tmax + '°'), el('small', {text: ' / ' + (w.tmin == null ? '—' : w.tmin + '°')})),
        rain));
      if (w.source && !c.querySelector('.wsrc')) c.appendChild(el('p', {class: 'status wsrc', text: '取れなかった市は、' + w.source + 'の予報で代えています'}));
    });
    return c;
  }

  function eventsCard(p) {
    var c = card('今日の予定');
    // 今日の朝刊なら、朝5時の写しではなく、今のカレンダーの中身を出す。
    var list = p.date === store.today() && state.events
      ? state.events.filter(function (e) { return e.date === p.date; }) : p.events;
    if (!list.length) { c.appendChild(el('p', {class: 'none', text: '予定はありません'})); return c; }
    list.forEach(function (e) {
      c.appendChild(el('div', {class: 'ev'},
        el('span', {class: 'time', text: timeLabel(e)}),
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

  // 仕事の次の一手（毎朝、案件の進捗表から作る）。この欄ができる前の朝刊には無い。
  function workCard(p) {
    var w = p.work;
    if (!w) return null;
    if (w.error) return card('仕事の次の一手', el('p', {class: 'wait', text: '今日は進捗表を読めませんでした'}));
    function rows(list, text) {
      var ul = el('ul', {class: 'whysteps'});
      list.forEach(function (x) { ul.appendChild(el('li', null, el('b', {text: x.title}), el('div', {text: text(x)}), el('div', {class: 'scene', text: x.project + (x.why ? '｜' + x.why : '') + (x.last ? '｜最後の更新 ' + x.last : '')}))); });
      return ul;
    }
    var c = card('仕事の次の一手');
    c.appendChild(w.first.length ? rows(w.first, function (x) { return x.todo; }) : el('p', {text: '急ぎのものはありません'}));
    [['あなたの返事待ち', w.waiting, 'what'], ['先方の確認待ち', w.client, 'what'], ['3日以上止まっているもの', w.stuck, 'next']].forEach(function (g) {
      if (!g[1].length) return;
      c.appendChild(el('details', {class: 'work'}, el('summary', {text: g[0] + '　' + g[1].length + '件'}), rows(g[1], function (x) { return x[g[2]]; })));
    });
    if (w.notes.length) {
      var notes = el('ul', {class: 'whysteps'});
      w.notes.forEach(function (t) { notes.appendChild(el('li', {text: t})); });
      c.appendChild(el('details', {class: 'work'}, el('summary', {text: '気づいたこと　' + w.notes.length + '件'}), notes));
    }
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
    var mealCard = state.date === today ? mealTodayCard() : null;
    if (mealCard) frag.appendChild(mealCard);
    var whyCard = state.date === today ? whyTodayCard() : null;
    if (whyCard) frag.appendChild(whyCard);
    frag.appendChild(weatherCard(p));
    frag.appendChild(eventsCard(p));
    var work = workCard(p);
    if (work) frag.appendChild(work);
    frag.appendChild(newsCard(p));
    frag.appendChild(phrasesCard(p));
    frag.appendChild(challengeCard(p));
    return frag;
  }

  // ---------- 入力の小さな画面（予定・よく使う予定・日付選び で共用） ----------

  var dlg = null;

  function closeDialog() { if (dlg) { dlg.close(); dlg.remove(); dlg = null; } }

  // 今日・明日のボタンと、日付の入力欄。
  function dateField(value) {
    var today = store.today();
    var input = el('input', {type: 'date', id: 'f-date', 'aria-label': '日付', min: shiftDate(today, -1), max: shiftDate(today, 730)});
    input.value = value || '';
    var quick = el('div', {class: 'quick'});
    [['今日', today], ['明日', shiftDate(today, 1)], ['あさって', shiftDate(today, 2)]].forEach(function (q) {
      quick.appendChild(el('button', {type: 'button', class: 'btn2', text: q[0], onclick: function () { input.value = q[1]; }}));
    });
    return {node: el('div', null, el('label', {for: 'f-date', text: '日付'}), input, quick), input: input};
  }

  function openDialog(heading, body, actions, closeLabel) {
    closeDialog();
    var err = el('p', {class: 'err', role: 'alert'});
    var acts = el('div', {class: 'acts'});
    actions.forEach(function (a) {
      acts.appendChild(el('button', {type: 'button', class: a.kind || 'btn2', text: a.label, onclick: function () {
        var problem = a.run();
        if (problem) err.textContent = problem; else closeDialog();
      }}));
    });
    acts.appendChild(el('button', {type: 'button', class: 'btn2', text: closeLabel || 'やめる', onclick: closeDialog}));
    dlg = el('dialog', {class: 'dlg', 'aria-label': heading}, el('h2', {text: heading}));
    body.forEach(function (b) { if (b) dlg.appendChild(b); });
    dlg.appendChild(err); dlg.appendChild(acts);
    // Esc などで閉じられた時の片づけ。あとから開いた別の画面を消さないよう、自分かどうかを確かめる。
    var mine = dlg;
    mine.addEventListener('close', function () { mine.remove(); if (dlg === mine) dlg = null; });
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  // お知らせだけの小さな画面。
  function openNote(heading, text) {
    openDialog(heading, [el('p', {text: text})], [], '閉じる');
  }

  // 予定を入れる・直す画面。onSave(予定) を呼ぶ。onDelete があれば「消す」も出す。
  // opts.repeat … くり返しの欄を出す（新しく作る時だけ）。
  // opts.lockDate … 日付を変えさせない（くり返しの「すべての回」を直す時）。
  // opts.deleteNote … 「消す」を1回押した時に出す、何が消えるかの説明。
  function openEventForm(heading, init, onSave, onDelete, opts) {
    opts = opts || {};
    var t = el('input', {type: 'text', id: 'f-title', maxlength: '100', autocomplete: 'off'});
    t.value = init.title || '';
    var date = dateField(init.date);
    var allDay = el('input', {type: 'checkbox', id: 'f-allday'});
    allDay.checked = !!init.allDay;
    var start = el('input', {type: 'time', id: 'f-start', 'aria-label': '始まり'});
    var end = el('input', {type: 'time', id: 'f-end', 'aria-label': '終わり'});
    start.value = init.start || ''; end.value = init.end || '';
    var lens = el('div', {class: 'quick'});
    [[30, '30分'], [60, '1時間'], [120, '2時間']].forEach(function (l) {
      lens.appendChild(el('button', {type: 'button', class: 'btn2', text: l[1], onclick: function () {
        if (start.value) end.value = addMinutes(start.value, l[0]);
      }}));
    });
    var times = el('div', null, el('span', {class: 'flabel', text: '時刻'}),
      el('div', {class: 'times'}, start, '–', end), lens);
    function sync() { times.hidden = allDay.checked; }
    allDay.addEventListener('change', sync); sync();
    start.addEventListener('change', function () { if (start.value && (!end.value || end.value <= start.value)) end.value = addMinutes(start.value, 60); });
    var loc = el('input', {type: 'text', id: 'f-loc', maxlength: '100', autocomplete: 'off'});
    loc.value = init.location || '';

    // くり返し（新しく作る時だけ）
    var repeat = el('select', {id: 'f-repeat'});
    REPEATS.forEach(function (r) {
      var o = el('option', {value: r[0], text: r[1]});
      if (r[0] === (init.repeat || '')) o.selected = true;
      repeat.appendChild(o);
    });
    var until = el('input', {type: 'date', id: 'f-until', max: shiftDate(store.today(), 730)});
    until.value = init.until || '';
    var untilBox = el('div', null, el('label', {for: 'f-until', text: 'いつまで（空なら、ずっと）'}), until);
    function syncRepeat() { untilBox.hidden = !repeat.value; }
    repeat.addEventListener('change', syncRepeat); syncRepeat();
    var repeatBox = opts.repeat ? el('div', null, el('label', {for: 'f-repeat', text: 'くり返し'}), repeat, untilBox) : null;

    var actions = [{label: '決定', kind: 'btn', run: function () {
      var ev = {title: t.value.trim(), date: date.input.value, start: allDay.checked ? '' : start.value,
                end: allDay.checked ? '' : end.value, allDay: allDay.checked, location: loc.value.trim()};
      if (!ev.title) return '題名を入れてください';
      if (!ev.date) return '日付を選んでください';
      if (!ev.allDay && (!ev.start || !ev.end)) return '始まりと終わりの時刻を入れてください';
      if (!ev.allDay && ev.start >= ev.end) return '終わりを、始まりより後にしてください';
      if (opts.repeat && repeat.value) {
        var dow = new Date(ev.date + 'T00:00:00Z').getUTCDay();
        if (repeat.value === 'weekdays' && (dow === 0 || dow === 6)) return '「平日」の時は、最初の日を月〜金にしてください';
        if (until.value && until.value < ev.date) return '「いつまで」を、最初の日より後にしてください';
        ev.repeat = repeat.value; ev.until = until.value;
      }
      onSave(ev);
    }}];
    var armed = false;
    if (onDelete) actions.push({label: '消す', kind: 'btn danger', run: function () {
      // まちがって消さないよう、2回押して初めて消す。
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、' + (opts.deleteNote || 'この予定が') + '消えます'; }
      onDelete();
    }});
    openDialog(heading, [
      el('label', {for: 'f-title', text: '題名'}), t,
      opts.lockDate ? el('p', {class: 'status', text: 'すべての回の、題名・時刻・場所を変えます。日付は変わりません。'}) : date.node,
      el('label', {class: 'check'}, allDay, '終日'),
      times,
      repeatBox,
      el('label', {for: 'f-loc', text: '場所（なくてもよい）'}), loc
    ], actions);
    if (!init.title) t.focus();
  }

  // よく使う予定を足す・直す画面。
  function openPresetForm(index) {
    var init = index == null ? {title: '', start: '', minutes: 60, location: ''} : state.presets[index];
    var t = el('input', {type: 'text', id: 'p-title', maxlength: '100', autocomplete: 'off'});
    t.value = init.title;
    var allDay = el('input', {type: 'checkbox', id: 'p-allday'});
    allDay.checked = index != null && !init.start;
    var start = el('input', {type: 'time', id: 'p-start', 'aria-label': '始まり'});
    start.value = init.start || '';
    var len = el('select', {id: 'p-len', 'aria-label': '長さ'});
    [[30, '30分'], [60, '1時間'], [90, '1時間半'], [120, '2時間'], [180, '3時間']].forEach(function (l) {
      var o = el('option', {value: String(l[0]), text: l[1]});
      if (l[0] === init.minutes) o.selected = true;
      len.appendChild(o);
    });
    var times = el('div', null, el('span', {class: 'flabel', text: '始まりと長さ'}), el('div', {class: 'times'}, start, len));
    function sync() { times.hidden = allDay.checked; }
    allDay.addEventListener('change', sync); sync();
    var loc = el('input', {type: 'text', id: 'p-loc', maxlength: '100', autocomplete: 'off'});
    loc.value = init.location || '';

    function save(list) { state.presets = list; store.setPresets(list); render(); flush(); }
    var actions = [{label: '決定', kind: 'btn', run: function () {
      var p = {title: t.value.trim(), start: allDay.checked ? '' : start.value, minutes: Number(len.value), location: loc.value.trim()};
      if (!p.title) return '題名を入れてください';
      if (!allDay.checked && !p.start) return '始まりの時刻を入れてください';
      var list = state.presets.slice();
      if (index == null) list.push(p); else list[index] = p;
      if (list.length > 20) return 'よく使う予定は20個までです';
      save(list);
    }}];
    if (index != null) actions.push({label: '消す', kind: 'btn danger', run: function () {
      save(state.presets.filter(function (_, i) { return i !== index; }));
    }});
    openDialog(index == null ? 'よく使う予定を足す' : 'よく使う予定を直す', [
      el('label', {for: 'p-title', text: '題名'}), t,
      el('label', {class: 'check'}, allDay, '終日'),
      times,
      el('label', {for: 'p-loc', text: '場所（なくてもよい）'}), loc
    ], actions);
  }

  // よく使う予定を押した時：日付だけ選ぶ。
  function openPresetDate(p) {
    var date = dateField(shiftDate(store.today(), 1));
    openDialog(p.title + (p.start ? '　' + p.start + '–' + addMinutes(p.start, p.minutes) : '　終日'), [date.node], [
      {label: '一覧に足す', kind: 'btn', run: function () {
        if (!date.input.value) return '日付を選んでください';
        store.addDraft({title: p.title, date: date.input.value, start: p.start, end: p.start ? addMinutes(p.start, p.minutes) : '',
                        allDay: !p.start, location: p.location || ''});
        render();
      }}]);
  }

  // ---------- 予定 ----------

  function inputCard() {
    var ta = el('textarea', {'aria-label': '予定を言葉で入れる', maxlength: '500',
      placeholder: '例：明日15時 歯医者、土曜10時 美容室、来週どこかで散髪',
      oninput: function () { state.planText = ta.value; btn.disabled = !ta.value.trim(); }});
    ta.value = state.planText;
    var btn = el('button', {type: 'button', class: 'btn', text: '読み取る', disabled: !ta.value.trim(), onclick: function () {
      store.readText(ta.value.trim());
      state.planText = '';
      render();
      flush().then(render);
    }});
    var c = card('入れる', ta, el('div', {class: 'rowend'}, btn));
    c.classList.add('plan');
    if (store.waiting('parse')) {
      c.appendChild(el('p', {class: 'status', role: 'status', text: state.sending ? '読み取り中…' : 'つながったら読み取ります'}));
    }

    var chips = el('div', {class: 'chips' + (state.editPresets ? ' editing' : '')}, el('span', {class: 'lbl', text: 'よく使う'}));
    state.presets.forEach(function (p, i) {
      chips.appendChild(el('button', {type: 'button', class: 'chip2', text: p.title,
        'aria-label': p.title + (state.editPresets ? ' を直す' : ' を足す'),
        onclick: function () { if (state.editPresets) openPresetForm(i); else openPresetDate(p); }}));
    });
    chips.appendChild(el('button', {type: 'button', class: 'btn2', text: '＋', 'aria-label': 'よく使う予定を足す', onclick: function () { openPresetForm(null); }}));
    if (state.presets.length) {
      chips.appendChild(el('button', {type: 'button', class: 'btn2', 'aria-pressed': String(state.editPresets), text: '編集',
        onclick: function () { state.editPresets = !state.editPresets; render(); }}));
    }
    c.appendChild(chips);
    if (state.editPresets) c.appendChild(el('p', {class: 'status', text: '直したい予定を押してください'}));

    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '項目を選んで入れる', onclick: function () {
      openEventForm('予定を入れる', {date: store.today(), start: '', end: '', allDay: false},
        function (ev) { store.addDraft(ev); render(); }, null, {repeat: true});
    }}));
    return c;
  }

  function draftsCard() {
    var list = store.drafts();
    if (!list.length) return null;
    var c = card('確認（' + list.length + '件）');
    list.forEach(function (d) {
      var box = el('div', {class: 'draft'});
      var fixed = !d.candidates;
      if (fixed && !d.problem) box.appendChild(el('div', {class: 'when', text: dayLabel(d.date) + ' ' + timeLabel(d)}));
      box.appendChild(el('div', {class: 'what', text: d.title || '（題名なし）'}));
      if (d.location) box.appendChild(el('div', {class: 'when', text: d.location}));
      if (d.repeat) box.appendChild(el('div', {class: 'when', text: 'くり返し：' + repeatLabel(d)}));
      if (d.problem) box.appendChild(el('p', {class: 'warn', text: PROBLEMS[d.problem] + '。「直す」で入れてください'}));

      if (d.candidates && d.candidates.length) {
        var fs = el('fieldset', {class: 'cands'}, el('legend', {text: '空いている候補から選んでください'}));
        d.candidates.forEach(function (cand, i) {
          var radio = el('input', {type: 'radio', name: 'cand-' + d.id, onchange: function () { store.setDraft(d.id, {chosen: i}); render(); }});
          radio.checked = d.chosen === i;
          fs.appendChild(el('label', null, radio, dayLabel(cand.date) + ' ' + cand.start + '–' + cand.end));
        });
        box.appendChild(fs);
      }

      var ev = store.ready(d) ? store.eventOf(d) : null;
      var hit = ev ? store.clashes(ev, state.events) : [];
      if (hit.length) box.appendChild(el('p', {class: 'clash', text: '重なり：' + hit.join('、')}));

      box.appendChild(el('div', {class: 'rowend'},
        el('button', {type: 'button', class: 'btn2', text: '直す', 'aria-label': (d.title || '題名なし') + ' を直す', onclick: function () {
          var init = ev || {title: d.title, date: d.date, start: d.start, end: d.end, allDay: d.allDay, location: d.location,
                            repeat: d.repeat, until: d.until};
          openEventForm('予定を直す', init, function (next) {
            store.setDraft(d.id, Object.assign({}, next, {problem: null, candidates: null, chosen: null,
              repeat: next.repeat || null, until: next.repeat ? next.until : null}));
            render();
          }, null, {repeat: true});
        }}),
        el('button', {type: 'button', class: 'btn2', text: '外す', 'aria-label': (d.title || '題名なし') + ' を外す', onclick: function () { store.dropDraft(d.id); render(); }})));
      c.appendChild(box);
    });
    var n = list.filter(store.ready).length;
    c.appendChild(el('button', {type: 'button', class: 'btn wide', text: n + '件を登録する', disabled: n === 0, onclick: function () {
      store.register();
      state.events = store.savedEvents();
      render();
      flush().then(render);
    }}));
    return c;
  }

  function upcomingCard() {
    var c = card('これからの予定');
    var list = state.events;
    if (!list) {
      c.appendChild(el('p', {class: 'none', text: state.eventsError ? (MESSAGES[state.eventsError] || MESSAGES.offline) : '読み込み中…'}));
      return c;
    }
    var waiting = store.waiting('add') + store.waiting('update') + store.waiting('delete');
    if (waiting) c.appendChild(el('p', {class: 'status', role: 'status', text: state.sending ? 'カレンダーに送っています…' : 'つながったらカレンダーに送ります（' + waiting + '件）'}));
    else if (state.eventsFrom === 'cache') c.appendChild(el('p', {class: 'status', text: '保存済みを表示中'}));
    if (!list.length) { c.appendChild(el('p', {class: 'none', text: '30日先まで予定はありません'})); return c; }

    var today = store.today(), last = null;
    list.forEach(function (e) {
      if (e.date !== last) {
        c.appendChild(el('p', {class: 'daylbl', text: (e.date === today ? '今日 ' : e.date === shiftDate(today, 1) ? '明日 ' : '') + dayLabel(e.date)}));
        last = e.date;
      }
      var local = String(e.key).indexOf('local:') === 0;
      c.appendChild(el('button', {type: 'button', class: 'evbtn',
        'aria-label': dayLabel(e.date) + ' ' + timeLabel(e) + ' ' + e.title + (e.editable ? ' を直す' : ''),
        onclick: function () { openEvent(e, local); }},
        el('span', {class: 'time', text: timeLabel(e)}),
        el('span', null, e.title,
          e.location ? el('span', {class: 'place', text: e.location}) : null,
          local ? el('span', {class: 'lock', text: '送信待ち'}) : !e.editable ? el('span', {class: 'lock', text: '見るだけ'})
            : e.series ? el('span', {class: 'lock', text: 'くり返し'}) : null)));
    });
    return c;
  }

  function applied() { state.events = store.savedEvents(); render(); flush().then(render); }

  // これからの予定を押した時。
  function openEvent(e, local) {
    if (local) { openNote('送信待ちの予定です', 'いまカレンダーに送っているところです。少し待ってから直してください。'); return; }
    if (!e.editable) { openNote('見るだけの予定です', '祝日・誕生日などの読むだけの予定か、日をまたぐ予定です。Google カレンダーで直してください。'); return; }
    function one() {
      openEventForm(e.series ? 'この回だけ直す' : '予定を直す', e,
        function (next) { store.change(e.key, next); applied(); },
        function () { store.remove(e.key); applied(); },
        {deleteNote: e.series ? 'この回だけが' : 'この予定が'});
    }
    if (!e.series) { one(); return; }
    // くり返しの予定は、まず範囲を選ぶ。
    openDialog('くり返しの予定です', [el('p', {text: '「' + e.title + '」のどこを変えますか？'})], [
      {label: 'この回だけ', kind: 'btn', run: function () { setTimeout(one, 0); }},
      {label: 'すべての回', run: function () {
        setTimeout(function () {
          openEventForm('すべての回を直す', e,
            function (next) { store.change(e.key, next, {seriesKey: e.seriesKey}); applied(); },
            function () { store.remove(e.key, {seriesKey: e.seriesKey}); applied(); },
            {lockDate: true, deleteNote: 'すべての回が'});
        }, 0);
      }}]);
  }

  function planView() {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: '予定'})));
    if (!store.config()) { frag.appendChild(el('p', {class: 'msg', text: MESSAGES.config})); return frag; }
    frag.appendChild(memoCard());
    frag.appendChild(inputCard());
    var d = draftsCard();
    if (d) frag.appendChild(d);
    frag.appendChild(upcomingCard());
    return frag;
  }

  // ---------- スケジュール ----------

  function hours(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return (h ? h + '時間' : '') + (m || !h ? m + '分' : '');
  }

  function newId() { return crypto.randomUUID().replace(/-/g, '').slice(0, 16); }

  function loadDay() {
    var today = store.today();
    loadDrill();
    state.day = {data: store.savedDay(today), from: null, error: null, loading: true};
    render();
    return store.day(today).then(function (r) {
      state.day = {data: r.data || state.day.data, from: r.from || null, error: r.data ? null : r.error, loading: false};
      if (state.tab === 'schedule') render();
    });
  }

  function replan() {
    state.replanning = true; state.dayNote = '';
    render();
    return store.replan().then(function (r) {
      state.replanning = false;
      if (r.data) state.day = {data: r.data, from: 'net', error: null, loading: false};
      else state.dayNote = r.error === 'offline' ? '電波がないため、作り直せませんでした' : '作り直せませんでした';
      if (state.tab === 'schedule') render();
    });
  }

  // 設定を取ってきて、fn で書きかえて保存する。うまくいったら時間割を作り直す。
  function changeSettings(fn, thenReplan) {
    return store.settings().then(function (r) {
      if (!r.config || r.from !== 'net') { openNote('保存できません', '電波のある所で、もう一度やってください。'); return false; }
      var cfg = JSON.parse(JSON.stringify(r.config));
      fn(cfg);
      return store.saveSettings(cfg).then(function (res) {
        if (!res.ok) { openNote('保存できません', res.error === 'bad' ? '入れた内容に、使えない所があります。' : '電波のある所で、もう一度やってください。'); return false; }
        state.settings = cfg;
        if (thenReplan) return replan().then(function () { return true; });
        render();
        return true;
      });
    });
  }

  // 臨時タスクを、いくつでもまとめて足して、最後に1回だけ作り直す。
  function openTaskForm() {
    var rows = [], list = el('div', {class: 'trows'});
    function addRow() {
      var k = rows.length + 1;
      var name = el('input', {type: 'text', maxlength: '100', autocomplete: 'off', 'aria-label': k + '件目のやること', placeholder: 'やること'});
      var len = el('select', {'aria-label': k + '件目のかかる時間'});
      [15, 30, 45, 60, 90, 120, 180, 240].forEach(function (m) {
        var o = el('option', {value: String(m), text: hours(m)});
        if (m === 30) o.selected = true;
        len.appendChild(o);
      });
      var due = el('input', {type: 'date', min: store.today(), 'aria-label': k + '件目の期限（なくてもよい）'});
      rows.push({name: name, len: len, due: due});
      list.appendChild(el('div', {class: 'trowin'}, el('span', {class: 'flabel', text: k + '件目'}), name,
        el('div', {class: 'two'}, len, due)));
      name.focus();
    }
    addRow();
    openDialog('臨時タスクを足す', [
      list,
      el('p', {class: 'lock', text: '期限は、なくてもかまいません。'}),
      el('button', {type: 'button', class: 'btn2 wide', text: '＋ もう1つ', onclick: addRow})
    ], [{label: '足して作り直す', kind: 'btn', run: function () {
      var tasks = rows.filter(function (r) { return r.name.value.trim(); }).map(function (r) {
        return {id: newId(), name: r.name.value.trim(), minutes: Number(r.len.value), due: r.due.value};
      });
      if (!tasks.length) return 'やることを1つ以上入れてください';
      changeSettings(function (cfg) { cfg.tasks = cfg.tasks.concat(tasks); }, true);
    }}]);
    rows[0].name.focus();
  }

  function remindersCard(d) {
    if (!d.reminders.length) return null;
    var c = card('今日の知らせ');
    d.reminders.forEach(function (r) {
      c.appendChild(el('div', {class: 'ev'}, el('span', {class: 'time', text: r.time || '—'}), el('span', {text: r.title})));
    });
    return c;
  }

  function blocksCard(d) {
    var c = card('時間割'), s = d.schedule, nowHm = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
    if (!s.blocks.length) c.appendChild(el('p', {class: 'none', text: '今日は何も入っていません'}));
    s.blocks.forEach(function (b) {
      var done = !!s.ticks[b.id];
      var box = b.check ? el('input', {type: 'checkbox', 'aria-label': b.start + ' ' + b.title + ' をやった', onchange: function () {
        store.tick(d.date, b.id, box.checked);
        state.day.data = store.savedDay(d.date);
        render(); flush();
      }}) : null;
      if (box) box.checked = done;
      var cls = 'blk' + (b.kind === 'event' ? ' fixed' : '') + (done ? ' done' : '') + (!done && b.end <= nowHm ? ' past' : '');
      c.appendChild(el('label', {class: cls},
        el('span', {class: 'time', text: b.start + '–' + b.end}),
        el('span', {class: 'tick'}, box),
        el('span', {class: 'what'}, b.title, b.kind === 'event' ? el('span', {class: 'lock', text: '予定'}) : el('span', {class: 'lock', text: hours(b.minutes)}),
          b.note ? el('span', {class: 'note', text: b.note}) : null)));
    });
    c.appendChild(el('p', {class: s.unplaced.length ? 'warnline' : 'status',
      text: '入りきらなかったもの：' + (s.unplaced.map(function (u) { return u.title + ' ' + hours(u.minutes); }).join('、') || 'なし')}));

    var open = d.tasks.filter(function (t) { return t.left > 0; });
    if (open.length) {
      c.appendChild(el('p', {class: 'daylbl', text: '臨時タスク'}));
      open.forEach(function (t) {
        c.appendChild(el('div', {class: 'trow'},
          el('span', null, t.name, el('span', {class: 'lock', text: '残り ' + hours(t.left) + (t.due ? '・' + dayLabel(t.due) + 'まで' : '')})),
          el('button', {type: 'button', class: 'btn2', text: '消す', 'aria-label': t.name + ' を消す', onclick: function () {
            openDialog('「' + t.name + '」を消しますか？', [], [{label: '消して作り直す', kind: 'btn danger', run: function () {
              changeSettings(function (cfg) { cfg.tasks = cfg.tasks.filter(function (x) { return x.id !== t.id; }); }, true);
            }}]);
          }})));
      });
    }
    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '臨時タスクを足す', onclick: openTaskForm}));
    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '長く続けるタスクを足す', onclick: function () { openLongForm(null); }}));
    return c;
  }

  function reviewCard(d) {
    var c = card('夜のふりかえり');
    if (!d.routines.length) { c.appendChild(el('p', {class: 'none', text: '今日、記録する習慣はありません'})); }
    var ticked = {};
    d.schedule.blocks.forEach(function (b) { if (d.schedule.ticks[b.id] && b.kind !== 'event') ticked[b.refId] = (ticked[b.refId] || 0) + b.minutes; });
    var draft = state.reviewDraft[d.date] || (state.reviewDraft[d.date] = {actual: {}, memo: null});
    var inputs = {};
    d.routines.forEach(function (r) {
      var saved = d.review && typeof d.review.actual[r.id] === 'number' ? d.review.actual[r.id] : null;
      var inp = el('input', {type: 'number', id: 'rv-' + r.id, min: '0', max: '1440', step: '5', inputmode: 'numeric', 'aria-label': r.name + ' の実際の分',
        oninput: function () { draft.actual[r.id] = inp.value; }});
      inp.value = draft.actual[r.id] != null ? draft.actual[r.id] : saved != null ? saved : (ticked[r.id] || 0); // 書きかけ → 記録済み → チェックの合計
      inputs[r.id] = inp;
      c.appendChild(el('div', {class: 'rvrow'}, el('label', {for: 'rv-' + r.id, text: r.name}),
        el('span', {class: 'rvin'}, '実際 ', inp, ' 分', el('span', {class: 'lock', text: '目標 ' + hours(r.target)}))));
    });
    var memo = el('textarea', {'aria-label': '今日のひとこと', maxlength: '500', placeholder: '今日のひとこと（なくてもよい）',
      oninput: function () { draft.memo = memo.value; }});
    memo.value = draft.memo != null ? draft.memo : (d.review ? d.review.memo : '');
    c.appendChild(memo);
    var err = el('p', {class: 'warnline', role: 'alert'});
    c.appendChild(el('div', {class: 'rowend'}, el('button', {type: 'button', class: 'btn', text: d.review ? '記録し直す' : '記録する', onclick: function () {
      var actual = {}, bad = false;
      Object.keys(inputs).forEach(function (id) {
        var v = Number(inputs[id].value);
        if (inputs[id].value === '' || !Number.isInteger(v) || v < 0 || v > 1440) bad = true;
        actual[id] = v;
      });
      if (bad) { err.textContent = '分は、0〜1440 の整数で入れてください'; return; }
      store.review(d.date, actual, memo.value.trim());
      delete state.reviewDraft[d.date];
      state.day.data = store.savedDay(d.date);
      render(); flush();
    }})));
    c.appendChild(err);
    if (d.review) c.appendChild(el('p', {class: 'status', role: 'status', text: '今日の分は記録済みです'}));
    return c;
  }

  function progressCard(d) {
    if (!d.progress.length) return null;
    var c = card('進み具合');
    d.progress.forEach(function (p) {
      var box = el('div', {class: 'prog'}, el('strong', {text: p.name}));
      if (p.until) box.appendChild(el('span', {class: 'lock', text: dayLabel(p.until) + 'まで・あと' + p.daysLeft + '日'}));
      if (p.total > 0) {
        box.appendChild(el('p', {text: p.done >= p.total ? '合計 ' + hours(p.total) + ' に届きました。おつかれさまでした'
          : '合計 ' + hours(p.total) + ' のうち ' + hours(p.done) + '（' + Math.round(p.done / p.total * 100) + '%）'}));
        if (p.done < p.total) box.appendChild(el('p', {class: 'status', text: paceText(p.minutes, p.until, p.total - p.done)}));
      }
      if (!(p.total > 0)) box.appendChild(el('p', {text: p.days ? '累計 ' + hours(p.done) + ' ／ 目標 ' + hours(p.goal) + '（' + Math.round(p.done / p.goal * 100) + '%）' : 'まだ記録がありません'}));
      if (p.debt > 0) box.appendChild(el('p', {class: 'warnline', text: '不足 ' + hours(p.debt) + ' → 1日 ' + Math.min(30, p.debt) + '分ずつ上乗せします'}));
      if (p.missing) box.appendChild(el('p', {class: 'status', text: '記録のない日が ' + p.missing + '日あります（不足には数えていません）'}));
      c.appendChild(box);
    });
    return c;
  }

  function scheduleView() {
    var frag = document.createDocumentFragment(), st = state.day, today = store.today();
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: dayLabel(today) + ' のスケジュール'})));
    if (!store.config()) { frag.appendChild(el('p', {class: 'msg', text: MESSAGES.config})); return frag; }
    if (canPin() && !pinOn() && store.pref('pin') !== false) frag.appendChild(pinCard());
    var d = st.data;
    if (!d || d.date !== today) {
      var why = {auth: MESSAGES.auth, none: '今日の時間割はまだありません', offline: MESSAGES.offline};
      frag.appendChild(el('p', {class: 'msg', text: st.loading ? '読み込み中…' : why[st.error] || MESSAGES.offline}));
      return frag;
    }
    frag.appendChild(el('div', {class: 'rowend top'},
      st.from === 'cache' ? el('span', {class: 'status', text: '保存済みを表示中'}) : null,
      el('button', {type: 'button', class: 'btn2', text: state.replanning ? '作り直し中…' : '今から作り直す', disabled: !!state.replanning, onclick: replan})));
    if (state.dayNote) frag.appendChild(el('p', {class: 'warnline', role: 'alert', text: state.dayNote}));
    var r = remindersCard(d);
    if (r) frag.appendChild(r);
    frag.appendChild(blocksCard(d));
    frag.appendChild(reviewCard(d));
    frag.appendChild(drillCard());
    var p = progressCard(d);
    if (p) frag.appendChild(p);
    return frag;
  }

  // ---------- 設定：1日の時間・習慣・知らせ ----------

  var REMINDER_REPEATS = [['', '1回だけ']].concat(REPEATS.slice(1));

  function loadSettings() {
    state.settings = store.savedSettings();
    return store.settings().then(function (r) {
      if (r.config) state.settings = r.config;
      state.settingsFrom = r.from || null;
      if (state.tab === 'settings' && !dlg && !state.typing) render();
    });
    store.ledger().then(function (r) {   // 家計簿の設定も、新しいものを取っておく
      if (r.data) state.money = {data: r.data, from: r.from || null, error: null, loading: false};
      if (state.tab === 'settings' && !dlg && !state.typing) render();
    });
  }

  function timeInput(id, value, label) {
    var i = el('input', {type: 'time', id: id, 'aria-label': label});
    i.value = value || '';
    return i;
  }

  function dayCard(cfg) {
    var d = cfg.day;
    var wake = timeInput('d-wake', d.wake, '起きる時刻'), sleep = timeInput('d-sleep', d.sleep, '寝る時刻');
    var review = timeInput('d-review', d.reviewAt, 'ふりかえりの通知');
    var sf = timeInput('d-sf', d.slotFrom, '予定を入れてよい時間帯の始まり'), stt = timeInput('d-st', d.slotTo, '予定を入れてよい時間帯の終わり');
    var err = el('p', {class: 'warnline', role: 'alert'});
    var c = card('1日の時間',
      el('div', {class: 'frow'}, el('label', {for: 'd-wake', text: '起きる'}), wake, el('label', {for: 'd-sleep', text: '寝る'}), sleep),
      el('div', {class: 'frow'}, el('label', {for: 'd-review', text: 'ふりかえりの通知'}), review),
      el('div', {class: 'frow'}, el('span', {class: 'flabel2', text: '空きを探す時間帯'}), sf, '–', stt),
      el('div', {class: 'rowend'}, el('button', {type: 'button', class: 'btn', text: '保存', onclick: function () {
        if (!wake.value || !sleep.value || wake.value >= sleep.value) { err.textContent = '寝る時刻を、起きる時刻より後にしてください'; return; }
        if (!sf.value || !stt.value || sf.value >= stt.value) { err.textContent = '時間帯の終わりを、始まりより後にしてください'; return; }
        err.textContent = '';
        changeSettings(function (x) {
          x.day.wake = wake.value; x.day.sleep = sleep.value; x.day.reviewAt = review.value; x.day.slotFrom = sf.value; x.day.slotTo = stt.value;
          x.day.late = Math.min(x.day.late, 1440 - (Number(sleep.value.slice(0, 2)) * 60 + Number(sleep.value.slice(3))));
        }).then(function (ok) { if (ok) openNote('保存しました', '今日の時間割に反映するには、スケジュールのページで「今から作り直す」を押してください。'); });
      }})), err);
    return c;
  }

  function routineSummary(r) {
    var same = r.minutes.every(function (m) { return m === r.minutes[0]; });
    var per = same ? '毎日 ' + hours(r.minutes[0]) : r.minutes.map(function (m, i) { return WEEK[i] + (m ? hours(m) : '—'); }).join(' ');
    return (r.total > 0 ? '合計 ' + hours(r.total) + '・' : '') + per + (r.from ? '・' + r.from + '–' + r.to : '') + (r.split ? '・分けてよい' : '') + (r.from && !r.track && r.overlap ? '・予定と重ねてよい' : '') + (r.until ? '・' + dayLabel(r.until) + 'まで' : '');
  }

  // 曜日ごとの分の入力欄（日曜から）。
  function weekInputs(minutes) {
    var inputs = minutes.map(function (m, i) {
      var inp = el('input', {type: 'number', min: '0', max: '720', step: '5', inputmode: 'numeric', 'aria-label': WEEK[i] + '曜の分'});
      inp.value = m;
      return inp;
    });
    var node = el('div', {class: 'wk'});
    inputs.forEach(function (inp, i) { node.appendChild(el('label', null, el('span', {text: WEEK[i]}), inp)); });
    return {inputs: inputs, node: node};
  }

  // 終わる見込みのひとこと。left は残りの分。
  function paceText(minutes, until, left) {
    var p = createStore.pace(minutes, store.today(), until, left);
    if (!p.finish) return 'このペースでは終わりません。曜日ごとの分を増やしてください';
    if (p.short > 0) return 'このペースだと ' + dayLabel(p.finish) + ' に終わる見込み。期限までに ' + hours(p.short) + ' 足りません';
    return 'このペースで ' + dayLabel(p.finish) + ' に終わる見込み';
  }

  // 長く続けるタスク（合計の時間がある、記録する習慣）を足す・直す。index は設定の習慣の番号。
  function openLongForm(index) {
    var cfg = state.settings, init = index == null
      ? {id: newId(), name: '', minutes: [0, 60, 0, 60, 0, 60, 0], from: '', to: '', split: true, until: '', track: true, overlap: false, items: '', total: 1200}
      : cfg.routines[index];
    var name = el('input', {type: 'text', id: 'l-name', maxlength: '50', autocomplete: 'off', placeholder: '例：簿記の勉強'});
    name.value = init.name;
    var total = el('input', {type: 'number', id: 'l-total', min: '0.5', max: '1600', step: '0.5', inputmode: 'decimal'});
    total.value = init.total / 60;
    var wk = weekInputs(init.minutes);
    var until = el('input', {type: 'date', id: 'l-until', min: store.today()}); until.value = init.until || '';
    var split = el('input', {type: 'checkbox', id: 'l-split'}); split.checked = init.split;
    var note = el('p', {class: 'status', 'aria-live': 'polite'});
    function read() {
      return {mins: wk.inputs.map(function (i) { return Number(i.value); }), total: Math.round(Number(total.value) * 60)};
    }
    function sync() {
      var v = read();
      note.textContent = v.total > 0 && v.mins.every(function (m) { return Number.isInteger(m) && m >= 0; }) ? paceText(v.mins, until.value, v.total) : '';
    }
    [total, until].concat(wk.inputs).forEach(function (i) { i.addEventListener('input', sync); });
    sync();
    var actions = [{label: index == null ? '足して作り直す' : '決定', kind: 'btn', run: function () {
      var v = read(), n = name.value.trim();
      if (!n) return 'やることを入れてください';
      if (!(v.total >= 30 && v.total <= 100000) || Number(total.value) * 2 % 1 !== 0) return '合計の時間は、0.5 時間きざみで入れてください（0.5 以上）';
      if (v.mins.some(function (m, i) { return wk.inputs[i].value === '' || !Number.isInteger(m) || m < 0 || m > 720; })) return '分は、0〜720 の整数で入れてください';
      if (v.mins.every(function (m) { return m === 0; })) return 'やる曜日を、1つ以上入れてください';
      if (!until.value) return 'いつまでやるかを入れてください';
      var r = {id: init.id, name: n, minutes: v.mins, from: '', to: '', split: split.checked, until: until.value, track: true, overlap: false, items: init.items || '', total: v.total};
      changeSettings(function (x) { if (index == null) x.routines.push(r); else x.routines[index] = r; }, index == null);
    }}];
    var armed = false;
    if (index != null) actions.push({label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、このタスクが消えます（これまでの記録は残ります）'; }
      changeSettings(function (x) { x.routines.splice(index, 1); });
    }});
    openDialog(index == null ? '長く続けるタスクを足す' : '長く続けるタスクを直す', [
      el('label', {for: 'l-name', text: 'やること'}), name,
      el('label', {for: 'l-total', text: '合計の時間（時間）'}), total,
      el('span', {class: 'flabel', text: 'ペース：曜日ごとの分。やらない曜日は 0'}), wk.node,
      el('label', {for: 'l-until', text: 'いつまで'}), until,
      el('label', {class: 'check'}, split, '分けて入れてよい（1回30〜90分）'),
      note
    ], actions);
    if (index == null) name.focus();
  }

  function openRoutineForm(index) {
    if (index != null && state.settings.routines[index].total > 0) return openLongForm(index);
    var cfg = state.settings, init = index == null
      ? {id: newId(), name: '', minutes: [30, 30, 30, 30, 30, 30, 30], from: '', to: '', split: false, until: '', track: true, overlap: false, items: ''} : cfg.routines[index];
    var name = el('input', {type: 'text', id: 'r-name', maxlength: '50', autocomplete: 'off'});
    name.value = init.name;
    var wk = weekInputs(init.minutes), mins = wk.inputs, week = wk.node;
    var windowed = el('input', {type: 'checkbox', id: 'r-win'});
    windowed.checked = !!init.from;
    var from = timeInput('r-from', init.from, '時間帯の始まり'), to = timeInput('r-to', init.to, '時間帯の終わり');
    var win = el('div', {class: 'times'}, from, '–', to);
    var split = el('input', {type: 'checkbox', id: 'r-split'}); split.checked = init.split;
    var track = el('input', {type: 'checkbox', id: 'r-track'}); track.checked = init.track;
    var overlap = el('input', {type: 'checkbox', id: 'r-overlap'});
    overlap.checked = init.overlap === true;
    var overlapRow = el('label', {class: 'check'}, overlap, 'カレンダーの予定と重なってよい（ふだんは外したまま）');
    var items = el('input', {type: 'text', id: 'r-items', maxlength: '100', autocomplete: 'off', placeholder: '例：朝食・歯磨き・洗顔・着替え'});
    items.value = init.items || '';
    function sync() { win.hidden = !windowed.checked; overlapRow.hidden = !windowed.checked || track.checked; }
    windowed.addEventListener('change', sync); track.addEventListener('change', sync); sync();
    var until = el('input', {type: 'date', id: 'r-until'}); until.value = init.until || '';

    var actions = [{label: '決定', kind: 'btn', run: function () {
      var r = {id: init.id, name: name.value.trim(), minutes: mins.map(function (i) { return Number(i.value); }),
               from: windowed.checked ? from.value : '', to: windowed.checked ? to.value : '', split: split.checked, until: until.value, track: track.checked,
               overlap: windowed.checked && !track.checked && overlap.checked, items: items.value.trim(), total: 0};
      if (!r.name) return '名前を入れてください';
      if (r.minutes.some(function (m, i) { return mins[i].value === '' || !Number.isInteger(m) || m < 0 || m > 720; })) return '分は、0〜720 の整数で入れてください';
      if (windowed.checked) {
        if (!r.from || !r.to || r.from >= r.to) return '時間帯の終わりを、始まりより後にしてください';
        var room = (Number(r.to.slice(0, 2)) * 60 + Number(r.to.slice(3))) - (Number(r.from.slice(0, 2)) * 60 + Number(r.from.slice(3)));
        if (Math.max.apply(null, r.minutes) > room) return '時間帯より長い時間は入れられません';
      }
      changeSettings(function (x) { if (index == null) x.routines.push(r); else x.routines[index] = r; });
    }}];
    var armed = false;
    if (index != null) actions.push({label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、この習慣が消えます（これまでの記録は残ります）'; }
      changeSettings(function (x) { x.routines.splice(index, 1); });
    }});
    openDialog(index == null ? '習慣を足す' : '習慣を直す', [
      el('label', {for: 'r-name', text: '名前'}), name,
      el('span', {class: 'flabel', text: '1日の時間（分）。やらない曜日は 0'}), week,
      el('label', {for: 'r-items', text: '中身（空でもよい。時間割に添えて出す）'}), items,
      el('label', {class: 'check'}, windowed, '時間帯を決める'), win,
      el('label', {class: 'check'}, split, '分けて入れてよい（1回30〜90分）'),
      el('label', {class: 'check'}, track, 'やった時間を記録する'),
      overlapRow,
      el('label', {for: 'r-until', text: 'いつまで（空なら、ずっと）'}), until
    ], actions);
  }

  function reminderSummary(r) {
    var name = REMINDER_REPEATS.filter(function (x) { return x[0] === r.repeat; })[0];
    return (name ? name[1] : '') + '・' + dayLabel(r.date) + (r.repeat ? 'から' : '') + (r.time ? '・' + r.time + ' に通知' : '') + (r.until ? '・' + dayLabel(r.until) + 'まで' : '');
  }

  function openReminderForm(index) {
    var cfg = state.settings, init = index == null ? {id: newId(), title: '', repeat: 'weekly', date: store.today(), time: '', until: ''} : cfg.reminders[index];
    var t = el('input', {type: 'text', id: 'm-title', maxlength: '100', autocomplete: 'off'}); t.value = init.title;
    var rep = el('select', {id: 'm-rep'});
    REMINDER_REPEATS.forEach(function (x) { var o = el('option', {value: x[0], text: x[1]}); if (x[0] === init.repeat) o.selected = true; rep.appendChild(o); });
    var date = el('input', {type: 'date', id: 'm-date'}); date.value = init.date;
    var time = timeInput('m-time', init.time, '通知する時刻');
    var until = el('input', {type: 'date', id: 'm-until'}); until.value = init.until || '';
    var actions = [{label: '決定', kind: 'btn', run: function () {
      var r = {id: init.id, title: t.value.trim(), repeat: rep.value, date: date.value, time: time.value, until: rep.value ? until.value : ''};
      if (!r.title) return '知らせる内容を入れてください';
      if (!r.date) return '最初の日を選んでください';
      if (r.until && r.until < r.date) return '「いつまで」を、最初の日より後にしてください';
      changeSettings(function (x) { if (index == null) x.reminders.push(r); else x.reminders[index] = r; })
        .then(function (ok) { if (ok && state.tab === 'schedule') loadDay(); });
    }}];
    var armed = false;
    if (index != null) actions.push({label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、この知らせが消えます（今日の分の通知は、もう予約済みなら届きます）'; }
      changeSettings(function (x) { x.reminders.splice(index, 1); });
    }});
    openDialog(index == null ? '知らせを足す' : '知らせを直す', [
      el('label', {for: 'm-title', text: '知らせる内容'}), t,
      el('label', {for: 'm-rep', text: 'くり返し'}), rep,
      el('label', {for: 'm-date', text: '最初の日'}), date,
      el('label', {for: 'm-time', text: '通知する時刻（空なら、ページに出すだけ）'}), time,
      el('label', {for: 'm-until', text: 'いつまで（空なら、ずっと）'}), until
    ], actions);
  }

  function listCard(title, items, summary, onOpen, addLabel, nameOf) {
    var c = card(title);
    if (!items.length) c.appendChild(el('p', {class: 'none', text: 'まだありません'}));
    items.forEach(function (it, i) {
      c.appendChild(el('button', {type: 'button', class: 'setrow', 'aria-label': nameOf(it) + ' を直す', onclick: function () { onOpen(i); }},
        el('strong', {text: nameOf(it)}), el('span', {class: 'lock', text: summary(it)})));
    });
    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: addLabel, onclick: function () { onOpen(null); }}));
    return c;
  }

  function daySettings() {
    var frag = document.createDocumentFragment(), cfg = state.settings;
    if (!store.config()) return frag;
    if (!cfg) { frag.appendChild(card('スケジュールの設定', el('p', {class: 'none', text: '読み込み中…（電波のある所で開いてください）'}))); return frag; }
    if (state.settingsFrom === 'cache') frag.appendChild(el('span', {class: 'badge', text: '保存済みを表示中（変えるには電波が要ります）'}));
    frag.appendChild(dayCard(cfg));
    frag.appendChild(listCard('習慣', cfg.routines, routineSummary, openRoutineForm, '習慣を足す', function (r) { return r.name; }));
    frag.appendChild(listCard('くり返しの知らせ', cfg.reminders, reminderSummary, openReminderForm, '知らせを足す', function (r) { return r.title; }));
    return frag;
  }

  // ---------- メモ（予定のページの上） ----------

  function loadMemo() {
    state.memo = store.savedMemo();
    return store.memo().then(function (r) {
      if (r.memo && !state.memoTyping) { state.memo = r.memo; if (state.tab === 'plan' && !dlg) render(); }
    });
  }

  function saveMemo(list) {
    state.memo = list;
    store.setMemo(list);
    render();
    store.flush();
  }

  function memoCard() {
    var list = state.memo || [], c = card('メモ');
    var input = el('input', {type: 'text', maxlength: '100', autocomplete: 'off', 'aria-label': 'メモに足すこと', placeholder: '例：牛乳・電池'});
    input.value = state.memoText || '';
    input.addEventListener('input', function () { state.memoText = input.value; });
    function add() {
      var t = input.value.trim();
      if (!t) return;
      // 「、」や改行で区切れば、いくつも一度に足せる
      var items = t.split(/[、,，\n]+/).map(function (x) { return x.trim(); }).filter(Boolean).map(function (x, i) {
        return {id: newId(), text: x.slice(0, 100), done: false, at: Date.now() + i};
      });
      state.memoText = '';
      saveMemo(items.concat(list));
    }
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } });
    c.appendChild(el('div', {class: 'memoin'}, input, el('button', {type: 'button', class: 'btn', text: '足す', onclick: add})));
    var open = list.filter(function (m) { return !m.done; }), done = list.filter(function (m) { return m.done; });
    if (!list.length) c.appendChild(el('p', {class: 'none', text: '買う物・やることを書いておけます'}));
    open.concat(done).forEach(function (m) {
      var box = el('input', {type: 'checkbox', 'aria-label': m.text + ' を済みにする', onchange: function () {
        saveMemo(list.map(function (x) { return x.id === m.id ? Object.assign({}, x, {done: box.checked}) : x; }));
      }});
      box.checked = m.done;
      c.appendChild(el('label', {class: 'memo' + (m.done ? ' done' : '')}, box, el('span', {text: m.text})));
    });
    if (done.length) c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '済みの ' + done.length + '件を消す', onclick: function () {
      saveMemo(list.filter(function (x) { return !x.done; }));
    }}));
    return c;
  }

  // ---------- 英語の復習（ふりかえりの横） ----------

  function loadDrill() {
    state.drill = store.savedDrill();
    return store.drill().then(function (r) {
      if (r.drill) { state.drill = r.drill; if (state.tab === 'schedule' && !dlg) render(); }
    });
  }

  function drillCard() {
    var d = state.drill, c = card('復習');
    if (!d) { c.appendChild(el('p', {class: 'none', text: '読み込み中…'})); return c; }
    var x = d.items[0];
    if (!x) {
      c.appendChild(el('p', {class: 'none', text: d.answered ? '今日の復習は終わりです（' + d.answered + '問）' : '今日の復習はありません（朝刊の次の日から出ます）'}));
      return c;
    }
    c.appendChild(el('p', {class: 'lock', text: (x.kind === 'why' ? 'なぜ' : x.kind === 'phrase' ? 'フレーズ' : '英作文') + '・残り ' + d.items.length + '問'}));
    c.appendChild(el('p', {class: 'dq', text: x.prompt}));
    if (x.scene) c.appendChild(el('p', {class: 'lock', text: (x.kind === 'why' ? '元のなぜ：' : '') + x.scene}));
    if (state.drillShown !== x.id) {
      c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '答えを見る', onclick: function () { state.drillShown = x.id; render(); }}));
      return c;
    }
    c.appendChild(el('p', {class: 'da', text: x.answer}));
    if (x.example) c.appendChild(el('p', {class: 'lock', text: x.example}));
    function answer(ok) {
      store.drillAnswer(x.id, ok);
      state.drill = store.savedDrill() || {items: d.items.slice(1), answered: (d.answered || 0) + 1};
      state.drillShown = null;
      render();
      store.flush();
    }
    c.appendChild(el('div', {class: 'two'},
      el('button', {type: 'button', class: 'btn2', text: '忘れてた', onclick: function () { answer(false); }}),
      el('button', {type: 'button', class: 'btn', text: '覚えてた', onclick: function () { answer(true); }})));
    return c;
  }

  // ---------- レシート（家計簿の記録） ----------

  // 写真を長い辺 1280px の JPEG に小さくして、base64 にする。
  function shrinkImage(file) {
    return new Promise(function (ok, ng) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var k = Math.min(1, 1280 / Math.max(img.width, img.height)), cv = document.createElement('canvas');
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        ok(cv.toDataURL('image/jpeg', 0.75).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); ng(new Error('image')); };
      img.src = url;
    });
  }

  function receiptButton(d) {
    var pick = el('input', {type: 'file', accept: 'image/*', capture: 'environment', class: 'hide', 'aria-label': 'レシートの写真'});
    pick.addEventListener('change', function () {
      var f = pick.files && pick.files[0];
      if (!f) return;
      d.note = 'レシートを読み取っています…'; state.receiptBusy = true; render();
      shrinkImage(f).then(function (b64) { return store.receipt(b64, 'image/jpeg'); }).then(function (r) {
        state.receiptBusy = false;
        if (!r.draft) { d.note = '!' + (r.error === 'offline' ? '電波がないため、読み取れませんでした' : '読み取れませんでした。手で入れてください'); render(); return; }
        d.kind = 'out';
        if (r.draft.amount) d.amount = String(r.draft.amount);
        if (r.draft.cat) d.cat = r.draft.cat;
        d.memo = r.draft.memo || d.memo; d.date = r.draft.date || d.date;
        d.note = '読み取りました。中身を確かめて「記録する」を押してください' + (r.draft.amount ? '' : '（金額は読めませんでした）');
        render();
      }).catch(function () { state.receiptBusy = false; d.note = '!写真を開けませんでした'; render(); });
    });
    return el('label', {class: 'btn2 wide receipt' + (state.receiptBusy ? ' busy' : '')}, pick, state.receiptBusy ? '読み取り中…' : '📷 レシートを撮って入れる');
  }

  // ---------- 家計簿 ----------

  var KIND_LABELS = [['out', '支出'], ['in', '収入'], ['move', '振替']];

  function yen(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('ja-JP') + '円'; }

  function loadMoney() {
    state.money = {data: store.savedLedger(), from: null, error: null, loading: true};
    render();
    return store.ledger().then(function (r) {
      state.money = {data: r.data || state.money.data, from: r.from || null, error: r.data ? null : r.error, loading: false};
      if (state.tab === 'money' && !dlg) render();
    });
  }

  function moneyAccounts(type) {
    var d = state.money.data;
    return d ? d.config.accounts.filter(function (a) { return a.type === type && !a.hidden; }) : [];
  }
  function accountName(id) {
    if (id === 'equity') return '元入金';
    var a = state.money.data && state.money.data.config.accounts.filter(function (x) { return x.id === id; })[0];
    return a ? a.name : '（消した勘定）';
  }
  function accountType(id) {
    var a = state.money.data && state.money.data.config.accounts.filter(function (x) { return x.id === id; })[0];
    return a ? a.type : id === 'equity' ? 'equity' : '';
  }

  function selectOf(id, label, list, value) {
    var s = el('select', {id: id, 'aria-label': label});
    list.forEach(function (a) {
      var o = el('option', {value: a.id, text: a.name + (a.type === 'card' ? '（カード）' : '')});
      if (a.id === value) o.selected = true;
      s.appendChild(o);
    });
    return s;
  }

  // 金額の欄。全角の数字やカンマも受け付ける。
  function readYen(text) {
    var t = String(text || '').replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/[,，円\s]/g, '');
    if (!/^\d{1,9}$/.test(t)) return null;
    var n = Number(t);
    return n >= 1 && n <= 100000000 ? n : null;
  }

  function moneyDraft() {
    var d = state.moneyDraft;
    if (!d) d = state.moneyDraft = {kind: 'out', amount: '', cat: '', pay: store.pref('pay') || '', inCat: '', to: store.pref('to') || '', from: '', moveTo: '', date: '', memo: '', note: ''};
    return d;
  }

  function entryCard() {
    var d = moneyDraft(), c = card('記録する'), today = store.today();
    var seg = el('div', {class: 'seg', role: 'group', 'aria-label': '記録の種類'});
    KIND_LABELS.forEach(function (k) {
      seg.appendChild(el('button', {type: 'button', 'aria-pressed': d.kind === k[0] ? 'true' : 'false', text: k[1], onclick: function () { d.kind = k[0]; d.note = ''; render(); }}));
    });
    c.appendChild(seg);
    if (d.kind === 'out') c.appendChild(receiptButton(d));
    var amount = el('input', {type: 'text', inputmode: 'numeric', class: 'yen', 'aria-label': '金額', placeholder: '0', autocomplete: 'off',
      oninput: function () { d.amount = amount.value; }});
    amount.value = d.amount;
    c.appendChild(el('div', {class: 'yenrow'}, amount, el('span', {text: '円'})));

    function chips(list, key) {
      var box = el('div', {class: 'chips', role: 'group'});
      if (!list.some(function (a) { return a.id === d[key]; })) d[key] = '';
      list.forEach(function (a) {
        box.appendChild(el('button', {type: 'button', class: 'chip', 'aria-pressed': d[key] === a.id ? 'true' : 'false', text: a.name,
          onclick: function () { d[key] = a.id; render(); }}));
      });
      return box;
    }
    var payList = moneyAccounts('asset').concat(moneyAccounts('card')), assets = moneyAccounts('asset');
    if (d.kind === 'out') {
      c.appendChild(el('span', {class: 'flabel', text: '何に'}));
      c.appendChild(chips(moneyAccounts('expense'), 'cat'));
      if (!payList.some(function (a) { return a.id === d.pay; })) d.pay = payList.length ? payList[0].id : '';
      var pay = selectOf('mo-pay', '払い方', payList, d.pay);
      pay.addEventListener('change', function () { d.pay = pay.value; });
      c.appendChild(el('label', {for: 'mo-pay', text: '払い方'})); c.appendChild(pay);
    } else if (d.kind === 'in') {
      c.appendChild(el('span', {class: 'flabel', text: '何の収入'}));
      c.appendChild(chips(moneyAccounts('income'), 'inCat'));
      if (!assets.some(function (a) { return a.id === d.to; })) d.to = assets.length ? assets[0].id : '';
      var to = selectOf('mo-to', '入れた先', assets, d.to);
      to.addEventListener('change', function () { d.to = to.value; });
      c.appendChild(el('label', {for: 'mo-to', text: '入れた先'})); c.appendChild(to);
    } else {
      if (!assets.some(function (a) { return a.id === d.from; })) d.from = assets.length ? assets[0].id : '';
      if (!payList.some(function (a) { return a.id === d.moveTo; }) || d.moveTo === d.from) d.moveTo = (payList.filter(function (a) { return a.id !== d.from; })[0] || {}).id || '';
      var from = selectOf('mo-from', '出した所', assets, d.from), mto = selectOf('mo-mto', '入れた所', payList, d.moveTo);
      from.addEventListener('change', function () { d.from = from.value; });
      mto.addEventListener('change', function () { d.moveTo = mto.value; });
      c.appendChild(el('label', {for: 'mo-from', text: '出した所'})); c.appendChild(from);
      c.appendChild(el('label', {for: 'mo-mto', text: '入れた所（カードを選ぶと、カードの支払い）'})); c.appendChild(mto);
    }
    var date = el('input', {type: 'date', id: 'mo-date', max: shiftDate(today, 366)});
    date.value = d.date || today;
    date.addEventListener('change', function () { d.date = date.value; });
    var memo = el('input', {type: 'text', id: 'mo-memo', maxlength: '100', autocomplete: 'off', placeholder: '例：スーパー', 'aria-label': 'メモ',
      oninput: function () { d.memo = memo.value; }});
    memo.value = d.memo;
    c.appendChild(el('div', {class: 'two'}, el('label', null, el('span', {class: 'flabel', text: '日付'}), date), el('label', null, el('span', {class: 'flabel', text: 'メモ（なくてもよい）'}), memo)));
    var note = el('p', {class: d.note && d.note.charAt(0) === '!' ? 'warnline' : 'status', role: 'status', text: d.note.replace(/^!/, '')});
    c.appendChild(el('button', {type: 'button', class: 'btn wide', text: '記録する', onclick: function () {
      var n = readYen(d.amount), debit, credit;
      if (n === null) { d.note = '!金額を、1円以上の数字で入れてください'; render(); return; }
      if (d.kind === 'out') { debit = d.cat; credit = d.pay; if (!debit) { d.note = '!何に使ったかを選んでください'; render(); return; } }
      if (d.kind === 'in') { debit = d.to; credit = d.inCat; if (!credit) { d.note = '!何の収入かを選んでください'; render(); return; } }
      if (d.kind === 'move') { debit = d.moveTo; credit = d.from; }
      if (!debit || !credit || debit === credit) { d.note = '!出した所と入れた所を、別々に選んでください'; render(); return; }
      store.addEntry({id: newId(), date: d.date || today, debit: debit, credit: credit, amount: n, memo: d.memo.trim()});
      if (d.kind === 'out') store.pref('pay', d.pay);
      if (d.kind === 'in') store.pref('to', d.to);
      d.note = accountName(d.kind === 'out' ? d.cat : d.kind === 'in' ? d.inCat : d.moveTo) + ' ' + yen(n) + ' を記録しました';
      d.amount = ''; d.memo = ''; d.cat = ''; d.inCat = '';
      state.money.data = store.savedLedger();
      render();
      store.flush().then(function () { state.money.data = store.savedLedger(); if (state.tab === 'money' && !dlg) render(); });
    }}));
    c.appendChild(note);
    return c;
  }

  // 1件の記録の見出し。支出なら費目、収入なら項目、振替なら「出した所 → 入れた所」。
  function entryLine(e) {
    var dt = accountType(e.debit), ct = accountType(e.credit);
    if (dt === 'expense') return {what: accountName(e.debit), how: accountName(e.credit), sign: -1};
    if (ct === 'income') return {what: accountName(e.credit), how: accountName(e.debit) + 'へ', sign: 1};
    if (ct === 'expense') return {what: accountName(e.credit) + '（返金）', how: accountName(e.debit) + 'へ', sign: 1};
    if (e.credit === 'equity') return {what: '使い始めの残高', how: accountName(e.debit), sign: 0};
    if (e.debit === 'equity') return {what: 'カードの未払い（使い始め）', how: accountName(e.credit), sign: 0};
    return {what: accountName(e.credit) + ' → ' + accountName(e.debit), how: dt === 'card' ? 'カードの支払い' : '振替', sign: 0};
  }

  // 記録1件の行。タップで直す画面。
  function entryRow(e) {
    var l = entryLine(e);
    return el('button', {type: 'button', class: 'mrow', 'aria-label': dayLabel(e.date) + ' ' + l.what + ' ' + yen(e.amount) + ' を直す', onclick: function () { openEntryForm(e); }},
      el('span', {class: 'mwhat'}, l.what, el('span', {class: 'lock', text: [l.how, e.memo, e.auto ? '自動' : ''].filter(Boolean).join('・')})),
      el('span', {class: 'mamt' + (l.sign < 0 ? ' minus' : l.sign > 0 ? ' plus' : ''), text: (l.sign < 0 ? '−' : l.sign > 0 ? '+' : '') + e.amount.toLocaleString('ja-JP')}));
  }

  // グラフの項目をタップした時：その期間の、その項目だけの記録（新しい順）。
  function openSpendItems(data, from, to, by, x, label) {
    var list = createStore.spendItems(data.entries, data.config.accounts, from, to, by, x.id), last = '';
    var body = [el('p', {class: 'lock', text: label + '・' + list.length + '件'}), el('p', {class: 'mtotal'}, el('span', {text: yen(x.amount)}))];
    list.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }).forEach(function (e) {
      if (e.date !== last) { body.push(el('p', {class: 'daylbl', text: dayLabel(e.date)})); last = e.date; }
      body.push(entryRow(e));
    });
    openDialog(x.name + 'の記録', body, [], '閉じる');
  }

  function recentCard(data) {
    var c = card('最近の記録'), list = data.entries.filter(function (e) { return e.date <= store.today(); }).slice(0, state.moneyMore ? 60 : 12);
    var soon = data.entries.filter(function (e) { return e.date > store.today(); });
    if (!data.entries.length) c.appendChild(el('p', {class: 'none', text: 'まだ記録がありません'}));
    var last = '';
    soon.concat(list).forEach(function (e) {
      if (e.date !== last) { c.appendChild(el('p', {class: 'daylbl', text: dayLabel(e.date) + (e.date > store.today() ? '（これから）' : '')})); last = e.date; }
      c.appendChild(entryRow(e));
    });
    if (!state.moneyMore && data.entries.length > 12) c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: 'もっと見る', onclick: function () { state.moneyMore = true; render(); }}));
    return c;
  }

  function openEntryForm(e) {
    var accts = state.money.data.config.accounts.filter(function (a) { return !a.hidden || a.id === e.debit || a.id === e.credit; });
    if (e.debit === 'equity' || e.credit === 'equity') accts = accts.concat([{id: 'equity', name: '元入金', type: 'equity'}]);
    var amount = el('input', {type: 'text', inputmode: 'numeric', id: 'me-amt'}); amount.value = String(e.amount);
    var date = el('input', {type: 'date', id: 'me-date'}); date.value = e.date;
    var debit = selectOf('me-debit', '増えた側（使い道・入れた先）', accts, e.debit), credit = selectOf('me-credit', '出どころ', accts, e.credit);
    var memo = el('input', {type: 'text', id: 'me-memo', maxlength: '100'}); memo.value = e.memo || '';
    var armed = false;
    openDialog('記録を直す', [
      el('label', {for: 'me-amt', text: '金額（円）'}), amount,
      el('label', {for: 'me-date', text: '日付'}), date,
      el('label', {for: 'me-debit', text: '使い道・入れた先'}), debit,
      el('label', {for: 'me-credit', text: '払い方・出どころ'}), credit,
      el('label', {for: 'me-memo', text: 'メモ'}), memo,
      e.auto ? el('p', {class: 'status', text: '自動で記録したものです。金額を直すと、直した額のまま残ります。'}) : null
    ], [{label: '決定', kind: 'btn', run: function () {
      var n = readYen(amount.value);
      if (n === null) return '金額を、1円以上の数字で入れてください';
      if (debit.value === credit.value) return '使い道と出どころを、別々に選んでください';
      if (!date.value) return '日付を入れてください';
      var next = Object.assign({}, e, {amount: n, date: date.value, debit: debit.value, credit: credit.value, memo: memo.value.trim()});
      if (accountType(next.credit) !== 'card') delete next.due;
      store.addEntry(next); afterMoneyChange();
    }}, {label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、この記録が消えます'; }
      store.delEntry(e.id); afterMoneyChange();
    }}]);
  }

  function afterMoneyChange() {
    state.money.data = store.savedLedger();
    render();
    store.flush().then(function () { state.money.data = store.savedLedger(); if (state.tab === 'money' && !dlg) render(); });
  }

  function monthStart(date) { return date.slice(0, 8) + '01'; }
  function monthEnd(date) {
    var y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  function shiftMonth(date, k) {
    var y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)) - 1 + k;
    return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  }

  function chartCard(data) {
    var p = state.moneyPeriod || (state.moneyPeriod = {mode: 'week', at: store.today()});
    var week = p.mode === 'week';
    var from = week ? createStore.weekStart(p.at) : monthStart(p.at), to = week ? shiftDate(from, 6) : monthEnd(p.at);
    var prevFrom = week ? shiftDate(from, -7) : shiftMonth(from, -1), prevTo = week ? shiftDate(from, -1) : monthEnd(prevFrom);
    var accts = data.config.accounts, s = createStore.spend(data.entries, accts, from, to), prev = createStore.spend(data.entries, accts, prevFrom, prevTo);
    var c = card('使ったお金');
    var seg = el('div', {class: 'seg', role: 'group', 'aria-label': '期間'});
    [['week', '週'], ['month', '月']].forEach(function (m) {
      seg.appendChild(el('button', {type: 'button', 'aria-pressed': p.mode === m[0] ? 'true' : 'false', text: m[1], onclick: function () { p.mode = m[0]; p.at = store.today(); render(); }}));
    });
    c.appendChild(seg);
    var byPay = state.moneyBy === 'pay';
    var seg2 = el('div', {class: 'seg', role: 'group', 'aria-label': '分け方'});
    [['cat', '費目'], ['pay', '払い方']].forEach(function (m) {
      seg2.appendChild(el('button', {type: 'button', 'aria-pressed': (byPay ? 'pay' : 'cat') === m[0] ? 'true' : 'false', text: m[1], onclick: function () { state.moneyBy = m[0]; render(); }}));
    });
    c.appendChild(seg2);
    var label = week ? dayLabel(from) + '〜' + dayLabel(to) : Number(from.slice(0, 4)) + '年' + Number(from.slice(5, 7)) + '月';
    var isNow = store.today() >= from && store.today() <= to;
    c.appendChild(el('div', {class: 'mnav'},
      el('button', {type: 'button', class: 'nav', 'aria-label': week ? '前の週' : '前の月', text: '‹', onclick: function () { p.at = prevFrom; render(); }}),
      el('strong', {text: label}),
      el('button', {type: 'button', class: 'nav', 'aria-label': week ? '次の週' : '次の月', text: '›', disabled: isNow, onclick: function () { p.at = week ? shiftDate(from, 7) : shiftMonth(from, 1); render(); }})));
    var diff = s.total - prev.total;
    c.appendChild(el('p', {class: 'mtotal'}, el('span', {text: yen(s.total)}),
      el('span', {class: 'lock', text: (week ? '前の週' : '前の月') + 'より ' + (diff === 0 ? '同じ' : (diff > 0 ? '+' : '−') + Math.abs(diff).toLocaleString('ja-JP') + '円')})));
    if (!week) c.appendChild(el('p', {class: 'status', text: '収入 ' + yen(s.income) + '　収支 ' + (s.income - s.total >= 0 ? '+' : '') + yen(s.income - s.total)}));
    if (!s.cats.length) c.appendChild(el('p', {class: 'none', text: 'この期間の支出はありません'}));
    if (s.cats.length) c.appendChild(el('p', {class: 'lock', text: '項目をタップすると、その記録だけを見られます'}));
    if (byPay) {
      var pmax = s.methods.reduce(function (m, x) { return Math.max(m, x.amount); }, 1);
      s.methods.forEach(function (x) {
        c.appendChild(el('button', {type: 'button', class: 'brow tap', 'aria-label': x.name + ' ' + yen(x.amount) + ' の記録を見る', onclick: function () { openSpendItems(data, from, to, 'pay', x, label); }},
          el('div', {class: 'bhead'}, el('span', {text: x.name + (x.type === 'card' ? '（カード）' : '')}), el('span', {text: yen(x.amount) + ' ' + Math.round(x.amount / s.total * 100) + '%'})),
          el('div', {class: 'bar'}, el('span', {class: 'fill', style: 'width:' + Math.max(2, Math.round(x.amount / pmax * 100)) + '%'}))));
      });
      if (s.methods.some(function (x) { return x.type === 'card'; })) c.appendChild(el('p', {class: 'lock', text: 'カードの分は、使った日で数えています（口座から落ちる日は下の「今の資産」）。'}));
      return c;
    }
    var max = s.cats.reduce(function (m, x) { return Math.max(m, x.amount, week ? 0 : x.budget); }, 1);
    s.cats.forEach(function (x) {
      var over = !week && x.budget > 0 && x.amount > x.budget;
      var bar = el('div', {class: 'bar'}, el('span', {class: 'fill' + (over ? ' over' : ''), style: 'width:' + Math.max(2, Math.round(x.amount / max * 100)) + '%'}));
      if (!week && x.budget > 0) bar.appendChild(el('span', {class: 'mark', style: 'left:' + Math.round(x.budget / max * 100) + '%', title: '予算'}));
      c.appendChild(el('button', {type: 'button', class: 'brow tap', 'aria-label': x.name + ' ' + yen(x.amount) + ' の記録を見る', onclick: function () { openSpendItems(data, from, to, 'cat', x, label); }},
        el('div', {class: 'bhead'}, el('span', {text: x.name}), el('span', {text: yen(x.amount) + ' ' + Math.round(x.amount / s.total * 100) + '%'})),
        bar,
        !week && x.budget > 0 ? el('p', {class: over ? 'warnline' : 'lock', text: '予算 ' + yen(x.budget) + (over ? '・' + yen(x.amount - x.budget) + ' 超えています' : '・残り ' + yen(x.budget - x.amount))}) : null));
    });
    if (!week) {
      var spent = {};
      s.cats.forEach(function (x) { spent[x.id] = x.amount; });
      var idle = accts.filter(function (a) { return a.type === 'expense' && a.budget > 0 && !spent[a.id]; });
      idle.forEach(function (a) { c.appendChild(el('p', {class: 'lock', text: a.name + '：まだ使っていません（予算 ' + yen(a.budget) + '）'})); });
    }
    return c;
  }

  function assetCard(data) {
    var v = data.view, c = card('今の資産');
    if (data.pending) c.appendChild(el('p', {class: 'status', text: '送っていない記録が ' + data.pending + '件あります。資産は、送れてから新しくなります。'}));
    v.assets.forEach(function (a) {
      c.appendChild(el('div', {class: 'arow'}, el('span', {text: a.name}), el('strong', {class: a.balance < 0 ? 'neg' : '', text: yen(a.balance)})));
    });
    c.appendChild(el('div', {class: 'arow sum'}, el('span', {text: '資産の合計（引き落とし前）'}), el('strong', {text: yen(v.total)})));
    v.cards.forEach(function (k) {
      c.appendChild(el('div', {class: 'arow'}, el('span', null, k.name, el('span', {class: 'lock', text: k.next ? '次の引き落とし ' + dayLabel(k.next.due) + ' ' + yen(k.next.amount) : 'これからの引き落としはありません'})),
        el('strong', {text: k.unpaid ? '未払い ' + yen(k.unpaid) : '未払いなし'})));
    });
    if (v.cards.length) c.appendChild(el('div', {class: 'arow sum'}, el('span', {text: 'カードを全部払ったあと'}), el('strong', {class: v.net < 0 ? 'neg' : '', text: yen(v.net)})));
    if (v.bills.length) {
      c.appendChild(el('p', {class: 'daylbl', text: 'これから口座から出るお金'}));
      // 口座ごとに、足りるか・いつまでにいくら要るか
      if (v.outlook) {
        v.outlook.accounts.forEach(function (o) {
          c.appendChild(el('p', {class: o.need ? 'warnline' : 'status', text: o.need
            ? o.name + '：' + dayLabelY(o.shortDate) + 'に足りなくなります。' + dayLabelY(v.outlook.until) + 'までの分は、あと ' + yen(o.need) + ' 入れておけば足ります'
            : o.name + '：' + dayLabelY(v.outlook.until) + 'までの分は足ります（残り ' + yen(o.end) + '）'}));
        });
        c.appendChild(el('p', {class: 'lock', text: 'これからの固定費・サブスクも入れた見通しです。これから入る給料と、これから使う分は入っていません。'}));
      }
      v.bills.forEach(function (b) {
        c.appendChild(el('div', {class: 'bill' + (b.short ? ' short' : '')},
          el('div', {class: 'bhead'}, el('span', {text: dayLabelY(b.due) + ' ' + b.name}), el('strong', {text: yen(b.amount)})),
          b.planned ? el('p', {class: 'lock', text: b.planned === b.amount ? '予定（まだ記録していません）' : 'うち、これからの固定費・サブスク ' + yen(b.planned)}) : null,
          b.before === null ? el('p', {class: 'lock', text: '引き落とし口座が決まっていません（設定で選べます）'})
            : el('p', {class: 'lock', text: b.fromName + '：' + (b.card ? '引き落とし前 ' : '払う前 ') + yen(b.before) + ' → 後 ' + yen(b.after)}),
          b.short ? el('p', {class: 'warnline', text: yen(b.short) + ' 足りません。それまでに入れておいてください'}) : null));
      });
    }
    if (!v.assets.length) c.appendChild(el('p', {class: 'none', text: '設定で、口座と今の残高を入れてください'}));
    return c;
  }

  // 今年でない日付には年を付ける。
  function dayLabelY(date) { return (date.slice(0, 4) !== store.today().slice(0, 4) ? Number(date.slice(0, 4)) + '年' : '') + dayLabel(date); }

  // サブスク・固定費：次に払う日と、その分が口座から落ちる日。
  function subsCard(data) {
    var v = data.subs, c = card('サブスク・固定費');
    if (!v || !v.items.length) {
      c.appendChild(el('p', {class: 'none', text: 'まだありません。設定の「固定費・サブスク」で足すと、払う日に自動で記録し、ここで落ちる日が見られます。'}));
      return c;
    }
    c.appendChild(el('p', {class: 'mtotal'}, el('span', {text: '月あたり ' + yen(v.monthly)}), el('span', {class: 'lock', text: '年額は12で割っています'})));
    v.items.slice().sort(function (a, b) { return (a.next || '9999') < (b.next || '9999') ? -1 : 1; }).forEach(function (x) {
      var price = (x.cycle === 'year' ? '年額 ' : '月額 ') + (x.cur === 'USD' ? usdText(x.usd) + '（約' + yen(x.yen) + '）' : yen(x.yen));
      c.appendChild(el('div', {class: 'bill'},
        el('div', {class: 'bhead'}, el('span', {text: x.memo}), el('strong', {text: price})),
        x.prepaidUntil ? el('p', {class: 'status', text: dayLabelY(x.prepaidUntil) + 'まで前払い済み（その間は払いません）'}) : null,
        x.next ? el('p', {class: 'lock', text: '次に払う日 ' + dayLabelY(x.next) + '（' + accountName(x.credit) + '）'
          + (x.card ? '　口座から落ちる日 ' + dayLabelY(x.drop) : '')}) : el('p', {class: 'lock', text: '終わりました'})));
    });
    if (v.items.some(function (x) { return x.cur === 'USD'; })) c.appendChild(el('p', {class: 'lock', text: '1ドル＝' + v.usdRate + '円で計算（毎朝更新）'}));
    return c;
  }

  function moneyView() {
    var frag = el('div', {class: 'money'}), m = state.money;
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: '家計簿'})));
    if (!store.config()) { frag.appendChild(el('p', {class: 'msg', text: MESSAGES.config})); return frag; }
    if (!m.data) { frag.appendChild(el('p', {class: 'msg', text: m.loading ? '読み込み中…' : m.error === 'auth' ? MESSAGES.auth : MESSAGES.offline})); return frag; }
    if (m.from === 'cache') frag.appendChild(el('span', {class: 'badge', text: '電波がないため、保存済みを表示中（記録はできます）'}));
    var hasStart = m.data.entries.some(function (e) { return e.credit === 'equity' || e.debit === 'equity'; });
    if (!hasStart) frag.appendChild(card('はじめに', el('p', {text: '「設定」の家計簿で、口座・現金の今の残高と、カード（締め日・引き落とし日・引き落とし口座）を入れてください。そこから資産を数えます。'}),
      el('button', {type: 'button', class: 'btn2 wide', text: '設定を開く', onclick: function () { state.tab = 'settings'; render(); loadSettings(); }})));
    frag.appendChild(entryCard());
    frag.appendChild(chartCard(m.data));
    frag.appendChild(recentCard(m.data));
    frag.appendChild(subsCard(m.data));
    frag.appendChild(assetCard(m.data));
    return frag;
  }

  // ---------- 設定：家計簿 ----------

  // 設定を書きかえて保存する。fn(cfg) で書きかえ、then(data) があれば保存後に呼ぶ。
  function changeLedger(fn, then) {
    var base = state.money.data;
    if (!base) { openNote('保存できません', '電波のある所で、家計簿のページを一度開いてください。'); return; }
    var cfg = JSON.parse(JSON.stringify(base.config));
    fn(cfg);
    store.saveLedger(cfg).then(function (r) {
      if (!r.ok) {
        openNote('保存できません', r.error === 'used' ? 'この勘定は記録に使っているので消せません。「使わない（隠す）」に印を付けてください。'
          : r.error === 'bad' ? '入れた内容に、使えない所があります。' : '電波のある所で、もう一度やってください。');
        return;
      }
      state.money.data = r.data;
      if (then) then();
      render();
    });
  }

  // 使い始めの残高（id: op-勘定、op2-カード）を、入れた額にそろえる。0 なら消す。
  function setOpening(id, acct, amount, isCard, due) {
    var old = state.money.data.entries.filter(function (e) { return e.id === id; })[0];
    if (!amount) { if (old) store.delEntry(id); return; }
    var e = isCard ? {id: id, date: store.today(), debit: 'equity', credit: acct, amount: amount, memo: '使い始めの未払い', due: due}
                   : {id: id, date: old ? old.date : store.today(), debit: acct, credit: 'equity', amount: amount, memo: '使い始めの残高'};
    if (old && isCard) e.date = old.date;
    store.addEntry(e);
  }
  function openingOf(id) {
    var e = state.money.data && state.money.data.entries.filter(function (x) { return x.id === id; })[0];
    return e || null;
  }

  function yenInput(id, value, label) {
    var i = el('input', {type: 'text', inputmode: 'numeric', id: id, autocomplete: 'off', 'aria-label': label, placeholder: '0'});
    i.value = value ? String(value) : '';
    return i;
  }

  function numSelect(id, label, from, to, value, fmt) {
    var s = el('select', {id: id, 'aria-label': label});
    for (var n = from; n <= to; n++) {
      var o = el('option', {value: String(n), text: fmt ? fmt(n) : String(n)});
      if (n === value) o.selected = true;
      s.appendChild(o);
    }
    return s;
  }

  function openAccountForm(type, index) {
    var all = state.money.data.config.accounts, list = all.filter(function (a) { return a.type === type; });
    var init = index == null ? {id: newId(), name: '', type: type, budget: 0, close: 15, pay: 10, months: 1,
                 from: (moneyAccounts('asset').filter(function (a) { return a.id !== 'cash'; })[0] || moneyAccounts('asset')[0] || {}).id || ''} : list[index];
    var isNew = index == null;
    var name = el('input', {type: 'text', id: 'ac-name', maxlength: '20', autocomplete: 'off'}); name.value = init.name;
    var hidden = el('input', {type: 'checkbox', id: 'ac-hide'}); hidden.checked = !!init.hidden;
    var body = [el('label', {for: 'ac-name', text: '名前'}), name], read;
    if (type === 'asset') {
      var op = openingOf('op-' + init.id), bal = yenInput('ac-open', op ? op.amount : 0, '使い始めた時の残高');
      body.push(el('label', {for: 'ac-open', text: '使い始めた時の残高（円）'}), bal,
        el('p', {class: 'lock', text: 'このあとの出入りは、記録から数えます。今の残高がずれた時は、ここを直すか「振替」で合わせてください。'}));
      read = function () { var n = bal.value.trim() === '' ? 0 : readYen(bal.value); if (n === null) return '残高は 0 以上の数字で入れてください'; return {opening: n}; };
    }
    if (type === 'expense') {
      var budget = yenInput('ac-budget', init.budget, '月の予算');
      body.push(el('label', {for: 'ac-budget', text: '月の予算（円・なくてもよい）'}), budget);
      read = function () { var n = budget.value.trim() === '' ? 0 : readYen(budget.value); if (n === null) return '予算は数字で入れてください'; return {budget: n}; };
    }
    if (type === 'card') {
      var close = numSelect('ac-close', '締め日', 1, 31, init.close, function (n) { return n === 31 ? '月末' : n + '日'; });
      var pay = numSelect('ac-pay', '引き落とし日', 1, 31, init.pay, function (n) { return n === 31 ? '月末' : n + '日'; });
      var months = numSelect('ac-months', '何か月後', 1, 2, init.months, function (n) { return n === 1 ? '翌月' : '翌々月'; });
      var assets = moneyAccounts('asset'), from = selectOf('ac-from', '引き落とし口座', assets, init.from);
      var op1 = openingOf('op-' + init.id), op2 = openingOf('op2-' + init.id);
      var a1 = yenInput('ac-o1', op1 ? op1.amount : 0, '次の引き落とし額'), d1 = el('input', {type: 'date', id: 'ac-d1', 'aria-label': '次の引き落とし日'});
      var a2 = yenInput('ac-o2', op2 ? op2.amount : 0, 'その次の引き落とし額'), d2 = el('input', {type: 'date', id: 'ac-d2', 'aria-label': 'その次の引き落とし日'});
      d1.value = op1 ? op1.due : ''; d2.value = op2 ? op2.due : '';
      body.push(el('div', {class: 'two'}, el('label', null, el('span', {class: 'flabel', text: '締め日'}), close), el('label', null, el('span', {class: 'flabel', text: '引き落とし'}), months)),
        el('label', {for: 'ac-pay', text: '引き落とし日（土日は次の月曜とみなします）'}), pay,
        el('label', {for: 'ac-from', text: '引き落とし口座'}), from,
        el('p', {class: 'flabel', text: '使い始めた時点で、もう使っていて未払いの分（明細の額）'}),
        el('div', {class: 'two'}, a1, d1), el('div', {class: 'two'}, a2, d2),
        el('p', {class: 'lock', text: 'このカードでのこれからの支払いは、締め日と引き落とし日から自動で引き落としの日を決めます。引き落とし日には、引き落としを自動で記録します。'}));
      read = function () {
        var n1 = a1.value.trim() === '' ? 0 : readYen(a1.value), n2 = a2.value.trim() === '' ? 0 : readYen(a2.value);
        if (n1 === null || n2 === null) return '未払いの額は数字で入れてください';
        if ((n1 && !d1.value) || (n2 && !d2.value)) return '未払いの額には、引き落とし日も入れてください';
        if (!assets.length) return '先に、口座を足してください';
        return {close: Number(close.value), pay: Number(pay.value), months: Number(months.value), from: from.value, o1: n1, d1: d1.value, o2: n2, d2: d2.value};
      };
    }
    if (!isNew) body.push(el('label', {class: 'check'}, hidden, '使わない（隠す。これまでの記録は残る）'));
    var labels = {asset: '口座・現金', card: 'カード', expense: '費目', income: '収入の項目'};
    var armed = false, actions = [{label: '決定', kind: 'btn', run: function () {
      var n = name.value.trim();
      if (!n) return '名前を入れてください';
      var v = read ? read() : {};
      if (typeof v === 'string') return v;
      var a = Object.assign({}, init, {name: n});
      delete a.hidden; if (hidden.checked) a.hidden = true;
      if (type === 'expense') a.budget = v.budget;
      if (type === 'card') { a.close = v.close; a.pay = v.pay; a.months = v.months; a.from = v.from; }
      if (type !== 'expense') delete a.budget;
      if (type !== 'card') { delete a.close; delete a.pay; delete a.months; delete a.from; }
      changeLedger(function (cfg) {
        if (isNew) cfg.accounts.push(a);
        else cfg.accounts = cfg.accounts.map(function (x) { return x.id === a.id ? a : x; });
      }, function () {
        if (type === 'asset') setOpening('op-' + a.id, a.id, v.opening, false);
        if (type === 'card') { setOpening('op-' + a.id, a.id, v.o1, true, v.d1); setOpening('op2-' + a.id, a.id, v.o2, true, v.d2); }
        if (type === 'asset' || type === 'card') afterMoneyChange();
      });
    }}];
    if (!isNew) actions.push({label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと消えます。記録に使っている時は消せません（隠すにしてください）'; }
      changeLedger(function (cfg) { cfg.accounts = cfg.accounts.filter(function (x) { return x.id !== init.id; }); });
    }});
    openDialog((isNew ? labels[type] + 'を足す' : labels[type] + 'を直す'), body, actions);
  }

  // ドルの欄（$100、100.5 など）→ セント。だめなら null。
  function readUsd(text) {
    var t = String(text || '').replace(/[０-９．]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/[$＄,，\s]/g, '');
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
    var n = Math.round(Number(t) * 100);
    return n >= 1 ? n : null;
  }
  function usdText(cents) { return '$' + (cents / 100).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2}); }
  function oneYearLater(date) {   // 1年後の前の日（年額の期限の目安）
    var t = new Date(Date.UTC(Number(date.slice(0, 4)) + 1, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) - 1));
    return t.toISOString().slice(0, 10);
  }

  // 固定費・サブスク：毎月／毎年、円／ドル、年額などの前払い。
  function openFixedForm(index) {
    var cfg = state.money.data.config, init = index == null
      ? {id: newId(), memo: '', amount: 0, debit: (moneyAccounts('expense')[0] || {}).id, credit: (moneyAccounts('card')[0] || moneyAccounts('asset')[0] || {}).id,
         day: Number(store.today().slice(8, 10)), from: store.today(), until: '', cycle: 'month', cur: 'JPY'}
      : cfg.fixed[index];
    var cycle = init.cycle || 'month', cur = init.cur || 'JPY';
    var memo = el('input', {type: 'text', id: 'fx-memo', maxlength: '50', placeholder: '例：Claude、家賃'}); memo.value = init.memo;
    function segOf(label, opts, get, set) {
      var g = el('div', {class: 'seg', role: 'group', 'aria-label': label});
      opts.forEach(function (o) {
        g.appendChild(el('button', {type: 'button', 'aria-pressed': get() === o[0] ? 'true' : 'false', text: o[1], onclick: function () {
          set(o[0]); [].forEach.call(g.children, function (b, i) { b.setAttribute('aria-pressed', opts[i][0] === get() ? 'true' : 'false'); }); sync();
        }}));
      });
      return g;
    }
    var cycleSeg = segOf('周期', [['month', '毎月'], ['year', '毎年']], function () { return cycle; }, function (v) { cycle = v; });
    var curSeg = segOf('通貨', [['JPY', '円'], ['USD', 'ドル']], function () { return cur; }, function (v) { cur = v; });
    var amount = el('input', {type: 'text', inputmode: 'decimal', id: 'fx-amt', autocomplete: 'off', placeholder: '0'});
    amount.value = cur === 'USD' ? (init.usd ? String(init.usd / 100) : '') : (init.amount ? String(init.amount) : '');
    var amtLabel = el('label', {for: 'fx-amt'});
    var debit = selectOf('fx-debit', '費目', moneyAccounts('expense'), init.debit);
    var credit = selectOf('fx-credit', '払い方', moneyAccounts('card').concat(moneyAccounts('asset')), init.credit);
    var month = numSelect('fx-month', '月', 1, 12, init.month || Number(store.today().slice(5, 7)), function (n) { return n + '月'; });
    var monthRow = el('div', null, el('label', {for: 'fx-month', text: '毎年の月'}), month);
    var day = numSelect('fx-day', '日', 1, 31, init.day, function (n) { return n === 31 ? '月末' : n + '日'; });
    var dayLabelEl = el('label', {for: 'fx-day'});
    var until = el('input', {type: 'date', id: 'fx-until'}); until.value = init.until || '';
    // 前払い（年額プランなど）
    var pre = init.pre || null;
    var preOn = el('input', {type: 'checkbox', id: 'fx-pre'}); preOn.checked = !!pre;
    var preDate = el('input', {type: 'date', id: 'fx-pre-date'}); preDate.value = pre ? pre.date : store.today();
    var preAmt = el('input', {type: 'text', inputmode: 'decimal', id: 'fx-pre-amt', autocomplete: 'off', placeholder: '0'});
    preAmt.value = pre ? (cur === 'USD' ? (pre.usd ? String(pre.usd / 100) : '') : String(pre.amount || '')) : '';
    var preUntil = el('input', {type: 'date', id: 'fx-pre-until'}); preUntil.value = pre ? pre.until : oneYearLater(preDate.value);
    preDate.addEventListener('change', function () { if (preDate.value) preUntil.value = oneYearLater(preDate.value); });
    var preRec = el('input', {type: 'checkbox', id: 'fx-pre-rec'}); preRec.checked = pre ? !!pre.record : true;
    var preAmtLabel = el('label', {for: 'fx-pre-amt'});
    var preBox = el('div', null,
      el('label', {for: 'fx-pre-date', text: '前払いした日'}), preDate,
      preAmtLabel, preAmt,
      el('label', {for: 'fx-pre-until', text: 'いつまでの分か（この日までは毎回の支払いを記録しません）'}), preUntil,
      el('label', {class: 'check', for: 'fx-pre-rec'}, preRec, '前払いの支払いを、その日の記録として1回足す（もう記録してあれば外す）'));
    function sync() {
      monthRow.hidden = cycle !== 'year';
      dayLabelEl.textContent = cycle === 'year' ? '毎年の日' : '毎月の日';
      amtLabel.textContent = (cycle === 'year' ? '年額' : '月額') + (cur === 'USD' ? '（ドル。例：100 や 20.5）' : '（円）');
      preAmtLabel.textContent = '前払いした金額' + (cur === 'USD' ? '（ドル）' : '（円）');
      preBox.hidden = !preOn.checked;
    }
    preOn.addEventListener('change', sync);
    var armed = false, actions = [{label: '決定', kind: 'btn', run: function () {
      if (!memo.value.trim()) return '名前を入れてください';
      var f = {id: init.id, memo: memo.value.trim(), amount: 0, debit: debit.value, credit: credit.value, day: Number(day.value),
               from: init.from, until: until.value, cycle: cycle, cur: cur};
      if (cycle === 'year') f.month = Number(month.value);
      if (cur === 'USD') { f.usd = readUsd(amount.value); if (f.usd === null) return '金額を、ドルの数字で入れてください（例：100）'; }
      else { f.amount = readYen(amount.value); if (f.amount === null) return '金額を、1円以上の数字で入れてください'; }
      if (preOn.checked) {
        if (!preDate.value || !preUntil.value || preUntil.value < preDate.value) return '前払いした日と、いつまでの分かを入れてください';
        f.pre = {date: preDate.value, until: preUntil.value, record: preRec.checked};
        if (cur === 'USD') { f.pre.usd = readUsd(preAmt.value); if (f.pre.usd === null) return '前払いした金額を、ドルの数字で入れてください'; }
        else { f.pre.amount = readYen(preAmt.value); if (f.pre.amount === null) return '前払いした金額を、円の数字で入れてください'; }
      }
      changeLedger(function (c) { if (index == null) c.fixed.push(f); else c.fixed[index] = f; }, function () { loadMoney(); });
    }}];
    if (index != null) actions.push({label: '消す', kind: 'btn danger', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、これからの自動の記録が止まります（これまでの記録は残ります）'; }
      changeLedger(function (c) { c.fixed.splice(index, 1); });
    }});
    openDialog(index == null ? '固定費・サブスクを足す' : '固定費・サブスクを直す', [
      el('label', {for: 'fx-memo', text: '名前'}), memo,
      el('span', {class: 'flabel', text: '払う間隔'}), cycleSeg,
      el('span', {class: 'flabel', text: '通貨'}), curSeg,
      amtLabel, amount,
      el('label', {for: 'fx-credit', text: '払い方'}), credit,
      el('label', {for: 'fx-debit', text: '費目'}), debit,
      monthRow, dayLabelEl, day,
      el('label', {for: 'fx-until', text: 'いつまで（空なら、ずっと）'}), until,
      el('label', {class: 'check', for: 'fx-pre'}, preOn, '年額などで前払いしてある'),
      preBox,
      el('p', {class: 'lock', text: 'その日の朝に、自動で記録します。ドルは、その日のレート（毎朝更新）で円にします。カードの明細と違えば、記録をあとで直してください。足した日より前の分は記録しません（前払いの1回を除く）。'})
    ], actions);
    sync();
  }

  function moneySettings() {
    var frag = document.createDocumentFragment(), d = state.money.data;
    if (!store.config()) return frag;
    if (!d) { frag.appendChild(card('家計簿の設定', el('p', {class: 'none', text: '読み込み中…（電波のある所で開いてください）'}))); return frag; }
    var accts = d.config.accounts;
    function group(type, title, add, summary) {
      var list = accts.filter(function (a) { return a.type === type; });
      return listCard(title, list, summary, function (i) { openAccountForm(type, i); }, add, function (a) { return a.name + (a.hidden ? '（隠す）' : ''); });
    }
    var bal = {};
    (d.view.assets || []).forEach(function (a) { bal[a.id] = a.balance; });
    frag.appendChild(group('asset', '家計簿：口座・現金', '口座・現金を足す', function (a) { return bal[a.id] !== undefined ? '今 ' + yen(bal[a.id]) : ''; }));
    frag.appendChild(group('card', '家計簿：カード', 'カードを足す', function (a) {
      return (a.close === 31 ? '月末' : a.close + '日') + '締め・' + (a.months === 1 ? '翌月' : '翌々月') + (a.pay === 31 ? '月末' : a.pay + '日') + '払い・' + (a.from ? accountName(a.from) + 'から' : '口座なし');
    }));
    frag.appendChild(group('expense', '家計簿：費目', '費目を足す', function (a) { return a.budget ? '月の予算 ' + yen(a.budget) : ''; }));
    frag.appendChild(group('income', '家計簿：収入の項目', '収入の項目を足す', function () { return ''; }));
    frag.appendChild(listCard('家計簿：固定費・サブスク（自動で記録）', d.config.fixed, function (f) {
      var when = f.cycle === 'year' ? '毎年' + f.month + '月' + (f.day === 31 ? '末' : f.day + '日') : '毎月' + (f.day === 31 ? '月末' : f.day + '日');
      return when + '・' + (f.cur === 'USD' ? usdText(f.usd) : yen(f.amount)) + '・' + accountName(f.debit) + '／' + accountName(f.credit)
        + (f.pre ? '・前払い ' + dayLabelY(f.pre.until) + 'まで' : '') + (f.until ? '・' + dayLabel(f.until) + 'まで' : '');
    }, openFixedForm, '固定費・サブスクを足す', function (f) { return f.memo; }));
    return frag;
  }

  // ---------- 通知欄の時間割 ----------
  // 開いた時・時間割が変わった時に、今日のこれからの時間割を通知欄に出す（スワイプで消すまで残る）。
  // 中身が変わった時だけ出し直し、音は鳴らさない。

  var lastPin = '';
  function canPin() { return 'Notification' in window && 'serviceWorker' in navigator; }
  function pinOn() { return canPin() && Notification.permission === 'granted' && store.pref('pin') === true; }

  function pinText(d) {
    var nowHm = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16), ticks = d.schedule.ticks || {};
    var left = d.schedule.blocks.filter(function (b) { return b.end > nowHm && !ticks[b.id]; });
    var lines = left.slice(0, 10).map(function (b) { return b.start + '–' + b.end + ' ' + b.title; });
    if (left.length > 10) lines.push('ほか ' + (left.length - 10) + '件');
    if (d.reminders && d.reminders.length) lines.unshift('知らせ：' + d.reminders.map(function (r) { return r.title; }).join('、'));
    return {title: '今日の時間割 ' + dayLabel(d.date) + (left.length ? '・次 ' + left[0].start + ' ' + left[0].title : ''),
            body: lines.length ? lines.join('\n') : '今日の時間割は終わりです'};
  }

  function pinToday() {
    if (!pinOn()) return;
    var today = store.today(), d = state.day.data && state.day.data.date === today ? state.day.data : store.savedDay(today);
    if (!d) return;
    var t = pinText(d), key = t.title + '\n' + t.body;
    if (key === lastPin) return;
    lastPin = key;
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.showNotification(t.title, {body: t.body, tag: 'today', renotify: false, silent: true, requireInteraction: true,
        icon: 'icon.png', badge: 'icon.png', data: {page: 'schedule'}});
    }).catch(function () { lastPin = ''; });
  }

  function unpin() {
    lastPin = '';
    if (!canPin()) return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.getNotifications({tag: 'today'}); })
      .then(function (ns) { ns.forEach(function (n) { n.close(); }); }).catch(function () {});
  }

  function setPin(on) {
    if (!on) { store.pref('pin', false); unpin(); render(); return; }
    Notification.requestPermission().then(function (p) {
      if (p !== 'granted') { openNote('通知が許可されていません', 'スマホの設定 → アプリ（Chrome）→ 通知 で、このページの通知を許可してから、もう一度押してください。'); return; }
      store.pref('pin', true);
      render();
      store.day(store.today()).then(function () { lastPin = ''; pinToday(); });
    });
  }

  function pinCard() {
    if (!canPin()) return null;
    var on = pinOn();
    return card('通知欄の時間割',
      el('p', {class: 'status', text: on ? '今日のこれからの時間割を、通知欄に出しています（アプリを開いた時・変えた時に新しくなります）。'
        : '今日の時間割を、スマホの通知欄に出しておけます。'}),
      el('button', {type: 'button', class: 'btn2 wide', text: on ? '通知欄に出すのをやめる' : '通知欄に出す', onclick: function () { setPin(!on); }}));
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
      state.tab = 'paper'; state.date = store.today();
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
    frag.appendChild(pinCard());
    frag.appendChild(daySettings());
    frag.appendChild(moneySettings());
    return frag;
  }

  // ---------- なぜ ----------
  // 日常の「なぜ」と仮説を書きとめる。夜のあいだにサーバーが調べ、朝にカードで読む。

  var WHY_MAX_Q = 200, WHY_MAX_GUESS = 300, WHY_MAX_WAIT = 20, WHY_NO_GUESS = '分からない';
  var WHY_ERRORS = {config: '設定で URL と合言葉を入れてください', auth: '合言葉が違います', offline: '電波がないため読めません'};
  var WHY_MARK = {'当たり': '◎ 当たり', 'おしい': '○ おしい', '外れ': '× 外れ'};

  function loadWhy() {
    state.why = {data: store.savedWhy(), from: null, error: null, loading: true};
    render();
    return store.why().then(function (r) {
      state.why = {data: r.data || state.why.data, from: r.from || null, error: r.data ? null : r.error, loading: false};
      var typing = document.activeElement && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName);
      if (state.tab === 'why' && !dlg && !typing) render();
    });
  }

  // 変更1件。手元にすぐ出して、あとで送る。
  function whyChange(run) {
    run();
    state.why.data = store.savedWhy();
    render();
    store.flush().then(function () {
      state.why.data = store.savedWhy();
      var typing = document.activeElement && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName);   // 続けて書いている時は描き直さない（変換が切れる）
      if (state.tab === 'why' && !dlg && !typing) render();
    });
  }

  function whyInputCard(d) {
    var c = card('なぜ？'), full = !!d && d.wait.length >= WHY_MAX_WAIT;
    var q = el('textarea', {'aria-label': 'なぜ', maxlength: WHY_MAX_Q, placeholder: '例：電車は雨の日になぜ遅れる？'});
    var g = el('textarea', {'aria-label': '仮説', maxlength: WHY_MAX_GUESS, placeholder: 'たぶん〜だから（まちがっていてよい）'});
    q.value = state.whyQ; g.value = state.whyGuess;
    var add = el('button', {type: 'button', class: 'btn wide', text: '書きとめる', onclick: function () {
      var qq = state.whyQ.trim(), gg = state.whyGuess.trim();
      if (!qq || !gg || full) return;
      state.whyQ = ''; state.whyGuess = '';
      whyChange(function () { store.whyAdd(qq, gg); });
    }});
    function check() { add.disabled = full || !state.whyQ.trim() || !state.whyGuess.trim(); }
    q.addEventListener('input', function () { state.whyQ = q.value; check(); });
    g.addEventListener('input', function () { state.whyGuess = g.value; check(); });
    check();
    c.appendChild(q);
    c.appendChild(el('p', {class: 'lock', text: '答えを読む前に、自分の仮説を書く'}));
    c.appendChild(g);
    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '仮説は「分からない」にする', onclick: function () { state.whyGuess = WHY_NO_GUESS; g.value = WHY_NO_GUESS; check(); }}));
    c.appendChild(add);
    c.appendChild(el('p', {class: 'status', text: full ? '調べ待ちがいっぱいです（' + WHY_MAX_WAIT + '件）。答えが出てから書いてください。'
      : '夜のあいだに調べて、朝に答えが出ます（1晩に5件まで）。書いた文は Claude とウェブ検索に送られます。人の名前など、送りたくないことは書かないでください。'}));
    return c;
  }

  function whyWaitCard(d) {
    var c = card('調べ待ち ' + d.wait.length + '件');
    d.wait.forEach(function (w) {
      var row = el('div', {class: 'whyrow'}, el('strong', {text: w.q}), el('span', {class: 'lock', text: '仮説：' + w.guess}));
      if (w.state === 'fail') row.appendChild(el('span', {class: 'lock warn', text: '調べられませんでした'}));
      var acts = el('div', {class: 'whyacts'});
      if (w.state === 'fail') acts.appendChild(el('button', {type: 'button', class: 'btn2', text: 'もう一度', 'aria-label': w.q + ' をもう一度調べる',
        onclick: function () { whyChange(function () { store.whyRetry(w.id); }); }}));
      var armed = state.whyArm === w.id;
      acts.appendChild(el('button', {type: 'button', class: 'btn2', text: armed ? 'もう一度押すと消えます' : '消す', 'aria-label': w.q + ' を消す',
        onclick: function () {
          if (!armed) { state.whyArm = w.id; render(); return; }
          state.whyArm = null;
          whyChange(function () { store.whyDel(w.id); });
        }}));
      row.appendChild(acts);
      c.appendChild(row);
    });
    return c;
  }

  function whyMd(ymd) { var p = ymd.split('-'); return Number(p[1]) + '/' + Number(p[2]); }

  function whyListCard(d) {
    var c = card('たまったなぜ ' + d.cards.length + '件');
    if (!d.cards.length) { c.appendChild(el('p', {class: 'none', text: 'まだありません。書きとめた次の朝に、ここへ答えがたまります。'})); return c; }
    var fields = [];
    d.cards.forEach(function (x) { if (fields.indexOf(x.card.field) < 0) fields.push(x.card.field); });
    if (fields.indexOf(state.whyField) < 0) state.whyField = '';
    var chips = el('div', {class: 'chips', role: 'group', 'aria-label': '分野でしぼる'});
    [''].concat(fields).forEach(function (f) {
      chips.appendChild(el('button', {type: 'button', class: 'chip', 'aria-pressed': state.whyField === f ? 'true' : 'false', text: f || 'すべて',
        onclick: function () { state.whyField = f; render(); }}));
    });
    c.appendChild(chips);
    if (state.whyKind) c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '型「' + state.whyKind + '」だけ表示中 ✕ やめる',
      onclick: function () { state.whyKind = ''; render(); }}));
    var find = el('input', {type: 'search', class: 'whyfind', 'aria-label': 'さがす', placeholder: 'さがす（言葉・型）'});
    find.value = state.whyFind;
    var list = el('div');
    function fill() {
      var word = state.whyFind.trim().toLowerCase();
      var hits = d.cards.filter(function (x) {
        if (state.whyField && x.card.field !== state.whyField) return false;
        if (state.whyKind && x.card.kind.name !== state.whyKind) return false;
        return !word || (x.q + ' ' + x.card.answer + ' ' + x.card.kind.name).toLowerCase().indexOf(word) >= 0;
      });
      list.replaceChildren.apply(list, hits.length ? hits.map(function (x) {
        var mark = x.card.check && x.card.check.mark;
        return el('button', {type: 'button', class: 'setrow', 'aria-label': x.q + ' を開く', onclick: function () { openWhyCard(x); }},
          el('strong', {text: x.q}),
          el('span', {class: 'lock', text: whyMd(x.doneDate) + '・型：' + x.card.kind.name + (mark ? '・' + WHY_MARK[mark] : '')}));
      }) : [el('p', {class: 'none', text: '当てはまるものがありません'})]);
    }
    find.addEventListener('input', function () { state.whyFind = find.value; fill(); });
    c.appendChild(find);
    fill();
    c.appendChild(list);
    return c;
  }

  // カード1枚。上から、答え → 答え合わせ → 3段ほり下げ → 型 → ほかの場面 → 分かっていないこと → 次のなぜ → 出典。
  function openWhyCard(x) {
    var k = x.card, body = [], armed = false;
    function head(t) { return el('p', {class: 'whyh', text: t}); }
    body.push(el('p', {class: 'lock', text: whyMd(x.doneDate) + '・' + k.field}));
    body.push(el('p', {class: 'da', text: k.answer}));
    if (k.check && k.check.mark) {
      body.push(head('仮説の答え合わせ'));
      body.push(el('p', {class: 'lock', text: 'あなたの仮説：' + x.guess}));
      body.push(el('p', null, el('b', {text: WHY_MARK[k.check.mark] + '　'}), k.check.note));
    }
    body.push(head('3段ほり下げ'));
    var ol = el('ol', {class: 'whysteps'});
    k.steps.forEach(function (s) { ol.appendChild(el('li', null, el('b', {text: s.q}), el('br'), s.a)); });
    body.push(ol);
    body.push(head('型（根っこの考え方）'));
    var same = (state.why.data ? state.why.data.cards : []).filter(function (y) { return y.card.kind.name === k.kind.name; }).length;
    body.push(el('p', null, el('b', {text: k.kind.name}), '　' + k.kind.desc));
    if (same > 1) body.push(el('button', {type: 'button', class: 'btn2 wide', text: '同じ型のなぜを見る（' + same + '件）',
      onclick: function () { state.whyKind = k.kind.name; state.whyField = ''; state.whyFind = ''; closeDialog(); render(); }}));
    body.push(head('同じ型が出るほかの場面'));
    var ul = el('ul', {class: 'whysteps'});
    k.others.forEach(function (s) { ul.appendChild(el('li', {text: s})); });
    body.push(ul);
    body.push(head('まだ分かっていないこと・別の見方'));
    body.push(el('p', {text: k.unknown}));
    body.push(head('次のなぜ（押すと入力欄に入ります）'));
    k.next.forEach(function (s) {
      body.push(el('button', {type: 'button', class: 'btn2 wide whynext', text: s,
        onclick: function () { state.whyQ = s.slice(0, WHY_MAX_Q); state.whyGuess = ''; closeDialog(); render(); window.scrollTo(0, 0); }}));
    });
    var links = (k.sources || []).filter(function (s) { return /^https:\/\//.test(s.url); });
    if (links.length) {
      body.push(head(k.cited === false ? '調べたページ（本文からの引用はなし）' : '出典'));
      var src = el('ul', {class: 'whysteps'});
      links.forEach(function (s) { src.appendChild(el('li', null, el('a', {href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title || s.url}))); });
      body.push(src);
    }
    openDialog(x.q, body, [{label: '消す', run: function () {
      if (!armed) { armed = true; return 'もう一度「消す」を押すと、このカードが消えます（元に戻せません）'; }
      whyChange(function () { store.whyDel(x.id); });
    }}], '閉じる');
    if (dlg) dlg.scrollTop = 0;   // 開いた時にボタンへ飛ばず、答えから読めるように
  }

  function whyView() {
    var frag = document.createDocumentFragment(), w = state.why, d = w.data;
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: 'なぜ'})));
    if (!store.config()) { frag.appendChild(el('p', {class: 'msg', text: WHY_ERRORS.config})); return frag; }
    if (w.from === 'cache' || (d && d.pending)) frag.appendChild(el('span', {class: 'badge',
      text: (d && d.pending ? '送信待ち ' + d.pending + '件　' : '') + (w.from === 'cache' ? '保存済みを表示中' : '')}));
    frag.appendChild(whyInputCard(d));
    if (!d) { frag.appendChild(el('p', {class: 'msg', text: w.loading ? '読み込み中…' : WHY_ERRORS[w.error] || WHY_ERRORS.offline})); return frag; }
    if (d.wait.length) frag.appendChild(whyWaitCard(d));
    frag.appendChild(whyListCard(d));
    return frag;
  }

  // 朝刊の上に出す。今日できた答えがある日だけ。
  function whyTodayCard() {
    var d = store.savedWhy(), today = store.today();
    var n = d ? d.cards.filter(function (x) { return x.doneDate === today; }).length : 0;
    if (!n) return null;
    return card('なぜ', el('p', null, el('b', {text: 'なぜの答えが ' + n + '件　'}), '夜のあいだに調べました'),
      el('button', {type: 'button', class: 'btn2 wide', text: '答えを読む', onclick: function () { state.tab = 'why'; loadWhy(); window.scrollTo(0, 0); }}));
  }

  function soonView(name) {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: name})));
    frag.appendChild(el('p', {class: 'msg', text: '準備中'}));
    return frag;
  }

  // ---------- 全体 ----------

  // ---------- ごはん ----------

  var MEAL_SUBS = [['week', '今週'], ['shop', '買い物'], ['book', 'レシピ帳'], ['pref', '好み']];
  var MEAL_ERRORS = {config: '設定で URL と合言葉を入れてください', auth: '合言葉が違います', offline: '電波がないため、今はできません',
    fail: '作れませんでした。少し待ってから、もう一度押してください', none: 'その料理が見つかりません', bad: '週が変わりました。開き直してください'};

  function loadMeal() {
    state.meal = {data: store.savedMeal(), from: null, error: null, loading: true};
    render();
    return store.meal().then(function (r) {
      state.meal = {data: r.data || state.meal.data, from: r.from || null, error: r.data ? null : r.error, loading: false};
      if (state.tab === 'meal') render();
    });
  }

  function mealRecipe(id) {
    var d = state.meal.data;
    return (d && d.recipes.filter(function (r) { return r.id === id; })[0]) || null;
  }

  // 今週の中で食べる曜日（土曜に作った分の2日目は、次の週の日曜なので入れない）。
  function eatThisWeek(day) { return day.cook === '土' ? ['土'] : day.eat; }
  function eatLabel(day) { return day.cook === '土' ? '土・次の日曜' : day.eat.join('・'); }

  function mealMd(ymd) { var p = ymd.split('-'); return Number(p[1]) + '/' + Number(p[2]); }

  // 変更1件。手元にすぐ出して、あとで送る。
  function mealChange(op) {
    store.mealOp(op);
    state.meal.data = store.savedMeal();
    render();
    store.flush().then(function () { state.meal.data = store.savedMeal(); if (state.tab === 'meal') render(); });
  }

  // 献立づくり・別のにする。終わるまで、ほかのボタンは押せない。
  function mealAsk(label, run) {
    state.mealBusy = label; state.mealNote = '';
    render();
    run().then(function (r) {
      state.mealBusy = '';
      if (r.data) state.meal.data = r.data; else state.mealNote = MEAL_ERRORS[r.error] || MEAL_ERRORS.fail;
      render();
    });
  }

  function makePlan() {
    var d = state.meal.data;
    if (d && d.plan && !window.confirm('今週の献立を作り直しますか？ 今の献立と買い物リストは置きかわります（作った料理はレシピ帳に残ります）。')) return;
    mealAsk('献立を作っています。1〜2分かかります…', store.mealPlan);
  }

  function rateChips(r) {
    var box = el('div', {class: 'chips', role: 'group', 'aria-label': r.name + 'の評価'});
    [['tasty', 'うまい'], ['easy', '楽'], ['again', 'また作る']].forEach(function (k) {
      box.appendChild(el('button', {type: 'button', class: 'chip', 'aria-pressed': r[k[0]] ? 'true' : 'false', text: k[1],
        onclick: function () { var op = {type: 'rate', id: r.id, tasty: r.tasty, easy: r.easy, again: r.again}; op[k[0]] = !r[k[0]]; mealChange(op); }}));
    });
    box.appendChild(el('button', {type: 'button', class: 'btn2', text: '作った（' + (r.made || 0) + '回）',
      onclick: function () { mealChange({type: 'made', id: r.id, made: (r.made || 0) + 1}); }}));
    return box;
  }

  // 料理1品。開くと材料と手順。
  function dishBlock(ref, extra) {
    var r = mealRecipe(ref.id);
    var key = 'dish:' + ref.id;
    var box = el('details', {class: 'dish', open: !!state.mealOpen[key], ontoggle: function () { state.mealOpen[key] = box.open; }});
    box.appendChild(el('summary', null, el('span', {text: (r ? r.name : ref.name)}), r && !r.made ? el('span', {class: 'tag-new', text: '新'}) : null));
    if (!r) { box.appendChild(el('p', {class: 'status', text: 'レシピ帳に見つかりません'})); return box; }
    box.appendChild(el('p', {class: 'status', text: r.kind + '・約' + r.minutes + '分・1食 ' + r.kcal + 'kcal・たんぱく質' + r.protein + 'g・塩分' + r.salt + 'g（目安）'}));
    if (r.ingredients && r.ingredients.length) {
      var ul = el('ul', {class: 'ingr'});
      r.ingredients.forEach(function (g) { ul.appendChild(el('li', {text: g.name + (g.amount ? '　' + g.amount : '')})); });
      box.appendChild(ul);
    }
    var ol = el('ol', {class: 'steps'});
    (r.steps || []).forEach(function (s) { ol.appendChild(el('li', {text: s})); });
    box.appendChild(ol);
    box.appendChild(el('p', {class: 'status', text: '冷蔵で2日。食べる前にレンジで温め直します。'}));
    box.appendChild(rateChips(r));
    if (extra) box.appendChild(extra);
    return box;
  }

  function mealWeekView(d) {
    var frag = document.createDocumentFragment(), busy = !!state.mealBusy;
    if (!d.plan) {
      frag.appendChild(card('今週の献立',
        el('p', {class: 'status', text: 'まだありません。ボタンを押すと、レンジだけで作れる1週間の献立と買い物リストができます。'}),
        el('button', {type: 'button', class: 'btn wide', disabled: busy, text: '献立を作る', onclick: makePlan})));
      return frag;
    }
    var eaten = [];
    d.plan.days.forEach(function (day) {
      eaten = eaten.concat(eatThisWeek(day));
      var c = card(day.cook + '曜に作る → ' + eatLabel(day) + 'の夜');
      day.dishes.forEach(function (ref, i) {
        c.appendChild(dishBlock(ref, el('button', {type: 'button', class: 'btn2', disabled: busy, text: '別のにする',
          onclick: function () { mealAsk('「' + ref.name + '」の代わりを考えています…', function () { return store.mealSwap(day.cook, i); }); }})));
      });
      frag.appendChild(c);
    });
    var free = WEEK.filter(function (w) { return eaten.indexOf(w) < 0; });
    var other = card('朝・昼・自由な夜');
    if (d.plan.breakfast.items.length) other.appendChild(el('p', null, el('b', {text: '朝　'}), d.plan.breakfast.items.join('・') + (d.plan.breakfast.note ? '（' + d.plan.breakfast.note + '）' : '')));
    if (d.plan.lunch.length) {
      other.appendChild(el('p', null, el('b', {text: '昼に買うなら'})));
      var ul = el('ul', {class: 'ingr'});
      d.plan.lunch.forEach(function (x) { ul.appendChild(el('li', {text: x})); });
      other.appendChild(ul);
    }
    if (free.length) other.appendChild(el('p', null, el('b', {text: '自由な夜　'}), free.join('・') + '（外食・残り物など）'));
    frag.appendChild(other);
    var n = d.plan.nutrition || {};
    frag.appendChild(card('栄養の目安（1日）',
      el('p', {class: 'marks', text: 'たんぱく質 ' + (n.protein || '－') + '　野菜 ' + (n.veg || '－') + '　塩分 ' + (n.salt || '－')}),
      n.note ? el('p', {class: 'status', text: n.note}) : null));
    frag.appendChild(el('button', {type: 'button', class: 'btn2 wide', disabled: busy, text: '献立を作り直す', onclick: makePlan}));
    return frag;
  }

  function mealShopView(d) {
    var frag = document.createDocumentFragment();
    if (!d.shop.length) { frag.appendChild(el('p', {class: 'msg', text: '献立を作ると、ここに買い物リストが出ます'})); return frag; }
    var sections = [];
    d.shop.forEach(function (s) { if (sections.indexOf(s.section) < 0) sections.push(s.section); });
    sections.forEach(function (sec) {
      var c = card(sec);
      d.shop.filter(function (s) { return s.section === sec; }).forEach(function (s) {
        var box = el('input', {type: 'checkbox', 'aria-label': s.name + 'を買った', onchange: function () { mealChange({type: 'check', id: s.id, done: box.checked}); }});
        box.checked = !!s.done;
        var price = el('input', {type: 'text', inputmode: 'numeric', class: 'price', 'aria-label': s.name + 'の値段', autocomplete: 'off',
          onchange: function () { mealChange({type: 'price', id: s.id, price: price.value}); }});
        price.value = String(s.price);
        c.appendChild(el('div', {class: 'shoprow' + (s.done ? ' done' : '')},
          el('label', null, box, el('span', {text: s.name}), el('span', {class: 'status', text: s.amount})), price, el('span', {class: 'status', text: '円'})));
      });
      frag.appendChild(c);
    });
    frag.appendChild(card('合計の目安',
      el('p', {class: 'marks', text: d.total.toLocaleString('ja-JP') + '円（予算 ' + d.settings.budget.toLocaleString('ja-JP') + '円）'}),
      el('p', {class: 'status', text: '値段を直すと、次の週からその値段で見積もります。'}),
      el('button', {type: 'button', class: 'btn wide', text: '家計簿につける', onclick: function () {
        state.moneyDraft = null;
        var m = moneyDraft();
        m.kind = 'out'; m.amount = String(d.total); m.cat = 'food'; m.memo = '食材（週のまとめ買い）';
        m.note = '金額は目安です。レシートの金額に直してから記録してください';
        state.tab = 'money'; loadMoney(); window.scrollTo(0, 0);
      }})));
    return frag;
  }

  function mealBookView(d) {
    var frag = document.createDocumentFragment();
    if (!d.recipes.length) { frag.appendChild(el('p', {class: 'msg', text: '献立を作ると、料理がここにたまります'})); return frag; }
    var score = function (r) { return (r.again ? 4 : 0) + (r.tasty ? 2 : 0) + (r.easy ? 1 : 0); };
    var list = d.recipes.slice().sort(function (a, b) { return score(b) - score(a) || (b.made || 0) - (a.made || 0); });
    var c = card('レシピ帳（' + list.length + '品）');
    list.forEach(function (r) { c.appendChild(dishBlock({id: r.id, name: r.name})); });
    frag.appendChild(c);
    return frag;
  }

  function mealPrefView(d) {
    var s = d.settings, f = state.mealPref;
    if (!f) f = state.mealPref = {goal: s.goal, budget: String(s.budget), cookDays: s.cookDays.slice(), watt: String(s.watt), avoid: s.avoid};
    var c = card('好み');
    c.appendChild(el('span', {class: 'flabel', text: '体の目標'}));
    var seg = el('div', {class: 'seg', role: 'group', 'aria-label': '体の目標'});
    ['減らす', '保つ', '増やす'].forEach(function (g) {
      seg.appendChild(el('button', {type: 'button', 'aria-pressed': f.goal === g ? 'true' : 'false', text: g, onclick: function () { f.goal = g; render(); }}));
    });
    c.appendChild(seg);
    c.appendChild(el('span', {class: 'flabel', text: '作る曜日（その日と次の日の夜に食べる）'}));
    var days = el('div', {class: 'chips', role: 'group', 'aria-label': '作る曜日'});
    WEEK.forEach(function (w) {
      days.appendChild(el('button', {type: 'button', class: 'chip', 'aria-pressed': f.cookDays.indexOf(w) >= 0 ? 'true' : 'false', text: w, onclick: function () {
        var i = f.cookDays.indexOf(w);
        if (i >= 0) f.cookDays.splice(i, 1); else f.cookDays.push(w);
        render();
      }}));
    });
    c.appendChild(days);
    function field(id, label, key, numeric) {
      var input = el('input', {type: 'text', id: id, inputmode: numeric ? 'numeric' : null, autocomplete: 'off', oninput: function () { f[key] = input.value; }});
      input.value = f[key];
      return el('label', {for: id}, el('span', {class: 'flabel', text: label}), input);
    }
    c.appendChild(el('div', {class: 'two'}, field('mp-budget', '1週間の予算（円）', 'budget', true), field('mp-watt', 'レンジのW数', 'watt', true)));
    c.appendChild(field('mp-avoid', '苦手な物・アレルギー（なくてもよい）', 'avoid', false));
    var note = el('p', {class: 'warnline', role: 'status'});
    c.appendChild(note);
    c.appendChild(el('button', {type: 'button', class: 'btn wide', text: '保存', onclick: function () {
      if (!f.cookDays.length) { note.textContent = '作る曜日を1つ以上選んでください'; return; }
      if (!/^\d+$/.test(String(f.budget).replace(/[,円]/g, '').trim()) || !/^\d+$/.test(String(f.watt).trim())) { note.textContent = '予算とW数は数字で入れてください'; return; }
      mealChange({type: 'settings', values: {goal: f.goal, budget: f.budget, cookDays: f.cookDays.join(','), watt: f.watt, avoid: f.avoid}});
      state.mealPref = null;
      state.mealNote = '好みを保存しました。次に献立を作る時から使います';
      render();
    }}));
    return c;
  }

  function mealView() {
    var frag = document.createDocumentFragment(), m = state.meal, d = m.data;
    frag.appendChild(el('div', {class: 'head'}, el('h1', {text: 'ごはん'})));
    var seg = el('div', {class: 'seg', role: 'group', 'aria-label': 'ごはんの中の切りかえ'});
    MEAL_SUBS.forEach(function (t) {
      seg.appendChild(el('button', {type: 'button', 'aria-pressed': state.mealSub === t[0] ? 'true' : 'false', text: t[1],
        onclick: function () { state.mealSub = t[0]; state.mealNote = ''; render(); }}));
    });
    frag.appendChild(seg);
    if (!d) { frag.appendChild(el('p', {class: 'msg', text: m.loading ? '読み込み中…' : MEAL_ERRORS[m.error] || MEAL_ERRORS.offline})); return frag; }
    var end = d.week ? mealMd(shiftDate(d.week, 6)) : '';
    frag.appendChild(el('p', {class: 'status meal-sum', text: mealMd(d.week) + '〜' + end + '　食費の目安 ' + d.total.toLocaleString('ja-JP') + '円 ／ 予算 ' +
      d.settings.budget.toLocaleString('ja-JP') + '円' + (d.pending ? '　（送信待ち ' + d.pending + '件）' : '') + (m.from === 'cache' ? '　保存済みを表示中' : '')}));
    if (state.mealBusy) frag.appendChild(el('p', {class: 'busyline', role: 'status', text: state.mealBusy}));
    if (state.mealNote) frag.appendChild(el('p', {class: /作れません|電波|違い|見つかり|変わり|入れて/.test(state.mealNote) ? 'warnline' : 'status', role: 'status', text: state.mealNote}));
    if (d.week !== store.mealWeek()) {
      frag.appendChild(el('p', {class: 'msg', text: '週が変わりました'}));
      frag.appendChild(el('button', {type: 'button', class: 'btn wide', text: '今週を読み込む', onclick: loadMeal}));
      return frag;
    }
    frag.appendChild(state.mealSub === 'shop' ? mealShopView(d) : state.mealSub === 'book' ? mealBookView(d) : state.mealSub === 'pref' ? mealPrefView(d) : mealWeekView(d));
    return frag;
  }

  // 朝刊のいちばん上：今日作るもの・今夜食べるもの。
  function mealTodayCard() {
    var d = store.savedMeal(), today = store.today(), w = WEEK[new Date(today + 'T00:00:00Z').getUTCDay()];
    function go() { state.tab = 'meal'; state.mealSub = 'week'; loadMeal(); window.scrollTo(0, 0); }
    if (!d || d.week !== store.mealWeek() || !d.plan) {
      if (w !== '日' && !(d && d.week === store.mealWeek())) return null;
      return card('ごはん', el('p', {class: 'status', text: '今週の献立がまだありません。'}), el('button', {type: 'button', class: 'btn2 wide', text: 'ごはんを開く', onclick: go}));
    }
    var names = function (day) { return day.dishes.map(function (x) { return x.name; }).join('・'); };
    var cook = d.plan.days.filter(function (x) { return x.cook === w; })[0];
    var eat = d.plan.days.filter(function (x) { return eatThisWeek(x).indexOf(w) >= 0; })[0];
    if (!cook && !eat) return null;
    var c = card('ごはん');
    if (cook) c.appendChild(el('p', null, el('b', {text: '今日作る　'}), names(cook)));
    else c.appendChild(el('p', null, el('b', {text: '今夜　'}), names(eat) + '（作り置きを温める）'));
    c.appendChild(el('button', {type: 'button', class: 'btn2 wide', text: '作り方を見る', onclick: go}));
    return c;
  }

  function render() {
    var view = document.getElementById('view'), tabs = document.getElementById('tabs');
    var active = document.activeElement;
    var keep = active && view.contains(active) && active.getAttribute('aria-label');
    view.replaceChildren(
      state.tab === 'paper' ? paperView() :
      state.tab === 'plan' ? planView() :
      state.tab === 'schedule' ? scheduleView() :
      state.tab === 'settings' ? settingsView() :
      state.tab === 'money' ? moneyView() :
      state.tab === 'meal' ? mealView() :
      state.tab === 'why' ? whyView() :
      soonView(TABS.filter(function (t) { return t[0] === state.tab; })[0][1]));
    tabs.replaceChildren.apply(tabs, TABS.map(function (t) {
      return el('button', {type: 'button', 'aria-current': state.tab === t[0] ? 'page' : null, text: t[1],
        onclick: function () {
          state.tab = t[0];
          if (t[0] === 'paper') { state.date = store.today(); load(); }
          else if (t[0] === 'plan') loadPlan();
          else if (t[0] === 'schedule') loadDay();
          else if (t[0] === 'settings') { render(); loadSettings(); }
          else if (t[0] === 'money') loadMoney();
          else if (t[0] === 'meal') { state.mealPref = null; loadMeal(); }
          else if (t[0] === 'why') { state.whyArm = null; loadWhy(); }
          else render();
          window.scrollTo(0, 0);
        }});
    }));
    pinToday();
    if (keep) { // 描き直しても、入力中の場所を保つ
      var again = view.querySelector('[aria-label="' + keep.replace(/"/g, '\\"') + '"]');
      if (again) again.focus();
    }
  }

  window.addEventListener('online', function () {
    flush().then(function () { if (state.tab === 'plan') loadEvents(); });
    if (state.tab === 'paper' && state.from !== 'net') load();
  });
  window.addEventListener('offline', function () { if (state.tab === 'plan') render(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    flush();
    if (state.tab === 'plan') loadEvents();
    if (state.tab === 'schedule') loadDay();
    if (state.tab === 'money' && !dlg) loadMoney();
    if (state.tab === 'why' && !dlg) loadWhy();
    lastPin = ''; // 通知欄から消されていても出し直す
    if (pinOn() && state.tab !== 'schedule') store.day(store.today()).then(pinToday);
    // 日をまたいで開き直した時は、今日の朝刊に切り替える
    if (state.tab === 'paper' && state.paper && state.paper.date !== store.today() && state.date === state.paper.date
        && shiftDate(state.date, 1) === store.today()) { state.date = store.today(); load(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

  if (location.hash === '#schedule') { state.tab = 'schedule'; loadDay(); }
  else if (location.hash === '#money') { state.tab = 'money'; loadMoney(); }
  else if (location.hash === '#meal') { state.tab = 'meal'; loadMeal(); }
  else if (location.hash === '#why') { state.tab = 'why'; loadWhy(); }
  else load();
  if (pinOn() && state.tab !== 'schedule') store.day(store.today()).then(pinToday);
  flush();
})();
