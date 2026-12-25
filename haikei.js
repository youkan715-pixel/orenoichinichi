// 後ろの動く背景。配置には一切さわらない（固定の canvas を文字とカードの後ろに敷くだけ。操作は素通り）。
// どのアプリも同じファイル。使う絵は <script src="haikei.js" data-e="活字"> の data-e で選ぶ。元は 単語帳アプリ/haikei.js。
(() => {
const TAU = Math.PI * 2, rnd = n => { const x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
const cl = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), ease = x => { x = cl(x); return x * x * (3 - 2 * x); };
const SERIF = '"Hoefler Text","Iowan Old Style",Georgia,serif', AB = 'abdefgjkpqrtwyzæðʃʒŋəθʊɪʌɔɑɜɛˈː', IPA = ['/ˈlæŋɡwɪdʒ/', '/θɪŋk/', '/ˈmeʒɚ/', '/ʃʊr/', '/ˈvɔɪs/', '/əˈtʃiːv/', '/ˈjuːʒuəl/', '/bɪˈliːv/'];
// 文字やぼかしは描くのが重いので、1回だけ小さな絵にして使い回す（中心が今の原点に来る）
const stamps = new Map();
function stamp(c, R, key, w, h, make){
  key += '|' + R; let e = stamps.get(key);
  if (!e){ if (stamps.size > 400) stamps.clear(); e = document.createElement('canvas'); e.width = Math.ceil(w * R); e.height = Math.ceil(h * R); const g = e.getContext('2d'); g.setTransform(R, 0, 0, R, e.width / 2, e.height / 2); make(g); stamps.set(key, e); }
  c.drawImage(e, -e.width / 2 / R, -e.height / 2 / R, e.width / R, e.height / R);
}
// 絵：c 描く先 / w h 画面の大きさ / t 秒 / k 反応してからの秒（まだなら 99） / C 色
const E = {
  // ばらばらの文字が漂う。反応すると少しだけ速く流れる
  活字(c, w, h, t, k, C, S){
    S.o = (S.o || 0) + (S.l ? Math.min(.1, t - S.l) : 0) * (1 + (k < 2 ? 14 * (1 - k / 2) ** 2 : 0)); S.l = t;
    const N = Math.round(cl(w * h / 5200, 40, 190));
    for (let i = 0; i < N; i++){
      const z = Math.round(13 + rnd(i + 9) ** 2 * 34), x = (rnd(i) * (w + 80) + S.o * (2 + rnd(i + 3) * 5)) % (w + 80) - 40, y = rnd(i + 77) * h + Math.sin(t * .2 + i) * 8;
      c.save(); c.translate(x, y); c.rotate((rnd(i + 5) - .5) * 1.1 + Math.sin(t * .13 + i) * .12);
      const ipa = i % 8 === 3, col = i % 9 ? C.ink : C.ac, size = ipa ? 17 : z, word = ipa ? IPA[(i >> 3) % IPA.length] : AB[Math.floor(rnd(i + 200) * AB.length)];   // 8つに1つは、つながった発音記号
      c.globalAlpha = ipa ? .3 : i % 9 ? .1 + rnd(i + 31) * .16 : .42;
      stamp(c, C.R, word + size + col, ipa ? 130 : size * 2, size * 2, g => { g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = size + 'px ' + SERIF; g.fillStyle = col; g.fillText(word, 0, 0); });
      c.restore();
    }
  },
  // 路線図。電車がゆっくり進み、通った駅に明かりがつく。反応すると電車が1本出る
  路線図(c, w, h, t, k, C, S){
    if (S.w !== w || S.h !== h){
      S.w = w; S.h = h; S.L = [];
      const add = (len, side, n, up) => { const P = [], put = (a, b) => P.push(up ? [b, a] : [a, b]); let a = -20, b = side, i = 0; put(a, b);
        while (a < len + 20){ a += 70 + rnd(n * 9 + i) * 110; put(a, b); const d = (rnd(n * 5 + i) > .5 ? 1 : -1) * (24 + rnd(n + i * 3) * 34); a += Math.abs(d); b += d; put(a, b); i++; }
        const D = [0]; for (let j = 1; j < P.length; j++) D.push(D[j - 1] + Math.hypot(P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1])); S.L.push({P, D, len: D[D.length - 1], n}); };
      for (let y = 26, n = 1; y < h; y += 150, n++) add(w, y, n, false);
      for (let x = 8, n = 40; x < w + 10; x += Math.max(150, (w - 16) / Math.round(w / 230)), n++) add(h, x, n, true);
    }
    c.lineCap = c.lineJoin = 'round';
    S.L.forEach((R, li) => {
      const {P, D, len} = R, at = s => { let i = 1; while (i < D.length - 1 && D[i] < s) i++; const u = cl((s - D[i - 1]) / (D[i] - D[i - 1])); return [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u]; };
      c.strokeStyle = C.ink; c.globalAlpha = .13; c.lineWidth = 3; c.beginPath(); P.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); c.stroke();
      const H = []; if (li % 2 === 0) H.push((t * 24 + li * 173) % (len + 260)); if (li < 2 && k < 5) H.push(ease(k / 4.6) * (len + 90));
      c.strokeStyle = C.ac; for (const q of H) for (let j = 0; j < 13; j++){ const s = q - j * 5; if (s < 5 || s > len) continue; c.globalAlpha = (1 - j / 13) * .85; c.beginPath(); c.moveTo(...at(s)); c.lineTo(...at(s - 5)); c.stroke(); }
      for (let s = 40 + rnd(R.n) * 40, i = 0; s < len - 10; s += 62 + rnd(R.n + i++) * 50){
        const p = at(s), lit = Math.max(0, ...H.map(x => x >= s ? Math.exp(-(x - s) / 130) : 0));
        c.globalAlpha = 1; c.fillStyle = C.bg; c.beginPath(); c.arc(...p, 4, 0, TAU); c.fill();
        c.strokeStyle = c.fillStyle = lit > .1 ? C.ac : C.ink; c.lineWidth = 1.5; c.globalAlpha = .32 + lit * .6; c.beginPath(); c.arc(...p, 4, 0, TAU); c.stroke();
        if (lit > .05){ c.globalAlpha = lit; c.beginPath(); c.arc(...p, 2, 0, TAU); c.fill(); } c.lineWidth = 3;
      }
    });
  },
  // 日時計。光の向きが今の時刻（真上が昼の12時、右回り）。済ませると、その時間の目盛りに色が残り、光がひと回りする
  日時計(c, w, h, t, k, C, S){
    const X = w / 2, Y = h * .44, R = Math.max(Math.min(w, h) * .47, Math.min(w * .5 - 40, h * .8)), n = new Date();
    const a = (n.getHours() + n.getMinutes() / 60 + (k < 3.2 ? 24 * ease(k / 3.2) : 0) - 12) / 24 * TAU - Math.PI / 2, far = Math.hypot(w, h);
    const g = c.createRadialGradient(X, Y, 20, X, Y, far * .62); g.addColorStop(0, C.ac); g.addColorStop(1, 'transparent'); c.fillStyle = g;
    for (let i = 0; i < 9; i++){ const q = .05 + i * .045; c.globalAlpha = .05; c.beginPath(); c.moveTo(X, Y); c.arc(X, Y, far, a - q, a + q); c.fill(); }
    c.strokeStyle = C.ink; c.lineWidth = .8; c.globalAlpha = .12; for (let q = 60; q < far * .6; q += 74){ c.beginPath(); c.arc(X, Y, q, 0, TAU); c.stroke(); }
    const done = marks();
    for (let i = 0; i < 96; i++){ const q = i / 96 * TAU - Math.PI / 2, L = i % 12 ? i % 4 ? 5 : 10 : 18, d = Math.atan2(Math.sin(q - a), Math.cos(q - a)), near = Math.exp(-d * d / .05), on = i % 4 === 0 && done.includes((i / 4 + 12) % 24);
      c.strokeStyle = on || near > .4 ? C.ac : C.ink; c.globalAlpha = on ? .95 : .24 + near * .66; c.lineWidth = on ? 2.4 : 1.2; c.beginPath(); c.moveTo(X + R * Math.cos(q), Y + R * Math.sin(q)); c.lineTo(X + (R + L) * Math.cos(q), Y + (R + L) * Math.sin(q)); c.stroke(); }
    c.strokeStyle = C.ac; c.globalAlpha = .8; c.lineWidth = 1.5; c.beginPath(); c.moveTo(X, Y); c.lineTo(X + (R - 8) * Math.cos(a), Y + (R - 8) * Math.sin(a)); c.stroke();
  },
  // 波紋。押した所から輪が広がる
  波紋(c, w, h, t, k, C, S){
    const D = [], N = Math.round(cl(w * h / 90000, 4, 9)), T = 11;
    for (let i = 0; i < N; i++){ const p = t / T + i / N, m = Math.floor(p); D.push([rnd(m * 7 + i) * w, rnd(m * 3 + i * 5) * h, (p - m) * T, 0]); }
    if (k < T) D.push([S.x ?? w / 2, S.y ?? h / 2, k, 1]);
    for (const [x, y, a, me] of D) for (let j = 0; j < 7; j++){ const q = (a - j * .42) * 40; if (q <= 0) continue;
      c.globalAlpha = cl(Math.exp(-q / 170) * (1 - j * .1) * Math.min(1, (T - a) / 2) * (me ? .95 : .75)); c.strokeStyle = me ? C.ac : C.ink; c.lineWidth = me ? 1.6 : 1; c.beginPath(); c.ellipse(x, y, q, q * .42, 0, 0, TAU); c.stroke(); }
  },
  // 風。反応すると追い風が吹く
  風(c, w, h, t, k, C, S){
    const g = k < 3 ? Math.sin(k / 3 * Math.PI) : 0, N = Math.round(h / 17), n = Math.ceil(w / 11) + 12, z = Math.max(1, w / 520); S.o = (S.o || 0) + (S.l ? Math.min(.1, t - S.l) : 0) * (1 + g * 5); S.l = t;
    for (let i = -6; i < N + 6; i++){ const P = []; let x = -20, y = i * 17;
      for (let j = 0; j < n; j++){ P.push(x, y); const q = .5 * Math.sin(x * .009 / z + t * .05 + i * .02) + .45 * Math.sin(y * .012 - t * .07) - .1; x += 12 * Math.cos(q); y += 12 * Math.sin(q); }
      c.strokeStyle = C.ink; c.lineWidth = .8; c.globalAlpha = .14; c.beginPath(); for (let j = 0; j < n; j++) j ? c.lineTo(P[j * 2], P[j * 2 + 1]) : c.moveTo(P[0], P[1]); c.stroke();
      const e = i + 9, ac = e % 3 === 0; if (e % 2 && g < .05) continue;
      const T = n / 5 + rnd(e) * n / 7, u = Math.floor((S.o + rnd(e + 40) * T) % T / T * (n + 14)); c.strokeStyle = ac ? C.ac : C.ink; c.lineWidth = 1.7;
      for (let j = Math.max(1, u - 10); j <= Math.min(n - 1, u); j++){ c.globalAlpha = (1 - (u - j) / 11) * (ac ? .9 : .42) * (e % 2 ? g : 1); c.beginPath(); c.moveTo(P[j * 2 - 2], P[j * 2 - 1]); c.lineTo(P[j * 2], P[j * 2 + 1]); c.stroke(); } }
  },
  // ラリー。街の灯りの中を、言葉の玉が左右に行き来する。左が相手、右が自分。返すと強い玉が飛び、弧が残って灯りが1つともる
  ラリー(c, w, h, t, k, C, S){
    // 灯り：ピントの外れた玉ぼけ。縁ほど少し明るい。奥の小さな点は、ぴったり合った遠くの窓
    const dark = document.documentElement.dataset.theme === 'dark', HUE = dark ? ['#ffb454', '#ff8a5c', '#ffd9a0', '#ffb454', C.ac] : ['#f0a030', '#ee8058', '#f2b860', '#f0a030', C.ac], N = Math.round(cl(w * h / 13000, 20, 70));
    c.globalCompositeOperation = dark ? 'lighter' : 'source-over';
    for (let i = 0; i < N; i++){ const far = i % 3 === 0, z = far ? 1.2 + rnd(i + 9) * 1.3 : 12 + rnd(i + 9) ** 1.7 * 44, W = w + 140, x = ((rnd(i) * W + t * (1 + z * .08)) % W) - 70, y = (.03 + rnd(i + 77) ** .8 * .97) * h + Math.sin(t * .15 + i) * 5;
      const on = !far && i % 6 === 1 && k < 5 ? Math.sin(cl(k / 5) * Math.PI) * .5 : 0, a = (far ? .75 : dark ? .17 + rnd(i + 31) * .2 : .2 + rnd(i + 31) * .2) * (1 + .16 * Math.sin(t * .7 + i * 2)) + on * .5;
      c.globalAlpha = cl(a); if (far){ c.fillStyle = HUE[i % 5]; c.beginPath(); c.arc(x, y, z, 0, TAU); c.fill(); continue; }
      const g = c.createRadialGradient(x, y, 0, x, y, z), q = HUE[i % 5]; g.addColorStop(0, q + '66'); g.addColorStop(.72, q + '99'); g.addColorStop(.88, q); g.addColorStop(1, q + '00'); c.fillStyle = g; c.beginPath(); c.arc(x, y, z, 0, TAU); c.fill(); }
    c.globalCompositeOperation = 'source-over';
    const T = 3.2, spot = n => [n % 2 ? w - 14 : 14, h * (.14 + rnd(n * 3 + 5) * .7)];
    const fly = (a, b, up, u, mine, wide, keep) => { const at = v => [a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v - up * 4 * v * (1 - v)];
      c.strokeStyle = c.fillStyle = mine ? C.ac : C.ink; c.lineCap = 'round';
      if (keep > 0){ c.globalAlpha = keep; c.lineWidth = 1.2; c.beginPath(); for (let i = 0; i <= 60 * u; i++) i ? c.lineTo(...at(i / 60)) : c.moveTo(...at(0)); c.stroke(); }
      if (u < 1){ for (let i = 0; i < 26; i++){ const v = u - i * .011; if (v < .011) break; c.globalAlpha = (1 - i / 26) * (mine ? .8 : .5); c.lineWidth = wide * (1 - i / 30); c.beginPath(); c.moveTo(...at(v)); c.lineTo(...at(v - .011)); c.stroke(); }
        c.globalAlpha = .95; c.beginPath(); c.arc(...at(u), wide * .9, 0, TAU); c.fill(); } };
    if (k < 4.5) fly([w - 14, h * .66], [14, h * .3], h * .22, ease(cl(k / 1.5)), 1, 4.4, .7 * (1 - ease((k - 2) / 2.5)));
    else { const n = Math.floor(t / T), u = t / T - n; fly(spot(n), spot(n + 1), 50 + rnd(n) * h * .12, u, n % 2, 2.8, .16); }
  },
  // 帳簿。罫線の上に、T字の勘定と数字が漂う。正解すると左右の合計がそろい、締めの二重線が引かれる
  帳簿(c, w, h, t, k, C, S){
    const F = '"Hoefler Text","Iowan Old Style","Hiragino Mincho ProN","Yu Mincho",serif', G = 26, yen = n => (Math.floor(rnd(n) * 900 + 40) * 1000).toLocaleString('en-US');
    c.strokeStyle = C.ink; c.lineWidth = .7; c.globalAlpha = .1; for (let y = 14; y < h; y += G){ c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
    c.strokeStyle = C.ac; c.globalAlpha = .2; for (const x of [w / 2 - 1.5, w / 2 + 1.5, 7, w - 7]){ c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
    const NAME = ['現金', '売掛金', '仕入', '売上', '買掛金', '備品', '資本金', '借入金', '繰越商品', '当座預金', '未払金', '減価償却費'], WORD = ['借方', '貸方', '¥', '△', '合計', '残高', '摘要'];
    c.textBaseline = 'middle'; const N = Math.round(cl(w * h / 9500, 26, 96));
    for (let i = 0; i < N; i++){ const W = w + 200, x = ((rnd(i) * W + t * (2 + rnd(i + 3) * 4)) % W) - 100, y = rnd(i + 77) * h + Math.sin(t * .18 + i) * 6, m = i % 4;
      c.save(); c.translate(x, y); c.rotate((rnd(i + 5) - .5) * .22); c.globalAlpha = i % 7 === 2 ? .42 : .15 + rnd(i + 31) * .13; const col = i % 7 === 2 ? C.ac : C.ink;
      stamp(c, C.R, 'T' + i + col, 160, m ? 50 : 130, c => { c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = c.strokeStyle = col;
      if (m === 0){ const z = .85 + rnd(i + 9) * .5; c.scale(z, z); c.lineWidth = 1.1; c.beginPath(); c.moveTo(-52, 0); c.lineTo(52, 0); c.moveTo(0, 0); c.lineTo(0, 44); c.stroke();
        c.font = '14px ' + F; c.fillText(NAME[(i >> 2) % NAME.length], 0, -11); c.font = '12px ' + F; c.textAlign = 'right'; c.fillText(yen(i), -5, 14); c.fillText(yen(i + 60), 50, 14); if (i % 3) c.fillText(yen(i + 90), -5, 32); }
      else if (m === 3){ c.font = 15 + rnd(i + 9) * 15 + 'px ' + F; c.fillText(WORD[(i >> 2) % WORD.length], 0, 0); }
      else { c.font = 13 + rnd(i + 9) ** 2 * 20 + 'px ' + F; c.fillText(yen(i + 20), 0, 0); } });
      c.restore(); }
    if (k < 6){ const p = ease(k / 1.1), f = 1 - ease((k - 4) / 2), v = Math.round(1250 * p) * 1000; c.strokeStyle = c.fillStyle = C.ac; c.lineWidth = 1.6; c.font = '19px ' + F; c.textAlign = 'right';
      for (const y of [44, h * .37, h * .72]){ c.globalAlpha = .85 * f; for (const d of [0, 4]){ c.beginPath(); c.moveTo(0, y + d); c.lineTo(w * ease((k - .5) / 1), y + d); c.stroke(); }
        if (y > 60){ c.fillText(v.toLocaleString('en-US'), w / 2 - 12, y - 13); c.fillText(v.toLocaleString('en-US'), w - 14, y - 13); } } }
  },
  // 方眼ノート。見えないペンが図をかく。広い画面では左右の余白にかわるがわるかく
  方眼ノート(c, w, h, t, k, C, S){
    const G = 20; c.strokeStyle = C.ink; c.lineWidth = .7;
    for (let x = (w % G) / 2, i = 0; x < w; x += G, i++){ c.globalAlpha = i % 5 ? .055 : .11; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
    for (let y = 8, i = 0; y < h; y += G, i++){ c.globalAlpha = i % 5 ? .055 : .11; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
    const T = 11, hit = k < T, s = hit ? k : t % T, n = hit ? (S.n || 0) + 1 : Math.floor(t / T), side = (w - 720) / 2, wide = side > 200;
    const X = wide ? n % 2 ? side / 2 : w - side / 2 : w / 2, Y = h * (wide ? .3 + rnd(n) * .4 : .8), z = wide ? Math.min(1.3, side / 260) : 1.25;
    const cur = (f, a, b) => Array.from({length: 81}, (_, i) => f(a + (b - a) * i / 80)), pt = q => [82 * Math.cos(q), 82 * Math.sin(q)];
    const F = [[[[-110, 60], [110, 60]], [[0, 80], [0, -96]], cur(u => [u, 44 - u * u * .0175], -88, 88)],
      [cur(pt, -1.57, TAU - 1.57), [pt(-1.9), pt(.55), pt(2.6), pt(-1.9)], [pt(-1.9), pt(1.24)]],
      [[[-118, 0], [118, 0]], cur(u => [u, -52 * Math.sin(u * .053)], -118, 118), cur(u => [u, -52 * Math.cos(u * .053)], -118, 118)],
      [[[-105, 62], [105, 62]], [[-70, 84], [-70, -92]], cur(u => [u, 42 - (u + 70) ** 2 * .0052], -58, 88), cur(u => [u, -74 + (u + 70) ** 2 * .0046], -58, 88)]][n % 4];
    c.save(); c.translate(X, Y); c.scale(z, z); c.lineCap = c.lineJoin = 'round'; const fade = 1 - ease((s - 8.6) / 2);
    F.forEach((P, i) => { const p = ease(s / 1.55 - i); if (p <= 0) return; const m = p * (P.length - 1), e = Math.floor(m), last = i === F.length - 1, tip = e < P.length - 1 ? P[e].map((v, j) => v + (P[e + 1][j] - v) * (m - e)) : P[e];
      c.strokeStyle = last ? C.ac : C.ink; c.globalAlpha = (last ? .9 : .42) * fade; c.lineWidth = last ? 1.9 : 1.3; c.beginPath(); P.slice(0, e + 1).forEach((q, j) => j ? c.lineTo(...q) : c.moveTo(...q)); c.lineTo(...tip); c.stroke();
      if (p < 1){ c.fillStyle = C.ac; c.beginPath(); c.arc(...tip, 3, 0, TAU); c.fill(); } });
    c.restore();
  }
};
// 日時計の「済ませた時間」。この端末にだけ、今日の分を残す
const DK = 'haikei-done', today = () => new Date().toDateString();
const marks = () => { try { const v = JSON.parse(localStorage.getItem(DK)); return v && v.day === today() && Array.isArray(v.h) ? v.h : []; } catch (e) { return []; } };
const mark = on => { const v = marks(), n = new Date().getHours(); if (on) v.push(n); else v.pop(); try { localStorage.setItem(DK, JSON.stringify({day: today(), h: v})); } catch (e) {} };
const me = document.currentScript, draw = E[me.dataset.e], still = matchMedia('(prefers-reduced-motion:reduce)');
if (!draw) return;
const layer = (host, css) => { const e = document.createElement('canvas'); e.setAttribute('aria-hidden', 'true'); e.style.cssText = css + ';inset:0;width:100%;height:100%;pointer-events:none;z-index:-1'; host.append(e); return {e, c: e.getContext('2d')}; };
const hd = document.querySelector('header'), head = hd && getComputedStyle(hd).position === 'sticky' ? hd : null, back = layer(document.body, 'position:fixed'), top = head && layer(head, 'position:absolute');
const C = {}, S = {}, F = []; let k0 = -1e9, last = 0, fly = null;
const V = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const colors = () => { C.bg = V('--bg') || V('--paper'); C.ink = V('--text') || V('--fg') || V('--ink'); C.ac = me.dataset.ac ? me.dataset.ac.split(',')[+(document.documentElement.dataset.theme === 'dark')] : V('--accent'); };
// カードに乗っていない文字（題名・注意書きなど）の後ろは絵を消す。地に色のある部品の中は、もともと絵が見えないので調べない
let bare = null;
function findBare(){
  bare = [];
  const walk = (e, top) => { for (const x of e.children){ if (x.tagName === 'CANVAS' || x.hidden) continue; const s = getComputedStyle(x);
    if (s.display === 'none' || (s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent')) continue;
    if ([...x.childNodes].some(n => n.nodeType === 3 && n.data.trim())) bare.push([x, top]); else walk(x, top); } };
  if (head) walk(head, true); const m = document.querySelector('main'); if (m) walk(m, false);
}
const hit = e => { S.n = (S.n || 0) + 1; if (e && e.clientX){ S.x = e.clientX; S.y = e.clientY; } else S.x = S.y = undefined; k0 = performance.now(); };
new MutationObserver(ms => { bare = null; const g = me.dataset.good; if (g && ms.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && n.tagName !== 'CANVAS' && (n.matches(g) || n.querySelector(g))))) hit(); again(); }).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open']});
function clear(c, inHead, ox, oy){
  if (!bare) findBare();
  c.save(); c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000'; c.globalAlpha = .9;
  const g = document.createRange();
  for (const [x, t] of bare){ if (t !== inHead) continue; g.selectNodeContents(x); const q = g.getBoundingClientRect(); if (!q.width || q.bottom < 0 || q.top > innerHeight) continue;
    const W = Math.ceil(q.width) + 6, H = Math.ceil(q.height); if (H > 2 * innerHeight){ c.fillRect(q.x - ox - 3, q.y - oy, W, H); continue; }
    c.save(); c.translate(q.x - ox - 3 + W / 2, q.y - oy + H / 2);
    stamp(c, 1, 'box' + W + 'x' + H, W + 48, H + 48, g => { g.fillStyle = g.shadowColor = '#000'; g.shadowBlur = 11; g.beginPath(); g.roundRect(-W / 2, -H / 2, W, H, 9); g.fill(); }); c.restore(); }
  c.restore();
}
function paint(ms){
  const w = innerWidth, h = innerHeight, R = C.R = lv ? 1 : Math.min(devicePixelRatio || 1, 2), k = calm() ? 99 : Math.min(99, (ms - k0) / 1000);
  const fit = (l, W, H) => { const a = Math.round(W * R), b = Math.round(H * R); if (l.e.width !== a || l.e.height !== b){ l.e.width = a; l.e.height = b; } l.c.setTransform(1, 0, 0, 1, 0, 0); l.c.globalAlpha = 1; l.c.clearRect(0, 0, a, b); };
  fit(back, w, h); back.c.setTransform(R, 0, 0, R, 0, 0); draw(back.c, w, h, still.matches ? 4 : ms / 1000, k, C, S);
  // 上の帯は後ろの絵の同じ場所を薄く写す（帯の地の色で隠れるため）
  if (top){ const r = head.getBoundingClientRect(); fit(top, r.width, r.height); top.c.globalAlpha = .7; top.c.drawImage(back.e, -Math.round(r.x * R), -Math.round(r.y * R)); top.c.setTransform(R, 0, 0, R, 0, 0); clear(top.c, true, r.x, r.y); }
  clear(back.c, false, 0, 0);
}
function letters(ms){
  if (!F.length){ if (fly){ fly.e.remove(); fly = null; } return; }
  if (!fly){ fly = layer(document.body, 'position:fixed'); fly.e.style.zIndex = 20; const R = Math.min(devicePixelRatio || 1, 2); fly.e.width = innerWidth * R; fly.e.height = innerHeight * R; fly.c.setTransform(R, 0, 0, R, 0, 0); }
  const c = fly.c; c.clearRect(0, 0, innerWidth, innerHeight); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = C.ac;
  for (let i = F.length - 1; i >= 0; i--){ const f = F[i]; f.t ??= ms + f.d; const u = (ms - f.t) / 850; if (u >= 1){ F.splice(i, 1); continue; } if (u < 0) continue;
    const e = 1 - (1 - u) ** 3; c.save(); c.globalAlpha = u < .7 ? .95 : (1 - u) / .3; c.translate(f.x + (f.X - f.x) * e + Math.sin(u * Math.PI) * f.b, f.y + (f.Y - f.y) * e); c.rotate(Math.sin(u * Math.PI) * f.r); c.font = (21 - 8 * e) + 'px ' + SERIF; c.fillText(f.s, 0, 0); c.restore(); }
}
// 重い端末への備え：コマが落ちていたら少し描くのを休み、休むと速くなる（＝背景のせい）時だけ、控えめ(1)→止める(2) と下げる。
// 省電力で元から30コマの端末や、ページ自身が重い時は、休んでも速くならないので下げない
let lv = 0, prev = 0, rest = 0, probe = 0, win = [], timer = 0;
const calm = () => still.matches || lv > 1;
function pace(ms){
  const d = ms - prev; prev = ms; rest ||= ms + 1500;
  if (d <= 0 || d > 1000 || ms < rest){ win = []; probe = 0; return; }
  win.push(d); if (win.length < (probe ? 20 : 45)) return;
  const m = win.sort((a, b) => a - b)[win.length >> 1]; win = [];
  if (!probe){ if (m > 24) probe = m; return; }
  if (m < probe * .75) back.e.dataset.lv = ++lv; else rest = ms + 60000;
  probe = 0;
}
// 止めている時も、文字の後ろだけは消し直す（スクロールなどが落ち着いてから1回）
function again(){ if (!calm()) return; clearTimeout(timer); timer = setTimeout(() => requestAnimationFrame(() => paint(last)), 160); }
function loop(ms){
  pace(ms); if (calm()){ F.length = 0; letters(ms); return again(); }
  if (!probe && ms - last > (lv ? 64 : 30)){ last = ms; paint(ms); }
  letters(ms); requestAnimationFrame(loop);
}
const start = () => { colors(); requestAnimationFrame(calm() ? paint : loop); };
// 反応：ページを移った時、data-tap の部品を押した時、data-good の表示（正解など）が出た時、チェックを付けた時
// （data-word があれば、チェックした行のその言葉の文字が data-to へ飛ぶ）
document.addEventListener('click', e => { if (e.target.closest('[role=tab],nav button,nav a' + (me.dataset.tap ? ',' + me.dataset.tap : ''))) hit(e); }, true);
document.addEventListener('change', e => {
  if (e.target.type !== 'checkbox' || e.target.closest('form,dialog,.dlg')) return;
  if (me.dataset.e === '日時計') mark(e.target.checked);
  if (calm()) return again();
  if (!e.target.checked) return;
  hit();
  const li = e.target.closest('li'), w = me.dataset.word && li && li.querySelector(me.dataset.word), to = me.dataset.to && document.querySelector(me.dataset.to);
  if (!w || !to) return;
  const text = [...w.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join('').trim().slice(0, 28), a = w.getBoundingClientRect(), b = to.getBoundingClientRect();
  [...text].forEach((s, i) => { if (s !== ' ') F.push({s, x: a.x + 14 + i * 9.5, y: a.y + 22, X: b.x + 34 + i * 1.5, Y: b.y + b.height / 2, d: i * 22, b: (rnd(i + S.n) - .5) * 70, r: (rnd(i + 3) - .5) * 2 }); });
}, true);
addEventListener('themechange', () => { colors(); again(); });
still.addEventListener('change', start); addEventListener('resize', again); addEventListener('scroll', again, {passive: true, capture: true});
start();
})();
