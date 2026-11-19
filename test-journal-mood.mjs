// Temporary check: the journal mood button was removed, but moods stored on
// older entries must still survive a save and still show on the daily card.
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
class FakeRO {
  constructor(cb) { this.cb = cb; }
  observe(el) { this.cb([{ target: el, contentRect: { width: 900, height: 220, top: 0, left: 0 } }], this); }
  unobserve() {} disconnect() {}
}
for (const k of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 }, configurable: true, writable: true });
Object.defineProperty(globalThis, 'ResizeObserver', { value: FakeRO, configurable: true });
Object.defineProperty(dom.window, 'ResizeObserver', { value: FakeRO, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = false;
const box = { width: 900, height: 220, top: 0, left: 0, right: 900, bottom: 220, x: 0, y: 0 };
dom.window.Element.prototype.getBoundingClientRect = () => box;
Object.defineProperty(dom.window.Element.prototype, 'offsetWidth', { get: () => 900 });
Object.defineProperty(dom.window.Element.prototype, 'offsetHeight', { get: () => 220 });

globalThis.__TEST_SIGNED_IN__ = true;
writeFileSync('src/__api-shim.js', [
  "import { createApi } from './api.js';",
  "import { makeFakeClient } from '../fake-supabase.mjs';",
  "const client = makeFakeClient({ signedIn: true });",
  "export const api = (options = {}) => createApi(client, options);",
  "export const isConfigured = true;",
  "export const __client = client;",
  ''
].join('\n'));
const src = readFileSync('src/App.jsx', 'utf8').replace("from './api.js'", "from './__api-shim.js'");
writeFileSync('src/__app.jsx', src);

const { createServer } = await import('vite');
const server = await createServer({ configFile: 'vite.config.js', server: { middlewareMode: true },
  appType: 'custom', logLevel: 'error' });
const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');

let bad = 0;
const must = (c, m) => { if (!c) { console.log('  FAIL ' + m); bad++; } };
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const host = document.createElement('div');
document.body.appendChild(host);

const shim = await server.ssrLoadModule('/src/__api-shim.js');
const client = shim.__client;
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const day = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
const other = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-01';
client.__tables.journal_entries.push({
  user_id: client.__USER, day: day, mood: 4, tags: [], body: 'legacy thought',
  updated_at: now.toISOString()
});

createRoot(host).render(React.createElement((await server.ssrLoadModule('/src/__app.jsx')).default));
await tick(600);

const $ = (s) => host.querySelector(s);
const $$ = (s) => [...host.querySelectorAll(s)];
const nav = (label) => $$('.nav-pill').find((b) => b.textContent.trim() === label);

console.log('1. the mood button is gone from the journal editor');
click(nav('Journal')); await tick(400);
must(!!$('.journal-view'), 'journal view is showing');
must(!$('.journal-mood'), 'no .journal-mood block');
must($$('.mood-btn').length === 0, 'no mood buttons');
must(!!$('.journal-date input'), 'the date picker is still there');
must(!!$('.journal-tags'), 'the tag row is still there');
console.log('   mood buttons in the DOM: ' + $$('.mood-btn').length);

console.log('\n2. the stored mood survives a save');
const ta = $('.journal-textarea');
must(ta.value === 'legacy thought', 'the entry hydrated, got "' + ta.value + '"');
const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
setTa.call(ta, 'legacy thought edited');
ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
await tick(200);
click($('.save-btn')); await tick(400);
const row = client.__tables.journal_entries.find((r) => r.day === day);
must(row && row.mood === 4, 'the mood is still stored, got ' + (row && row.mood));
must(row && row.body === 'legacy thought edited', 'the text was saved, got ' + (row && row.body));
console.log('   stored row: mood=' + (row && row.mood) + ' body=' + (row && row.body));

console.log('\n3. a fresh day stores no mood');
const dateInput = $('.journal-date input');
const setIn = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
setIn.call(dateInput, other);
dateInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
await tick(300);
const ta2 = $('.journal-textarea');
setTa.call(ta2, 'a brand new day');
ta2.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
await tick(200);
click($('.save-btn')); await tick(400);
const row2 = client.__tables.journal_entries.find((r) => r.day === other);
must(row2 && (row2.mood === null || row2.mood === undefined), 'no mood stored, got ' + (row2 && row2.mood));
console.log('   stored row: mood=' + (row2 && row2.mood));

console.log('\n4. the daily card still shows a stored mood');
setIn.call($('.journal-date input'), day);
$('.journal-date input').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
await tick(300);
click(nav('Daily')); await tick(400);
must(!!$('.daily-journal-mood'), 'the daily card shows the mood chip');
console.log('   chip reads: "' + ($('.daily-journal-mood') || {}).textContent + '"');

await server.close();
unlinkSync('src/__app.jsx');
unlinkSync('src/__api-shim.js');
console.log(bad ? '\n' + bad + ' failure(s)' : '\nmood button removed; stored moods preserved');
process.exit(bad ? 1 : 0);
