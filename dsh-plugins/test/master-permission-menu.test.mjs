import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const client = readFileSync(new URL('../vssaros-master/lib/client.js', import.meta.url), 'utf8');
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

function setup(t, { desktop = true, blocked = false, zero = false, healthy = false } = {}) {
  const { window } = new JSDOM('<main><div data-plugin="@deepseek-ai/dsh-client-ui-permission-presets" data-slot="conversation.input.permission"><span style="anchor-name: --permission"><button>Mode</button></span></div></main>', { pretendToBeVisual: true });
  const { document } = window;
  if (desktop) document.documentElement.setAttribute('data-vssaros-chat-only', '0');
  Object.defineProperties(document.documentElement, { clientWidth: { value: 950 }, clientHeight: { value: 720 } });
  const frames = new Map();
  let nextFrame = 0;
  window.requestAnimationFrame = fn => { frames.set(++nextFrame, fn); return nextFrame; };
  window.cancelAnimationFrame = id => frames.delete(id);
  const flush = async () => {
    await Promise.resolve();
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(); }
  };
  const button = document.querySelector('button');
  button.getBoundingClientRect = () => rect(690, 663, 106, 28);
  const overlay = document.createElement('div');
  document.body.append(overlay);
  const menu = document.createElement('div');
  menu.setAttribute('data-menu-material', 'translucent');
  menu.setAttribute('data-anchor-side', 'top');
  menu.setAttribute('role', 'menu');
  menu.style.setProperty('position-anchor', '--permission');
  menu.innerHTML = '<button role="menuitem">Read only</button>';
  const item = menu.firstElementChild;
  let clicks = 0;
  item.onclick = () => clicks++;
  let topLayer = false;
  menu.showPopover = () => { assert.equal(menu.getAttribute('popover'), 'manual'); topLayer = true; };
  menu.hidePopover = () => { topLayer = false; };
  const isFixed = () => menu.hasAttribute('data-wb-permission-position');
  menu.getBoundingClientRect = () => isFixed() ? rect(
    parseFloat(menu.style.getPropertyValue('--wb-permission-left')), parseFloat(menu.style.getPropertyValue('--wb-permission-top')), 144, 140,
  ) : zero ? rect(0, 0, 0, 0) : healthy ? rect(690, 519, 144, 140) : rect(690, 800, 144, 140);
  document.elementFromPoint = (x, y) => {
    const r = menu.getBoundingClientRect();
    if (menu.isConnected && (!blocked || topLayer) && x >= r.left && x < r.right && y >= r.top && y < r.bottom) return item;
    return overlay;
  };
  let entry;
  window.__ModuleLoader__ = { load(value) { entry = value; } };
  runInNewContext(client, { window, document, MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window) });
  const cleanups = [];
  const require = { async: () => Promise.resolve({}) };
  entry.factory(require).apply({ effect(effect) { cleanups.push(effect()); } });
  t.after(() => { cleanups.forEach(dispose => dispose?.()); window.close(); });
  const open = async () => { document.body.append(menu); await flush(); };
  const centerHit = () => { const r = menu.getBoundingClientRect(); return document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); };
  return { window, document, button, menu, item, flush, open, centerHit, isFixed, isTop: () => topLayer && menu.isConnected && menu.hasAttribute('popover'), clicks: () => clicks };
}

test('desktop menu above a covering layer remains clickable using the existing options', async t => {
  const f = setup(t, { blocked: true });
  await f.open();
  assert.equal(f.centerHit() === f.item, true, 'the opened menu must receive pointer hits');
  f.centerHit().click();
  assert.equal(f.clicks(), 1);
  f.menu.remove();
  await f.flush();
  assert.equal(f.isFixed(), false);
  assert.equal(f.isTop(), false);
  assert.equal(f.menu.hasAttribute('popover'), false);
});

test('desktop recovers a mounted menu with zero initial geometry', async t => {
  const f = setup(t, { zero: true });
  await f.open();
  assert.equal(f.centerHit() === f.item, true, 'the fallback must measure the menu after removing anchor positioning');
  assert.equal(f.menu.getBoundingClientRect().bottom <= 663, true);
});

test('web menus and normally positioned desktop menus keep their native placement', async t => {
  const web = setup(t, { desktop: false, blocked: true });
  await web.open();
  assert.equal(web.isFixed(), false);
  assert.equal(web.isTop(), false);
  const desktop = setup(t, { healthy: true });
  await desktop.open();
  assert.equal(desktop.centerHit() === desktop.item, true);
  assert.equal(desktop.isFixed(), false);
  assert.equal(desktop.isTop(), false);
});

test('desktop corrections never raise the permission menu above a modal dialog', async t => {
  const f = setup(t, { blocked: true });
  await f.open();
  const dialog = f.document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.getClientRects = () => [rect(0, 0, 500, 500)];
  f.document.body.append(dialog);
  await f.flush();
  assert.equal(f.isFixed(), false);
  assert.equal(f.isTop(), false);
});
