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
    settingsFrom: null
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
    state.events = store.savedEvents(); state.presets = store.savedPresets();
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

  function openTaskForm() {
    var name = el('input', {type: 'text', id: 't-name', maxlength: '100', autocomplete: 'off'});
    var len = el('select', {id: 't-len', 'aria-label': 'かかる時間'});
    [15, 30, 45, 60, 90, 120, 180, 240].forEach(function (m) {
      var o = el('option', {value: String(m), text: hours(m)});
      if (m === 30) o.selected = true;
      len.appendChild(o);
    });
    var due = el('input', {type: 'date', id: 't-due', min: store.today()});
    openDialog('臨時タスクを足す', [
      el('label', {for: 't-name', text: 'やること'}), name,
      el('label', {for: 't-len', text: 'かかる時間'}), len,
      el('label', {for: 't-due', text: '期限（なくてもよい）'}), due
    ], [{label: '足して作り直す', kind: 'btn', run: function () {
      var n = name.value.trim();
      if (!n) return 'やることを入れてください';
      changeSettings(function (cfg) { cfg.tasks.push({id: newId(), name: n, minutes: Number(len.value), due: due.value}); }, true);
    }}]);
    name.focus();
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
    frag.appendChild(daySettings());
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
    var active = document.activeElement;
    var keep = active && view.contains(active) && active.getAttribute('aria-label');
    view.replaceChildren(
      state.tab === 'paper' ? paperView() :
      state.tab === 'plan' ? planView() :
      state.tab === 'schedule' ? scheduleView() :
      state.tab === 'settings' ? settingsView() :
      soonView(TABS.filter(function (t) { return t[0] === state.tab; })[0][1]));
    tabs.replaceChildren.apply(tabs, TABS.map(function (t) {
      return el('button', {type: 'button', 'aria-current': state.tab === t[0] ? 'page' : null, text: t[1],
        onclick: function () {
          state.tab = t[0];
          if (t[0] === 'paper') { state.date = store.today(); load(); }
          else if (t[0] === 'plan') loadPlan();
          else if (t[0] === 'schedule') loadDay();
          else if (t[0] === 'settings') { render(); loadSettings(); }
          else render();
          window.scrollTo(0, 0);
        }});
    }));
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
    // 日をまたいで開き直した時は、今日の朝刊に切り替える
    if (state.tab === 'paper' && state.paper && state.paper.date !== store.today() && state.date === state.paper.date
        && shiftDate(state.date, 1) === store.today()) { state.date = store.today(); load(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

  if (location.hash === '#schedule') { state.tab = 'schedule'; loadDay(); } else load();
  flush();
})();
