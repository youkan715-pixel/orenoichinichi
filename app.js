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
    sending: false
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
      if (state.tab === 'plan' || (n > 0 && state.tab === 'paper')) render();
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
      state.tab === 'settings' ? settingsView() :
      soonView(TABS.filter(function (t) { return t[0] === state.tab; })[0][1]));
    tabs.replaceChildren.apply(tabs, TABS.map(function (t) {
      return el('button', {type: 'button', 'aria-current': state.tab === t[0] ? 'page' : null, text: t[1],
        onclick: function () {
          state.tab = t[0];
          if (t[0] === 'paper') { state.date = store.today(); load(); }
          else if (t[0] === 'plan') loadPlan();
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
    // 日をまたいで開き直した時は、今日の朝刊に切り替える
    if (state.tab === 'paper' && state.paper && state.paper.date !== store.today() && state.date === state.paper.date
        && shiftDate(state.date, 1) === store.today()) { state.date = store.today(); load(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

  load();
  flush();
})();
