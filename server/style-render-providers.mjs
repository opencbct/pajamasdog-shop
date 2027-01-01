// Provider clients use fixed APIs and server-owned images. Tests inject fetch/getKey.
import { StyleError, STYLE_PACK, STYLE_MODEL, STYLE_RATIO, STYLE_POSES } from './style-render-core.mjs';

export class ProviderRejected extends Error { constructor() { super('Provider rejected the image request.'); this.name = 'ProviderRejected'; } }
export class ProviderUnknown extends Error { constructor() { super('Provider acceptance could not be confirmed.'); this.name = 'ProviderUnknown'; } }
export class ProviderRetryable extends Error { constructor() { super('Provider status is temporarily unavailable.'); this.name = 'ProviderRetryable'; } }
export class RenderInputError extends Error { constructor() { super('A selected reference image is unavailable.'); this.name = 'RenderInputError'; } }

function validSession(s) { return /^cs_(?:live|test)_[A-Za-z0-9]{8,200}$/.test(s || ''); }
const eligibleIntent = (p, live) => p && p.status === 'succeeded' && p.livemode === live && p.currency === STYLE_PACK.currency
  && p.amount === STYLE_PACK.cents && p.amount_received === STYLE_PACK.cents
  && p.latest_charge && typeof p.latest_charge === 'object' && p.latest_charge.paid === true
  && p.latest_charge.refunded === false && p.latest_charge.disputed === false && p.latest_charge.amount_refunded === 0;

export function createStripePayments({ getKey, fetch: fetcher = globalThis.fetch, site, paymentMode }) {
  const live = paymentMode === 'live';
  async function call(path, form, requestId) {
    let response;
    try {
      const key = await getKey();
      response = await fetcher('https://api.stripe.com/v1/' + path, { method: form ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { authorization: 'Bearer ' + key, ...(form ? { 'content-type': 'application/x-www-form-urlencoded', 'Idempotency-Key': 'style-pack-v1:' + requestId } : {}) }, body: form });
      const data = await response.json();
      if (!response.ok) throw new Error('stripe');
      return data;
    } catch { throw new StyleError(503, 'payment_verification_unavailable', 'Payment could not be confirmed. Retry the same request; do not pay again.'); }
  }
  return {
    async createPack(requestId) {
      const form = new URLSearchParams({ mode: 'payment', 'line_items[0][price_data][currency]': STYLE_PACK.currency,
        'line_items[0][price_data][unit_amount]': String(STYLE_PACK.cents), 'line_items[0][price_data][product_data][name]': '30 outfit preview pictures — PajamasDog',
        'line_items[0][quantity]': '1', 'metadata[kind]': STYLE_PACK.kind, 'metadata[credits]': String(STYLE_PACK.credits),
        'metadata[pack_cents]': String(STYLE_PACK.cents), 'metadata[ledger_version]': '1',
        success_url: site + '/discover.html?stylepack=1&s={CHECKOUT_SESSION_ID}', cancel_url: site + '/discover.html',
        'custom_text[submit][message]': '30 digital outfit previews. This does not buy clothing. Failed renders return their picture credit.' });
      const s = await call('checkout/sessions', form, requestId);
      let url; try { url = new URL(s.url); } catch {}
      if (!validSession(s.id) || s.livemode !== live || url?.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com') throw new StyleError(503, 'checkout_unavailable', 'The expected checkout could not be opened.');
      return { id: s.id, url: s.url };
    },
    async verifyPack(session) {
      if (!validSession(session)) throw new StyleError(401, 'pack_required', 'A valid paid picture-pack session is required.');
      const s = await call('checkout/sessions/' + encodeURIComponent(session) + '?expand[]=payment_intent.latest_charge');
      if (s.metadata?.kind === 'pack') throw new StyleError(409, 'legacy_pack', 'This is an older AI picture pack. Contact support to transfer its unused credits; it will not be charged again here.');
      if (s.id !== session || s.livemode !== live || !session.startsWith(live ? 'cs_live_' : 'cs_test_') || s.mode !== 'payment' || s.status !== 'complete'
        || s.payment_status !== 'paid' || s.metadata?.kind !== STYLE_PACK.kind || s.metadata?.credits !== String(STYLE_PACK.credits)
        || s.metadata?.pack_cents !== String(STYLE_PACK.cents) || s.metadata?.ledger_version !== '1'
        || s.amount_total !== STYLE_PACK.cents || s.currency !== STYLE_PACK.currency || !eligibleIntent(s.payment_intent, live)
        || !/^pi_[A-Za-z0-9]{8,200}$/.test(s.payment_intent?.id || '')) {
        throw new StyleError(402, 'pack_not_eligible', 'A completed, unrefunded picture-pack payment in this environment is required.');
      }
      return { paymentIntentId: s.payment_intent.id, live, credits: STYLE_PACK.credits };
    },
    async ensureEligible(paymentIntentId) {
      if (!/^pi_[A-Za-z0-9]{8,200}$/.test(paymentIntentId || '')) throw new StyleError(402, 'payment_not_eligible', 'The picture-pack payment is no longer eligible.');
      const p = await call('payment_intents/' + encodeURIComponent(paymentIntentId) + '?expand[]=latest_charge');
      if (p.id !== paymentIntentId || !eligibleIntent(p, live)) throw new StyleError(402, 'payment_not_eligible', 'The picture-pack payment is no longer eligible.');
    },
  };
}

function sniffImage(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}
async function imageBytes(response, max) {
  const declared = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (!response.ok || !['image/png', 'image/jpeg', 'image/webp'].includes(declared) || Number(response.headers.get('content-length') || 0) > max) throw new RenderInputError();
  const reader = response.body?.getReader();
  if (!reader) throw new RenderInputError();
  const chunks = []; let length = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > max) { await reader.cancel(); throw new RenderInputError(); } chunks.push(Buffer.from(value)); }
  const bytes = Buffer.concat(chunks), mime = sniffImage(bytes);
  if (!mime || mime !== declared) throw new RenderInputError();
  return { bytes, mime };
}
const place = name => /hat|beanie|cap/i.test(name) ? 'on its head' : /boot|shoe|sock/i.test(name) ? 'on its paws'
  : /glass|goggle/i.test(name) ? 'over its eyes' : /collar|bandana|bow tie|scarf/i.test(name) ? 'around its neck'
  : /harness/i.test(name) ? 'on its chest' : /leash/i.test(name) ? 'attached naturally to its collar'
  : /bowl|bed|carrier|toy/i.test(name) ? 'on the floor beside it' : 'worn naturally on its body';

export function createRunwayProvider({ getKey, fetch: fetcher = globalThis.fetch, site, outputHosts = ['cloudfront.net', 'runwayml.com', 'runway.com'] }) {
  async function headers() { return { authorization: 'Bearer ' + await getKey(), 'X-Runway-Version': '2024-11-06', 'content-type': 'application/json' }; }
  return {
    async prepare(selection) {
      const paths = [selection.breedImage, ...selection.items.map(i => i.image)];
      const references = [];
      try {
        for (const path of paths) {
          const url = new URL(path, site + '/');
          if (url.origin !== site || !url.pathname.startsWith('/img/')) throw new RenderInputError();
          const r = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
          const { bytes, mime } = await imageBytes(r, 3_500_000);
          references.push({ uri: `data:${mime};base64,${bytes.toString('base64')}` });
        }
      } catch { throw new RenderInputError(); }
      const garments = selection.items.map((i, n) => `Reference ${n + 2}: ${i.name}, selected color ${i.color}, size ${i.size || 'one size'}, ${place(i.name)}.`).join(' ');
      return { model: STYLE_MODEL, ratio: STYLE_RATIO, outputCount: 1,
        promptText: `Photorealistic outfit preview of one ${selection.breedName}, ${STYLE_POSES[selection.pose]}, in a clean softly lit studio. Reference 1 identifies only the breed, face, fur and markings; replace any clothes or accessories already on that reference. ${garments} Copy the selected products' colors, fabric, shape and pattern from their individual reference images. Include only the selected products. No extra garments, text, logos or watermark. This is a fashion visualization, not a size or fit certification.`,
        referenceImages: references };
    },
    async start(payload) {
      let r, body;
      try { r = await fetcher('https://api.dev.runwayml.com/v1/text_to_image', { method: 'POST', headers: await headers(), body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(20_000) }); }
      catch { throw new ProviderUnknown(); }
      if (r.status >= 400 && r.status < 500) throw new ProviderRejected();
      if (!r.ok) throw new ProviderUnknown();
      try { body = await r.json(); } catch { throw new ProviderUnknown(); }
      if (!/^[a-f0-9-]{36}$/i.test(body.id || '')) throw new ProviderUnknown();
      return body.id;
    },
    async get(taskId) {
      if (!/^[a-f0-9-]{36}$/i.test(taskId || '')) throw new ProviderRetryable();
      try {
        const r = await fetcher('https://api.dev.runwayml.com/v1/tasks/' + taskId, { headers: await headers(), redirect: 'error', signal: AbortSignal.timeout(12_000) });
        if (!r.ok) throw new Error('task');
        const task = await r.json();
        if (task.id && task.id !== taskId) throw new Error('task');
        return { status: task.status, output: task.output };
      } catch { throw new ProviderRetryable(); }
    },
    async download(output) {
      let url; try { url = new URL(output); } catch { throw new ProviderRetryable(); }
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !outputHosts.some(h => url.hostname === h || url.hostname.endsWith('.' + h))) throw new ProviderRetryable();
      try { return await imageBytes(await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(25_000) }), 25_000_000); }
      catch { throw new ProviderRetryable(); }
    },
  };
}
