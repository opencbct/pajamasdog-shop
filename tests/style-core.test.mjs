import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DOG_BREEDS, createCatalog, validChoices, quoteSelection, assetURL, partnerLink,
  shippingEligibility, parseStyleIntent, searchCatalog, normalizePreferences,
  toggleFavorite, preferencesFromJSON, preferencesToJSON } from '../style-core.mjs';

const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const [feed, prices, colorImages, config] = await Promise.all([
  read('../products/feed.json'), read('../products/prices.json'), read('../products/colorimgs.json'), read('../products/style-config.json'),
]);
const catalog = createCatalog({ feed, prices, colorImages, config });
const get = id => { const p = catalog.find(p => p.id === id); assert.ok(p, `fixture ${id}`); return p; };
const now = Date.parse('2027-01-01T12:00:00Z');
const offer = overrides => ({ id: 'audited-example-offer', productId: 'cj-37931520', merchant: 'Example verified merchant',
  productUrl: 'https://shop.example.test/products/plaid', regions: ['FR'], currency: 'EUR', priceCents: 3800,
  matchKind: 'exact_product', verifiedAt: '2026-12-31T12:00:00Z', expiresAt: '2027-01-03T12:00:00Z',
  shipping: { costCents: 500, minDays: 4, maxDays: 8 }, ...overrides });
const offerConfig = offers => ({ ...config, allowedMerchantHosts: [...config.allowedMerchantHosts, 'shop.example.test'], partnerOffers: offers });

test('dog discovery excludes explicit cats and deduplicates IDs; breed is a display choice', () => {
  assert.equal(DOG_BREEDS.length, 22);
  assert.equal(new Set(DOG_BREEDS.map(b => b.id)).size, 22);
  assert.ok(DOG_BREEDS.every(b => b.poster && b.video && b.nameKo));
  assert.equal(catalog.some(p => ['pd-23', 'az-cat-toys', 'az-cat-trees-beds'].includes(p.id)), false);
  assert.equal(new Set(catalog.map(p => p.id)).size, catalog.length);
  assert.equal(config.excludedProductIds.length, 16);
  assert.ok(catalog.every(p => !config.excludedProductIds.includes(p.id)));
  const all = searchCatalog(catalog, { query: '', limit: 100 });
  const breed = searchCatalog(catalog, { query: '말티즈', limit: 100 });
  assert.equal(breed.total, all.total);
  assert.deepEqual(breed.items.map(p => p.id), all.items.map(p => p.id));
  assert.match(breed.matchingMethod, /does not determine fit/);
});

test('explicit exclusions override both snapshot and price-map variant evidence', () => {
  const id = 'cj-37931520';
  const excluded = createCatalog({ feed, prices, colorImages, config: { ...config, excludedProductIds: [...config.excludedProductIds, id] } });
  assert.equal(excluded.some(p => p.id === id), false);
});

test('real plaid sweater rejects size/color combinations absent from the supplier snapshot', () => {
  const p = get('cj-37931520');
  assert.deepEqual(validChoices(p, { colorIndex: 0 }).sizes.filter(s => s.available).map(s => s.value), ['XS', 'S', 'M']);
  assert.deepEqual(validChoices(p, { colorIndex: 1 }).sizes.filter(s => s.available).map(s => s.value), ['L', 'XL', '2XL']);
  assert.equal(quoteSelection(p, { colorIndex: 1, size: 'S' }).ok, false);
  assert.equal(quoteSelection(p, { colorIndex: 0, size: 'XL' }).ok, false);
  const q = quoteSelection(p, { colorIndex: 1, size: '2XL' });
  assert.equal(q.ok, true);
  assert.equal(q.selection.variantKey, 'BrownW-2XL');
  assert.equal(q.unitPriceCents, 3999);
  assert.equal(q.totalCents, 3999);
  assert.deepEqual(q.checkoutItem, { id: p.id, c: 1, size: '2XL', qty: 1 });
});

test('fixed-price records retain exact variants despite absence from prices.json', () => {
  assert.equal(prices['cj-61592576'], undefined);
  const p = get('cj-61592576');
  const q = quoteSelection(p, { colorIndex: 0, size: 'M' });
  assert.equal(q.ok, true);
  assert.equal(q.totalCents, 3499);
  assert.equal(q.selection.variantKey, 'Red-M');
  assert.match(q.image, /cj-61592576_0\.webp$/);
  assert.equal(q.inventoryCheckedAt, null);
  const unverified = createCatalog({ feed: [{ ...p.raw, id: 'missing-variant-evidence' }] })[0];
  assert.equal(unverified.variants.length, 0);
  assert.equal(quoteSelection(unverified, { colorIndex: 0, size: 'M' }).ok, false);
});

test('color indices preserve backend keys when public labels differ', () => {
  const p = get('pd-04');
  assert.equal(p.colors[0].label, 'Cow');
  assert.equal(p.colors[0].catalogLabel, 'Milk');
  const q = quoteSelection(p, { colorIndex: 0, size: 'S' });
  assert.equal(q.ok, true);
  assert.equal(q.selection.variantKey, 'Milk-S');
});

test('custom fees and quantities use integer cents on the selected variant', () => {
  const p = get('pf-hoodie');
  const q = quoteSelection(p, { colorIndex: 0, size: 'XL', quantity: 2 });
  assert.equal(q.ok, true);
  assert.equal(q.unitPriceCents, 6999);
  assert.equal(q.customFeeCents, 999);
  assert.equal(q.totalCents, 15996);
  assert.equal(q.requiresCustomization, true);
  assert.equal(quoteSelection(p, { colorIndex: 99, size: 'XL' }).ok, false);
  assert.equal(quoteSelection(p, { colorIndex: 0, size: 'XL', quantity: 0 }).ok, false);
  assert.equal(quoteSelection(p, { colorIndex: 0, size: 'XL', quantity: 6 }).ok, false);
  assert.equal(quoteSelection(p, { colorIndex: 0, size: 'XL', quantity: 1.5 }).ok, false);
  const tag = get('pf-tag');
  assert.equal(searchCatalog([tag], { query: 'under $25', config }).total, 0);
  assert.equal(searchCatalog([tag], { query: 'under $28', config }).total, 1);
});

test('English and Korean style intent produce the same meaningful filters', () => {
  const en = parseStyleIntent('Maltese pink pajamas under $35');
  const ko = parseStyleIntent('말티즈 핑크 잠옷 35달러 이하');
  for (const key of ['breedIds', 'colors', 'categories', 'budget', 'terms']) assert.deepEqual(ko[key], en[key], key);
  assert.deepEqual(ko.budget, { maxCents: 3500, minCents: null, currency: 'USD' });
  const a = searchCatalog(catalog, { intent: en, config, region: 'US', limit: 100 });
  const b = searchCatalog(catalog, { intent: ko, config, region: 'US', limit: 100 });
  assert.ok(a.total > 0);
  assert.deepEqual(a.items.map(p => p.id), b.items.map(p => p.id));
  assert.ok(a.items.every(p => p.matchedPriceCents <= 3500 && p.matchedColorIndices.length > 0));
  assert.deepEqual(parseStyleIntent('Raincoat for rainy walks').categories, ['coat']);
  assert.deepEqual(parseStyleIntent('Cozy neutral pajamas').styles, ['cozy', 'neutral']);
  assert.deepEqual(parseStyleIntent('Minimal neutral outfit under $35').categories, ['clothing']);
  assert.ok(a.items.every(p => p.tags.includes('pajamas') || /pajama|pjs|onesie|jumpsuit/i.test(p.name + ' ' + p.note)));
  assert.equal(searchCatalog(catalog, { query: 'pajamas under €35', config }).total, 0, 'no invented exchange conversion');
});

test('partner destinations distinguish product IDs, similar photos, search and storefronts', () => {
  const similar = partnerLink(get('a-B0FGCJ1S7K'), { config, region: 'US', now });
  assert.equal(similar.url, 'https://www.amazon.com/dp/B0FGCJ1S7K?tag=pajamasdog-20');
  assert.equal(similar.matchKind, 'similar_style');
  assert.equal(similar.regionalMatch, false);
  assert.equal(partnerLink(get('a-B095VTL5JC'), { config }).matchKind, 'unverified');
  assert.equal(partnerLink(get('az-dog-raincoats'), { config }).matchKind, 'search');
  assert.equal(partnerLink(get('a-olchi-store'), { config }).matchKind, 'store');
  assert.equal(partnerLink(get('cj-37931520'), { config }), null);
  for (const url of ['javascript:alert(1)', 'https://amazon.com.evil.test/dp/B095VTL5JC', 'https://user:pass@www.amazon.com/dp/B095VTL5JC',
    'https://www.amazon.com/gp/redirect.html?url=https://evil.test', '//www.amazon.com/dp/B095VTL5JC']) {
    assert.equal(partnerLink({ source: 'amazon', raw: { src: 'amazon', url } }, { config }), null, url);
  }
});

test('direct countries are limited; fresh configured offers provide explicit region and currency', () => {
  const p = get('cj-37931520');
  assert.equal(shippingEligibility(p, { region: 'US', config }).eligible, true);
  assert.equal(shippingEligibility(p, { region: 'CA', config }).eligible, true);
  assert.equal(shippingEligibility(p, { region: 'FR', config }).eligible, false);
  assert.equal(shippingEligibility(p, { region: 'FR', config: { ...config, directShipping: { regions: ['FR'] } } }).eligible, false);
  assert.equal(shippingEligibility(p, { config }).mode, 'unknown');
  const configured = offerConfig([offer(), offer({ id: 'other-region', regions: ['JP'], currency: 'JPY' })]);
  const result = shippingEligibility(p, { region: 'FR', config: configured, now });
  assert.equal(result.eligible, true);
  assert.equal(result.mode, 'partner');
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].currency, 'EUR');
  assert.equal(result.offers[0].shippingCostCents, 500);
  assert.equal(result.offers[0].regionalMatch, true);
  assert.equal(shippingEligibility(get('az-dog-raincoats'), { region: 'US', config, now }).eligible, false);
});

test('expired, future, unsafe or unapproved regional offers are never asserted as delivery options', () => {
  const p = get('cj-37931520');
  const bad = [offer({ expiresAt: '2026-12-31T12:00:00Z' }), offer({ verifiedAt: '2027-01-02T12:00:00Z' }),
    offer({ productUrl: 'javascript:alert(1)' }), offer({ productUrl: 'https://unapproved.example.test/products/plaid' }),
    offer({ verifiedAt: null }), offer({ regions: ['CA'] }), offer({ currency: '' })];
  for (const one of bad) assert.equal(shippingEligibility(p, { region: 'FR', config: offerConfig([one]), now }).eligible, false);
});

test('comparison offers must match the actual selected variant and retain merchant currency', () => {
  const p = get('cj-37931520');
  const configured = offerConfig([offer({ id: 'small-brown', variantKey: 'BrownC-S', priceCents: 3400 }),
    offer({ id: 'large-brown', variantKey: 'BrownW-XL', currency: 'CAD', priceCents: 5400 })]);
  const options = { region: 'FR', config: configured, now, selection: { colorIndex: 1, size: 'XL' } };
  const shipping = shippingEligibility(p, options);
  assert.deepEqual(shipping.offers.map(o => o.id), ['large-brown']);
  assert.equal(shipping.offers[0].variantMatched, true);
  assert.equal(shipping.offers[0].currency, 'CAD');
  assert.equal(partnerLink(p, { ...options, offerId: 'large-brown' }).priceCents, 5400);
  assert.equal(partnerLink(p, { ...options, offerId: 'small-brown' }), null);
});

test('paging remains finite and distinct; static popularity does not determine ranking', () => {
  const ids = [];
  let offset = 0, pages = 0;
  do {
    const page = searchCatalog(catalog, { offset, limit: 17, config });
    ids.push(...page.items.map(p => p.id));
    offset = page.nextOffset;
    assert.ok(++pages < 100);
  } while (offset !== null);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, catalog.length);
  const end = searchCatalog(catalog, { offset: catalog.length + 20, config });
  assert.deepEqual(end.items, []);
  assert.equal(end.hasMore, false);
  const changed = catalog.map((p, i) => ({ ...p, raw: { ...p.raw, pop: 999999 - i } }));
  assert.deepEqual(searchCatalog(catalog, { limit: 100 }).items.map(p => p.id), searchCatalog(changed, { limit: 100 }).items.map(p => p.id));
  assert.equal(searchCatalog(catalog, { verifiedAfter: '2026-01-01T00:00:00Z', config, region: 'US', now }).total, 0);
});

test('saved preferences survive round trips without payment tokens or duplicate favorites', () => {
  const first = normalizePreferences({ favorites: ['pd-01', 'pd-01'], breedId: 'maltese', region: 'ca', query: '핑크 잠옷', token: 'not-persisted' });
  const second = toggleFavorite(first, 'cj-37931520');
  assert.deepEqual(first.favorites, ['pd-01'], 'pure update');
  assert.deepEqual(second.favorites, ['pd-01', 'cj-37931520']);
  assert.deepEqual(preferencesFromJSON(preferencesToJSON(second)), second);
  assert.equal(preferencesToJSON(second).includes('token'), false);
  assert.deepEqual(preferencesFromJSON('{broken').favorites, []);
  assert.equal(normalizePreferences({ breedId: 'cat' }).breedId, '');
  assert.equal(searchCatalog(catalog, { preferences: second, query: '', favoritesOnly: true }).total, 2);
});

test('asset URLs accept actual local/CDN images and reject active or credential-bearing URLs', () => {
  assert.equal(assetURL('img/cj/pd01.webp'), 'https://pajamasdog.com/img/cj/pd01.webp');
  assert.equal(assetURL('img/cj/pd01.webp', 'http://127.0.0.1:8000/'), 'http://127.0.0.1:8000/img/cj/pd01.webp');
  assert.equal(assetURL('https://cf.cjdropshipping.com/photo.jpg'), 'https://cf.cjdropshipping.com/photo.jpg');
  for (const value of ['javascript:alert(1)', 'data:image/svg+xml,test', 'https://user:secret@host.test/photo.jpg', '//evil.test/photo.jpg', '../photo.jpg', 'https://example.test/a.html']) assert.equal(assetURL(value), null);
});

test('quality approval requires current primary evidence for all four criteria, never price or popularity', () => {
  assert.ok(catalog.every(p => p.quality.approved === false));
  assert.equal(searchCatalog(catalog, { qualityMode: 'reviewed_only' }).total, 0);
  const source = get('cj-61592576').raw;
  const review = { productId: source.id, status: 'approved', reviewedAt: '2026-12-31T12:00:00Z', expiresAt: '2027-02-01T12:00:00Z',
    evidence: ['design', 'materials', 'service', 'brand'].map(criterion => ({ criterion, sourceType: 'primary', url: 'https://manufacturer.example.test/evidence/' + criterion })) };
  const reviewed = createCatalog({ feed: [source], prices, colorImages, config: { ...config, qualityReviews: [review] }, now });
  assert.equal(reviewed[0].quality.approved, true);
  assert.equal(searchCatalog(reviewed, { qualityMode: 'reviewed_only' }).total, 1);
  assert.equal(quoteSelection(get(source.id), { colorIndex: 0, size: 'M', requireQualityApproval: true }).ok, false);
  assert.equal(quoteSelection(reviewed[0], { colorIndex: 0, size: 'M', requireQualityApproval: true }).ok, true);
  const incomplete = createCatalog({ feed: [{ ...source, price: 999, pop: 999999 }], prices, colorImages,
    config: { ...config, qualityReviews: [{ ...review, evidence: review.evidence.slice(0, 3) }] }, now });
  assert.equal(incomplete[0].quality.status, 'needs_review');
  assert.equal(incomplete[0].quality.approved, false);
});
