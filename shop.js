// Shared PajamasDog shop code: product sources, regions, feed, try-on.
const PAGE_SIZE = 12;
const EDIBLE = /\b(treat|food|kibble|jerky|chew stick|supplement|cbd|vitamin)s?\b/i;
// Food only as links to shops that sell it themselves; never via CJ dropship (we would be the seller).
const blocked = p => (p.cat==='food' || EDIBLE.test(p.name)) && (p.src==='cj');
// 11-25 audit: these can't reach checkout (CJ size/color data mixed up, or no size in stock). Hidden until fixed.
const BROKEN = new Set(['cj-01628500','cj-81625200','cj-49876992','cj-21605200','cj-91620800','cj-59756800','cj-91627600','cj-68520960','cj-01630700','cj-11625800','cj-01614900','cj-51618100','cj-01610500','cj-08363264','cj-B23DE92B','cj-039001CF']); // 11-26: colour options unreadable (A–T, Myd, Blac)
const DEMO = new URLSearchParams(location.search).has('demo'); // repeat samples to test scrolling

// Shops we link to. Each one is shown only where it can really ship.
// Add a shop here + its products in the feed; nothing else changes.
// Amazon tracking ID for pajamasdog.com (create it in Amazon Associates, then put it here).
const AMAZON_TAG = 'pajamasdog-20';
const linkOf = p => p.src==='pd' ? `product.html?id=${encodeURIComponent(p.id)}` : p.asin ? `https://www.amazon.com/dp/${p.asin}${AMAZON_TAG?`?tag=${AMAZON_TAG}`:''}` : (p.url||'#');
// Partner shop doors (hero chips). Put each affiliate ID here once approved;
// until then the links still work, they just earn nothing.
const PARTNER_IDS = { coupang:'', naver:'', cj:'' };
const PARTNER_LINKS = {
  amazon:  q => `https://www.amazon.com/s?k=${encodeURIComponent(q)}${AMAZON_TAG?`&tag=${AMAZON_TAG}`:''}`,
  coupang: q => `https://www.coupang.com/np/search?q=${encodeURIComponent(q)}`,
  naver:   q => `https://search.shopping.naver.com/search/all?query=${encodeURIComponent(q)}`,
  cj:      q => `https://cjdropshipping.com/search/${encodeURIComponent(q)}.html`,
};
// Our checkout server (Stripe + CJ order, AWS Lambda pajamasdog-checkout).
// CHECKOUT_LIVE=false: Stripe TEST mode, only reachable with ?preview. Flip to true after live keys.
const CHECKOUT_LIVE = true;
const CHECKOUT_URL = 'https://6l5lt5zx2k7jra6ynbmmd32usm0nhbay.lambda-url.us-east-1.on.aws';
const PREVIEW = (() => { try { if(new URLSearchParams(location.search).has('preview')) sessionStorage.setItem('pd:preview','1'); return !!sessionStorage.getItem('pd:preview'); } catch(e){ return false; } })();
const CHECKOUT_API = (CHECKOUT_LIVE || PREVIEW) ? CHECKOUT_URL : '';
// This is a presentation capability flag, never an authorization or payment check.
// The native wrapper keeps an origin-only server URL; its explicit user agent
// marker also works before the Capacitor bridge has finished initializing.
function isPajamasNative(){
  try {
    const cap = window.Capacitor;
    if (cap?.isNativePlatform?.() || ['ios','android'].includes(cap?.getPlatform?.())) return true;
    if (/PajamasDogNative\/1\b/.test(navigator.userAgent || '')) return true;
    if (new URLSearchParams(location.search).get('native') === '1') sessionStorage.setItem('pd:native', '1');
    return sessionStorage.getItem('pd:native') === '1';
  } catch(e) { return false; }
}
const SOURCES = {
  amazon:  {label:'Amazon',  regions:['US']},       // tracking tag goes in each product url
  coupang: {label:'Coupang', regions:['KR']},
  naver:   {label:'Naver',   regions:['KR']},
  cj:      {label:'CJ',      regions:['GLOBAL','US','KR']},
  // Our own products (we are the seller, CJ ships). Ships to US, CA only (11-26).
  // Hidden on the live site until CHECKOUT_API is set; add ?preview to see them.
  pd:      {label:'PajamasDog', regions:(CHECKOUT_API || PREVIEW) ? ['US','CA'] : []},
  sample:  {label:'Soon',    regions:['GLOBAL','US','KR']},
};
// Visitor region from the browser clock + language (no tracking, no IP lookup).
const REGION = (() => {
  const q = new URLSearchParams(location.search).get('region'); if(q) return q.toUpperCase();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if(tz==='Asia/Seoul' || /^ko/i.test(navigator.language)) return 'KR';
  if(/^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit|Indiana|Boise)|^Pacific\/Honolulu/.test(tz)) return 'US';
  if(/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|Regina|St_Johns|Montreal|Moncton|Whitehorse|Yellowknife)/.test(tz)) return 'CA';   // 12-03: we ship to Canada too
  return 'GLOBAL';
})();
const canShip = p => (SOURCES[p.src||'sample']||{regions:[]}).regions.includes(REGION);

let FEED = null;
let PRODUCT_CATALOG = null;
// A detail lookup is independent of browsing region: the shopper chooses the
// delivery country later, and the server validates the actual checkout.
function getCatalogProducts(){
  if (!PRODUCT_CATALOG) PRODUCT_CATALOG = fetch('products/feed.json', {cache:'no-store'})
    .then(r => { if (!r.ok) throw new Error('Product catalog unavailable'); return r.json(); })
    .then(items => {
      if (!Array.isArray(items)) throw new Error('Invalid product catalog');
      const seen = new Set();
      return items.filter(p => {
        if (!p || typeof p.id !== 'string' || seen.has(p.id) || blocked(p) || BROKEN.has(p.id)) return false;
        seen.add(p.id); return true;
      });
    })
    .catch(error => { PRODUCT_CATALOG = null; throw error; });
  return PRODUCT_CATALOG;
}
// 형님 11-25: no jumping out to other shops — show only items people can buy right here (Buy now, Stripe).
const OFFSITE = new Set(['amazon']);
const LUX_MIN = 40, TREND_MAX = 20;
async function getProducts(cat, page){
  // 11-29: Amazon "shelf" cards (kinds we don't sell ourselves) are allowed; single Amazon items still stay off.
  FEED = FEED || getCatalogProducts().then(a => a.filter(p => (canShip(p) || p.shelf) && (!OFFSITE.has(p.src) || p.shelf)))
    .catch(error => { FEED = null; throw error; });
  // 11-29 형님 home boxes: luxury = the pricey group, trend = the low-price group
  const inCat = p => cat==='all' || p.cat===cat || (p.tags||[]).includes(cat) || (cat==='cats' && p.pet==='cat') || (cat==='dogs' && p.pet!=='cat' && (p.cat==='pajamas'||p.cat==='matching'))
    || (cat==='luxury' && p.src==='pd' && p.price>=LUX_MIN) || (cat==='trend' && p.src==='pd' && p.price<=TREND_MAX)
    || (cat==='glove' && (p.tags||[]).includes('socks'));
  let list = (await FEED).filter(inCat);
  if(DEMO && list.length){ const out=[]; for(let i=0;i<PAGE_SIZE;i++){ const p=list[(page*PAGE_SIZE+i)%list.length]; out.push({...p,id:p.id+'-'+page+'-'+i}); } return page<20?out:[]; }
  // 형님 11-25: our own items (Buy now, no leaving the site) always first; partner/Amazon items go to the back.
  // 11-25: "most popular first": our picks (pd-*) first, then what most shops carry.
  const rank = cat==='luxury' ? p => p.price : p => /^pf-/.test(p.id) ? 2e9 : /^pd-/.test(p.id) ? 1e9 : (p.cat==='pajamas' ? 1e6 : 0) + (p.pop || 0);   // clothes before gear; luxury = priciest first
  list = list.filter(p => p.src==='pd').sort((a,b) => rank(b) - rank(a)).concat(list.filter(p => p.src!=='pd'));
  return list.slice(page*PAGE_SIZE, (page+1)*PAGE_SIZE);
}
// In the app, partner links open in an in-app window (Custom Tab) instead of throwing the user out to Chrome.
document.addEventListener('click', e => {
  const a = e.target.closest('a[target=_blank], a[rel~=sponsored]'); const B = window.Capacitor?.Plugins?.Browser;
  if(!a || !B || !/^https?:/.test(a.href) || a.host===location.host) return;
  e.preventDefault(); B.open({url: a.href, toolbarColor: '#15131c'});
});

// One product by id (for detail + try-on pages).
async function getProduct(id){ return (await getCatalogProducts()).find(p => p.id===id); }
// Product picture: real image, or a color tile until an approved image exists.
const visualOf = p => p.img ? `<img src="${p.img}" alt="${p.name}">` : `<div class="ph" style="--c:${p.color||'#f3c6d6'}"><span>🐾</span></div>`;
// Partner badge: uses img/partners/<src>.svg when we have the partner's approved logo file; else the name.
// 11-28 형님: Amazon logo only on Amazon-linked cards. File must be the unchanged one from Associates Central;
// until img/partners/amazon.png exists the card falls back to our own badge (onerror).
const PARTNER_LOGOS = {};   // put {amazon:'img/partners/amazon.png'} back once the approved file is in img/partners/
// 형님 11-24: until we may use a partner's logo (e.g. Amazon), every card carries the PajamasDog logo.
// Our wordmark in rotating colors (multicolor, purple, cyan, pink, dark), picked per product so the grid looks lively.
const BADGES = 6;    // img/badge_00..05.png = new puppy logo (11-25): white/dark text + pink/cyan/purple/yellow
const badgeColor = id => String([...String(id||'')].reduce((h,c)=>(h*31+c.charCodeAt(0))>>>0, 7) % BADGES).padStart(2,'0');
// 11-29 형님: old colour badges retired. Partner cards show the partner's name (text, until an approved logo file exists);
// our own cards show the current white logo.
const OUR_TAB = 'img/logo2/tab3.png?v=9';
const partnerPill = src => `<span class="ppill">${(SOURCES[src]||{}).label||src}</span>`;
const shopBadge = (src, id, badge) => src==='pd' || src==='sample' || !SOURCES[src] ? `<img class="plg" src="${OUR_TAB}" alt="PajamasDog">`
  : PARTNER_LOGOS[src] ? `<img class="plg plg-partner" src="${PARTNER_LOGOS[src]}" alt="${SOURCES[src].label}" onerror="this.outerHTML='${partnerPill(src).replace(/"/g,'&quot;')}'">` : partnerPill(src);
document.head.insertAdjacentHTML('beforeend', '<style>.ppill{display:inline-block;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,.14);color:#fff;font:400 12px/1.3 Nunito,sans-serif;letter-spacing:.3px}</style>');
const shopName = p => (SOURCES[p.src||'sample']||{}).label || '';

// ---- AI try-on -------------------------------------------------------------
// Poses the dog model can take. The AI redraws the dog in this pose wearing the outfit.
const POSES = [
  {k:'sit',   label:'Sit',      ic:'🐕'},
  {k:'stand', label:'Stand',    ic:'🐾'},
  {k:'lie',   label:'Lie down', ic:'🛋️'},
  {k:'walk',  label:'Walk',     ic:'🦮'},
  {k:'sleep', label:'Sleep',    ic:'🌙'},
];
// tryOn(photoFile, product, pose) -> {url, preview}. TRYON_API is the server (AWS Lambda)
// that holds the image-AI key. Empty = preview mode: the dog photo is shown as-is.
const TRYON_API = 'https://3staw7j6iq44tfguagocjlpwta0yfppp.lambda-url.us-east-1.on.aws/';   // pajamasdog-ai Lambda (Runway)
const fileToDataURL = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
async function tryOn(photoFile, product, pose='sit'){
  if(isPajamasNative()) throw new Error('AI image generation is not available in this app release. Explore the free breed sketch in Discover.');
  if(!TRYON_API || product.src === 'amazon') return {url: URL.createObjectURL(photoFile), preview:true};
  const r = await fetch(TRYON_API, {method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({photo: await fileToDataURL(photoFile), product: product.id, pose, pack: aiPackFor(1)})});
  const d = await r.json().catch(() => ({}));
  if(!r.ok || !d.image) throw new Error(d.error || 'try-on failed');
  const bin = Uint8Array.from(atob(d.image), c => c.charCodeAt(0));
  return {url: URL.createObjectURL(new Blob([bin], {type: d.mime || 'image/png'})), preview:false, code: d.code};
}

// ---- Logo motion: replay a small bounce + shine whenever a logo scrolls into view.
(function(){
  if(!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(es => es.forEach(e => {
    const el = e.target;
    if(e.isIntersecting && el.tagName==='VIDEO'){ el.currentTime = 0; el.play().catch(()=>{}); return; }
    if(e.isIntersecting){ el.classList.remove('lm-go'); void el.offsetWidth; el.classList.add('lm-go'); }
  }), {threshold:.6});
  const watch = root => (root||document).querySelectorAll('header a img, header .hlogo, .plogo').forEach(el => {
    if(el.tagName==='VIDEO'){ if(el.dataset.lm) return; el.dataset.lm = 1; io.observe(el); return; }
    const t = el.tagName==='IMG' ? el.parentElement : el;
    if(t.dataset.lm) return; t.dataset.lm = 1; t.classList.add('lm'); io.observe(t);
  });
  document.addEventListener('DOMContentLoaded', () => watch());
  new MutationObserver(() => watch()).observe(document.documentElement, {childList:true, subtree:true});
})();

// ---- AI pictures (형님 11-25): no free AI — the user pays for what they choose to make. 30 pictures = $2.99 ----
const AI_FREE = 0;
const aiDay = () => 'pd:ai:' + new Date().toISOString().slice(0,10);
const aiGet = k => { try { return localStorage.getItem(k); } catch(e){ return null; } };
const aiSet = (k, v) => { try { localStorage.setItem(k, v); } catch(e){} };
const aiPack = () => { try { return JSON.parse(aiGet('pd:pack')) || null; } catch(e){ return null; } };
const aiFreeLeft = () => Math.max(0, AI_FREE - (+aiGet(aiDay()) || 0));
const aiLeft = () => aiFreeLeft() + ((aiPack()||{}).left || 0);
// Which pack id to send for the next n pictures ('' while free pictures remain).
const aiPackFor = n => (aiPack()||{}).s || '';
function aiUse(n){
  const f = Math.min(n, aiFreeLeft()); aiSet(aiDay(), (+aiGet(aiDay()) || 0) + f);
  const rest = n - f, p = aiPack(); if(rest && p){ p.left = Math.max(0, p.left - rest); aiSet('pd:pack', JSON.stringify(p)); }
}
async function buyPack(){
  if(isPajamasNative()){ alert('AI image purchases are not available in this app release.'); return; }
  if(!CHECKOUT_API){ alert('Checkout opens soon.'); return; }
  const r = await fetch(CHECKOUT_API.replace(/\/$/,'') + '/pack', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
  const j = await r.json().catch(() => ({}));
  if(r.ok && /^https:\/\/checkout\.stripe\.com\//.test(j.url || '')) location.href = j.url;
  else alert(j.error || 'Checkout failed. Please try again.');
}

// Pay for our own (pd) items. The server sets every price; the browser only sends ids + sizes.
// 11-26: exact price per color + size (bigger sizes can cost more). Same mapping as server/checkout.mjs, data from tools/make_prices.py.
const PRICES = fetch('products/prices.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
// Display the mandatory name fee consistently without changing checkout pricing.
function priceWithCustomization(p, price = p.price) {
  const cents = Math.round(Number(price) * 100);
  const fee = p.custom_required ? Math.round(Number(p.custom_fee || 0) * 100) : 0;
  return (cents + fee) / 100;
}
function priceSync(P, p, ci=0, size=''){
  const e = P && P[p.id]; if(!e) return p.price;
  const color = e.c[ci] || '';
  const k = Object.keys(e.v).find(k => e.one ? (k === color || k.startsWith(color + '-')) : (k.startsWith(color + '-') && k.split('-').includes(size)));
  return k ? e.v[k] / 100 : (size || e.one ? p.price : null);
}
// 11-27: partner links (pajamas.dog/?ref=MAX10) — remember the code for 30 days; checkout fills it in (10% off) and tags the order.
const PD_REF = (() => {
  try {
    const q = new URLSearchParams(location.search).get('ref');
    if(q && /^[A-Za-z0-9]{3,20}$/.test(q)) localStorage.setItem('pd:ref', JSON.stringify({c: q.toUpperCase(), t: Date.now()}));
    const r = JSON.parse(localStorage.getItem('pd:ref') || 'null');
    return r && Date.now() - r.t < 30 * 864e5 ? r.c : '';
  } catch(e){ return ''; }
})();
if(PD_REF) document.addEventListener('DOMContentLoaded', () => {
  const line = document.getElementById('cline');   // 11-29: home shows it as the one line under the logo
  if(line){ line.innerHTML = `Partner code <b>${PD_REF}</b>: 10% off is added at checkout · Free shipping US &amp; Canada`; return; }
  const b = document.createElement('div');
  b.style.cssText = 'background:#ff3d7f;color:#fff;text-align:center;font:300 13px/1.3 inherit;padding:4px 12px';
  b.textContent = `🐾 Partner code ${PD_REF}: 10% off is added at checkout`;
  document.body.prepend(b);
});
// 11-29 형님: wherever a custom name is saved (product page, bag), show the item photo WITH the name on it.
// Same drawing as name.html (1080-px canvas coordinates, cover-cropped square photo).
const NAME_FONTS = {script: [400, 'Pacifico'], bold: [800, 'Nunito'], classic: [700, 'Playfair Display']};
const NAME_FONTS_READY = new Promise(ok => {
  if (document.querySelector('link[href*="Pacifico"]')) return ok();
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = l.onerror = () => ok();
  l.href = 'https://fonts.googleapis.com/css2?family=Pacifico&family=Playfair+Display:wght@700&family=Nunito:wght@800&display=swap';
  document.head.appendChild(l); setTimeout(ok, 3000);
});
function namedPreview(src, c, px = 600) {
  return new Promise(res => {
    const im = new Image(); if (!/^\/?img\//.test(src)) im.crossOrigin = 'anonymous';
    im.onerror = () => { if (im.crossOrigin) { im.crossOrigin = null; im.src = src + (src.includes('?') ? '&' : '?') + 'n=1'; } else res(null); };
    im.onload = async () => {
      try { await NAME_FONTS_READY; await document.fonts?.load(`${NAME_FONTS[c.font]?.[0] || 400} 40px "${NAME_FONTS[c.font]?.[1] || 'Pacifico'}"`); } catch (e) {}
      const cv = document.createElement('canvas'); cv.width = cv.height = px; const x = cv.getContext('2d'), k = px / 1080;
      const s = Math.max(px / im.width, px / im.height); x.drawImage(im, (px - im.width * s) / 2, (px - im.height * s) / 2, im.width * s, im.height * s);
      const [w, fam] = NAME_FONTS[c.font] || NAME_FONTS.script, size = (c.size || 120) * k;
      x.save(); x.translate((c.x ?? 540) * k, (c.y ?? 600) * k); x.rotate((c.tilt || 0) * Math.PI / 180);
      x.font = `${w} ${size}px "${fam}"`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
      const dark = ['#2b2a33', '#3d6b4a'].includes(c.color);
      x.lineWidth = size / 9; x.strokeStyle = dark ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.35)'; x.strokeText(c.name, 0, 0);
      x.fillStyle = c.color || '#fff'; x.fillText(c.name, 0, 0); x.restore();
      res(cv);
    };
    im.src = src;
  });
}
// 11-29: print file for a Printify custom item — the name centred in the item's print area.
// engrave = black on transparent (laser); bandana = full sky-blue cloth with the name; hoodie = name only.
async function printDesign(p, c) {
  try { await NAME_FONTS_READY; await document.fonts?.load(`${(NAME_FONTS[c.font]||NAME_FONTS.script)[0]} 80px "${(NAME_FONTS[c.font]||NAME_FONTS.script)[1]}"`); } catch (e) {}
  const [W, H] = (p.pf && p.pf.area) || [1200, 1200]; const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d');
  const engrave = p.pf && p.pf.how === 'engrave', cloth = /bandana/i.test(p.id);
  if (cloth) { x.fillStyle = '#77c7e3'; x.fillRect(0, 0, W, H); }
  const [w, fam] = NAME_FONTS[c.font] || NAME_FONTS.script; let size = Math.round(H * (cloth ? .42 : .3));
  x.textAlign = 'center'; x.textBaseline = 'middle';
  do { x.font = `${w} ${size}px "${fam}"`; size -= 8; } while (x.measureText(c.name).width > W * .82 && size > 40);
  x.fillStyle = engrave ? '#000' : (c.color || '#ffffff'); x.fillText(c.name, W / 2, H * (cloth ? .42 : .5));
  return cv.toDataURL('image/png');
}
// 11-29 형님: a bag (cart) like Amazon — add several items, see shipping + tax + total before paying.
// Kept in this browser only (localStorage). Checkout still sends just ids/sizes; the server sets every price.
const bagGet = () => { try { return JSON.parse(localStorage.getItem('pd:bag') || '[]'); } catch(e){ return []; } };
const bagSet = b => { try { localStorage.setItem('pd:bag', JSON.stringify(b.slice(0, 20))); } catch(e){} bagBadge(); };
function bagAdd(line){ const b = bagGet(); b.push({id: line.id, size: line.size || '', c: line.c || 0, ...(line.custom ? {custom: line.custom} : {})}); bagSet(b); }
function bagBadge(){
  const n = bagGet().length; let a = document.getElementById('bagBtn');
  if(!n){ a?.remove(); return; }
  if(!a){ a = document.createElement('a'); a.id = 'bagBtn'; a.href = 'cart.html'; a.setAttribute('aria-label', 'Your bag');
    a.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:60;background:#ff3d7f;color:#fff;border-radius:999px;padding:12px 18px;font:400 15px/1 Nunito,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.4);text-decoration:none';
    document.body.appendChild(a); }
  a.textContent = `🛍 Bag · ${n}`;
}
document.addEventListener('DOMContentLoaded', () => { if(!/cart\.html/.test(location.pathname)) bagBadge(); });
let checkoutBusy = false, checkoutButtons = [];
function checkoutState(busy) {
  checkoutBusy = busy;
  let status = document.getElementById('checkoutStatus');
  if (busy) {
    checkoutButtons = [...document.querySelectorAll('#buy, #pay, .gbuy, [data-checkout]')].filter(b => !b.disabled);
    checkoutButtons.forEach(b => { b.disabled = true; b.setAttribute('aria-busy', 'true'); });
    if (!status) {
      status = document.createElement('div'); status.id = 'checkoutStatus'; status.setAttribute('role', 'status');
      status.style.cssText = 'position:fixed;left:16px;right:16px;bottom:76px;z-index:1000;padding:16px;border-radius:14px;background:#211e2b;color:#fff;text-align:center;box-shadow:0 8px 28px rgba(0,0,0,.4)';
      document.body.appendChild(status);
    }
    status.textContent = 'Opening secure checkout…';
  } else {
    checkoutButtons.forEach(b => { b.disabled = false; b.removeAttribute('aria-busy'); });
    checkoutButtons = []; status?.remove();
  }
}
// Returning from Stripe may restore this page from the browser's back/forward cache.
window.addEventListener('pageshow', () => checkoutState(false));
async function payDirect(lines, wrap='none', gift=null){
  if(checkoutBusy) return;
  if(!CHECKOUT_API){ alert('Checkout opens soon.'); return; }
  if(!Array.isArray(lines) || !lines.length){ alert('Your bag is empty. Add an item first.'); return; }
  const native = isPajamasNative(), nativeBrowser = window.Capacitor?.Plugins?.Browser;
  if(native && !nativeBrowser?.open){ alert('Secure checkout is not ready in this app. Please try again after reopening the app.'); return; }
  checkoutState(true);
  let leaving = false, timer;
  try {
    const items = [];
    for (const l of lines) {
      const p = l && await getProduct(l.id);
      if (!p || p.src !== 'pd') throw new Error('An item is no longer available. Please update your bag.');
      if ((p.sizes || []).length && !p.sizes.includes(l.size)) throw new Error(`Please pick a size for ${p.name}.`);
      const it = {id:l.id, size:l.size||'', c:l.c||0, qty:1};
      if (p.custom_required) {
        if (!String(l.custom?.name || '').trim()) { alert(`Add your pet's name for ${p.name} first.`); location.href = `name.html?id=${encodeURIComponent(p.id)}`; return; }
        it.custom = {name: l.custom.name, font: l.custom.font, color: l.custom.color}; it.design = await printDesign(p, l.custom);
      }
      items.push(it);
    }
    try { sessionStorage.setItem('pd:back', location.href); } catch(e){}
    const controller = new AbortController(); timer = setTimeout(() => controller.abort(), 30000);
    const r = await fetch(CHECKOUT_API.replace(/\/$/,'')+'/checkout', {method:'POST', signal:controller.signal, headers:{'Content-Type':'application/json'},
      body: JSON.stringify({items, wrap, gift, ref: PD_REF})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !/^https:\/\/checkout\.stripe\.com\//.test(j.url || '')) throw new Error(j.error || 'Checkout could not open. Please try again.');
    // This event means a session was created, never that a payment was made.
    try { window.pdTrack && pdTrack('checkout_created', {n: items.length, id: items[0].id}); } catch(e){}
    try { sessionStorage.setItem('pd:checkout', JSON.stringify({id:j.id, bag:/\/cart\.html$/.test(location.pathname) ? JSON.stringify(lines) : null})); } catch(e){}
    if(native){
      // Physical goods may use Stripe. Keep its page outside our privileged
      // WebView; closing that page is never treated as proof of payment.
      await nativeBrowser.open({url:j.url, toolbarColor:'#15131c'});
      let receipt = document.getElementById('nativeOrderStatus');
      if(!receipt){
        receipt = document.createElement('aside'); receipt.id = 'nativeOrderStatus';
        receipt.setAttribute('role','status');
        receipt.style.cssText = 'position:fixed;left:16px;right:16px;bottom:76px;z-index:1000;background:#211e2b;color:white;border-radius:14px;padding:16px;font:400 16px/1.5 sans-serif';
        document.body.appendChild(receipt);
      }
      receipt.textContent = 'Checkout opened. After payment, check your order status. ';
      const link = document.createElement('a'); link.href = 'thanks.html?s=' + encodeURIComponent(j.id || '');
      link.textContent = 'Check order status'; link.style.cssText = 'color:#92d9e3;text-decoration:underline';
      receipt.appendChild(link);
    } else { leaving = true; location.href = j.url; }
  } catch(e) {
    alert(e.name === 'AbortError' || e instanceof TypeError ? 'Connection problem. Please try checkout again.' : e.message || 'Checkout could not open. Please try again.');
  } finally {
    clearTimeout(timer);
    if (!leaving) checkoutState(false);
  }
}

// ---- Real-order proof (11-25, after sanskartiwari.io): only real, paid Stripe orders; city + item + day, never names.
// products/orders.json = {count, recent:[{item, city, country, at}]} made by tools/orders_public.py. Empty = nothing shown.
(function(){
  const ago = t => { const d = Math.floor((Date.now() - Date.parse(t)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  fetch('products/orders.json', {cache:'no-store'}).then(r => r.ok ? r.json() : null).then(o => {
    if(!o || !o.count) return;
    const f = document.querySelector('footer'); if(f) f.insertAdjacentHTML('afterbegin', `<p style="margin:0 0 10px">🛍 ${o.count.toLocaleString('en-US')} paid order${o.count>1?'s':''} so far · thank you!</p>`);
    let seen = false; try { seen = sessionStorage.getItem('pd:toast'); sessionStorage.setItem('pd:toast','1'); } catch(e){}
    const r = (o.recent||[])[0]; if(seen || !r) return;
    setTimeout(() => {
      const el = document.createElement('div');
      el.style.cssText = 'position:fixed;left:12px;bottom:12px;max-width:320px;z-index:50;background:rgba(21,19,28,.94);color:#fff;border-radius:16px;padding:12px 36px 12px 14px;font:300 13px/1.4 inherit;box-shadow:0 8px 28px rgba(0,0,0,.4)';
      el.innerHTML = `✓ Someone in ${r.city ? r.city + ', ' : ''}${r.country} bought <b style="font-weight:400">${r.item}</b><br><small style="opacity:.6">${ago(r.at)} · Verified purchase</small><button aria-label="Close" style="position:absolute;top:6px;right:8px;background:none;border:0;color:#fff;opacity:.6;font-size:16px;cursor:pointer">×</button>`;
      el.querySelector('button').onclick = () => el.remove(); document.body.appendChild(el); setTimeout(() => el.remove(), 9000);
    }, 6000);
  }).catch(() => {});
  // Christmas order-by note: only until the date passes
  const x = document.getElementById('xmas'); if(x && new Date() < new Date('2026-12-09T00:00:00')) x.hidden = false;
})();

