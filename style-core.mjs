/** Pure catalog and style matching utilities. No network, storage, or model calls. */
const SITE = 'https://pajamasdog.com/';
const clean = value => String(value ?? '').trim();
const unique = values => [...new Set(values)];
const normalized = value => clean(value).normalize('NFKC').toLowerCase();
const integer = value => Number.isSafeInteger(value) && value >= 0;
const cents = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value) * 100) : null;
const regionOf = value => /^[A-Z]{2}$/.test(clean(value).toUpperCase()) ? clean(value).toUpperCase() : '';
const currencyOf = value => /^[A-Z]{3}$/.test(clean(value).toUpperCase()) ? clean(value).toUpperCase() : '';
const dataObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const isCatOnly = p => p.pet === 'cat' || p.species === 'cat' || p.catOnly === true || ['cat', 'cats'].includes(p.cat)
  || (Array.isArray(p.tags) && p.tags.includes('cat-only'))
  || (/^(?:cats?\s|고양이)|\bcat(?:s)?\s+(?:tree|litter|scratcher)\b/i.test(p.name || '') && !/\bdogs?\b|강아지/i.test(p.name || ''));

export const DOG_BREEDS = Object.freeze([
  ['bulldog', 'French bulldog', '프렌치 불도그', ['frenchie', '프렌치불독', '프렌치불도그']],
  ['maltese', 'Maltese', '말티즈', ['말티스']],
  ['pomeranian', 'Pomeranian', '포메라니안', ['pom', '포메']],
  ['poodle', 'Poodle', '푸들', []],
  ['chihuahua', 'Chihuahua', '치와와', []],
  ['yorkie', 'Yorkshire terrier', '요크셔테리어', ['yorkie', 'yorkshire', '요키', '요크셔']],
  ['shihtzu', 'Shih Tzu', '시추', ['shihtzu', '시츄']],
  ['bichon', 'Bichon', '비숑', ['bichon frise', '비숑프리제']],
  ['pug', 'Pug', '퍼그', []],
  ['dachshund', 'Dachshund', '닥스훈트', []],
  ['corgi', 'Corgi', '웰시코기', ['코기']],
  ['schnauzer', 'Schnauzer', '슈나우저', []],
  ['golden', 'Golden retriever', '골든리트리버', ['golden', '골든 리트리버']],
  ['labrador', 'Labrador', '래브라도', ['labrador retriever', '라브라도']],
  ['shepherd', 'German shepherd', '저먼셰퍼드', ['shepherd', '셰퍼드', '쉐퍼드']],
  ['husky', 'Husky', '허스키', ['siberian husky']],
  ['samoyed', 'Samoyed', '사모예드', []],
  ['chow', 'Chow Chow', '차우차우', ['chow']],
  ['mastiff', 'Tibetan mastiff', '티베탄마스티프', ['mastiff', '마스티프']],
  ['bernese', 'Bernese', '버니즈', ['bernese mountain dog']],
  ['ebulldog', 'English bulldog', '잉글리시 불도그', ['english bulldog', '불독']],
  ['jindo', 'Jindo', '진돗개', ['진도개']],
].map(([id, name, nameKo, aliases]) => Object.freeze({ id, name, nameKo, aliases: Object.freeze(aliases),
  poster: `img/vid/show_${id}.jpg`, portrait: `img/vid/show_${id}.jpg`, video: `img/vid/show_${id}.mp4` })));

const COLOR_WORDS = {
  black: ['black', 'charcoal', '검정', '검은', '블랙', '차콜'],
  white: ['white', 'ivory', '흰색', '하얀', '화이트', '아이보리'],
  cream: ['cream', '크림'], beige: ['beige', 'tan', '베이지'],
  grey: ['grey', 'gray', 'silver', '회색', '그레이', '실버'],
  brown: ['brown', 'coffee', 'chocolate', '갈색', '브라운', '초코'],
  pink: ['pink', 'rose', '핑크', '분홍', '로즈'], red: ['red', '빨강', '빨간', '레드'],
  blue: ['blue', 'navy', 'cyan', '파랑', '파란', '블루', '네이비', '하늘색'],
  green: ['green', 'mint', '초록', '녹색', '그린', '민트'],
  yellow: ['yellow', '노랑', '노란', '옐로'], orange: ['orange', '주황', '오렌지'],
  purple: ['purple', 'violet', 'lavender', '보라', '퍼플', '라벤더'],
};
const CATEGORY_WORDS = {
  pajamas: ['pajamas', 'pajama', 'pjs', 'onesie', 'jumpsuit', '잠옷', '파자마', '올인원'],
  clothing: ['outfit', 'clothes', 'clothing', '의류', '강아지옷'],
  sweater: ['sweater', 'knit', '니트', '스웨터'], coat: ['raincoat', 'coat', 'jacket', 'puffer', '코트', '패딩', '외투', '재킷', '자켓', '우비'],
  hoodie: ['hoodie', '후드', '후디'], dress: ['dress', '원피스', '드레스'],
  acc: ['accessories', 'accessory', '액세서리', '악세사리', '소품'],
  harness: ['harness', '하네스'], leash: ['leash', 'lead', '리드줄', '목줄', '리쉬'],
  collar: ['collar', '목걸이'], bandana: ['bandana', 'scarf', '반다나', '스카프'],
  hat: ['hat', 'beanie', 'cap', '모자', '비니'], socks: ['boots', 'shoes', 'socks', 'boot', 'shoe', 'sock', '신발', '양말', '부츠'],
  toy: ['toys', 'toy', '장난감'], bowl: ['bowl', 'feeder', '그릇', '식기', '급식기'],
  carrier: ['carrier', 'carry bag', '이동가방', '이동장'], blanket: ['blanket', '담요'],
  matching: ['matching', '커플', '시밀러룩'],
};
const STYLE_WORDS = {
  cozy: ['cozy', 'cosy', 'warm', 'fleece', 'plush', '포근', '따뜻', '기모', '플리스'],
  neutral: ['neutral', '뉴트럴', '무채색'], minimal: ['minimal', 'simple', 'plain', '심플', '미니멀', '깔끔'],
  cute: ['cute', 'adorable', '귀여운', '귀여', '사랑스러운'],
  winter: ['winter', 'snow', '겨울', '방한'], summer: ['summer', 'lightweight', '여름', '얇은'],
  rain: ['rain', 'rainy', 'waterproof', 'raincoat', '비오는', '비 오는', '방수', '우비'],
  plaid: ['plaid', 'tartan', 'checkered', '체크'], striped: ['stripe', 'striped', '줄무늬', '스트라이프'],
  floral: ['floral', 'flower', '꽃무늬', '플라워'], holiday: ['christmas', 'holiday', 'festive', '크리스마스', '산타'],
};
const STOP_WORDS = new Set(['a', 'an', 'the', 'for', 'my', 'our', 'i', 'want', 'would', 'like', 'some', 'and', 'or', 'in', 'with', 'to', 'of', 'please', 'dog', 'dogs', 'pet', 'pets', 'wear', 'style', 'styles', 'look', 'looks', 'walk', 'walks', 'under', 'below', 'over', 'between', 'up', 'than', 'less', 'more', 'usd', 'dollars', 'dollar', '이하', '이내', '미만', '이상', '추천', '추천해줘', '강아지', '옷', '달러', '입힐', '원해', '찾아줘', '에게', '한테', '좋은', '예쁜', '정도', '찾고', '싶어', '원하는', '보여줘', '추천해']);

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function hasWord(text, word) {
  if (/^[a-z0-9 ]+$/i.test(word)) return new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}(?=$|[^a-z0-9])`, 'i').test(text);
  return text.includes(word);
}
function recognized(text, table) { return Object.entries(table).filter(([, words]) => words.some(w => hasWord(text, w))).map(([key]) => key); }
function colorKeys(value) {
  const text = normalized(value);
  return Object.entries(COLOR_WORDS).filter(([, words]) => words.some(w => /[a-z]/.test(w) ? text.includes(w) : hasWord(text, w))).map(([k]) => k);
}

/** Only HTTPS assets, or local assets resolved under a safe same-site base. */
export function assetURL(value, baseURL = SITE) {
  if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith('//')) return null;
  try {
    const base = new URL(baseURL || SITE), u = new URL(value, base);
    const localHTTP = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !localHTTP) return null;
    if (u.username || u.password || /(?:^|\/)\.\.(?:\/|$)/.test(value)) return null;
    if (!/\.(?:webp|png|jpe?g|gif|avif|mp4)(?:$)/i.test(u.pathname)) return null;
    return u.href;
  } catch { return null; }
}

function safeHTTPS(value, allowedHosts = []) {
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f\\]/.test(value) || value.startsWith('//')) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
    if (!allowedHosts.map(h => normalized(h)).includes(u.hostname.toLowerCase())) return null;
    return u;
  } catch { return null; }
}

function qualityReview(productId, config, now) {
  const empty = { status: 'unreviewed', approved: false, reviewedAt: null, evidence: [] };
  const record = (Array.isArray(config.qualityReviews) ? config.qualityReviews : []).find(r => r?.productId === productId);
  if (!record) return empty;
  const status = ['approved', 'rejected', 'needs_review', 'unreviewed'].includes(record.status) ? record.status : 'unreviewed';
  const required = ['design', 'materials', 'service', 'brand'];
  const evidence = (Array.isArray(record.evidence) ? record.evidence : []).flatMap(e => {
    if (!required.includes(e?.criterion) || e.sourceType !== 'primary') return [];
    try { const u = new URL(e.url); return safeHTTPS(e.url, [u.hostname]) ? [{ criterion: e.criterion, url: u.href, note: clean(e.note), sourceType: 'primary' }] : []; } catch { return []; }
  });
  const reviewed = Date.parse(record.reviewedAt), expires = Date.parse(record.expiresAt);
  const time = typeof now === 'number' ? now : Date.parse(now);
  const current = Number.isFinite(reviewed) && Number.isFinite(expires) && Number.isFinite(time) && reviewed <= time && expires > time && expires > reviewed;
  const approved = status === 'approved' && current && required.every(c => evidence.some(e => e.criterion === c));
  return { status: status === 'approved' && !approved ? 'needs_review' : status, approved,
    reviewedAt: Number.isFinite(reviewed) ? record.reviewedAt : null, expiresAt: Number.isFinite(expires) ? record.expiresAt : null, evidence };
}

function rowVariants(p, priceEntry, snapshot, colorImages, baseURL) {
  const availableColors = Array.isArray(snapshot.colors) ? snapshot.colors : Array.isArray(priceEntry.c) ? priceEntry.c : p.colors || [];
  const sizes = Array.isArray(snapshot.sizes) ? snapshot.sizes : p.sizes || [];
  let source = [];
  if (Array.isArray(snapshot.variants)) source = snapshot.variants;
  else if (priceEntry.v && typeof priceEntry.v === 'object') {
    for (const [key, amount] of Object.entries(priceEntry.v)) {
      availableColors.forEach((color, colorIndex) => {
        if (!(key === color || key.startsWith(color + '-'))) return;
        const matches = sizes.length ? sizes.filter(size => key.startsWith(color + '-') && key.split('-').includes(size)) : [''];
        for (const size of matches) source.push({ key, colorIndex, size, priceCents: amount });
      });
    }
  }
  const seen = new Set();
  return source.flatMap(v => {
    const ci = v.colorIndex, size = clean(v.size), key = clean(v.key);
    if (!Number.isInteger(ci) || ci < 0 || ci >= availableColors.length || !key) return [];
    if (sizes.length ? !sizes.includes(size) : size !== '') return [];
    const catalogColor = availableColors[ci];
    if (!(key === catalogColor || key.startsWith(catalogColor + '-'))) return [];
    if (size && !key.split('-').includes(size)) return [];
    const amount = integer(priceEntry.v?.[key]) ? priceEntry.v[key] : v.priceCents;
    const identity = `${ci}\u0000${size}`;
    if (!integer(amount) || seen.has(identity)) return [];
    seen.add(identity);
    return [{ key, colorIndex: ci, catalogColor, colorLabel: p.colors?.[ci] || catalogColor, size,
      priceCents: amount, image: assetURL(colorImages?.[ci] || p.img, baseURL),
      imageIsColorSpecific: !!colorImages?.[ci] }];
  });
}

/** Normalize only supplied data. Missing variant evidence never becomes a size/color cross-product. */
export function createCatalog({ feed = [], prices = {}, colorImages = {}, config = {}, baseURL, now = Date.now() } = {}) {
  const records = Array.isArray(feed) ? feed : Array.isArray(feed.items) ? feed.items : [];
  const seen = new Set(), out = [], origin = baseURL || config.assetBaseURL || SITE;
  const excluded = new Set(Array.isArray(config.excludedProductIds) ? config.excludedProductIds : []);
  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || !clean(raw.id) || seen.has(raw.id) || excluded.has(raw.id) || isCatOnly(raw)) continue;
    seen.add(raw.id);
    const p = { ...raw }, snap = dataObject(config.variantCatalog?.[p.id]), priceEntry = dataObject(prices[p.id]);
    const variants = p.src === 'pd' ? rowVariants(p, priceEntry, snap, colorImages[p.id], origin) : [];
    const palette = Array.isArray(snap.colors) ? snap.colors : Array.isArray(priceEntry.c) ? priceEntry.c : p.colors || [];
    const customRequired = p.custom_required === true;
    const customFeeCents = customRequired ? (integer(snap.customFeeCents) ? snap.customFeeCents : cents(p.custom_fee)) : 0;
    const priceCents = variants.length ? Math.min(...variants.map(v => v.priceCents)) : (cents(p.price) ?? null);
    const product = {
      id: p.id, source: p.src || 'unknown', category: clean(p.cat), name: clean(p.name), note: clean(p.note),
      tags: Array.isArray(p.tags) ? unique(p.tags.map(clean).filter(Boolean)) : [], pet: p.pet || 'dog_or_unspecified',
      image: assetURL(p.img, origin), imageSource: assetURL(p.img_src, origin),
      colors: palette.map((label, index) => ({ index, label: p.colors?.[index] || label, catalogLabel: label })),
      sizes: unique((Array.isArray(snap.sizes) ? snap.sizes : p.sizes || []).map(clean)), variants,
      priceCents, currency: p.src === 'pd' ? (currencyOf(config.currency) || 'USD') : null,
      customRequired, customFeeCents,
      matchKind: p.shelf ? 'search' : p.look ? 'similar_style' : p.src === 'pd' ? 'catalog_product' : 'unverified',
      variantEvidence: variants.length ? (Array.isArray(snap.variants) ? 'catalog_snapshot' : 'price_variant_map') : 'missing',
      quality: qualityReview(p.id, config, now),
      raw: p,
    };
    out.push(product);
  }
  return out;
}

export function validChoices(product, { colorIndex = 0 } = {}) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const selected = variants.filter(v => v.colorIndex === colorIndex);
  return { colors: (product?.colors || []).map(c => ({ ...c, available: variants.some(v => v.colorIndex === c.index) })),
    sizes: (product?.sizes || []).map(value => ({ value, available: selected.some(v => v.size === value) })),
    variants: selected.map(v => ({ ...v })) };
}

export function quoteSelection(product, { colorIndex = 0, size = '', quantity = 1, requireQualityApproval = false } = {}) {
  const errors = [];
  if (!product || product.source !== 'pd') errors.push('This item uses a retailer destination, not direct checkout.');
  if (!Number.isInteger(colorIndex) || colorIndex < 0) errors.push('Choose a listed color.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5) errors.push('Choose a quantity between 1 and 5.');
  if (product?.customRequired && !integer(product.customFeeCents)) errors.push('The required customization price is not available.');
  if (requireQualityApproval && product?.quality?.approved !== true) errors.push('This product is awaiting a documented quality review.');
  const variant = product?.variants?.find(v => v.colorIndex === colorIndex && v.size === size);
  if (!variant) errors.push('This exact color and size combination is not in the catalog.');
  const selection = { productId: product?.id || '', colorIndex, size, quantity };
  if (errors.length) return { ok: false, errors, selection, unitPriceCents: null, customFeeCents: null, totalCents: null, currency: product?.currency || null, image: product?.image || null, checkoutItem: null };
  const fee = product.customRequired ? product.customFeeCents : 0;
  return { ok: true, errors: [], selection: { ...selection, variantKey: variant.key, colorLabel: variant.colorLabel },
    unitPriceCents: variant.priceCents, customFeeCents: fee, totalCents: (variant.priceCents + fee) * quantity,
    currency: product.currency || 'USD', image: variant.image || product.image,
    imageIsColorSpecific: variant.imageIsColorSpecific, requiresCustomization: product.customRequired,
    availabilitySource: product.variantEvidence, inventoryCheckedAt: null,
    checkoutItem: { id: product.id, c: colorIndex, size, qty: quantity } };
}

function verifiedOffers(product, { region, config = {}, now = Date.now(), selection } = {}) {
  const country = regionOf(region), time = typeof now === 'number' ? now : Date.parse(now);
  if (!country || !Number.isFinite(time)) return [];
  const hosts = Array.isArray(config.allowedMerchantHosts) ? config.allowedMerchantHosts : ['amazon.com', 'www.amazon.com'];
  const maxAge = Number(config.partnerOfferFreshnessHours ?? 168) * 3600000;
  return (Array.isArray(config.partnerOffers) ? config.partnerOffers : []).flatMap(offer => {
    if (!offer || offer.productId !== product?.id || !Array.isArray(offer.regions) || !offer.regions.includes(country)) return [];
    const verified = Date.parse(offer.verifiedAt), expires = Date.parse(offer.expiresAt);
    if (!Number.isFinite(verified) || !Number.isFinite(expires) || verified > time || expires <= time || expires <= verified || !Number.isFinite(maxAge) || maxAge <= 0 || time - verified > maxAge) return [];
    const url = safeHTTPS(offer.productUrl, hosts), currency = currencyOf(offer.currency);
    if (!url || !currency || !clean(offer.merchant) || !clean(offer.id)) return [];
    if (!['exact_product', 'similar_style', 'search', 'store', 'unverified'].includes(offer.matchKind)) return [];
    const shipping = dataObject(offer.shipping);
    const chosenVariant = selection ? product?.variants?.find(v => v.colorIndex === selection.colorIndex && v.size === (selection.size || '')) : null;
    if (selection && product?.source === 'pd' && (!chosenVariant || offer.variantKey !== chosenVariant.key)) return [];
    const variantMatched = product?.source !== 'pd' ? !!offer.variantKey : !!chosenVariant && offer.variantKey === chosenVariant.key;
    return [{ id: offer.id, productId: offer.productId, merchant: clean(offer.merchant), url: url.href, currency,
      priceCents: integer(offer.priceCents) ? offer.priceCents : null,
      shippingCostCents: integer(shipping.costCents) ? shipping.costCents : null,
      deliveryDays: integer(shipping.minDays) && integer(shipping.maxDays) && shipping.maxDays >= shipping.minDays ? { min: shipping.minDays, max: shipping.maxDays } : null,
      matchKind: product?.raw?.look && offer.matchKind === 'exact_product' && offer.imageMatchVerified !== true ? 'similar_style' : offer.matchKind,
      variantKey: clean(offer.variantKey) || null, variantMatched,
      regions: [...offer.regions], regionalMatch: true, verifiedAt: offer.verifiedAt, expiresAt: offer.expiresAt,
      affiliateTag: url.searchParams.get('tag') || null }];
  });
}

export function partnerLink(product, options = {}) {
  const offers = verifiedOffers(product, options);
  const chosen = options.offerId ? offers.find(o => o.id === options.offerId) : offers[0];
  if (chosen) return { ...chosen, destinationKind: chosen.matchKind === 'search' ? 'search' : chosen.matchKind === 'store' ? 'store' : 'product' };
  if (options.offerId) return null;
  const p = product?.raw || product;
  if (!p || (p.src || product.source) !== 'amazon') return null;
  const tag = clean(options.config?.affiliateTags?.amazon ?? 'pajamasdog-20');
  const validTag = /^[A-Za-z0-9-]{1,64}$/.test(tag) ? tag : '';
  let value = p.url;
  if (p.asin) {
    if (!/^[A-Z0-9]{10}$/.test(p.asin)) return null;
    value = `https://www.amazon.com/dp/${p.asin}${validTag ? `?tag=${validTag}` : ''}`;
  }
  const u = safeHTTPS(value, ['amazon.com', 'www.amazon.com']);
  if (!u) return null;
  let kind;
  if (/^\/(?:dp|gp\/product)\/[A-Z0-9]{10}\/?$/.test(u.pathname)) kind = 'product';
  else if (/^\/s\/?$/.test(u.pathname) && u.searchParams.get('k')) kind = 'search';
  else if (/^\/stores\//.test(u.pathname)) kind = 'store';
  else return null;
  return { url: u.href, destinationKind: kind, matchKind: kind === 'search' ? 'search' : kind === 'store' ? 'store' : p.look ? 'similar_style' : 'unverified',
    merchant: 'Amazon', affiliateTag: u.searchParams.get('tag') || null, regionalMatch: false, verifiedAt: null, expiresAt: null,
    priceCents: null, shippingCostCents: null, currency: null };
}

export function shippingEligibility(product, options = {}) {
  const region = regionOf(options.region), offers = verifiedOffers(product, options);
  if (!region) return { eligible: false, mode: 'unknown', reason: 'Choose a delivery country.', offers: [] };
  if (product?.source === 'pd' && ['US', 'CA'].includes(region)) {
    return { eligible: true, mode: 'direct', reason: 'Direct checkout accepts this country; delivery timing follows the published policy.', offers,
      region, currency: product.currency || 'USD', isLiveEstimate: false, policy: options.config?.directShipping?.policy || null };
  }
  if (offers.length) return { eligible: true, mode: 'partner', reason: 'A current configured offer covers this country.', offers, region };
  return { eligible: false, mode: product?.source === 'pd' ? 'direct' : 'external', region, offers: [],
    reason: product?.source === 'pd' ? 'Direct checkout currently accepts only the United States and Canada.' : 'Check delivery and price at the retailer; no current regional offer is configured.' };
}

/** Rule-based English/Korean matching. Breed is a display preference, never a fit prediction. */
export function parseStyleIntent(value = '') {
  const text = normalized(value), breedIds = [];
  let remaining = text;
  for (const b of DOG_BREEDS) {
    const aliases = unique([b.id, b.name.toLowerCase(), b.nameKo, ...b.aliases]).sort((a, z) => z.length - a.length);
    if (aliases.some(a => hasWord(text, normalized(a)))) breedIds.push(b.id);
    for (const alias of aliases) if (hasWord(remaining, normalized(alias))) remaining = remaining.split(normalized(alias)).join(' ');
  }
  const colors = recognized(text, COLOR_WORDS), categories = recognized(text, CATEGORY_WORDS), styles = recognized(text, STYLE_WORDS);
  let budget = null;
  const amount = '(\\d+(?:[.,]\\d{1,2})?)';
  const before = new RegExp(`(?:under|below|up to|less than|maximum|max|budget)\\s*(?:(USD|CAD|EUR|GBP)\\s*|([$€£]))?\\s*${amount}`, 'i').exec(text);
  const after = new RegExp(`(?:(USD|CAD|EUR|GBP)\\s*|([$€£]))?\\s*${amount}\\s*(달러|불|usd|cad|eur|gbp|dollars?|원)?\\s*(이하|이내|미만|까지|or less)`, 'i').exec(text);
  const hit = before || after;
  if (hit) {
    const symbol = hit[2], word = after && hit === after ? hit[4] : '';
    const currency = word === '원' ? 'KRW' : currencyOf(hit[1] || (/^(usd|cad|eur|gbp)$/i.test(word) ? word : '')) || (symbol === '€' ? 'EUR' : symbol === '£' ? 'GBP' : 'USD');
    budget = { maxCents: Math.round(Number(hit[3].replace(',', '.')) * 100), minCents: null, currency };
    remaining = remaining.replace(hit[0], ' ');
  }
  for (const table of [COLOR_WORDS, CATEGORY_WORDS, STYLE_WORDS]) {
    const words = Object.values(table).flat().sort((a, b) => b.length - a.length);
    for (const word of words) if (hasWord(remaining, word)) remaining = remaining.split(word).join(' ');
  }
  const terms = unique((remaining.match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 1 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)));
  return { text: clean(value), breedIds: unique(breedIds), colors, categories, styles, budget, terms,
    matchingMethod: 'Rule-based English/Korean keyword and catalog matching. Breed selection does not determine fit.' };
}

function categoryMatches(p, category) {
  const groups = { layers: ['coat', 'sweater', 'hoodie'], walkwear: ['harness', 'leash', 'collar', 'coat'], accessories: ['acc'] };
  if (groups[category]) return groups[category].some(c => categoryMatches(p, c));
  if (category === 'all') return true;
  if (category === 'clothing') return ['pajamas', 'matching', 'clothing'].includes(p.category);
  if (category === 'pajamas') return p.tags.includes('pajamas')
    || CATEGORY_WORDS.pajamas.some(w => hasWord(normalized(`${p.name} ${p.note}`), w));
  if (p.category === category || p.tags.includes(category)) return true;
  return (CATEGORY_WORDS[category] || []).some(w => hasWord(normalized(`${p.name} ${p.note}`), w));
}

function stylesScore(p, styles) {
  const text = normalized(`${p.name} ${p.note} ${p.tags.join(' ')}`);
  return styles.reduce((score, style) => score + ((STYLE_WORDS[style] || [style]).some(w => hasWord(text, w)) ? 3
    : style === 'neutral' && p.colors.some(c => colorKeys(c.label).some(k => ['black', 'white', 'cream', 'beige', 'grey', 'brown'].includes(k))) ? 2 : 0), 0);
}

/** Stable, distinct paging. Finite catalog exhaustion is reported honestly. */
export function searchCatalog(products = [], options = {}) {
  const prefs = normalizePreferences(options.preferences), query = options.query ?? prefs.query;
  const intent = options.intent || parseStyleIntent(query);
  const categories = options.categories ?? (prefs.categories.length ? prefs.categories : intent.categories);
  const colors = options.colors ?? (prefs.colors.length ? prefs.colors : intent.colors);
  const styles = options.styles ?? (prefs.styles.length ? prefs.styles : intent.styles);
  const budget = options.budget ?? prefs.budget ?? intent.budget;
  const region = options.region ?? prefs.region, destination = options.destination ?? prefs.destination;
  const qualityMode = options.qualityMode || options.config?.qualityPolicy?.mode || 'review_preview';
  const seen = new Set(), matches = [];
  for (const p of products) {
    if (!p || seen.has(p.id) || isCatOnly(p.raw || p)) continue;
    seen.add(p.id);
    if (p.quality?.status === 'rejected' || (qualityMode === 'reviewed_only' && p.quality?.approved !== true)) continue;
    if (options.favoritesOnly && !prefs.favorites.includes(p.id)) continue;
    if (Array.isArray(categories) && categories.length && !categories.some(c => categoryMatches(p, c))) continue;
    const matchedColorIndices = p.colors.filter(c => !colors?.length || colors.some(k => colorKeys(c.label + ' ' + c.catalogLabel).includes(k))).map(c => c.index);
    const text = normalized(`${p.name} ${p.note} ${p.tags.join(' ')}`);
    if (colors?.length && !matchedColorIndices.length && !(p.source !== 'pd' && colors.some(k => colorKeys(text).includes(k)))) continue;
    if (intent.terms?.length && !intent.terms.some(t => text.includes(normalized(t)))) continue;
    const shipping = shippingEligibility(p, { region, config: options.config, now: options.now });
    const partner = partnerLink(p, { region, config: options.config, now: options.now });
    if (destination === 'direct' && (p.source !== 'pd' || (region && !shipping.eligible))) continue;
    if (destination === 'partner' && !partner) continue;
    if (options.eligibleOnly && !shipping.eligible) continue;
    let effectivePrice = null, currency = p.currency;
    if (p.source === 'pd') {
      const variants = p.variants.filter(v => !colors?.length || matchedColorIndices.includes(v.colorIndex));
      if (variants.length && integer(p.customFeeCents)) effectivePrice = Math.min(...variants.map(v => v.priceCents)) + p.customFeeCents;
    } else if (partner?.regionalMatch && integer(partner.priceCents)) { effectivePrice = partner.priceCents; currency = partner.currency; }
    if (budget) {
      if (currency !== budget.currency || effectivePrice === null) continue;
      if (integer(budget.maxCents) && effectivePrice > budget.maxCents) continue;
      if (integer(budget.minCents) && effectivePrice < budget.minCents) continue;
    }
    const verifiedAt = Date.parse(partner?.verifiedAt || '');
    if (options.verifiedAfter) {
      const after = Date.parse(options.verifiedAfter);
      if (!Number.isFinite(after) || !Number.isFinite(verifiedAt) || verifiedAt < after) continue;
    }
    const score = stylesScore(p, styles || []) + (colors?.length ? 4 : 0) + (categories?.length ? 4 : 0)
      + (intent.terms || []).reduce((n, t) => n + (text.includes(normalized(t)) ? 2 : 0), 0);
    matches.push({ product: p, score, matchedColorIndices, effectivePrice });
  }
  matches.sort((a, b) => b.score - a.score || a.product.id.localeCompare(b.product.id, 'en'));
  const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 100) : 12;
  const page = matches.slice(offset, offset + limit);
  const next = offset + page.length, hasMore = next < matches.length;
  return { items: page.map(({ product, score, matchedColorIndices, effectivePrice }) => ({ ...product,
    matchScore: score, matchedColorIndices, matchedPriceCents: effectivePrice })), total: matches.length,
    nextOffset: hasMore ? next : null, hasMore, intent, matchingMethod: intent.matchingMethod || 'Rule-based catalog matching.' };
}

export const DEFAULT_PREFERENCES = Object.freeze({ version: 1, favorites: Object.freeze([]), breedId: '', region: '', currency: 'USD',
  query: '', categories: Object.freeze([]), colors: Object.freeze([]), styles: Object.freeze([]), budget: null, destination: 'all' });
const listOf = value => Array.isArray(value) ? unique(value.filter(v => typeof v === 'string').map(v => v.trim()).filter(v => v && v.length <= 128)).slice(0, 500) : [];
export function normalizePreferences(value = {}) {
  const p = dataObject(value), b = dataObject(p.budget);
  const budget = currencyOf(b.currency) && (integer(b.maxCents) || integer(b.minCents))
    ? { currency: currencyOf(b.currency), maxCents: integer(b.maxCents) ? b.maxCents : null, minCents: integer(b.minCents) ? b.minCents : null } : null;
  return { version: 1, favorites: listOf(p.favorites), breedId: DOG_BREEDS.some(breed => breed.id === p.breedId) ? p.breedId : '',
    region: regionOf(p.region), currency: currencyOf(p.currency) || 'USD', query: typeof p.query === 'string' ? p.query.slice(0, 500) : '',
    categories: listOf(p.categories), colors: listOf(p.colors), styles: listOf(p.styles), budget,
    destination: ['all', 'direct', 'partner'].includes(p.destination) ? p.destination : 'all' };
}
export function toggleFavorite(value, id) {
  const p = normalizePreferences(value), key = clean(id);
  if (!key || key.length > 128) return p;
  return { ...p, favorites: p.favorites.includes(key) ? p.favorites.filter(x => x !== key) : unique([...p.favorites, key]).slice(-500) };
}
export function preferencesFromJSON(value) {
  try { return normalizePreferences(JSON.parse(value)); } catch { return normalizePreferences(); }
}
export const preferencesToJSON = value => JSON.stringify(normalizePreferences(value));
