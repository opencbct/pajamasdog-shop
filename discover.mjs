import {
  DOG_BREEDS, createCatalog, validChoices, quoteSelection, assetURL, partnerLink,
  shippingEligibility, parseStyleIntent, searchCatalog, normalizePreferences, toggleFavorite,
} from './style-core.mjs';

const $ = id => document.getElementById(id);
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readJSON = (key, fallback) => { try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value && typeof value === 'object' ? value : fallback; } catch { return fallback; } };
const writeJSON = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Browsing still works with storage disabled. */ } };
const removeStored = key => { try { localStorage.removeItem(key); } catch { /* Storage is optional. */ } };
const safeHTTPS = value => { try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; } };
const money = (cents, currency = 'USD') => Number.isFinite(cents) ? new Intl.NumberFormat('en-US', {style:'currency', currency}).format(cents / 100) : 'Check at retailer';
const uid = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
const STORE_KEY = 'pd:discover:v1';
const PAGE_COUNT = 18;
const PREVIEW_MODE = document.documentElement.dataset.preview === 'true';
function nativeAppMode() {
  try {
    if (typeof window.isPajamasNative === 'function' && window.isPajamasNative()) return true;
    if (typeof isPajamasNative === 'function' && isPajamasNative()) return true;
  } catch { /* Fall back to the app's bridge and explicit markers. */ }
  try {
    const bridge = window.Capacitor;
    if (bridge?.isNativePlatform?.() || ['ios','android'].includes(bridge?.getPlatform?.())) return true;
    if (bridge && typeof bridge.isNativePlatform !== 'function' && typeof bridge.getPlatform !== 'function') return true;
  } catch { /* The user-agent marker is still available during bridge startup. */ }
  return /PajamasDogNative\/1(?:\b|$)/i.test(navigator.userAgent || '')
    || ['1','true'].includes(new URLSearchParams(location.search).get('native'));
}
const API = document.documentElement.dataset.checkoutApi?.replace(/\/$/, '') || '';
const BREED_MAP = new Map(DOG_BREEDS.map(b => [b.id, b]));
const COUNTRIES = [
  ['US','United States'],['CA','Canada'],['GB','United Kingdom'],['DE','Germany'],['FR','France'],
  ['IT','Italy'],['ES','Spain'],['NL','Netherlands'],['SE','Sweden'],['KR','South Korea'],
  ['JP','Japan'],['CN','China'],['SG','Singapore'],['HK','Hong Kong'],['TW','Taiwan'],['AU','Australia'],['ZZ','Other country'],
];
const BREED_GROUPS = {
  small: new Set(['bulldog','maltese','pomeranian','poodle','chihuahua','yorkie','shihtzu','bichon','pug','dachshund']),
  medium: new Set(['corgi','schnauzer','chow','ebulldog','jindo']),
  large: new Set(['golden','labrador','shepherd','husky','samoyed','mastiff','bernese']),
};
const saved = readJSON(STORE_KEY, {});
const params = new URLSearchParams(location.search);
let preferences = normalizePreferences(saved.preferences || {});
if (BREED_MAP.has(params.get('breed'))) preferences.breedId = params.get('breed');
if (params.has('q')) preferences.query = params.get('q').slice(0, 300);
if (COUNTRIES.some(([id]) => id === params.get('region'))) preferences.region = params.get('region');
preferences.region ||= /^ko/i.test(navigator.language) ? 'KR' : /^ja/i.test(navigator.language) ? 'JP' : 'US';
const legacyCategory = {dogs:'pajamas',pajamas:'pajamas',acc:'accessories',matching:'matching',coats:'layers',winter:'layers',shoes:'walkwear',boots:'walkwear'}[params.get('cat')];
let category = ['all','pajamas','layers','walkwear','accessories','matching'].includes(params.get('category') || legacyCategory || saved.category) ? params.get('category') || legacyCategory || saved.category : 'all';
let view = params.get('saved') === '1' ? 'saved' : saved.view === 'saved' ? 'saved' : 'all';
let sortOrder = ['curated','price-low','price-high'].includes(saved.sortOrder) ? saved.sortOrder : 'curated';
let compared = Array.isArray(saved.compared) ? [...new Set(saved.compared.filter(v => typeof v === 'string'))].slice(0,4) : [];
let selections = saved.selections && typeof saved.selections === 'object' && !Array.isArray(saved.selections) ? saved.selections : {};
let onboardingDone = !!saved.onboardingDone || !!params.get('breed');
let catalog = [], byId = new Map(), config = {}, results = [], shown = 0;
let visibleTarget = Math.min(120, Math.max(PAGE_COUNT, Number(saved.visibleCount) || PAGE_COUNT));
let ready = false, layoutFrame = 0, loadBusy = false, openProductId = '', detailTab = 'photo';
let modalOpener = null, lastScroll = Number(saved.scrollY) || 0, toastTimer = null, breedGroup = 'all', breedDraft = '';
let renderConfig = {enabled:false, ready:false}, renderPoll = 0, renderBusy = false;
let clubAvailable = false, clubBusy = false;
let renderJob = readJSON('pd:style-render-job', null), packToken = readJSON('pd:stylepack', null)?.session || '';
let renderRequests = readJSON('pd:style-render-requests', {});
if (Array.isArray(renderRequests)) renderRequests = {};
if (renderJob?.signature && renderJob?.requestId) renderRequests[renderJob.signature] = renderJob;

// The paid style feature has its own credit namespace; legacy try-on packs are never reused.
const returnedPack = params.get('s');
if (params.get('stylepack') === '1' && /^cs_[A-Za-z0-9_]{8,240}$/.test(returnedPack || '')) {
  if (!PREVIEW_MODE && !nativeAppMode()) { packToken = returnedPack; writeJSON('pd:stylepack', {session:packToken}); }
  const cleanURL = new URL(location.href);
  cleanURL.searchParams.delete('stylepack'); cleanURL.searchParams.delete('s');
  history.replaceState(null, '', cleanURL);
}

function persist() {
  writeJSON(STORE_KEY, {preferences, category, view, sortOrder, compared, selections, onboardingDone,
    visibleCount: Math.max(shown, PAGE_COUNT), scrollY: window.scrollY, lastProduct: openProductId || saved.lastProduct || ''});
}
function syncURL() {
  const url = new URL(location.href);
  for (const [key,value] of Object.entries({q:preferences.query,breed:preferences.breedId,region:preferences.region,category:category==='all'?'':category,saved:view==='saved'?'1':''})) {
    if (value) url.searchParams.set(key,value); else url.searchParams.delete(key);
  }
  // Checkout credentials must never become part of a share URL or browser history.
  url.searchParams.delete('s'); url.searchParams.delete('stylepack');
  history.replaceState(null,'',url);
}
function countryName() { return COUNTRIES.find(([id]) => id === preferences.region)?.[1] || 'your country'; }
function breedNow() { return BREED_MAP.get(preferences.breedId) || DOG_BREEDS[0]; }
function asset(path) { return assetURL(path, config.assetBaseURL || document.documentElement.dataset.assetBase || 'https://pajamasdog.com/') || ''; }
function notify(message) {
  clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3700);
}
function readShoppingBag() {
  // shop.js uses a global lexical const for bagGet, not a window property.
  let lines;
  try {
    if (typeof window.bagGet === 'function') lines = window.bagGet();
    else if (typeof bagGet === 'function') lines = bagGet();
  } catch { /* Read the same persisted bag if the shared script is still starting. */ }
  if (!Array.isArray(lines)) {
    try { lines = JSON.parse(localStorage.getItem('pd:bag') || '[]'); } catch { lines = []; }
  }
  return Array.isArray(lines) ? lines.filter(line => line && typeof line.id === 'string') : [];
}
function updateBagCount() {
  const count = readShoppingBag().length;
  $('headerBagCount').textContent = count; $('headerBagCount').hidden = !count;
}
function bagFeedback(message, success = false) {
  const box = $('bagFeedback');
  if (box) {
    box.hidden = false; box.dataset.kind = success ? 'success' : 'error';
    box.replaceChildren(document.createTextNode(message));
    if (success) {
      const link = document.createElement('a'); link.href = 'cart.html'; link.textContent = PREVIEW_MODE ? 'View preview bag' : 'View bag';
      box.append(document.createTextNode(' '), link);
    }
  }
  // This also gives feedback when no product dialog is open.
  if (!$('productDialog').open) notify(message);
}
function pauseVideos() {
  document.querySelectorAll('.muse-video').forEach(video => video.pause());
}
function openDialog(dialog, opener = document.activeElement) {
  pauseVideos(); modalOpener = opener;
  if (!dialog.open) dialog.showModal();
  document.body.classList.add('dialog-open');
}
function closeDialog(dialog) { if (dialog?.open) dialog.close(); }
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-close-dialog]')) closeDialog(dialog);
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeDialog(dialog);
    }
  });
  dialog.addEventListener('close', () => {
    if (dialog.id === 'productDialog') { clearTimeout(renderPoll); renderPoll = 0; openProductId = ''; }
    if (!document.querySelector('dialog[open]')) document.body.classList.remove('dialog-open');
    if (modalOpener?.isConnected && !document.querySelector('dialog[open]')) modalOpener.focus({preventScroll:true});
  });
});

function renderBreedStrip() {
  const active = breedNow();
  const base = ['bulldog','maltese','pomeranian','poodle','corgi','golden','husky','jindo','dachshund'];
  const ids = [...new Set([active.id,...base])];
  $('breedStrip').innerHTML = ids.map(id => {
    const b = BREED_MAP.get(id);
    return `<button type="button" class="breed-pill${id === active.id ? ' is-active' : ''}" data-breed="${id}" aria-pressed="${id === active.id}" aria-describedby="breedDescription"><img src="${escapeHTML(asset(b.poster))}" alt="" loading="lazy"><span>${escapeHTML(b.name)}</span>${id===active.id?icon('check','mini-check'):''}</button>`;
  }).join('');
}
function setBreed(id) {
  if (!BREED_MAP.has(id)) return;
  preferences.breedId = id; onboardingDone = true;
  renderBreedStrip(); persist(); syncURL();
  if (ready) renderFeed(true);
  if (openProductId) renderProductDetail();
}
function renderBreedGrid() {
  const query = $('breedSearch').value.trim().toLowerCase();
  const list = DOG_BREEDS.filter(b => (breedGroup === 'all' || BREED_GROUPS[breedGroup]?.has(b.id)) && `${b.name} ${b.nameKo} ${b.aliases.join(' ')}`.toLowerCase().includes(query));
  $('breedGrid').innerHTML = list.map(b => `<button type="button" class="breed-option" data-choose-breed="${b.id}" aria-pressed="${b.id === breedDraft}"><img src="${escapeHTML(asset(b.poster))}" alt="${escapeHTML(b.name)} breed model" loading="lazy"><span>${escapeHTML(b.name)}</span><small lang="ko">${escapeHTML(b.nameKo)}</small></button>`).join('') || '<p class="breed-no-result">No breed found. Try its English or Korean name.</p>';
  $('breedContinue').disabled = !BREED_MAP.has(breedDraft);
  $('breedContinue').innerHTML = `Explore ${breedDraft ? escapeHTML(BREED_MAP.get(breedDraft).name) + ' looks' : 'their style'} `;
}
function openBreeds({onboarding = false} = {}) {
  breedDraft = preferences.breedId || ''; breedGroup = 'all'; $('breedSearch').value = '';
  $('breedDialog').classList.toggle('is-onboarding', onboarding);
  $('breedDialogTitle').textContent = onboarding ? 'First, meet your style muse.' : "Who's your muse?";
  $('breedDialog').querySelector('.dialog-subtitle').textContent = onboarding ? "Choose a breed. We'll bring the looks, you bring the personality." : 'Choose a breed model to build your look around.';
  if (!$('breedGroupFilters')) {
    const filters = document.createElement('div'); filters.id = 'breedGroupFilters'; filters.className = 'breed-group-filters';
    filters.setAttribute('role','group'); filters.setAttribute('aria-label','Browse breed categories');
    filters.innerHTML = [['all','All dogs'],['small','Small'],['medium','Medium'],['large','Large']].map(([id,name]) => `<button type="button" data-breed-group="${id}" aria-pressed="${id==='all'}">${name}</button>`).join('');
    $('breedGrid').before(filters);
    const action = document.createElement('div'); action.className = 'breed-continue-bar';
    action.innerHTML = `<div><span class="onboarding-step">01 / 03</span><p>Breed · style · make it yours</p></div><button type="button" class="primary-button" id="breedContinue" disabled>Explore their style </button>`;
    $('breedDialog').append(action);
    filters.addEventListener('click', event => {
      const button = event.target.closest('[data-breed-group]'); if (!button) return;
      breedGroup = button.dataset.breedGroup;
      filters.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed',String(b===button))); renderBreedGrid();
    });
    $('breedContinue').addEventListener('click', () => { setBreed(breedDraft); closeDialog($('breedDialog')); $('stylePrompt').focus({preventScroll:true}); });
  }
  $('breedGroupFilters').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.breedGroup==='all')));
  renderBreedGrid(); openDialog($('breedDialog'));
}
$('breedGrid').addEventListener('click', event => {
  const button = event.target.closest('[data-choose-breed]'); if (!button) return;
  breedDraft = button.dataset.chooseBreed; renderBreedGrid();
  $('breedGrid').querySelector(`[data-choose-breed="${breedDraft}"]`)?.focus({preventScroll:true});
});
$('breedSearch').addEventListener('input', renderBreedGrid);
$('allBreeds').addEventListener('click', () => openBreeds());
$('breedStrip').addEventListener('click', event => {
  const button = event.target.closest('[data-breed]'); if (button) setBreed(button.dataset.breed);
});

function colorHex(label = '', fallback = '#b7a8a0') {
  const value = label.toLowerCase();
  const colors = [[/navy|藏青/,'#243955'],[/sky|lightblue/,'#9ccbdc'],[/blue|蓝/,'#638bc5'],[/black|黑/,'#24242b'],[/white|ivory|白/,'#e7e5dc'],[/cream|beige|khaki|apricot|卡其/,'#d9c7a8'],[/grey|gray|silver|灰/,'#a7a9ac'],[/pink|rose|粉/,'#eaa7b9'],[/red|红/,'#be5254'],[/green|mint|绿/,'#8cab95'],[/yellow|黄/,'#e3c970'],[/purple|lavender|紫/,'#b39dbf'],[/orange|橙/,'#de926b'],[/brown|coffee|chocolate|棕/,'#966c53']];
  return colors.find(([re]) => re.test(value))?.[1] || (/^#[\da-f]{6}$/i.test(fallback) ? fallback : '#b7a8a0');
}
function productSelection(p) {
  const current = selections[p.id] || {};
  const colorIndex = p.colors.some(c => c.index === current.colorIndex) ? current.colorIndex : (p.matchedColorIndices?.[0] ?? p.variants[0]?.colorIndex ?? 0);
  const size = typeof current.size === 'string' && p.variants.some(v => v.colorIndex === colorIndex && v.size === current.size) ? current.size : '';
  return {colorIndex, size, quantity:1};
}
function productOffer(p) { return partnerLink(p,{region:preferences.region,config}); }
function merchant(p) { return p.source === 'pd' ? 'PajamasDog' : productOffer(p)?.merchant || 'Retailer'; }
function sourceLabel(p) {
  if (p.source === 'pd') return p.customRequired ? 'Personalize their name' : 'Shop at PajamasDog';
  const offer = productOffer(p);
  return offer?.matchKind === 'search' ? `${offer.merchant} · retailer search` : offer?.matchKind === 'similar_style' ? `${offer.merchant} · similar style` : `${merchant(p)} · retailer listing`;
}
function displayPrice(p, selection = productSelection(p)) {
  if (p.source !== 'pd') {
    const offer = productOffer(p);
    return {cents:offer?.regionalMatch ? offer.priceCents : null, currency:offer?.currency || 'USD', from:false, fee:0};
  }
  const quote = quoteSelection(p,selection);
  if (quote.ok) return {cents:quote.totalCents,currency:quote.currency,from:false,fee:quote.customFeeCents};
  const selectedVariants = p.variants.filter(v => v.colorIndex === selection.colorIndex);
  const variants = selectedVariants.length ? selectedVariants : p.variants;
  if (!variants.length) return {cents:null,currency:'USD',from:false,fee:p.customFeeCents};
  const amounts = variants.map(v => v.priceCents + p.customFeeCents);
  return {cents:Math.min(...amounts),currency:p.currency || 'USD',from:Math.max(...amounts)!==Math.min(...amounts) || p.sizes.length>0,fee:p.customFeeCents};
}
function productImage(p, selection = productSelection(p)) {
  return p.variants.find(v => v.colorIndex === selection.colorIndex && v.size === selection.size)?.image || p.variants.find(v => v.colorIndex === selection.colorIndex)?.image || p.image;
}
function categoryMatches(p) {
  const words = `${p.name} ${p.note} ${p.tags.join(' ')}`.toLowerCase();
  if (category === 'all') return true;
  if (category === 'pajamas') return p.category === 'pajamas' && !/raincoat|puffer|harness/.test(words);
  if (category === 'layers') return /sweater|knit|hoodie|jacket|puffer|coat|fleece|vest/.test(words);
  if (category === 'walkwear') return /rain|harness|leash|collar|coat|reflective|outdoor|boot/.test(words);
  if (category === 'accessories') return p.category === 'acc';
  return p.category === 'matching' || p.tags.includes('matching');
}
function getResults() {
  const candidates = catalog.filter(categoryMatches);
  let offset = 0, found = [], page;
  do {
    page = searchCatalog(candidates,{query:preferences.query,preferences,region:preferences.region,config,favoritesOnly:view==='saved',offset,limit:100});
    found.push(...page.items); offset = page.nextOffset;
  } while (page.hasMore && offset !== null);
  if(sortOrder==='curated'&&!preferences.query&&view!=='saved'){
    const front=['pd-01','pd-04','cj-37931520','pf-hoodie','pf-bandana'];
    const sourceOrder=new Map(catalog.map((p,index)=>[p.id,index]));
    const direct=found.filter(p=>p.source==='pd').sort((a,b)=>{
      const ai=front.indexOf(a.id),bi=front.indexOf(b.id);
      return(ai<0?1000+(sourceOrder.get(a.id)||0):ai)-(bi<0?1000+(sourceOrder.get(b.id)||0):bi);
    });
    const external=found.filter(p=>p.source!=='pd');found=[];
    for(let i=0;i<direct.length;i++){found.push(direct[i]);if(i%7===6&&external.length)found.push(external.shift());}
    found.push(...external);
  }
  if (sortOrder !== 'curated') {
    found.sort((a,b) => {
      const pa = displayPrice(a).cents, pb = displayPrice(b).cents;
      if (pa === null) return pb === null ? 0 : 1;
      if (pb === null) return -1;
      return sortOrder === 'price-low' ? pa-pb : pb-pa;
    });
  }
  return found;
}
function updateFavoritesUI() {
  const n = preferences.favorites.length;
  $('savedCount').textContent=n; $('savedNavCount').textContent=n; $('savedNavCount').hidden=!n;
  $('savedFilter').setAttribute('aria-pressed',String(view==='saved'));
  $('savedMobile').setAttribute('aria-pressed',String(view==='saved'));
  document.querySelectorAll('[data-save]').forEach(button => {
    const on = preferences.favorites.includes(button.dataset.save);
    button.setAttribute('aria-pressed',String(on));
    const p=byId.get(button.dataset.save);
    button.setAttribute('aria-label',`${on?'Unsave':'Save'} ${p?.name || 'this look'}`);
  });
}
function toggleSavedProduct(id) {
  preferences=toggleFavorite(preferences,id); updateFavoritesUI(); persist();
  if(view==='saved') renderFeed(true);
}
function toggleSavedView() {
  view=view==='saved'?'all':'saved'; renderFeed(true); persist(); syncURL();
  $('feedTitle').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
$('wardrobeNav').addEventListener('click',toggleSavedView);
$('savedMobile').addEventListener('click',toggleSavedView);
$('savedFilter').addEventListener('click',toggleSavedView);

function createProductCard(p,index) {
  const card=document.createElement('article'); card.className='look-card'; card.dataset.productId=p.id; card.dataset.feedIndex=index;
  const price=displayPrice(p), selected=productSelection(p), image=productImage(p,selected);
  const ratio=[.82,1,1.2,.74,1,.9,1.32][index%7];
  card.dataset.ratio=ratio;
  const offer=productOffer(p);
  const stamp = p.customRequired ? 'MAKE IT PERSONAL' : p.source==='pd' ? '' : offer?.matchKind==='similar_style' ? 'SIMILAR STYLE' : offer?.matchKind==='search' ? 'RETAILER SEARCH' : 'RETAILER LISTING';
  card.innerHTML=`<div class="look-card-content"><button type="button" class="card-image-button" data-open-product="${escapeHTML(p.id)}" aria-label="View ${escapeHTML(p.name)}" style="--image-ratio:${ratio}"><img src="${escapeHTML(image||'')}" alt="${escapeHTML(p.name)}${selected.colorIndex!==undefined && p.colors[selected.colorIndex]?.label ? ' · '+escapeHTML(p.colors[selected.colorIndex].label):''}" loading="lazy" decoding="async"${index<4?' fetchpriority="high"':''}>${stamp?`<span class="image-stamp${p.source!=='pd'?' similar':''}">${stamp}</span>`:''}<span class="image-unavailable">${icon('paw')}Photo unavailable<br>Explore item details</span></button><button type="button" class="card-save" data-save="${escapeHTML(p.id)}" aria-pressed="${preferences.favorites.includes(p.id)}" aria-label="Save ${escapeHTML(p.name)}">${icon('heart')}</button><div class="card-caption"><h3><button type="button" data-open-product="${escapeHTML(p.id)}">${escapeHTML(p.name)}</button></h3><span class="card-price">${price.cents===null?'<small>Price at retailer</small>':`${price.from?'<small>from</small>':''}${money(price.cents,price.currency)}`}</span><span class="card-source"><i class="source-dot${p.source==='pd'?'':' partner'}"></i>${escapeHTML(sourceLabel(p))}</span><button type="button" class="card-compare" data-compare="${escapeHTML(p.id)}" aria-pressed="${compared.includes(p.id)}" aria-label="${compared.includes(p.id)?'Remove from':'Add to'} comparison: ${escapeHTML(p.name)}">${icon('compare')}<span>Compare</span></button><div class="card-color-dots" aria-label="${p.colors.length} listed colors">${p.colors.slice(0,5).map(c=>`<i style="--swatch:${colorHex(c.label,p.raw.color)}"></i>`).join('')}${p.colors.length>5?`<span>+${p.colors.length-5}</span>`:p.colors.length>1?`<span>${p.colors.length} colors</span>`:''}${p.customRequired?'<span>name fee included</span>':''}</div></div></div>`;
  const img=card.querySelector('img'); img.addEventListener('error',()=>{img.closest('.card-image-button').classList.add('image-error'); scheduleLayout();},{once:true});
  return card;
}
function createMuseCard(breed,index,{video=false,featured=false}={}) {
  const card=document.createElement('article'); card.className=`look-card muse-card${video?' video-card':''}`;
  card.dataset.muse=breed.id;card.dataset.ratio=video?.8:.79;if(featured)card.dataset.featured='true';
  const poster=escapeHTML(asset(breed.poster));
  const content=video?`<div class="card-image-button video-shell" style="--image-ratio:.8"><video class="muse-video" muted playsinline loop preload="none" poster="${poster}" aria-label="${escapeHTML(breed.name)} breed fashion inspiration" disablepictureinpicture><source src="${escapeHTML(asset(breed.video))}" type="video/mp4"></video><button type="button" class="video-play" aria-label="Play ${escapeHTML(breed.name)} inspiration clip" aria-pressed="false"><span aria-hidden="true">▶</span></button><span class="image-stamp">BREED INSPIRATION · VIDEO</span><div class="muse-copy"><div class="muse-eyebrow">THE ${escapeHTML(breed.name.toUpperCase())} EDIT</div><h3>Personality, in motion.</h3><span>Style inspiration · muted</span></div></div>`:`<button type="button" class="card-image-button" data-change-muse="${breed.id}" style="--image-ratio:.79" aria-label="Choose ${escapeHTML(breed.name)} as your breed muse"><img src="${poster}" alt="${escapeHTML(breed.name)} breed inspiration model" loading="${featured?'eager':'lazy'}"><span class="image-stamp">YOUR BREED MUSE</span><div class="muse-copy"><div class="muse-eyebrow">A LITTLE MORE THEM</div><h3>${escapeHTML(breed.name)} energy.</h3><span>Find their signature look </span></div></button>`;
  card.innerHTML=`<div class="look-card-content">${content}<div class="muse-card-footer"><p class="muse-note">${video?'Fashion clip':'Breed imagery'} · inspiration, not a pictured-product match</p>${video?`<button type="button" class="muse-explore" data-muse-style="${breed.id}">Explore a similar look </button>`:''}</div></div>`;
  if(video){
    const v=card.querySelector('video'),play=card.querySelector('.video-play');v.muted=true;v.volume=0;
    play.addEventListener('click',async()=>{
      if(!v.paused){v.pause();return;}
      pauseVideos();v.muted=true;v.volume=0;
      try{await v.play();}catch{notify('This inspiration clip could not play. You can still explore its looks.');}
    });
    const update=()=>{const playing=!v.paused;play.setAttribute('aria-pressed',String(playing));play.setAttribute('aria-label',`${playing?'Pause':'Play'} ${breed.name} inspiration clip`);play.innerHTML=`<span aria-hidden="true">${playing?'Ⅱ':'▶'}</span>`;card.classList.toggle('is-playing',playing);};
    v.addEventListener('play',update);v.addEventListener('pause',update);v.addEventListener('volumechange',()=>{if(!v.muted)v.muted=true;if(v.volume!==0)v.volume=0;});
    videoObserver?.observe(v);
  }
  return card;
}
const videoObserver='IntersectionObserver' in window?new IntersectionObserver(entries=>entries.forEach(entry=>{if(!entry.isIntersecting)entry.target.pause();}),{threshold:.2}):null;
function inspirationBreed(position) {
  const base=[breedNow(),...DOG_BREEDS.filter(b=>b.id!==breedNow().id)];return base[position%base.length];
}
function appendResults(target,{focusFirst=false}={}) {
  if(loadBusy||!results.length)return;loadBusy=true;
  const fragment=document.createDocumentFragment(),start=shown,stop=Math.min(results.length,target);
  const showMuse=view!=='saved'&&!preferences.query;
  if(start===0&&showMuse)fragment.append(createMuseCard(breedNow(),0,{featured:true}));
  for(let i=start;i<stop;i++){
    fragment.append(createProductCard(results[i],i));
    if(showMuse&&(i===4||i>4&&(i-4)%9===0)){
      const position=Math.floor((i-4)/9);if(position<DOG_BREEDS.length)fragment.append(createMuseCard(inspirationBreed(position),position,{video:true}));
    }
  }
  $('discoveryFeed').append(fragment);shown=stop;
  $('feedBottom').hidden=false;$('loadMore').hidden=shown>=results.length;$('feedEnd').hidden=shown<results.length;
  $('resultSummary').textContent=`${results.length} ${view==='saved'?'saved ':''}find${results.length===1?'':'s'} · ${breedNow().name} muse · prices in USD`;
  $('loadMore').textContent=`More to love · ${Math.min(PAGE_COUNT,results.length-shown)} more`;
  scheduleLayout();updateFavoritesUI();updateCompareUI();persist();loadBusy=false;
  if(focusFirst)requestAnimationFrame(()=>$('discoveryFeed').querySelector(`[data-product-id="${CSS.escape(results[start]?.id||'')}"] [data-open-product]`)?.focus({preventScroll:true}));
}
function renderFeed(reset=false) {
  if(!ready)return;
  pauseVideos();videoObserver?.disconnect();
  results=getResults();shown=0;$('discoveryFeed').replaceChildren();
  $('feedTitle').textContent=view==='saved'?'Your very good taste.':preferences.query?'A little closer to your style.':'Fresh finds for your best friend';
  $('activeSearch').hidden=!preferences.query;$('activeSearchText').textContent=preferences.query?`“${preferences.query}”`:'';
  $('catalogReviewNote').hidden=config.qualityPolicy?.mode!=='review_preview';
  $('categoryFilters').querySelectorAll('button').forEach(button=>{const on=button.dataset.category===category;button.classList.toggle('is-active',on);button.setAttribute('aria-pressed',String(on));});
  const unsupported=!['US','CA'].includes(preferences.region);
  $('shippingNotice').hidden=!unsupported;
  $('shippingNotice').innerHTML=unsupported?`Exploring from <strong>${escapeHTML(countryName())}</strong>? Save and compare any look. PajamasDog checkout currently delivers to the US and Canada; retailer delivery is checked at each store.`:'';
  updateFavoritesUI();
  if(!results.length){
    $('feedState').hidden=false;$('feedBottom').hidden=true;$('discoveryFeed').style.height='0px';
    $('resultSummary').textContent='0 matching finds';
    $('feedState').innerHTML=`${icon(view==='saved'?'heart':'spark')}<h3>${view==='saved'?'A little space for your favorites.':'A fresh mood might do it.'}</h3><p>${view==='saved'?'Tap the heart on a look to save it here. Your collection stays in this browser.':'No catalog item matches these choices yet. Try a different color or a broader style.'}</p><button type="button" class="secondary-button" data-reset-feed>${view==='saved'?'Explore the edit':'Clear filters'} </button>`;
    return;
  }
  $('feedState').hidden=true;
  appendResults(reset?PAGE_COUNT:visibleTarget);
}
function scheduleLayout(){if(layoutFrame)return;layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;layoutFeed();});}
function layoutFeed(){
  const feed=$('discoveryFeed'),width=feed.clientWidth;if(!width)return;
  const columns=width>=1270?5:width>=940?4:width>=630?3:2,gap=width<570?12:18,cw=(width-gap*(columns-1))/columns;
  const heights=Array(columns).fill(0);
  [...feed.children].forEach(card=>{
    let span=card.dataset.featured&&columns>=4?2:1;
    let bestCol=0,bestY=Infinity;
    for(let col=0;col<=columns-span;col++){const y=Math.max(...heights.slice(col,col+span));if(y<bestY){bestY=y;bestCol=col;}}
    card.style.width=`${cw*span+gap*(span-1)}px`;
    const imageShell=card.querySelector('.card-image-button');
    if(imageShell)imageShell.style.setProperty('--image-ratio',span>1?'1':card.dataset.ratio||'1');
    card.style.transform=`translate(${bestCol*(cw+gap)}px,${bestY}px)`;
    const height=card.querySelector('.look-card-content').getBoundingClientRect().height;
    for(let col=bestCol;col<bestCol+span;col++)heights[col]=bestY+height+gap;
  });
  feed.style.height=`${Math.max(0,...heights)-gap}px`;
}
new ResizeObserver(scheduleLayout).observe($('discoveryFeed'));
document.fonts?.ready.then(scheduleLayout);
window.addEventListener('resize',scheduleLayout,{passive:true});
const feedObserver='IntersectionObserver'in window?new IntersectionObserver(entries=>{
  if(entries.some(e=>e.isIntersecting)&&ready&&shown<results.length&&shown>0&&!document.querySelector('dialog[open]')&&document.activeElement!==$('loadMore')){
    appendResults(shown+PAGE_COUNT);
  }
},{rootMargin:'0px 0px 450px 0px'}):null;
feedObserver?.observe($('feedSentinel'));
$('loadMore').addEventListener('click',event=>appendResults(shown+PAGE_COUNT,{focusFirst:event.detail===0}));
$('feedState').addEventListener('click',event=>{
  if(event.target.closest('[data-retry]'))loadCatalog();
  if(event.target.closest('[data-reset-feed]')){preferences.query='';category='all';view='all';$('stylePrompt').value='';renderFeed(true);persist();syncURL();}
});
$('discoveryFeed').addEventListener('click',event=>{
  const saveButton=event.target.closest('[data-save]');if(saveButton){toggleSavedProduct(saveButton.dataset.save);return;}
  const compare=event.target.closest('[data-compare]');if(compare){toggleComparison(compare.dataset.compare);return;}
  const open=event.target.closest('[data-open-product]');if(open){openProduct(open.dataset.openProduct,open);return;}
  const muse=event.target.closest('[data-change-muse]');if(muse){setBreed(muse.dataset.changeMuse);openBreeds();return;}
  const museStyle=event.target.closest('[data-muse-style]');if(museStyle){preferences.breedId=museStyle.dataset.museStyle;category='pajamas';renderBreedStrip();renderFeed(true);persist();syncURL();$('feedTitle').scrollIntoView({block:'start'});}
});

function applySearch(value){
  preferences.query=value.trim().slice(0,300);$('stylePrompt').value=preferences.query;
  const intent=parseStyleIntent(preferences.query);
  if(intent.breedIds?.[0]&&BREED_MAP.has(intent.breedIds[0])){preferences.breedId=intent.breedIds[0];onboardingDone=true;renderBreedStrip();}
  category='all';view='all';renderFeed(true);persist();syncURL();
}
$('styleForm').addEventListener('submit',event=>{event.preventDefault();applySearch($('stylePrompt').value);$('stylePrompt').blur();});
document.querySelectorAll('[data-prompt]').forEach(button=>button.addEventListener('click',()=>applySearch(button.dataset.prompt)));
$('clearSearch').addEventListener('click',()=>applySearch(''));
$('stylePrompt').addEventListener('search',()=>{if(!$('stylePrompt').value)applySearch('');});
$('categoryFilters').addEventListener('click',event=>{const button=event.target.closest('[data-category]');if(!button)return;category=button.dataset.category;renderFeed(true);persist();syncURL();});
$('sortOrder').value=sortOrder;
$('sortOrder').addEventListener('change',()=>{sortOrder=$('sortOrder').value;renderFeed(true);persist();});
$('destination').innerHTML=COUNTRIES.map(([id,name])=>`<option value="${id}">${name}</option>`).join('');
$('destination').value=preferences.region;
$('destination').addEventListener('change',()=>{preferences.region=$('destination').value;renderFeed(true);renderStores();if(openProductId)renderProductDetail();if($('comparisonDialog').open)renderComparison();persist();syncURL();});

function shippingCopy(p){
  const eligibility=shippingEligibility(p,{region:preferences.region,config});
  if(p.source==='pd'&&eligibility.eligible){
    const policy=config.directShipping?.policy,days=policy?.deliveryDays?.[preferences.region];
    return {eligible:true,title:`Delivery to ${countryName()}`,text:`${policy?.shippingCostCents===0?'Free shipping. ':''}${days?`Published estimate: ${days.min}–${days.max} business days. `:''}Final availability and tax are confirmed at checkout.`,short:days?`${days.min}–${days.max} business days · policy estimate`:'Timing confirmed at checkout'};
  }
  if(p.source==='pd')return{eligible:false,title:`Not yet delivering to ${countryName()}`,text:'PajamasDog direct checkout currently serves the US and Canada. You can save this look and explore retailer options.',short:'Direct checkout: US & Canada only'};
  const offer=productOffer(p);
  return{eligible:eligibility.eligible,title:`Delivery to ${countryName()}`,text:offer?.regionalMatch?'Review the current delivery details at the retailer before paying.':'Delivery and price need to be confirmed at the retailer. This listing is not a shipping promise.',short:offer?.regionalMatch?'Retailer offer available · verify at checkout':'Check delivery at retailer'};
}
function sketchMarkup(p,selection){
  const b=breedNow().id,fur={bulldog:'#d3aa81',maltese:'#eee9e1',pomeranian:'#d7a465',poodle:'#a97d5e',chihuahua:'#d9bb91',yorkie:'#ab8c68',shihtzu:'#e5d1b4',bichon:'#ece7e0',pug:'#d6bb8d',dachshund:'#926548',corgi:'#ca945c',schnauzer:'#919292',golden:'#c9a36d',labrador:'#98785c',shepherd:'#9b815e',husky:'#9ba4ae',samoyed:'#eeeae3',chow:'#bb8b56',mastiff:'#6c5646',bernese:'#45464b',ebulldog:'#b99771',jindo:'#ddd0b3'}[b]||'#c5a477';
  const garment=colorHex(p.colors.find(c=>c.index===selection.colorIndex)?.label,p.raw.color);
  const up=['bulldog','pomeranian','chihuahua','corgi','husky','samoyed','shepherd','jindo','chow'].includes(b);
  const fluff=['maltese','pomeranian','poodle','shihtzu','bichon','samoyed','chow','mastiff'].includes(b);
  const short=['bulldog','pug','ebulldog','shihtzu'].includes(b);
  const apparel=p.category==='pajamas'||p.category==='matching'||/coat|sweater|hoodie|shirt|vest|dress/.test(p.name.toLowerCase());
  const accessory=`${p.name} ${p.tags.join(' ')}`.toLowerCase();
  const ears=up?`<path d="M98 126 89 59Q104 37 129 98M191 98Q217 37 231 59L223 126" fill="${fur}" stroke="#292936" stroke-width="3"/><path d="m103 99-6-30 21 23m83 0 22-23-8 32" fill="#c49391"/>`:`<ellipse cx="104" cy="134" rx="28" ry="49" fill="${fur}" transform="rotate(13 104 134)"/><ellipse cx="216" cy="134" rx="28" ry="49" fill="${fur}" transform="rotate(-13 216 134)"/>`;
  const extra=/hat|cap|beanie/.test(accessory)?`<path d="M103 103Q105 53 160 53Q215 53 217 103Z" fill="${garment}"/><rect x="99" y="91" width="123" height="17" rx="8" fill="${garment}" stroke="#fff" stroke-opacity=".2"/><circle cx="160" cy="49" r="13" fill="${garment}"/>`:/goggle|glasses/.test(accessory)?`<rect x="117" y="129" width="34" height="24" rx="9" fill="#141827" stroke="${garment}" stroke-width="5"/><rect x="169" y="129" width="34" height="24" rx="9" fill="#141827" stroke="${garment}" stroke-width="5"/><path d="M151 140h18" stroke="${garment}" stroke-width="5"/>`:'';
  return`<svg viewBox="0 0 320 390" role="img" aria-label="${escapeHTML(breedNow().name)} color and silhouette sketch"><ellipse cx="160" cy="355" rx="97" ry="12" fill="#111722" opacity=".4"/><path d="M229 289Q288 279 263 249" fill="none" stroke="${fur}" stroke-width="20" stroke-linecap="round"/><ellipse cx="160" cy="262" rx="76" ry="88" fill="${fur}"/><ellipse cx="107" cy="332" rx="26" ry="24" fill="${fur}"/><ellipse cx="213" cy="332" rx="26" ry="24" fill="${fur}"/>${apparel?`<path d="M116 188Q160 177 204 188L231 227 212 250 201 235 211 315Q160 337 109 315L119 235 108 250 89 227Z" fill="${garment}"/><path d="M116 195Q159 218 204 195M119 309Q160 324 202 309" fill="none" stroke="#fff" stroke-opacity=".24" stroke-width="3"/>`:''}<ellipse cx="123" cy="290" rx="17" ry="54" fill="${apparel?garment:fur}"/><ellipse cx="197" cy="290" rx="17" ry="54" fill="${apparel?garment:fur}"/><ellipse cx="123" cy="338" rx="21" ry="15" fill="${fur}"/><ellipse cx="197" cy="338" rx="21" ry="15" fill="${fur}"/>${ears}<ellipse cx="160" cy="139" rx="${short?69:64}" ry="${short?58:63}" fill="${fur}"/>${fluff?`<circle cx="113" cy="101" r="25" fill="${fur}"/><circle cx="143" cy="83" r="23" fill="${fur}"/><circle cx="177" cy="83" r="23" fill="${fur}"/><circle cx="207" cy="102" r="25" fill="${fur}"/>`:''}${['husky','corgi','bernese','shepherd'].includes(b)?'<path d="M158 103q-20 21-32 49l13 27h42l13-27q-12-28-32-49" fill="#eee6da"/>':''}${short?'<ellipse cx="160" cy="162" rx="33" ry="23" fill="#6b5850"/>':'<ellipse cx="146" cy="165" rx="20" ry="17" fill="#ede1d0"/><ellipse cx="174" cy="165" rx="20" ry="17" fill="#ede1d0"/>'}<circle cx="134" cy="139" r="6" fill="#20202a"/><circle cx="186" cy="139" r="6" fill="#20202a"/><circle cx="136" cy="137" r="1.6" fill="#fff"/><circle cx="188" cy="137" r="1.6" fill="#fff"/><path d="M150 157Q160 152 170 157Q169 169 160 170Q151 169 150 157Z" fill="#252330"/><path d="M160 168v8m0 0q-8 6-14 0m14 0q8 6 14 0" fill="none" stroke="#252330" stroke-width="2"/>${!apparel?`<path d="M114 190Q160 207 206 190" stroke="${garment}" stroke-width="12" fill="none"/><circle cx="160" cy="206" r="10" fill="${garment}" stroke="#e6d6bd" stroke-width="2"/>`:''}${extra}</svg>`;
}
function openProduct(id,opener){
  const p=byId.get(id);if(!p)return;
  openProductId=id;detailTab='photo';saved.lastProduct=id;
  const matched=results.find(x=>x.id===id);if(matched&&!selections[id])selections[id]=productSelection(matched);
  renderProductDetail();openDialog($('productDialog'),opener);$('productDialog').scrollTop=0;persist();
  const resumed=jobForSelection(p);if(!PREVIEW_MODE&&!nativeAppMode()&&jobMatchesSelection(resumed,p)&&packToken&&renderConfig.ready){renderJob=resumed;pollRenderJob();}
}
function renderProductDetail(){
  const p=byId.get(openProductId);if(!p)return;
  const selection=productSelection(p),choices=validChoices(p,selection),quote=quoteSelection(p,selection),price=displayPrice(p,selection),shipping=shippingCopy(p),offer=productOffer(p);
  const chosen=p.colors.find(c=>c.index===selection.colorIndex)?.label||'As shown';
  const colorVariant=p.variants.find(v=>v.colorIndex===selection.colorIndex);
  const exactColor=quote.ok?quote.imageIsColorSpecific:colorVariant?.imageIsColorSpecific;
  const isPartner=p.source!=='pd',canBuy=!isPartner&&shipping.eligible&&quote.ok;
  $('productDetail').innerHTML=`<div class="product-layout"><div class="product-visual"><div class="product-image-shell"><div id="photoPanel" role="tabpanel" aria-labelledby="photoTab"${detailTab!=='photo'?' hidden':''}><img class="product-photo" src="${escapeHTML(productImage(p,selection)||'')}" alt="${escapeHTML(p.name)} · ${escapeHTML(chosen)}"><span class="product-image-label">${isPartner?'Retailer inspiration · verify item at store':exactColor?`Catalog image · ${escapeHTML(chosen)}`:'Catalog image · selected color may not be pictured'}</span></div><div class="product-sketch" id="sketchPanel" role="tabpanel" aria-labelledby="sketchTab"${detailTab!=='sketch'?' hidden':''}>${sketchMarkup(p,selection)}<span class="sketch-note">Color &amp; silhouette sketch · not a fit prediction</span></div></div><div class="visual-tabs" role="tablist" aria-label="Product preview"><button type="button" role="tab" id="photoTab" data-visual-tab="photo" aria-selected="${detailTab==='photo'}" aria-controls="photoPanel">Product photo</button><button type="button" role="tab" id="sketchTab" data-visual-tab="sketch" aria-selected="${detailTab==='sketch'}" aria-controls="sketchPanel">On your breed · sketch</button></div><div class="model-mini"><img src="${escapeHTML(asset(breedNow().poster))}" alt=""><div class="model-copy"><strong>${escapeHTML(breedNow().name)} muse</strong><span>Choose a model. No photo upload.</span></div><button type="button" data-detail-breed>Change</button></div><div class="detail-services"><a href="returns.html">Delivery &amp; returns </a><a href="help.html">Order help </a></div></div><div class="product-info"><div class="product-merchant"><span></span>${escapeHTML(merchant(p))} · ${isPartner?offer?.matchKind==='similar_style'?'similar-style listing':offer?.matchKind==='search'?'retailer search':'retailer listing':'catalog item'}</div><h2 class="product-title" id="productTitle">${escapeHTML(p.name)}</h2><p class="product-subtitle">${escapeHTML(p.note)}</p><div class="detail-price"><strong>${price.cents===null?'Price at retailer':`${price.from?'From ':''}${money(price.cents,price.currency)}`}</strong>${price.cents!==null?`<span>${price.currency}</span>`:''}</div><div class="price-breakdown">${price.fee?`<span class="fee-included">Includes ${money(price.fee)} required name customization.</span>`:isPartner?'The retailer confirms the current price.':'Changes with your selected color and size.'}${quote.ok&&price.fee?`<br>Item ${money(quote.unitPriceCents)} + name ${money(price.fee)}`:''}</div>${!isPartner&&p.colors.length?`<section class="choice-block"><div class="choice-heading"><strong>Color <span>· ${escapeHTML(chosen)}</span></strong><span>${p.colors.length} choices</span></div><div class="color-options" role="group" aria-label="Product color">${choices.colors.map(c=>`<button type="button" class="color-option" data-color="${c.index}" aria-pressed="${c.index===selection.colorIndex}"${!c.available?' disabled':''}><i style="--swatch:${colorHex(c.label,p.raw.color)}"></i>${escapeHTML(c.label)}</button>`).join('')}</div></section>`:''}${!isPartner?`<section class="choice-block"><div class="choice-heading"><strong>Size <span>· ${escapeHTML(selection.size||(!p.sizes.length?'One size':'Choose yours'))}</span></strong><a href="sizeguide.html">Size guide</a></div><div class="size-options" role="group" aria-label="Product size">${choices.sizes.length?choices.sizes.map(s=>`<button type="button" class="size-option" data-size="${escapeHTML(s.value)}" aria-pressed="${s.value===selection.size}"${!s.available?' disabled':''}>${escapeHTML(s.value)}</button>`).join(''):'<span class="selection-hint">One size · check the product measurements</span>'}</div><p class="selection-hint">Measure their chest, neck, and back. A breed choice isn't a size recommendation.</p></section>`:`<p class="partner-explanation">${offer?.matchKind==='similar_style'?'A similar-style find. The pictured look is inspiration; confirm the exact product, color, and size at the retailer.':offer?.matchKind==='search'?'This opens a retailer search, where products and prices vary. Choose a specific listing and confirm its details there.':'This retailer listing has not been verified as an exact image match. Confirm its product, options, price, and delivery before ordering.'}</p>`}<div class="delivery-box${!shipping.eligible?' unavailable':''}">${icon('globe')}<div><strong>${escapeHTML(shipping.title)}</strong><p>${escapeHTML(shipping.text)}</p></div></div><div class="purchase-actions">${isPartner?offer?`<a class="primary-button" href="${escapeHTML(offer.url)}" target="_blank" rel="sponsored noopener noreferrer">${offer.destinationKind==='search'?'Search': 'View at'} ${escapeHTML(merchant(p))} </a>`:'<button class="primary-button" type="button" disabled>Retailer link unavailable</button>':`<button type="button" class="primary-button" data-buy data-checkout${!canBuy?' disabled':''}>${!shipping.eligible?'Delivery unavailable here':p.customRequired?'Personalize their name':!quote.ok?'Choose a size to continue':'Buy this look'} </button><button type="button" class="secondary-button" data-add-bag aria-label="Add selected item to shopping bag"${!canBuy||p.customRequired?' disabled':''}>${icon('bag')}</button>`}</div><div class="detail-secondary-actions"><button type="button" data-save="${escapeHTML(p.id)}" aria-pressed="${preferences.favorites.includes(p.id)}">${icon('heart','heart-icon')}Save look</button><button type="button" data-compare="${escapeHTML(p.id)}" aria-pressed="${compared.includes(p.id)}">${icon('compare')}Compare</button><button type="button" data-share>${icon('share')}Share</button></div><div class="share-menu" id="detailShare" hidden></div><section class="render-option" id="renderOption"></section></div></div>`;
  const bagStatus=document.createElement('p');bagStatus.id='bagFeedback';bagStatus.className='bag-feedback';bagStatus.hidden=true;
  bagStatus.setAttribute('role','status');bagStatus.setAttribute('aria-live','polite');bagStatus.setAttribute('aria-atomic','true');
  $('productDetail').querySelector('.purchase-actions').after(bagStatus);
  if(config.qualityPolicy?.mode==='review_preview'&&!p.quality?.approved){
    const note=document.createElement('p');note.className='quality-note';
    note.textContent='Catalog preview · this item is awaiting a documented design, materials, brand, and service review.';
    $('productDetail').querySelector('.product-subtitle').after(note);
  }
  if(PREVIEW_MODE){
    const note=document.createElement('p');note.className='preview-purchase-note';
    note.textContent='Private preview: checkout is disabled. Save, compare, or add this item to the preview bag.';
    $('productDetail').querySelector('.purchase-actions').after(note);
    const buy=$('productDetail').querySelector('[data-buy]');if(buy)buy.textContent='Checkout disabled in preview';
  }
  renderPaidOption();
  const detailImage=$('productDetail').querySelector('.product-photo');detailImage.addEventListener('error',()=>{detailImage.alt='Product photo is temporarily unavailable. The listed options and prices remain available.';detailImage.classList.add('photo-error');},{once:true});
}
$('productDetail').addEventListener('click',async event=>{
  const p=byId.get(openProductId);if(!p)return;
  const target=event.target.closest('button,a');if(!target)return;
  if(target.dataset.color!==undefined){const current=productSelection(p),colorIndex=Number(target.dataset.color),valid=p.variants.some(v=>v.colorIndex===colorIndex&&v.size===current.size);selections[p.id]={colorIndex,size:valid?current.size:''};renderProductDetail();refreshSelectedCard(p);persist();$('productDetail').querySelector('[data-color="'+colorIndex+'"]')?.focus({preventScroll:true});return;}
  if(target.dataset.size!==undefined){const selectedSize=target.dataset.size;selections[p.id]={...productSelection(p),size:selectedSize};renderProductDetail();refreshSelectedCard(p);persist();[...$('productDetail').querySelectorAll('[data-size]')].find(b=>b.dataset.size===selectedSize)?.focus({preventScroll:true});return;}
  if(target.dataset.visualTab){detailTab=target.dataset.visualTab;renderProductDetail();$(detailTab==='photo'?'photoTab':'sketchTab')?.focus({preventScroll:true});return;}
  if(target.hasAttribute('data-detail-breed')){openBreeds();return;}
  if(target.dataset.save){toggleSavedProduct(target.dataset.save);return;}
  if(target.dataset.compare){toggleComparison(target.dataset.compare);return;}
  if(target.hasAttribute('data-share')){await shareProduct(p);return;}
  if(target.hasAttribute('data-copy-link')){await copyProductLink(p);return;}
  if(target.hasAttribute('data-add-bag')){addToBag(p);return;}
  if(target.hasAttribute('data-buy')){await buyProduct(p);return;}
  if(target.hasAttribute('data-style-render'))await startPaidRender(p);
});
$('productDetail').addEventListener('keydown',event=>{
  if(!event.target.matches('[role="tab"]')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  event.preventDefault();detailTab=event.key==='Home'?'photo':event.key==='End'?'sketch':detailTab==='photo'?'sketch':'photo';renderProductDetail();$(detailTab==='photo'?'photoTab':'sketchTab').focus();
});
function addToBag(p){
  const quote=quoteSelection(p,productSelection(p));
  if(!quote.ok){bagFeedback('Choose an available color and size before adding this look.');return;}
  if(!shippingCopy(p).eligible){bagFeedback('This item is not available for direct delivery to your selected country.');return;}
  if(p.customRequired){bagFeedback("Personalize your dog's name before adding this item to the bag.");return;}
  const before=readShoppingBag();
  if(before.length>=20){bagFeedback('Your bag holds 20 items. Review your bag before adding more.');return;}
  const add=typeof window.bagAdd==='function'?window.bagAdd:typeof bagAdd==='function'?bagAdd:null;
  if(!add){bagFeedback('The bag is still loading. Please try again.');return;}
  try {
    add(quote.checkoutItem);
    const after=readShoppingBag(),added=after[before.length],expected=quote.checkoutItem;
    if(after.length!==before.length+1||added?.id!==expected.id||Number(added.c||0)!==expected.c||(added.size||'')!==(expected.size||'')){
      throw new Error('The bag could not save the selected item.');
    }
    updateBagCount();
    const color=p.colors.find(c=>c.index===expected.c)?.label||'As shown';
    bagFeedback(`Added to your bag: ${color}, ${expected.size||'one size'} · ${money(quote.totalCents,quote.currency)}.`,true);
    const button=$('productDetail').querySelector('[data-add-bag]');
    if(button){button.classList.add('is-added');button.innerHTML=`${icon('check')}<span>Added</span>`;button.setAttribute('aria-label','Added to bag. Add another of this selected item.');}
  } catch {
    bagFeedback("Your browser couldn't save this item. Check that local storage is available, then try again.");
  }
}
async function buyProduct(p){
  if(PREVIEW_MODE){notify('Private preview: checkout is disabled. You can save looks, compare options, and try the bag.');return;}
  const quote=quoteSelection(p,productSelection(p));if(!quote.ok||!shippingCopy(p).eligible)return;
  persist();
  if(p.customRequired){location.href=`name.html?id=${encodeURIComponent(p.id)}`;return;}
  if(typeof window.payDirect!=='function'){notify('Checkout is still loading. Please try again.');return;}
  await window.payDirect([quote.checkoutItem]);
}
function openPreviewBag(){
  let dialog=$('previewBagDialog');
  if(!dialog){
    dialog=document.createElement('dialog');dialog.id='previewBagDialog';dialog.className='comparison-dialog';dialog.setAttribute('aria-labelledby','previewBagTitle');document.body.append(dialog);
    dialog.addEventListener('click',event=>{if(event.target.closest('[data-preview-bag-close]'))closeDialog(dialog);});
    dialog.addEventListener('close',()=>{if(!document.querySelector('dialog[open]'))document.body.classList.remove('dialog-open');});
  }
  const lines=readShoppingBag();
  const rows=lines.map(line=>{
    const p=byId.get(line.id);if(!p)return'';
    const selection={colorIndex:Number(line.c)||0,size:line.size||'',quantity:1},price=displayPrice(p,selection);
    const color=p.colors.find(c=>c.index===selection.colorIndex)?.label||'As shown';
    return`<article class="preview-bag-row"><img src="${escapeHTML(productImage(p,selection)||'')}" alt=""><div><h3>${escapeHTML(p.name)}</h3><p>${escapeHTML(color)} · ${escapeHTML(selection.size||'One size')}</p></div><strong>${price.cents===null?'Unavailable':money(price.cents,price.currency)}</strong></article>`;
  }).join('');
  dialog.innerHTML=`<div class="dialog-top"><div><p class="eyebrow">PRIVATE PREVIEW</p><h2 id="previewBagTitle">Your preview bag</h2></div><button type="button" class="icon-button" data-preview-bag-close aria-label="Close preview bag">${icon('close')}</button></div><p class="dialog-subtitle">Try adding and comparing real options. Payments and name-personalization checkout are disabled in this preview.</p><div class="preview-bag-list">${rows||'<p class="comparison-empty">Your bag is empty. Add a look from its product details.</p>'}</div><p class="fine-print">Items stay in this browser. No order has been placed.</p>`;
  openDialog(dialog);
}
document.addEventListener('click',event=>{
  if(!PREVIEW_MODE)return;
  const link=event.target.closest('a[href]');if(!link)return;
  try{const url=new URL(link.href,location.href);if(url.origin===location.origin&&/\/cart\.html$/.test(url.pathname)){event.preventDefault();openPreviewBag();}}catch{}
});

function toggleComparison(id){
  if(compared.includes(id))compared=compared.filter(x=>x!==id);
  else if(compared.length>=4){notify('Compare up to 4 looks. Remove one to make room.');return;}
  else {
    const visible=results.find(p=>p.id===id)||byId.get(id);
    if(visible&&!selections[id])selections[id]=productSelection(visible);
    compared.push(id);
  }
  updateCompareUI();persist();if($('comparisonDialog').open)renderComparison();
}
function updateCompareUI(){
  compared=compared.filter(id=>byId.has(id));
  $('compareTray').hidden=!compared.length;document.body.classList.toggle('has-comparison',!!compared.length);
  $('compareCount').textContent=`${compared.length} look${compared.length===1?'':'s'} on your shortlist`;
  $('compareThumbs').innerHTML=compared.map(id=>{const p=byId.get(id);return`<img src="${escapeHTML(productImage(p)||'')}" alt="${escapeHTML(p.name)}">`;}).join('');
  document.querySelectorAll('[data-compare]').forEach(button=>button.setAttribute('aria-pressed',String(compared.includes(button.dataset.compare))));
}
function refreshSelectedCard(p){
  const card=$('discoveryFeed').querySelector(`[data-product-id="${CSS.escape(p.id)}"]`);
  if(card){const replacement=createProductCard(p,Number(card.dataset.feedIndex)||0);replacement.style.width=card.style.width;replacement.style.transform=card.style.transform;card.replaceWith(replacement);scheduleLayout();}
  updateCompareUI();
}
function renderComparison(){
  $('comparisonGrid').style.setProperty('--compare-count',Math.max(1,compared.length));
  $('comparisonGrid').innerHTML=compared.map(id=>{
    const p=byId.get(id),s=productSelection(p),price=displayPrice(p,s),shipping=shippingCopy(p),offer=productOffer(p),color=p.colors.find(c=>c.index===s.colorIndex)?.label||'Choose at retailer';
    return`<article class="comparison-item"><img src="${escapeHTML(productImage(p,s)||'')}" alt="${escapeHTML(p.name)}"><div class="comparison-body"><h3>${escapeHTML(p.name)}</h3><p class="comparison-merchant">${escapeHTML(merchant(p))} · ${p.source==='pd'?'catalog item':offer?.matchKind==='similar_style'?'similar style':'retailer listing'}</p><p class="compare-price">${price.cents===null?'Check at retailer':`${price.from?'<small>from </small>':''}${money(price.cents,price.currency)} <small>${price.currency}</small>`}</p><dl class="comparison-facts"><dt>Your options</dt><dd>${escapeHTML(color)}${p.source==='pd'?` · ${escapeHTML(s.size||(!p.sizes.length?'One size':'Size not selected'))}`:''}</dd><dt>Required extras</dt><dd>${price.fee?`${money(price.fee)} name fee included`:'No listed customization fee'}</dd><dt>Delivery to ${escapeHTML(countryName())}</dt><dd>${escapeHTML(shipping.short)}</dd><dt>Shipping &amp; tax</dt><dd>${p.source==='pd'&&shipping.eligible?'Shipping per policy; tax confirmed at checkout.':'Confirmed by the retailer at checkout.'}</dd></dl><button type="button" class="primary-button" data-compare-open="${escapeHTML(p.id)}">${p.source==='pd'?'Choose options & order':'Review retailer listing'} </button><button type="button" class="comparison-remove" data-compare="${escapeHTML(p.id)}">Remove</button></div></article>`;
  }).join('')||'<p class="comparison-empty">Your shortlist is empty. Add a few looks from the feed.</p>';
  if(!$('comparisonService')){const service=document.createElement('div');service.id='comparisonService';service.className='comparison-service';service.innerHTML=`<div><strong>A little reassurance, before you order.</strong><p>Review the actual delivery and return terms for your store. For PajamasDog orders, use these service pages.</p></div><nav aria-label="Order service"><a href="returns.html">Shipping &amp; returns </a><a href="help.html">Order help </a><a href="cart.html">Open PajamasDog bag ${icon('bag')}</a></nav>`;$('comparisonDialog').append(service);}
}
$('openCompare').addEventListener('click',()=>{renderComparison();openDialog($('comparisonDialog'));});
$('clearCompare').addEventListener('click',()=>{compared=[];updateCompareUI();persist();});
$('comparisonGrid').addEventListener('click',event=>{
  const remove=event.target.closest('[data-compare]');if(remove){toggleComparison(remove.dataset.compare);return;}
  const open=event.target.closest('[data-compare-open]');if(open){closeDialog($('comparisonDialog'));openProduct(open.dataset.compareOpen,$('openCompare'));}
});

function publicProductURL(p){
  const url=new URL('discover.html',PREVIEW_MODE?location.href:'https://pajamasdog.com/');url.searchParams.set('product',p.id);url.searchParams.set('breed',breedNow().id);return url.href;
}
async function copyProductLink(p){
  try{await navigator.clipboard.writeText(publicProductURL(p));notify('Look link copied.');}catch{notify('Use the share links below to share this look.');}
}
async function shareProduct(p){
  const url=publicProductURL(p),title=`${p.name} · PajamasDog`;
  if(navigator.share){try{await navigator.share({title,text:`A little style inspiration for ${breedNow().name} lovers.`,url});return;}catch(error){if(error.name==='AbortError')return;}}
  const text=encodeURIComponent(`${title} ${url}`),u=encodeURIComponent(url),image=encodeURIComponent(productImage(p)||'');
  $('detailShare').innerHTML=`<a href="https://pinterest.com/pin/create/button/?url=${u}&media=${image}&description=${encodeURIComponent(title)}" target="_blank" rel="noopener noreferrer">Pinterest</a><a href="https://www.facebook.com/sharer/sharer.php?u=${u}" target="_blank" rel="noopener noreferrer">Facebook</a><a href="https://wa.me/?text=${text}" target="_blank" rel="noopener noreferrer">WhatsApp</a><a href="https://twitter.com/intent/tweet?text=${text}" target="_blank" rel="noopener noreferrer">X</a><button type="button" data-copy-link>Copy link</button>`;
  $('detailShare').hidden=false;
}
function renderStores(){
  const doors=Array.isArray(config.retailerDirectories)?config.retailerDirectories:[];
  const query=preferences.region==='KR'?'강아지 잠옷 액세서리':'dog pajamas accessories';
  const fallback=[{name:'Amazon',queryURLTemplate:'https://www.amazon.com/s?k={query}&tag=pajamasdog-20'},{name:'Coupang',queryURLTemplate:'https://www.coupang.com/np/search?q={query}'},{name:'Naver Shopping',queryURLTemplate:'https://search.shopping.naver.com/search/all?query={query}'},{name:'CJdropshipping',queryURLTemplate:'https://cjdropshipping.com/search/{query}.html'}];
  $('storeLinks').innerHTML=(doors.length?doors:fallback).map(door=>{
    const href=safeHTTPS(String(door.queryURLTemplate||'').replace(/\{query\}|\{q\}/g,encodeURIComponent(query)));
    return href?`<a class="store-link" href="${escapeHTML(href)}" target="_blank" rel="sponsored noopener noreferrer">${escapeHTML(door.name||door.label||door.id)} </a>`:'';
  }).join('');
}

async function fetchJSON(url,{timeout=12000,...options}={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  try{const response=await fetch(url,{...options,signal:controller.signal});const body=await response.json().catch(()=>({}));if(!response.ok){const error=new Error(body.error?.message||body.message||body.error||`Request failed (${response.status}).`);error.status=response.status;error.code=body.error?.code||body.code;throw error;}return body;}finally{clearTimeout(timer);}
}
async function loadRenderConfig(){
  if(PREVIEW_MODE||nativeAppMode()){renderConfig={enabled:false,ready:false};if(openProductId)renderPaidOption();return;}
  if(!API)return;
  try{const response=await fetchJSON(`${API}/style-render/config`,{timeout:5000});renderConfig={...response,ready:response.enabled===true&&response.ready===true};}catch{renderConfig={enabled:false,ready:false};}
  if(openProductId)renderPaidOption();
}
function updateClubButton(){
  $('styleClubJoin').disabled=!clubAvailable||clubBusy||!$('styleClubConsent').checked;
}
async function loadClubConfig(){
  if(PREVIEW_MODE){clubAvailable=false;$('styleClubStatus').textContent='Email registration is disabled in this private preview. No email will be submitted.';updateClubButton();return;}
  try{
    if(!API)throw new Error('No service endpoint');
    const response=await fetchJSON(`${API}/style-club/config`,{timeout:5000});
    clubAvailable=response.enabled===true;
  }catch{clubAvailable=false;}
  $('styleClubStatus').textContent=clubAvailable?'':'Email registration is currently unavailable. Please check back soon.';
  updateClubButton();
}
$('styleClubConsent').addEventListener('change',updateClubButton);
$('styleClubForm').addEventListener('submit',async event=>{
  event.preventDefault();
  if(PREVIEW_MODE||!clubAvailable||clubBusy||!$('styleClubConsent').checked||!$('styleClubForm').reportValidity())return;
  clubBusy=true;updateClubButton();$('styleClubJoin').textContent='Sending…';$('styleClubStatus').textContent='Requesting your confirmation email…';
  try{
    const response=await fetchJSON(`${API}/style-club/join`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('styleClubEmail').value.trim(),consent:true,breed:breedNow().id,region:preferences.region,source:'discover',hp:$('styleClubHP').value})});
    if(response.ok!==true||response.status!=='pending_confirmation')throw new Error('Please try again later.');
    $('styleClubStatus').textContent='Check your inbox to confirm. Your weekly style edit starts only after you confirm your email.';
    $('styleClubConsent').checked=false;$('styleClubEmail').value='';
  }catch(error){
    $('styleClubStatus').textContent=error.name==='AbortError'?'We could not confirm whether the email was sent. Check your inbox before trying again.':'Registration could not be completed. Please try again later.';
  }finally{
    clubBusy=false;$('styleClubJoin').innerHTML=`Join the club `;updateClubButton();
  }
});
function validatedStylePack(){
  const raw=renderConfig.pack||{};
  return{credits:Number.isSafeInteger(raw.credits)&&raw.credits>0&&raw.credits<=10000?raw.credits:30,
    cents:Number.isSafeInteger(raw.cents)&&raw.cents>=0&&raw.cents<=1000000?raw.cents:299,
    currency:/^[A-Za-z]{3}$/.test(raw.currency||'')?raw.currency.toUpperCase():'USD'};
}
function renderSignature(p){return JSON.stringify(renderSelection(p));}
function jobMatchesSelection(job,p){return !!p&&!!job&&job.productId===p.id&&job.signature===renderSignature(p);}
function jobForSelection(p){const signature=renderSignature(p);return renderRequests[signature]||(jobMatchesSelection(renderJob,p)?renderJob:null);}
function rememberRenderJob(job){
  renderJob=job;
  if(job?.signature&&job?.requestId)renderRequests[job.signature]=job;
  const entries=Object.entries(renderRequests);if(entries.length>100)renderRequests=Object.fromEntries(entries.slice(-100));
  writeJSON('pd:style-render-job',job);writeJSON('pd:style-render-requests',renderRequests);
}
function renderPaidOption(){
  const box=$('renderOption'),p=byId.get(openProductId);if(!box||!p)return;
  const quote=quoteSelection(p,productSelection(p));
  const job=jobForSelection(p),pack=validatedStylePack(),native=nativeAppMode();
  const enabled=!PREVIEW_MODE&&!native&&renderConfig.ready&&p.source==='pd'&&quote.ok&&job?.status!=='needs_review';
  const pending=jobMatchesSelection(job,p)&&['queued','running'].includes(job.status);
  const action=PREVIEW_MODE?'Paid images disabled in preview':native?'Custom images unavailable in this app':!renderConfig.ready?'Custom images unavailable right now':p.source!=='pd'?'Available for catalog items only':!quote.ok?'Choose a size first':job?.status==='needs_review'?'This request needs a service review':pending?'Check image progress':job?.status==='requesting'?'Retry saved image request':packToken?`${job?.status==='succeeded'?'Create another':'Make a'} style image · ${renderConfig.creditCost||1} credit`:`Get ${pack.credits} image credits · ${money(pack.cents,pack.currency)}`;
  const description=PREVIEW_MODE?'Paid custom images are disabled in this private preview. You can still try the free breed sketch.':native?'Custom digital images are unavailable until in-app billing is supported. You can still use the free breed sketch and shop physical products.':renderConfig.ready?'A paid digital illustration using your breed model and selected item. Separate from your clothing order; product details and fit may differ.':'Custom digital illustrations are currently unavailable. You can still use the free breed sketch and shop the catalog.';
  box.innerHTML=`<div class="render-heading">${icon('spark')}A custom image, just for this look <span class="optional-pill">OPTIONAL</span></div><p>${description}</p><button type="button" class="secondary-button" data-style-render${!enabled||renderBusy?' disabled':''}>${renderBusy?'Working…':escapeHTML(action)}</button><div class="render-state" id="renderState" role="status" aria-live="polite"></div><div id="renderResult"></div>`;
  if(jobMatchesSelection(job,p)&&!PREVIEW_MODE&&!native)updateRenderState(job);
}
function renderSelection(p){const s=productSelection(p);return{breed:breedNow().id,pose:'sit',items:[{id:p.id,colorIndex:s.colorIndex,size:s.size}]};}
async function startPaidRender(p){
  if(PREVIEW_MODE||nativeAppMode()||renderBusy||!renderConfig.ready||!quoteSelection(p,productSelection(p)).ok)return;
  const pack=validatedStylePack(),selection=renderSelection(p),signature=JSON.stringify(selection),existing=jobForSelection(p);
  if(existing?.status==='needs_review')return;
  if(jobMatchesSelection(existing,p)&&['queued','running'].includes(existing.status)){renderJob=existing;pollRenderJob();return;}
  let failureMessage='';
  renderBusy=true;renderPaidOption();
  try{
    if(!packToken){
      const purchasePath=renderConfig.purchasePath;
      if(purchasePath!=='/style-render/pack')throw new Error('Custom image checkout is unavailable. Please try later.');
      const purchase=readJSON('pd:stylepack-purchase',null)||{requestId:uid()};writeJSON('pd:stylepack-purchase',purchase);persist();
      if($('renderState'))$('renderState').textContent=`Opening secure checkout for ${pack.credits} image credits (${money(pack.cents,pack.currency)})…`;
      const result=await fetchJSON(`${API}${purchasePath}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:purchase.requestId})});
      if(!/^https:\/\/checkout\.stripe\.com\//.test(result.url||''))throw new Error('Secure checkout could not open. Please try again.');
      location.assign(result.url);return;
    }
    const request=existing?.signature===signature&&!['failed','succeeded','needs_review'].includes(existing.status)?existing:{requestId:uid(),signature,productId:p.id,status:'requesting'};
    rememberRenderJob(request);
    const result=await fetchJSON(`${API}/style-render`,{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${packToken}`},body:JSON.stringify({...selection,requestId:request.requestId})});
    rememberRenderJob({...request,...result,productId:p.id,signature});updateRenderState(renderJob);pollRenderJob();
  }catch(error){
    const message=error.status===402?'No usable credits are available in this style pack. No new payment was started.':error.name==='AbortError'?'The request took longer than expected. Retry to check the same request.':error.message||'The custom image request could not start.';
    failureMessage=message;
    if($('renderState'))$('renderState').textContent=message;
    notify(message);
  }finally{renderBusy=false;renderPaidOption();if(failureMessage&&openProductId===p.id&&renderSignature(p)===signature&&$('renderState'))$('renderState').textContent=failureMessage;}
}
function updateRenderState(job){
  if(PREVIEW_MODE||nativeAppMode()||!$('renderState')||!jobMatchesSelection(job,byId.get(openProductId)))return;
  const status={requesting:'Submitting your saved look…',queued:'Your image is queued. You can keep exploring.',running:'Your custom image is being created.',succeeded:'Your custom style image is ready.',failed:'The image could not be completed. Check its credit status below.',needs_review:'This request needs a service review. Please contact order help.'}[job.status]||'Checking your image request…';
  $('renderState').textContent=`${status}${Number.isFinite(job.creditsRemaining)?` ${job.creditsRemaining} credits remaining.`:''}${job.creditState?` Credit status: ${String(job.creditState).replaceAll('_',' ')}.`:''}`;
  const url=safeHTTPS(job.result?.url);
  if(job.status==='succeeded'&&url)$('renderResult').innerHTML=`<a class="render-result" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHTML(url)}" alt="Custom digital illustration of the selected breed and outfit"><span>Open custom image</span></a><p class="fine-print">Digital style illustration. Details and fit may differ from the physical item.</p>`;
}
async function pollRenderJob(attempt=0){
  clearTimeout(renderPoll);if(PREVIEW_MODE||nativeAppMode()||!packToken||!renderJob?.jobId||!renderConfig.ready||!jobMatchesSelection(renderJob,byId.get(openProductId)))return;
  const polledJob=renderJob;
  try{
    const result=await fetchJSON(`${API}/style-render/${encodeURIComponent(polledJob.jobId)}`,{headers:{'Authorization':`Bearer ${packToken}`},timeout:10000});
    const updated={...polledJob,...result};renderRequests[polledJob.signature]=updated;writeJSON('pd:style-render-requests',renderRequests);
    if(renderJob?.requestId!==polledJob.requestId||renderJob?.jobId!==polledJob.jobId)return;
    rememberRenderJob(updated);updateRenderState(updated);
    if(['queued','running'].includes(result.status)&&attempt<24&&$('productDialog').open&&jobMatchesSelection(updated,byId.get(openProductId)))renderPoll=setTimeout(()=>pollRenderJob(attempt+1),3000);
  }catch{if(jobMatchesSelection(polledJob,byId.get(openProductId))&&$('renderState'))$('renderState').textContent='Progress could not be checked. Your saved request can be checked again without creating another image.';}
}

async function loadCatalog(){
  ready=false;$('feedState').hidden=false;$('feedState').innerHTML='<div class="loading-orbit" aria-hidden="true"></div><h3>Good looks are on their way.</h3><p>Loading the current catalog.</p>';
  try{
    const [feed,prices,colorImages,settings]=await Promise.all([
      fetchJSON('products/feed.json',{cache:'no-store'}),fetchJSON('products/prices.json',{cache:'no-store'}),
      fetchJSON('products/colorimgs.json',{cache:'no-store'}),fetchJSON('products/style-config.json',{cache:'no-store'}),
    ]);
    if(!Array.isArray(feed)||!settings?.variantCatalog||!prices||typeof prices!=='object'||!colorImages||typeof colorImages!=='object')throw new Error('Catalog response was incomplete.');
    config=settings;catalog=createCatalog({feed,prices,colorImages,config,baseURL:config.assetBaseURL||document.documentElement.dataset.assetBase});
    // The new flow is dog-only. Do not imply cat-only products fit dogs.
    catalog=catalog.filter(p=>p.pet!=='cat'&&!/^cats?\b|\bcat (?:toy|tree|litter|scratcher)/i.test(p.name));
    byId=new Map(catalog.map(p=>[p.id,p]));compared=compared.filter(id=>byId.has(id));preferences.favorites=preferences.favorites.filter(id=>byId.has(id));
    ready=true;renderBreedStrip();renderStores();renderFeed();updateBagCount();updateCompareUI();
    const requested=params.get('product')||(returnedPack?saved.lastProduct:'');
    if(requested&&byId.has(requested))openProduct(requested);
    else if(!onboardingDone)openBreeds({onboarding:true});
    else if(lastScroll>0){requestAnimationFrame(()=>{window.scrollTo({top:lastScroll,behavior:'instant'});lastScroll=0;});}
  }catch(error){
    $('feedState').innerHTML=`${icon('paw')}<h3>The catalog needs a moment.</h3><p>We couldn't load current product options and prices. Please try again.</p><button type="button" class="secondary-button" data-retry>Try again </button>`;
    $('resultSummary').textContent='Catalog unavailable';$('feedBottom').hidden=true;
  }
}
$('stylePrompt').value=preferences.query;$('year').textContent=new Date().getFullYear();
if(PREVIEW_MODE){const banner=document.createElement('p');banner.className='private-preview-banner';banner.textContent='Private preview · Explore, compare, and try the bag. Checkout, paid images, and email registration are disabled.';document.querySelector('.page-shell').prepend(banner);}
renderBreedStrip();updateFavoritesUI();updateBagCount();
window.addEventListener('pagehide',()=>{persist();pauseVideos();clearTimeout(renderPoll);});
window.addEventListener('pageshow',()=>{updateBagCount();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){pauseVideos();persist();}});
window.addEventListener('storage',event=>{if(event.key==='pd:bag')updateBagCount();});
loadCatalog();loadRenderConfig();loadClubConfig();
