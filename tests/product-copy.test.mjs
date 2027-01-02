import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../product.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).find(s => s.includes('const p = await getProduct'));
assert.ok(script);

async function render(pop) {
  const p = { id: 'pd-example', name: 'Example dog tag', src: 'pd',
    price: 19.99, price_max: 19.99, colors: [], sizes: [], pop };
  const main = { innerHTML: '', querySelector: () => null };
  await vm.runInNewContext(script, {
    URLSearchParams, location: { search: '?id=pd-example' },
    getProduct: async () => p, document: { getElementById: () => main },
    sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null },
    visualOf: () => '<img alt="Product">', shopName: () => 'PajamasDog',
    shopBadge: () => '', priceWithCustomization: (item, v) => v ?? item.price,
    PRICES: Promise.resolve({}), priceSync: () => null, CHECKOUT_API: 'mock',
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    bindSizeFinder() {}, bindBreedFit() {}
  });
  return main.innerHTML;
}

for (const pop of [0, 99, 100, 734, 999999, undefined]) {
  test('catalog rank does not become a retailer endorsement: ' + pop, async () => {
    const result = await render(pop);
    assert.doesNotMatch(result, /carried by|pet shops worldwide/i);
    assert.match(result, /\$19\.99/);
    assert.match(result, /Buy now/);
    assert.match(result, /Add to bag/);
    assert.match(result, /Shipping &amp; Returns/);
  });
}
