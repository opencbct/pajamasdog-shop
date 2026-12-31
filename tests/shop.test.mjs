import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const shop = readFileSync(new URL('../shop.js', import.meta.url), 'utf8');
const feed = JSON.parse(readFileSync(new URL('../products/feed.json', import.meta.url)));
const prices = JSON.parse(readFileSync(new URL('../products/prices.json', import.meta.url)));
const thanks = [...readFileSync(new URL('../thanks.html', import.meta.url), 'utf8').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).find(s => s.includes("'/order-verify?s='"));
const line = { id: 'pd-01', size: 'M', c: 0 };
const reply = (data, ok = true) => ({ ok, json: async () => data });

function browser(checkout = async () => reply({ id: 'cs_test_mock', url: 'https://checkout.stripe.com/c/pay/mock' }), { shortConfirmationTimeout = false } = {}) {
  const elements = new Map(), listeners = {}, alerts = [], tracks = [], calls = [];
  const makeElement = tagName => ({ tagName: tagName.toUpperCase(), disabled: false, hidden: true, style: {}, attributes: {}, textContent: '',
    setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; }, remove() { elements.delete(this.id); } });
  const button = makeElement('button'); button.id = 'pay'; elements.set('pay', button);
  for (const id of ['orderTitle', 'orderMsg', 'orderNext']) { const el = makeElement('p'); el.id = id; elements.set(id, el); }
  const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const context = vm.createContext({ URLSearchParams, Intl, AbortController, TypeError, Error, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, shortConfirmationTimeout && ms === 15000 ? 0 : ms),
    location: { href: 'https://pajamasdog.com/cart.html?region=US', search: '?region=US', pathname: '/cart.html', hostname: 'pajamasdog.com' },
    navigator: { language: 'en-US' }, localStorage: storage(), sessionStorage: storage(),
    alert: s => alerts.push(s), pdTrack: (...args) => tracks.push(args),
    document: { head: { insertAdjacentHTML() {}, appendChild() {} }, body: { appendChild(el) { elements.set(el.id, el); } },
      createElement: makeElement, getElementById: id => elements.get(id), addEventListener() {},
      querySelector: selector => selector.includes('Pacifico') ? {} : null, querySelectorAll: () => [button] },
    fetch: async (url, init) => {
      if (url === 'products/feed.json') return reply(feed);
      if (url === 'products/prices.json') return reply(prices);
      if (url === 'products/orders.json') return reply({ count: 0 });
      if (String(url).endsWith('/checkout') || String(url).includes('/order-verify?')) { calls.push({ url, init }); return checkout(url, init); }
      throw new Error('Unmocked browser request blocked');
    }
  });
  context.window = context; context.addEventListener = (event, fn) => { listeners[event] = fn; };
  vm.runInContext(shop, context, { filename: 'shop.js' });
  return { context, alerts, tracks, calls, button, elements, listeners, pay: lines => context.payDirect(lines), verify: () => vm.runInContext(thanks, context) };
}

test('empty bag, missing item, size and custom name never log a checkout or request one', async () => {
  for (const lines of [[], [{ id: 'missing' }], [{ id: 'pd-01' }], [{ id: 'pf-tag' }]]) {
    const b = browser(); await b.pay(lines);
    assert.equal(b.calls.length, 0); assert.equal(b.tracks.length, 0); assert.equal(b.button.disabled, false);
    assert.equal(b.alerts.length, 1);
  }
});

test('duplicate clicks share one pending operation and show a loading status', async () => {
  let release;
  const b = browser(() => new Promise(resolve => { release = resolve; }));
  const first = b.pay([line]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(b.button.disabled, true); assert.equal(b.elements.get('checkoutStatus').attributes.role, 'status');
  await b.pay([line]); assert.equal(b.calls.length, 1);
  release(reply({ id: 'cs_test_mock', url: 'https://checkout.stripe.com/c/pay/mock' })); await first;
  assert.equal(b.tracks.length, 1); assert.equal(b.tracks[0][0], 'checkout_created');
  assert.equal(b.context.location.href, 'https://checkout.stripe.com/c/pay/mock');
  await b.pay([line]); assert.equal(b.calls.length, 1);
  b.listeners.pageshow(); assert.equal(b.button.disabled, false); assert.equal(b.elements.has('checkoutStatus'), false);
});

for (const [name, failure] of [
  ['network', async () => { throw new TypeError('mock offline'); }],
  ['invalid JSON', async () => ({ ok: true, json: async () => { throw new Error('mock html'); } })],
  ['server failure with a URL', async () => reply({ url: 'https://checkout.stripe.com/c/pay/mock', error: 'Please retry.' }, false)],
  ['unsafe redirect', async () => reply({ url: 'https://example.invalid/not-stripe' })],
  ['timeout', async () => { const e = new Error('mock timeout'); e.name = 'AbortError'; throw e; }]
]) {
  test(`${name} restores checkout controls and does not count a session`, async () => {
    let failed = false;
    const b = browser((...args) => { if (!failed) { failed = true; return failure(...args); } return reply({ id: 'cs_test_mock', url: 'https://checkout.stripe.com/c/pay/mock' }); });
    await b.pay([line]);
    assert.equal(b.button.disabled, false); assert.equal(b.elements.has('checkoutStatus'), false);
    assert.equal(b.tracks.length, 0); assert.equal(b.alerts.length, 1);
    await b.pay([line]); assert.equal(b.tracks.length, 1); assert.equal(b.calls.length, 2);
  });
}

test('checkout sends identifiers without client prices and remembers only the bag it is paying for', async () => {
  const b = browser(); await b.pay([line]);
  assert.deepEqual(JSON.parse(b.calls[0].init.body).items, [{ id: 'pd-01', size: 'M', c: 0, qty: 1 }]);
  assert.deepEqual(JSON.parse(b.context.sessionStorage.getItem('pd:checkout')), { id: 'cs_test_mock', bag: JSON.stringify([line]) });
});

test('thank-you page confirms payment before clearing the matching purchased bag', async () => {
  const b = browser(async () => reply({ ok: true }));
  b.context.location.search = '?s=cs_test_mock';
  b.context.localStorage.setItem('pd:bag', JSON.stringify([line]));
  b.context.sessionStorage.setItem('pd:checkout', JSON.stringify({ id: 'cs_test_mock', bag: JSON.stringify([line]) }));
  await b.verify();
  assert.equal(b.elements.get('orderTitle').textContent, 'Thank you!');
  assert.equal(b.context.localStorage.getItem('pd:bag'), '[]');
  assert.equal(b.elements.get('orderNext').hidden, false);
});

test('an unpaid or unavailable confirmation preserves the bag', async () => {
  for (const check of [async () => reply({ ok: false }), async () => { throw new TypeError('mock offline'); }]) {
    const b = browser(check); b.context.location.search = '?s=cs_test_mock';
    b.context.localStorage.setItem('pd:bag', JSON.stringify([line]));
    await b.verify();
    assert.equal(b.context.localStorage.getItem('pd:bag'), JSON.stringify([line]));
    assert.notEqual(b.elements.get('orderTitle').textContent, 'Thank you!');
    assert.equal(b.elements.get('orderNext').hidden, true);
  }
});

test('successful payment does not erase a bag edited during checkout', async () => {
  const b = browser(async () => reply({ ok: true })); b.context.location.search = '?s=cs_test_mock';
  b.context.sessionStorage.setItem('pd:checkout', JSON.stringify({ id: 'cs_test_mock', bag: JSON.stringify([line]) }));
  const edited = JSON.stringify([line, { ...line, size: 'L' }]); b.context.localStorage.setItem('pd:bag', edited);
  await b.verify(); assert.equal(b.context.localStorage.getItem('pd:bag'), edited);
});

test('a hung payment lookup aborts and shows recovery without clearing the bag', async () => {
  let aborted = false;
  const b = browser((_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('mock abort')); }, { once: true });
  }), { shortConfirmationTimeout: true });
  b.context.location.search = '?s=cs_test_mock'; b.context.localStorage.setItem('pd:bag', JSON.stringify([line]));
  await b.verify();
  assert.equal(aborted, true); assert.equal(b.elements.get('orderTitle').textContent, 'Could not check your payment');
  assert.match(b.elements.get('orderMsg').textContent, /do not pay again/);
  assert.equal(b.context.localStorage.getItem('pd:bag'), JSON.stringify([line]));
});
