// 明るくする・暗くする。押すまでは端末の設定に合わせ、押したらこのアプリだけの設定として覚える。端末と同じ明るさに戻すと、また端末に合わせる。
// 各アプリの CSS は @media (prefers-color-scheme: dark) のまま。その条件をここで差し替えるだけ。どのアプリも同じファイル。<head> の <style> の後で読む。
// ボタンは HTML に <button data-theme-btn>（絵）か data-theme-btn="text"（文字）を置く。画面を作り直すアプリは themeButton(クラス, 'text') で作る。
(() => {
const KEY = 'theme:' + (location.pathname.split('/')[1] || ''), root = document.documentElement, os = matchMedia('(prefers-color-scheme:dark)');
const rules = [...document.styleSheets].flatMap(s => [...s.cssRules]).filter(r => r.media && /prefers-color-scheme/.test(r.media.mediaText)).map(r => [r, r.media.mediaText]);
const hasScheme = getComputedStyle(root).colorScheme !== 'normal';
const ICON = {light: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"/>', dark: '<path d="M20 14.2A8.3 8.3 0 0 1 9.8 4a8.3 8.3 0 1 0 10.2 10.2z"/>'};
let own = null; try { const v = localStorage.getItem(KEY); if (v === 'dark' || v === 'light') own = v; } catch (e) {}
const now = () => own || (os.matches ? 'dark' : 'light');
const face = b => { const to = now() === 'dark' ? 'light' : 'dark', t = to === 'light' ? '明るくする' : '暗くする';
  if (b.dataset.themeBtn === 'text') b.textContent = t;
  else { b.setAttribute('aria-label', t); b.title = t; b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;margin:auto">' + ICON[to] + '</svg>'; } };
function apply(){
  for (const [r, text] of rules) r.media.mediaText = !own ? text : own === 'dark' ? 'all' : 'not all';
  root.dataset.theme = now(); if (hasScheme) root.style.colorScheme = own || '';
  document.querySelectorAll('[data-theme-btn]').forEach(face); dispatchEvent(new Event('themechange'));
}
window.themeButton = (cls, kind) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls || ''; b.dataset.themeBtn = kind || ''; face(b); return b; };
document.addEventListener('click', e => { if (!e.target.closest('[data-theme-btn]')) return;
  const to = now() === 'dark' ? 'light' : 'dark'; own = to === (os.matches ? 'dark' : 'light') ? null : to;
  try { own ? localStorage.setItem(KEY, own) : localStorage.removeItem(KEY); } catch (x) {} apply(); });
os.addEventListener('change', () => { if (own === now() && own === (os.matches ? 'dark' : 'light')){ own = null; try { localStorage.removeItem(KEY); } catch (e) {} } apply(); });
apply(); document.addEventListener('DOMContentLoaded', apply);
})();
