const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* v704 增强模型候选下拉（用户实报「列表弹出后滚动设置页，列表不跟随输入框」；开发号 v703 让渡，落库 v704）：原生 datalist
 * 弹窗是 Chromium 管理的浏览器级 popup、不随 .zu-settings-body 滚动重定位，换成 row 内
 * absolute 自绘浮层（处于滚动流内天然跟随）。本套件钉死关键契约，防止回退成 datalist 或丢掉
 * 跟随锚定与关闭路径。 */

const dom = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
const logic = fs.readFileSync(path.join(__dirname, '../src/overlay/09-instance-settings-and-notes.js'), 'utf8');
const tooltips = fs.readFileSync(path.join(__dirname, '../src/overlay/01-git-and-doc-tooltips.js'), 'utf8');

test('datalist is fully retired from the enhance model field', () => {
  assert.doesNotMatch(dom, /list="zu-ep-model-options"/, 'input must not reference a datalist');
  assert.doesNotMatch(dom, /<datalist/, 'no datalist element anywhere in the panel HTML');
  assert.doesNotMatch(logic, /zu-ep-model-options/, 'no stale datalist id in the logic shard');
});

test('dropdown width matches the input, not the whole row', () => {
  assert.match(dom, /<span class="zu-ep-model-inputwrap"><input class="zu-ep-model"/, 'wrapper wraps the input only');
  assert.match(dom, /zu-ep-model-listbox" role="listbox" hidden><\/span><\/span><button/, 'listbox lives inside the wrapper, button stays outside');
  assert.match(dom, /\.zu-settings \.zu-ep-model-inputwrap\{position:relative;flex:1;min-width:0\}/, 'wrapper is the positioning anchor and inherits the input flex slot');
  assert.match(dom, /\.zu-settings \.zu-ep-model-inputwrap input\{display:block;width:100%/, 'input fills the wrapper');
  assert.doesNotMatch(dom, /\.zu-settings \.zu-ep-model-row input\{flex:1/, 'old row-level input flex rule is gone');
});

test('dropdown is an absolute layer anchored inside the scroll flow', () => {
  assert.match(dom, /\.zu-settings \.zu-ep-model-row\{position:relative;/, 'row is the positioning anchor');
  assert.match(dom, /\.zu-settings \.zu-ep-model-list\{position:absolute;top:calc\(100% \+ 4px\)/, 'list opens under the input inside .zu-settings-body, so it follows scrolling');
  assert.match(dom, /\.zu-settings \.zu-ep-model-list\[hidden\]\{display:none\}/, 'explicit hidden pin: display:flex would override the UA [hidden] rule');
  assert.match(dom, /z-index:3;display:flex;flex-direction:column/, 'list sits above the sticky .zu-ep-footer (z:2, later in DOM order)');
  assert.match(dom, /overscroll-behavior:contain;padding:4px;border:1px solid var\(--zu-ui-c-border/, 'list scrolls internally and never chains scrolling to the panel');
});

test('candidate items own their hidden state and do not inherit menu-button styling', () => {
  assert.match(dom, /\.zu-settings \.zu-ep-model-row \.zu-ep-model-item\{[^}]*filter:none/, 'item resets the brightness filter inherited from .zu-settings .zu-ep button:hover');
  assert.match(dom, /\.zu-settings \.zu-ep-model-row \.zu-ep-model-item\[hidden\]\{display:none\}/, 'item display:block is an author rule and would override the UA [hidden] stylesheet on its own; do not rely on the .zu-ep blanket rule');
});

test('keyboard path respects IME composition and keeps the highlight visible', () => {
  assert.match(logic, /if \(e\.isComposing \|\| e\.keyCode === 229\) return true;/, 'composition keystrokes must not move the highlight or hijack Enter');
  assert.match(logic, /cur\.scrollIntoView\(\{ block: "nearest" \}\)/, 'long lists scroll the highlighted item into view');
  assert.match(logic, /item\.setAttribute\("role", "option"\); item\.setAttribute\("aria-selected", "false"\)/, 'options carry an initial aria-selected state');
});

test('the dropdown is registered as a settings child modal and mirrors aria-expanded', () => {
  assert.match(tooltips, /ZU_SET_CHILD_MODAL_SEL = "[^"]*\.zu-ep-model-list/, 'open menu suspends the panel Escape handling so Esc only closes the menu');
  const reset = logic.slice(logic.indexOf('function epModelListReset'), logic.indexOf('function epModelMenuClose'));
  assert.ok(reset.length > 0, 'epModelListReset slice must exist');
  assert.match(logic, /list\.hidden = false;\s*\n\s*if \(input\.setAttribute\) input\.setAttribute\("aria-expanded", "true"\);/, 'open mirrors onto aria-expanded');
  assert.match(logic, /var list = panel\.querySelector\("\.zu-ep-model-list"\);\s*\n\s*if \(list\) list\.hidden = true;\s*\n\s*var input = panel\.querySelector\("\.zu-ep-model"\);\s*\n\s*if \(input && input\.setAttribute\) input\.setAttribute\("aria-expanded", "false"\);/, 'close mirrors onto aria-expanded');
});

test('the outside-close listener reaps itself after instance disposal', () => {
  assert.match(logic, /if \(typeof inactive === "function" && inactive\(\)\) \{ epModelMenuOutsideOff\(\); return; \}/, 'hot-reload disposal must not strand the document-level pointerdown listener');
});

test('candidates are buttons carrying the model id in dataset.value', () => {
  assert.match(logic, /function epModelItem\(id\) \{\s*var item = document\.createElement\("button"\);/, 'items are buttons, not datalist options');
  const cacheA = logic.indexOf('function epApplyModelCache'), cacheB = logic.indexOf('function epModelsErrorText');
  const reqA = logic.indexOf('function epRequestModels'), reqB = logic.indexOf('function epLoadHosts');
  assert.ok(cacheA > 0 && cacheB > cacheA && reqA > 0 && reqB > reqA, 'slice anchors must stay ordered');
  const cacheFn = logic.slice(cacheA, cacheB);
  const reqFn = logic.slice(reqA, reqB);
  assert.doesNotMatch(cacheFn, /createElement\("option"\)/, 'cache-apply no longer builds datalist options');
  assert.doesNotMatch(reqFn, /createElement\("option"\)/, 'fetch callback no longer builds datalist options');
});

test('close paths: capture-phase outside pointerdown paired with open, focusout, Escape', () => {
  assert.match(logic, /document\.addEventListener\("pointerdown", epModelMenu\.outside, true\);/, 'outside-close listener is capture-phase, added on open');
  assert.match(logic, /document\.removeEventListener\("pointerdown", epModelMenu\.outside, true\);/, 'the same listener is removed on close');
  assert.match(logic, /panel\.addEventListener\("focusout", function \(e\) \{ if \(e\.target && e\.target\.classList && e\.target\.classList\.contains\("zu-ep-model"\)\) epModelMenuClose\(\); \}\);/, 'focusout closes the menu');
  assert.match(logic, /if \(e\.key === "Escape"\) \{ if \(epModelMenu\.open\) \{ epModelMenuClose\(\); e\.stopPropagation\(\); \} return true; \}/, 'Escape closes and only stops propagation while open');
});

test('selection rides pointerdown + preventDefault and replays the input chain', () => {
  assert.match(logic, /var item = t\.closest\("\.zu-ep-model-item"\);[\s\S]*?e\.preventDefault\(\);[\s\S]*?epModelMenuPick/, 'pick on pointerdown so the Windows focus steal cannot close the menu before the click');
  assert.match(logic, /input\.dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\);/, 'picking replays the input event through the existing dirty-state chain');
});

test('fill and clear points all go through the unified reset', () => {
  assert.doesNotMatch(logic, /panel\.querySelector\("\.zu-ep-model-list"\)\.textContent = "";/, 'no raw clears left; epModelListReset owns hiding');
  const calls = (logic.match(/(?<!function )epModelListReset\(\)/g) || []).length;
  assert.ok(calls >= 4, 'reset is used by saved-apply, cache-apply, fetch-callback and change-clear');
});
