// 11-26: tracking e-mail. Runs on a schedule (EventBridge → same Lambda).
// CJ order shipped (SHIPPED / DELIVERED) + has a track number → e-mail the buyer once.
// "Sent" is remembered on the Stripe PaymentIntent (metadata.tracking_sent = track number), so no database is needed
// and a new track number (re-ship) gets a new e-mail.
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { FINE, picksHTML } from './notify.mjs';
import crypto from 'node:crypto';

const FROM = 'PajamasDog <info@opencbct.com>';
const REPLY = 'info@opencbct.com';
const SHIPPED = new Set(['SHIPPED', 'DELIVERED']);
const ses = new SESv2Client({ region: 'us-east-1' });

async function stripe(path, form) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method: form ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: form });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error('Stripe tracking request failed');
  return j;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function safeTrackingUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''; } catch { return ''; }
}

export function trackingMail({ name, items, track, url, country, ids = [], parcel = false, carrier = '' }) {
  const first = (name || '').trim().split(/\s+/)[0] || 'there';
  const days = country === 'CA' ? '7–15' : '7–12';
  const link = safeTrackingUrl(url);
  const update = parcel ? 'Tracking is available for a parcel from your order. Check the carrier for delivery updates.' : `A parcel from your order has shipped. Usual delivery is ${days} days.`;
  const list = items.map(i => `<tr><td style="padding:6px 0;font-size:15px;color:#333">${esc(i.name)}</td><td style="padding:6px 0;font-size:15px;color:#333;text-align:right">${Number.isInteger(i.qty) ? '× ' + i.qty : ''}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><style>:root{color-scheme:light only;supported-color-schemes:light only}</style></head><body bgcolor="#f6f4f1" style="margin:0;background:#f6f4f1;font-family:-apple-system,Helvetica,Arial,sans-serif;font-weight:300">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:520px;background:#fff;border-radius:18px">
<tr><td style="padding:28px 28px 0"><img src="https://pajamasdog.com/img/logo2/logo3_mail.jpg?v=1" alt="PajamasDog" width="200" style="display:block;width:200px;height:auto;border-radius:12px"></td></tr>
<tr><td style="padding:22px 28px 0;font-size:24px;color:#111">Tracking for your parcel 🐾</td></tr>
<tr><td style="padding:10px 28px 0;font-size:15px;line-height:1.6;color:#444">Hi ${esc(first)}, ${esc(update)} Other items may arrive separately.</td></tr>
${list ? `<tr><td style="padding:18px 28px 0;font-size:13px;color:#666">${parcel ? 'Items linked to this tracking number' : 'Order summary — items may arrive separately'}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eee;border-bottom:1px solid #eee">${list}</table></td></tr>` : ''}
<tr><td style="padding:18px 28px 0;font-size:14px;color:#666">${carrier ? esc(carrier) + ' · ' : ''}Tracking number<br><span style="font-size:17px;color:#111;letter-spacing:.5px">${esc(track)}</span></td></tr>
${link ? `<tr><td style="padding:22px 28px 0" align="center"><a href="${esc(link)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-size:16px;padding:14px 34px;border-radius:999px">Track my package</a></td></tr>` : ''}
<tr><td style="padding:18px 28px 0;font-size:13px;line-height:1.6;color:#888">Tracking can take 1–3 days to show the first scan. Questions? Just reply to this e-mail.</td></tr>
${picksHTML(ids, 'tracking')}
<tr><td style="padding:24px 28px 28px;font-size:12px;color:#aaa"><a href="https://pajamasdog.com" style="color:#aaa;text-decoration:none">pajamas.Dog</a><div style="margin-top:14px;padding-top:12px;border-top:1px solid #eee;font-size:9.5px;line-height:1.5;color:#b3b3b3">${FINE}</div></td></tr>
</table></td></tr></table></body></html>`;
  const text = `Hi ${first}, ${update} Other items may arrive separately.\n\n${items.length ? (parcel ? 'Items linked to this tracking number' : 'Order summary — items may arrive separately') + '\n' + items.map(i => `- ${i.name}${Number.isInteger(i.qty) ? ' x ' + i.qty : ''}`).join('\n') : ''}\n\n${carrier ? 'Carrier: ' + carrier + '\n' : ''}Tracking number: ${track}\n${link ? 'Track: ' + link + '\n' : ''}Tracking can take 1–3 days to show the first scan.\n\nQuestions? Reply to this e-mail.\npajamas.Dog · https://pajamasdog.com`;
  return { subject: 'Tracking for your PajamasDog parcel', html, text };
}

export async function cjOrders(token) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const j = await fetch(`https://developers.cjdropshipping.com/api2.0/v1/shopping/order/list?pageNum=${page}&pageSize=50`, { headers: { 'CJ-Access-Token': token } }).then(r => r.json());
    const list = j.data?.list || [];
    out.push(...list);
    if (list.length < 50) break;
  }
  return out;
}

// dry = true: build the mail, send it only to `testTo`, don't mark anything.
export async function sendTracking(token, { dry = false, testTo = '' } = {}) {
  const live = process.env.STAGE === 'live';
  const done = [];
  for (const o of await cjOrders(token)) {
    if (!SHIPPED.has(o.orderStatus) && !dry) continue;
    if (!o.trackNumber || !/^cs_(live|test)_/.test(o.orderNum || '')) continue;
    if (live && !o.orderNum.startsWith('cs_live_')) continue;
    const s = await stripe(`checkout/sessions/${o.orderNum}?expand[]=payment_intent`);
    const pi = s.payment_intent;
    if (!pi?.id || s.payment_status !== 'paid') continue;
    if (!dry && pi.metadata?.tracking_sent === o.trackNumber) continue;
    const to = dry ? testTo : s.customer_details?.email;
    if (!to) continue;
    const li = await stripe(`checkout/sessions/${s.id}/line_items?limit=50`);
    const items = (li.data || []).map(x => ({ name: x.description, qty: x.quantity }));
    const ship = s.collected_information?.shipping_details || s.shipping_details || {};
    const url = safeTrackingUrl(o.trackingUrl) || `https://t.17track.net/en#nums=${encodeURIComponent(o.trackNumber)}`;
    const m = trackingMail({ name: ship.name || s.customer_details?.name, items, track: o.trackNumber, url, country: ship.address?.country,
      ids: Object.entries(s.metadata || {}).filter(([k]) => k.startsWith('item_')).map(([, v]) => v.split('|')[0]) });
    await ses.send(new SendEmailCommand({ FromEmailAddress: FROM, ReplyToAddresses: [REPLY], Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: dry ? '[SAMPLE] ' + m.subject : m.subject }, Body: { Html: { Data: m.html }, Text: { Data: m.text } } } } }));
    if (!dry) await stripe(`payment_intents/${pi.id}`, new URLSearchParams({ 'metadata[tracking_sent]': o.trackNumber }));
    done.push({ cj: o.cjOrderId, track: o.trackNumber, to: dry ? 'sample' : 'buyer' });
    if (dry) break;
  }
  return done;
}

// Printify uses the same scheduled Lambda and SES configuration. This only reads
// supplier shipments: it never approves production, pays, cancels or updates orders.
const PF_SHOP = () => process.env.PRINTIFY_SHOP || '29947959';
const PF_SHIPPED = new Set(['fulfilled', 'partially-fulfilled']);
const trackingKey = value => crypto.createHash('sha256').update(value).digest('base64url').slice(0, 16);
const review = (order, reason) => console.warn('PRINTIFY_TRACKING_REVIEW ' + JSON.stringify({ order: trackingKey(String(order?.id || 'missing')), reason }));

async function* printifyOrders() {
  for (const status of PF_SHIPPED) {
    for (let page = 1; page <= 10; page++) {
      const r = await fetch(`https://api.printify.com/v1/shops/${encodeURIComponent(PF_SHOP())}/orders.json?status=${status}&limit=50&page=${page}`, {
        headers: { authorization: `Bearer ${process.env.PRINTIFY_TOKEN}`, 'user-agent': 'pajamasdog-shop' }, signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (!r.ok || !Array.isArray(j.data) || j.status === 'error') throw new Error('Printify tracking lookup failed');
      for (const order of j.data) yield order;
      const more = j.next_page_url || (Number.isInteger(j.last_page) ? page < j.last_page : j.next_page_url !== null && j.data.length === 50);
      if (!more) break;
      if (page === 10) throw new Error('Printify tracking page limit reached; review scan coverage');
    }
  }
}

let pendingPrintifyTracking;
export async function sendPrintifyTracking() {
  if (!process.env.PRINTIFY_TOKEN) return [];
  if (pendingPrintifyTracking) return pendingPrintifyTracking;
  pendingPrintifyTracking = printifyTrackingRun().finally(() => { pendingPrintifyTracking = null; });
  return pendingPrintifyTracking;
}

async function printifyTrackingRun() {
  const done = []; let failed = false;
  try {
    for await (const order of printifyOrders()) {
      try { done.push(...await printifyOrderTracking(order)); }
      catch { failed = true; review(order, 'delivery_or_checkpoint_failed'); }
    }
  } catch { failed = true; console.error('Printify tracking scan incomplete; retry or review API access and page limit'); }
  if (failed) throw new Error('Printify tracking incomplete; completed checkpoints are preserved');
  return done;
}

async function printifyOrderTracking(order) {
  if (!order || typeof order.id !== 'string' || !order.id.trim()) { review(order, 'supplier_order_id_missing'); return []; }
  if (!PF_SHIPPED.has(order.status) || !order.shipments?.length) return [];
  const sid = order.metadata?.shop_order_id;
  // Customer mail is only for live orders linked by both systems. Never guess a
  // legacy order link from an email address, order label or product name.
  if (!/^cs_live_[A-Za-z0-9]+$/.test(sid || '')) return [];
  const s = await stripe(`checkout/sessions/${sid}?expand[]=payment_intent.latest_charge`), pi = s.payment_intent;
  if (s.id !== sid || s.payment_status !== 'paid' || s.livemode !== true || s.metadata?.kind === 'pack') { review(order, 'payment_not_verified'); return []; }
  let fulfillment;
  try { fulfillment = JSON.parse(s.metadata?.pd_fulfillment || '{}'); } catch { review(order, 'invalid_order_link'); return []; }
  if (fulfillment?.pf?.id !== order.id) { review(order, 'order_link_missing_or_mismatched'); return []; }
  if (!pi?.id || !pi.latest_charge?.id) throw new Error('Stripe charge lookup incomplete');
  if (pi.latest_charge.refunded || Number(pi.latest_charge.amount_refunded) > 0) { review(order, 'refunded_order'); return []; }
  const to = s.customer_details?.email;
  if (!to) { review(order, 'customer_email_missing'); return []; }
  const sent = JSON.parse(pi.metadata?.pf_tracking_sent || '[]');
  if (!Array.isArray(sent) || sent.some(k => typeof k !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(k))) throw new Error('Invalid Printify tracking checkpoint');
  const known = new Set(sent), done = [];
  for (const shipment of order.shipments) {
    const number = typeof shipment.number === 'string' ? shipment.number.trim() : '';
    if (!number || number.length > 200) continue;
    const carrier = String(shipment.carrier || '').trim().slice(0, 100);
    const key = trackingKey(`${order.id}|${carrier.toLowerCase()}|${number}`);
    if (known.has(key)) continue;
    const next = JSON.stringify([...known, key]);
    if (next.length > 500) throw new Error('Printify tracking checkpoint full; manual reconciliation needed');
    const ids = new Set(Array.isArray(shipment.line_item_ids) ? shipment.line_item_ids : []);
    // line_item_ids links order lines, not quantities shipped in this parcel.
    const items = (order.line_items || []).filter(l => ids.has(l.id)).map(l => ({ name: l.metadata?.title || 'Custom item' }));
    const ship = s.collected_information?.shipping_details || s.shipping_details || {};
    const m = trackingMail({ name: ship.name || s.customer_details?.name, items, track: number, carrier, url: shipment.url, parcel: true,
      ids: Object.entries(s.metadata || {}).filter(([k]) => /^item_\d+$/.test(k)).map(([, v]) => String(v).split('|')[0]) });
    await ses.send(new SendEmailCommand({ FromEmailAddress: FROM, ReplyToAddresses: [REPLY], Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: m.subject }, Body: { Html: { Data: m.html }, Text: { Data: m.text } } } } }));
    const saved = await stripe(`payment_intents/${pi.id}`, new URLSearchParams({ 'metadata[pf_tracking_sent]': next }));
    if (saved.id !== pi.id || saved.metadata?.pf_tracking_sent !== next) throw new Error('Printify tracking checkpoint failed');
    known.add(key); done.push({ order: trackingKey(order.id), shipment: key });
  }
  return done;
}
