// PajamasDog direct checkout — AWS Lambda (Node 20; AWS SDK supplied by the runtime).
// Routes (Lambda function URL):
//   POST /checkout  {items:[{id,qty,size}], wrap, gift:{to,from,msg}, country}  -> {url} (Stripe Checkout)
//   POST /pack      {}  -> {url}  30 extra AI pictures for $2.99 (형님 11-25)
//   GET  /pack-verify?s=<session id> -> {ok, credits}  (the AI server asks this before using a pack)
//   GET  /order-verify?s=<session id> -> {ok} after checking Stripe payment status
//   POST /webhook   Stripe completed/async_payment_succeeded -> supplier orders, then confirmations
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, CJ_API_KEY, SITE_URL (https://pajamasdog.com)
// Money: Stripe payouts go to the Bluevine account set in the Stripe dashboard (never in code).
import { sendTracking, sendPrintifyTracking } from './tracking.mjs';
import { cjSweep } from './sweep.mjs';
import { orderMails, helpRequest } from './notify.mjs';
import { approve } from './approve.mjs';
import { giftData, giftLinkFor } from './gift.mjs';
import { welcome } from './welcome.mjs';
import { partnerApply, partnerApprove, refCode } from './partner.mjs';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
const CATALOG = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
// 11-26: digital gift reveal options (same file the site reads). No physical wrapping: suppliers can't pack per order.
const GIFT = JSON.parse(readFileSync(new URL('./giftwrap.json', import.meta.url)));
function giftOf(g) {
  if (!g || !g.on) return null;
  const pick = (list, k) => GIFT[list].find(o => o.k === k) || GIFT[list][0];
  const o = { box: pick('box', g.box), ribbon: pick('ribbon', g.ribbon), inside: pick('inside', g.inside), card: pick('card', g.card) };
  const tier = Object.values(o).some(x => x.tier === 'premium') ? 'premium' : 'free';
  return { tier, price: GIFT.price[tier], keys: `${o.box.k}|${o.ribbon.k}|${o.inside.k}|${o.card.k}`,
    to: String(g.to || '').slice(0, 40), from: String(g.from || '').slice(0, 40), msg: String(g.msg || '').slice(0, 280) };
}
const SITE = process.env.SITE_URL || 'https://pajamasdog.com';
const SHIP_TO = ['US', 'CA']; // 11-26: US + Canada only until a return policy fits EU/UK/AU law
const COUNTRY_NAME = { US: 'United States', CA: 'Canada', GB: 'United Kingdom', AU: 'Australia', NZ: 'New Zealand', JP: 'Japan',
  KR: 'Korea, Republic of', DE: 'Germany', FR: 'France', NL: 'Netherlands', IE: 'Ireland', SG: 'Singapore' };
const json = (code, body) => ({ statusCode: code, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// ---- 1. Create a Stripe Checkout session from SERVER prices only ----
async function createCheckout(req) {
  if (!req || !Array.isArray(req.items) || !req.items.length || req.items.length > 20) return json(400, { error: 'Choose between 1 and 20 items.' });
  const items = req.items;
  const gift = giftOf(req.gift);
  const form = new URLSearchParams();
  let n = 0;
  for (const it of items) {
    if (!it || typeof it.id !== 'string') return json(400, { error: 'Invalid item.' });
    const p = CATALOG.items[it.id];
    if (!p) return json(400, { error: `Unknown item ${it.id}` });
    if (p.test && process.env.STAGE === 'live') return json(400, { error: 'Test item in live mode' });
    if (!p.variants && !p.cj_vid) return json(400, { error: `This item is not available: ${p.name}` });
    const size = p.sizes?.includes(it.size) ? it.size : '';
    const qty = Math.max(1, Math.min(5, parseInt(it.qty) || 1));
    // CJ variant = color (by index in p.colors) + size. Refuse when we can't map it, so we never charge for something we can't ship.
    const color = p.colors?.[parseInt(it.c) || 0] || '';
    const oneSize = !(p.sizes && p.sizes.length);
    const vkey = !p.variants ? '' : oneSize ? (p.variants[color] ? color : Object.keys(p.variants).find(k => k === color || k.startsWith(color + '-')))
                                          : Object.keys(p.variants).find(k => k.startsWith(color + '-') && k.split('-').includes(size));
    if (p.variants && ((!oneSize && !size) || !vkey)) return json(400, { error: `Please pick a size for ${p.name}` });
    const unit = (p.vprice && vkey && p.vprice[vkey]) || p.price;   // bigger sizes can cost more
    form.append(`line_items[${n}][price_data][currency]`, CATALOG.currency);
    form.append(`line_items[${n}][price_data][unit_amount]`, String(unit));
    form.append(`line_items[${n}][price_data][product_data][name]`, p.name + (size ? ` · ${size}` : ''));
    form.append(`line_items[${n}][quantity]`, String(qty));
    form.append(`metadata[item_${n}]`, `${it.id}|${size}|${qty}|${vkey || ''}`);
    n++;
    // 11-29 형님 "제품 / 커스텀 / 포장에서 남기고": a custom name is its own line (Printify items only — we can really make those).
    if (p.custom_required) {
      const name = String(it.custom?.name || '').replace(/[^\p{L}\p{N} .'&-]/gu, '').trim().slice(0, 12);
      if (!name) return json(400, { error: `Add your pet's name for ${p.name}` });
      const design = String(it.design || '');
      if (!/^data:image\/png;base64,/.test(design) || design.length > 4_000_000) return json(400, { error: 'Name picture missing. Please try again.' });
      const up = await pfUpload(`${it.id}-${Date.now()}.png`, design.split(',')[1]);
      if (!up?.id) return json(502, { error: 'Could not prepare the name. Please try again.' });
      form.append(`line_items[${n}][price_data][currency]`, CATALOG.currency);
      form.append(`line_items[${n}][price_data][unit_amount]`, String(p.custom_fee));
      form.append(`line_items[${n}][price_data][product_data][name]`, `Custom name "${name}" · ${p.name} (AI preview + personalised making)`);
      form.append(`line_items[${n}][quantity]`, String(qty));
      form.append(`metadata[name_${n - 1}]`, `${name}|${up.id}|${String(it.custom?.font || '').slice(0, 10)}|${String(it.custom?.color || '').slice(0, 8)}`);
      n++;
    }
  }
  if (!n) return json(400, { error: 'Cart is empty' });
  if (gift?.price) {
    form.append(`line_items[${n}][price_data][currency]`, CATALOG.currency);
    form.append(`line_items[${n}][price_data][unit_amount]`, String(gift.price));
    form.append(`line_items[${n}][price_data][product_data][name]`, 'Digital gift reveal · Premium (online unboxing link, nothing extra is shipped)');
    form.append(`line_items[${n}][quantity]`, '1');
  }
  // 11-27: partner link (?ref=CODE) fills the partner's 10% code in by itself and tags the order for the monthly commission report.
  // Otherwise the buyer may type a code (WELCOME10). Stripe allows one or the other, not both.
  const ref = req.ref ? await refCode(req.ref).catch(() => null) : null;
  if (ref) {
    form.append('discounts[0][promotion_code]', ref.id);
    form.append('metadata[partner]', ref.code);
    form.append('payment_intent_data[metadata][partner]', ref.code);
  } else form.append('allow_promotion_codes', 'true');
  form.append('mode', 'payment');
  form.append('success_url', `${SITE}/thanks.html?s={CHECKOUT_SESSION_ID}`);
  form.append('cancel_url', `${SITE}/studio.html`);
  // 형님 11-24: ship beyond the US. CJ cost to these is the same or lower than to the US (checked 11-24), so prices already cover it.
  SHIP_TO.forEach((c, i) => form.append(`shipping_address_collection[allowed_countries][${i}]`, c));
  form.append('custom_text[submit][message]', 'All sales are final. By paying you agree to our Shipping & Returns policy: https://pajamasdog.com/returns.html');
  form.append('phone_number_collection[enabled]', 'true'); // the carrier needs a phone number
  if (gift) {
    form.append('metadata[gift]', gift.tier);
    form.append('metadata[gift_look]', gift.keys);
    form.append('metadata[gift_to]', gift.to);
    form.append('metadata[gift_from]', gift.from);
    form.append('metadata[gift_msg]', gift.msg);
  }
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  const s = await r.json();
  return r.ok && s.id && /^https:\/\/checkout\.stripe\.com\//.test(s.url || '') ? json(200, { id: s.id, url: s.url }) : json(502, { error: 'Checkout could not open. Please try again.' });
}

// ---- 2. Verify the Stripe webhook signature ----
function verifyStripe(raw, header) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) return false;
  const parts = String(header || '').split(',').map(kv => kv.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!/^\d+$/.test(t || '') || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const mac = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${raw}`).digest();
  // Stripe can include several v1 signatures during signing-secret rotation.
  return parts.some(([k, v]) => k === 'v1' && /^[a-f0-9]{64}$/i.test(v || '') && crypto.timingSafeEqual(mac, Buffer.from(v, 'hex')));
}

// ---- 3. Paid → place the order at CJ (they ship to the customer) ----
async function cjToken() {
  const r = await fetch('https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: process.env.CJ_API_KEY }) });
  const j = await r.json();
  if (!r.ok || !j.data?.accessToken) throw new Error('CJ authentication failed');
  return j.data.accessToken;
}
// ---- 1b. AI picture pack: no shipping, no CJ order ----
const PACK = { credits: 30, cents: 299, name: '30 more AI pictures — PajamasDog' };
const STRIPE = (path, form) => fetch(`https://api.stripe.com/v1/${path}`, { method: form ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: form });
async function createPack() {
  const form = new URLSearchParams();
  form.append('mode', 'payment');
  form.append('line_items[0][price_data][currency]', 'usd');
  form.append('line_items[0][price_data][unit_amount]', String(PACK.cents));
  form.append('line_items[0][price_data][product_data][name]', PACK.name);
  form.append('line_items[0][quantity]', '1');
  form.append('metadata[kind]', 'pack');
  form.append('success_url', `${SITE}/thanks.html?pack=1&s={CHECKOUT_SESSION_ID}`);
  form.append('cancel_url', `${SITE}/show.html`);
  form.append('custom_text[submit][message]', 'Digital AI pictures for use on pajamasdog.com. Non-refundable once used.');
  const r = await STRIPE('checkout/sessions', form); const s = await r.json();
  return r.ok ? json(200, { url: s.url }) : json(502, { error: s.error?.message || 'Stripe error' });
}
async function verifyPack(id) {
  if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id || '')) return json(400, { ok: false });
  const r = await STRIPE(`checkout/sessions/${id}`); const s = await r.json();
  const ok = r.ok && s.payment_status === 'paid' && s.metadata?.kind === 'pack';
  return json(200, { ok, credits: ok ? PACK.credits : 0 });
}

async function stripeSession(id) {
  if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id || '')) throw new Error('Invalid checkout session');
  const r = await STRIPE(`checkout/sessions/${id}`); const s = await r.json();
  if (!r.ok || s.id !== id) throw new Error('Stripe session lookup failed');
  return s;
}
async function verifyOrder(id) {
  if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id || '')) return json(400, { ok: false });
  const s = await stripeSession(id);
  const ok = s.payment_status === 'paid' && s.metadata?.kind !== 'pack' && Object.keys(s.metadata || {}).some(k => /^item_\d+$/.test(k));
  return { ...json(200, { ok }), headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } };
}

function orderLines(session) {
  const lines = Object.entries(session.metadata || {}).filter(([k]) => /^item_\d+$/.test(k)).map(([key, value]) => {
    const [id, size, quantity, vkey] = String(value).split('|'), p = CATALOG.items[id], qty = Number(quantity);
    if (!p || !Number.isInteger(qty) || qty < 1 || qty > 5 || (p.variants && !p.variants[vkey])) throw new Error('Invalid paid order line');
    if (!p.pf && !p.cj_vid && !p.variants?.[vkey]) throw new Error('Unmapped paid order line');
    const name = String(session.metadata['name_' + key.slice(5)] || '').split('|');
    if (p.pf && (!name[0] || !name[1])) throw new Error('Missing paid print design');
    return { id, p, size, qty, vkey, name };
  });
  if (!lines.length) throw new Error('Paid order has no items');
  return lines;
}

async function placeCjOrder(session, lines) {
  const ship = session.collected_information?.shipping_details || session.shipping_details || {};
  const a = ship.address || {};
  const products = lines.filter(l => !l.p.pf).map(({ p, qty, vkey }) => ({ vid: p.variants?.[vkey] || p.cj_vid, quantity: qty }));
  if (!products.length) return null;
  const token = await cjToken();
  const r = await fetch('https://developers.cjdropshipping.com/api2.0/v1/shopping/order/createOrderV2', {
    method: 'POST', headers: { 'content-type': 'application/json', 'CJ-Access-Token': token },
    body: JSON.stringify({ orderNumber: session.id, payType: 3, shippingCountryCode: a.country, shippingCountry: COUNTRY_NAME[a.country] || a.country, shippingProvince: a.state, shippingCity: a.city,
      shippingAddress: [a.line1, a.line2].filter(Boolean).join(' '), shippingZip: a.postal_code, shippingCustomerName: ship.name,
      shippingPhone: session.customer_details?.phone || '', email: session.customer_details?.email || '', remark: session.metadata?.gift ? 'Gift order: please do not include any price or invoice in the parcel.' : '',
      logisticName: 'CJPacket Ordinary', fromCountryCode: 'CN', products }) });
  let j = await r.json();
  if (j.code === 1603003) {
    // A late replay can find an already shipped order. Confirm ownership and status;
    // cancelled/trashed orders need manual attention, never a new order number.
    const existing = await fetch(`https://developers.cjdropshipping.com/api2.0/v1/shopping/order/getOrderDetail?orderId=${encodeURIComponent(session.id)}`, { headers: { 'CJ-Access-Token': token } });
    j = await existing.json();
    if (!existing.ok || j.data?.orderNum !== session.id || !['CREATED', 'IN_CART', 'UNPAID', 'UNSHIPPED', 'PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(j.data?.orderStatus)) throw new Error('Existing CJ order needs review');
  } else if (!r.ok) throw new Error('CJ request failed');
  if (!(j.result === true || j.code === 200) || !(j.data?.orderId || j.data?.cjOrderId)) throw new Error('CJ order creation not confirmed');
  return { id: j.data.orderId || j.data.cjOrderId, amount: Number(j.data.orderAmount ?? ((Number(j.data.productAmount) || 0) + (Number(j.data.postageAmount) || 0))) || 0 };
}

// Checkpoints survive Lambda restarts. Supplier IDs are the session ID, so each
// provider also rejects/reuses duplicate creates across concurrent Lambda instances.
// This map only coalesces calls in this process; Stripe metadata is not a lock.
const pendingOrders = new Map();
async function fulfillPaidOrder(id, paidAt) {
  if (pendingOrders.has(id)) return pendingOrders.get(id);
  const task = processPaidOrder(id, paidAt).finally(() => pendingOrders.delete(id));
  pendingOrders.set(id, task);
  return task;
}
async function processPaidOrder(id, paidAt) {
  const session = await stripeSession(id);
  if (session.payment_status !== 'paid' || session.metadata?.kind === 'pack') return;
  if (process.env.STAGE === 'live' && session.livemode !== true) return;
  if (!Object.keys(session.metadata || {}).some(k => /^item_\d+$/.test(k))) return;
  // No customer details or reusable session token in analytics logs. Reports dedupe this key.
  console.log('PAID_ORDER ' + JSON.stringify({ order: crypto.createHash('sha256').update(id).digest('hex').slice(0, 24), paid_at: Number.isInteger(paidAt) ? paidAt : null, amount: session.amount_total, currency: session.currency, live: session.livemode === true }));
  let state = JSON.parse(session.metadata.pd_fulfillment || '{}');
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid fulfillment checkpoint');
  if (state.done) return;
  const lines = orderLines(session);
  const save = async patch => {
    const next = { ...state, ...patch };
    const r = await STRIPE(`checkout/sessions/${id}`, new URLSearchParams({ 'metadata[pd_fulfillment]': JSON.stringify(next) }));
    const s = await r.json();
    if (!r.ok || s.id !== id || s.metadata?.pd_fulfillment !== JSON.stringify(next)) throw new Error('Fulfillment checkpoint failed');
    state = next;
  };
  if (!state.cj && lines.some(l => !l.p.pf)) await save({ cj: await placeCjOrder(session, lines) });
  if (!state.pf && lines.some(l => l.p.pf)) await save({ pf: await placePrintifyOrder(session, lines) });
  console.log('SUPPLIER_ORDERS_CREATED ' + JSON.stringify({ order: crypto.createHash('sha256').update(id).digest('hex').slice(0, 24), cj: !!state.cj, printify: !!state.pf }));
  const cj = state.cj ? { result: true, data: { orderId: state.cj.id, orderAmount: state.cj.amount } } : null;
  await orderMails(session, cj, { printify: state.pf, sent: state, checkpoint: save });
  await save({ done: true }); // supplier creation + confirmations only; not supplier payment, production, or delivery
}

async function cjStatusOf(orderNumber) {
  const tok = await cjToken();
  const j = await fetch('https://developers.cjdropshipping.com/api2.0/v1/shopping/order/list?pageNum=1&pageSize=50', { headers: { 'CJ-Access-Token': tok } }).then(r => r.json());
  return (j.data?.list || []).find(o => o.orderNum === orderNumber)?.orderStatus || '';
}

export const handler = async (event) => {
  if (event.source === 'pajamasdog.style-club' && event['detail-type'] === 'PajamasDog Weekly Style Club') {
    const { weekly } = await import('./style-club.mjs');
    return await weekly(event);
  }
  // 11-26: scheduled run (EventBridge) → tracking e-mails. Function URL requests never carry source 'aws.events'.
  if (event.source === 'aws.events' || event['detail-type'] === 'Scheduled Event') {
    // A supplier outage must not stop the other supplier's tracking checkpoints.
    const results = await Promise.allSettled([(async () => {
      const tok = await cjToken(), tracking = await sendTracking(tok), sweep = await cjSweep(tok);
      console.log('sweep', JSON.stringify({ removed: sweep.removed.length, remind: sweep.remind.length }));
      return tracking;
    })(), sendPrintifyTracking()]);
    console.log('tracking', JSON.stringify(Object.fromEntries(['cj', 'printify'].map((name, i) => [name,
      results[i].status === 'fulfilled' ? { sent: results[i].value.length } : { retry: true }]))));
    if (results.some(r => r.status === 'rejected')) throw new Error('Scheduled tracking incomplete; retry failed work');
    return { ok: true, sent: results.reduce((n, r) => n + r.value.length, 0) };
  }
  const path = event.rawPath || event.path || '';
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString() : (event.body || '');
  // CORS (preflight + allow-origin) is handled by the Lambda Function URL config, not here.
  try {
    if (/\/style-club(?:\/|$)/.test(path)) {
      const { handler } = await import('./style-club.mjs');
      return await handler(event);
    }
    // Optional no-upload rendering has its own durable entitlement and job flow.
    // Lazy loading keeps existing checkout/tracking independent of its resources.
    if (/\/style-render(?:\/|$)/.test(path)) {
      const { handler } = await import('./style-render.mjs');
      return await handler(event);
    }
    if (path.endsWith('/hit')) {
      // 11-28: anonymous visit counter from track.js → one "HIT {...}" log line (no IP, no cookies). tools/traffic_report.py reads them.
      let d = {}; try { d = JSON.parse(raw.slice(0, 2000)); } catch (e) {}
      const ok = {}; for (const k of ['e', 'p', 's', 'v', 'w', 'id', 'n']) if (d[k] != null) ok[k] = String(d[k]).replace(/[^\w:.\/\-]/g, '').slice(0, 60);
      if (ok.e) console.log('HIT ' + JSON.stringify(ok));
      return { statusCode: 204, body: '' };
    }
    if (path.endsWith('/checkout')) {
      let req; try { req = JSON.parse(raw || '{}'); } catch { return json(400, { error: 'Invalid checkout request.' }); }
      return await createCheckout(req);
    }
    if (path.endsWith('/pack')) return await createPack();
    if (path.endsWith('/pack-verify')) return await verifyPack(new URLSearchParams(event.rawQueryString || '').get('s'));
    if (path.endsWith('/order-verify')) return await verifyOrder(new URLSearchParams(event.rawQueryString || '').get('s'));
    if (path.endsWith('/approve')) return await approve(event, cjToken);
    if (path.endsWith('/gift')) return await giftData(new URLSearchParams(event.rawQueryString || '').get('g'));
    if (path.endsWith('/gift-link')) return await giftLinkFor(new URLSearchParams(event.rawQueryString || '').get('s'));
    if (path.endsWith('/partner-apply')) return await partnerApply(JSON.parse(raw || '{}'));
    if (path.endsWith('/partner-approve')) return await partnerApprove(event);
    if (path.endsWith('/join')) {
      const r = await welcome(JSON.parse(raw || '{}'));
      return json(r.status, r.ok ? { ok: true } : { error: r.error });
    }
    if (path.endsWith('/help')) {
      // Buyer's cancel / problem form. Sends e-mails only; refunds stay with 형님 in Stripe.
      const r = await helpRequest(JSON.parse(raw || '{}'), cjStatusOf);
      return json(r.status, r.ok ? { ok: true, message: r.message } : { error: r.error });
    }
    if (path.endsWith('/paid-name')) {
      // 11-29: the AI Lambda asks "is this a paid order line with this name?" before spending on an AI picture.
      const q = new URLSearchParams(event.rawQueryString || ''); const sid = q.get('s') || '';
      if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(sid)) return json(200, { ok: false });
      const ss = await (await STRIPE(`checkout/sessions/${sid}`)).json();
      const md = ss.metadata || {};
      const ok = ss.payment_status === 'paid' && Object.entries(md).some(([k, v]) => k.startsWith('item_') && v.split('|')[0] === q.get('id')
        && Object.entries(md).some(([k2, v2]) => k2 === 'name_' + k.slice(5) && v2.split('|')[0] === q.get('n')));
      return json(200, { ok });
    }
    if (path.endsWith('/webhook')) {
      const signature = Object.entries(event.headers || {}).find(([k]) => k.toLowerCase() === 'stripe-signature')?.[1];
      if (!verifyStripe(raw, signature)) return json(400, { error: 'bad signature' });
      const ev = JSON.parse(raw);
      // Delayed payment methods complete in a later event. Fetch current Stripe state
      // for every retry instead of trusting stale fulfillment metadata in the event.
      if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(ev.type) && ev.data?.object?.payment_status === 'paid' && ev.data.object.metadata?.kind !== 'pack') await fulfillPaidOrder(ev.data.object.id, ev.created);
      return json(200, { ok: true });
    }
    return json(404, { error: 'not found' });
  } catch (e) { console.error('checkout request failed; retry or review the provider status'); return json(500, { error: 'server error' }); }
};

// ---- 11-29: Printify (custom name items, made + shipped in the US) ----
async function PF(path, body) {
  const r = await fetch(`https://api.printify.com/v1/${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${process.env.PRINTIFY_TOKEN}`, 'content-type': 'application/json', 'user-agent': 'pajamasdog-shop' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (r.status === 409 && body?.external_id && j.order?.external_id === body.external_id && j.order?.id) {
    const order = await PF(`shops/${PF_SHOP}/orders/${encodeURIComponent(j.order.id)}.json`);
    if (order.id !== j.order.id || order.metadata?.shop_order_id !== body.external_id || ['canceled', 'cancelled'].includes(order.status)) throw new Error('Existing Printify order needs review');
    return order;
  }
  if (!r.ok || j.status === 'error') throw new Error('Printify request failed');
  return j;
}
const PF_SHOP = process.env.PRINTIFY_SHOP || '29947959';
async function pfUpload(file_name, contents) { return PF('uploads/images.json', { file_name, contents }); }
async function placePrintifyOrder(session, order) {
  const lines = [];
  for (const { p, qty, vkey, name } of order.filter(l => l.p.pf)) {
    const img = await PF(`uploads/${encodeURIComponent(name[1])}.json`);
    if (!/^https:\/\//.test(img.preview_url || '')) throw new Error('Printify design is unavailable');
    lines.push({ blueprint_id: p.pf.blueprint, print_provider_id: p.pf.provider, variant_id: +p.variants[vkey], quantity: qty,
      print_areas: { [p.pf.position]: img.preview_url } });
  }
  if (!lines.length) return null;
  const ship = session.collected_information?.shipping_details || session.shipping_details || {}; const a = ship.address || {};
  const [first, ...rest] = String(ship.name || '').split(' ');
  // No send-to-production call here. Printify shop auto-approval settings still apply.
  const result = await PF(`shops/${PF_SHOP}/orders.json`, { external_id: session.id, label: session.id.slice(-10), line_items: lines, shipping_method: 1, send_shipping_notification: false,
    address_to: { first_name: first || 'Customer', last_name: rest.join(' ') || '-', email: session.customer_details?.email || '', phone: session.customer_details?.phone || '',
      country: a.country, region: a.state || '', address1: a.line1 || '', address2: a.line2 || '', city: a.city || '', zip: a.postal_code || '' } });
  if (!result.id) throw new Error('Printify order creation not confirmed');
  return { id: result.id };
}

