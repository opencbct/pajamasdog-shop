// Paid, no-upload outfit previews. No network calls or AWS imports in this module.
import { createHash } from 'node:crypto';

export const STYLE_PACK = Object.freeze({ credits: 30, cents: 299, currency: 'usd', kind: 'style_pack_v1' });
export const STYLE_MODEL = 'nano_banana_2.1';
export const STYLE_RATIO = '768:1376';
export const STYLE_MAX_ITEMS = 6;
export const STYLE_MAX_FAILURES = 3;
export const STYLE_MAX_RESERVED = 3;
export const STYLE_QUEUE_EXPIRY_MS = 30 * 60 * 1000;
export const STYLE_JOB_REVIEW_MS = 90 * 60 * 1000;
export const STYLE_RESULT_SECONDS = 300;
export const STYLE_RESULT_DAYS = 30;
export const STYLE_POSES = Object.freeze({ sit: 'sitting facing the camera', stand: 'standing on all four paws', lie: 'lying on its belly', walk: 'walking toward the camera', sleep: 'curled up asleep' });
// Existing, owned JPEG posters only; no uploads and no video or music assets.
export const STYLE_BREEDS = Object.freeze({
  bulldog: 'French bulldog', maltese: 'Maltese', pomeranian: 'Pomeranian', poodle: 'Poodle',
  chihuahua: 'Chihuahua', yorkie: 'Yorkshire terrier', shihtzu: 'Shih Tzu', bichon: 'Bichon Frise',
  pug: 'Pug', dachshund: 'Dachshund', corgi: 'Corgi', schnauzer: 'Schnauzer', golden: 'Golden retriever',
  labrador: 'Labrador', shepherd: 'German shepherd', husky: 'Husky', samoyed: 'Samoyed', chow: 'Chow Chow',
  mastiff: 'Tibetan mastiff', bernese: 'Bernese mountain dog', ebulldog: 'English bulldog', jindo: 'Jindo',
});

export class StyleError extends Error {
  constructor(status, code, message) { super(message); this.name = 'StyleError'; this.status = status; this.code = code; }
}
export const digest = value => createHash('sha256').update(String(value)).digest('hex');
export const ownerOf = session => digest('style-pack-v1\n' + session);
export const jobIdOf = (owner, requestId) => 'sty_' + digest(owner + '\n' + requestId).slice(0, 40);
export const isJobId = id => /^sty_[a-f0-9]{40}$/.test(id || '');
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = (code, message) => { throw new StyleError(400, code, message); };
function exactKeys(value, allowed) {
  if (!plain(value) || Object.keys(value).some(k => !allowed.includes(k))) fail('invalid_request', 'Send only the documented selection fields.');
}
export function requestIdOf(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)) fail('invalid_request_id', 'Use a new UUID for each new selection and keep it for retries.');
  return value.toLowerCase();
}
export function sessionFrom(event) {
  const header = Object.entries(event.headers || {}).find(([k]) => k.toLowerCase() === 'authorization')?.[1] || '';
  const session = /^Bearer (cs_(?:live|test)_[A-Za-z0-9]{8,200})$/.exec(header)?.[1];
  if (!session) throw new StyleError(401, 'pack_required', 'Use the paid picture-pack session to access this render.');
  return session;
}

export function normalizeSelection(body) {
  exactKeys(body, ['requestId', 'breed', 'pose', 'items']);
  const requestId = requestIdOf(body.requestId);
  if (!Object.hasOwn(STYLE_BREEDS, body.breed || '')) fail('invalid_breed', 'Choose a supported dog breed.');
  const pose = body.pose || 'sit';
  if (!Object.hasOwn(STYLE_POSES, pose)) fail('invalid_pose', 'Choose a supported pose.');
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > STYLE_MAX_ITEMS) fail('invalid_items', 'Choose between one and six items.');
  const seen = new Set();
  const items = body.items.map(item => {
    exactKeys(item, ['id', 'colorIndex', 'size']);
    if (typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(item.id) || seen.has(item.id)) fail('invalid_item', 'Choose each product only once.');
    seen.add(item.id);
    if (!Number.isInteger(item.colorIndex) || item.colorIndex < 0 || item.colorIndex > 100) fail('invalid_color', 'Choose a listed product color.');
    if (typeof item.size !== 'string' || item.size.length > 40) fail('invalid_size', 'Choose a listed product size.');
    return { id: item.id, colorIndex: item.colorIndex, size: item.size };
  }).sort((a, b) => a.id.localeCompare(b.id));
  const choice = { breed: body.breed, pose, items };
  return { requestId, choice, requestHash: digest(JSON.stringify(choice)) };
}

export function ownedImage(path) {
  if (typeof path !== 'string' || !/^img\/[A-Za-z0-9_./-]+\.(?:jpe?g|png|webp)$/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) fail('image_unavailable', 'A verified product image is not available for this selection.');
  return path;
}

export function resolveSelection(choice, { catalog, feed, colorImages, config }) {
  // Share discovery's exclusion policy. Missing packaging/configuration must not
  // silently re-enable legacy products whose variants are known to be broken.
  if (!Array.isArray(config?.excludedProductIds) || config.excludedProductIds.some(id => typeof id !== 'string')) {
    throw new StyleError(503, 'catalog_unavailable', 'The current product eligibility policy is unavailable. No picture credit was taken.');
  }
  const excluded = new Set(config.excludedProductIds);
  const listed = new Map((Array.isArray(feed) ? feed : []).map(p => [p.id, p]));
  const items = choice.items.map(item => {
    const p = catalog?.items?.[item.id], card = listed.get(item.id);
    if (excluded.has(item.id) || !p || p.test || !card || card.src !== 'pd' || card.shelf || card.pet === 'cat') fail('item_unavailable', 'This item is not supported by the dog outfit renderer.');
    const colors = Array.isArray(p.colors) && p.colors.length ? p.colors : ['Default'];
    if (item.colorIndex >= colors.length) fail('invalid_color', 'That product color is not listed.');
    const color = colors[item.colorIndex];
    const sized = Array.isArray(p.sizes) && p.sizes.length > 0;
    if (sized ? !p.sizes.includes(item.size) : item.size !== '') fail('invalid_size', 'That product size is not listed.');
    let variantKey = '', variantId = p.cj_vid;
    if (p.variants) {
      const matches = Object.keys(p.variants).filter(k => sized ? k === color + '-' + item.size : (k === color || k.startsWith(color + '-')));
      if (matches.length !== 1) fail('variant_unavailable', 'That color and size combination is not available.');
      variantKey = matches[0]; variantId = p.variants[variantKey];
    } else if (colors.length !== 1 || (p.sizes?.length || 0) > 1) {
      fail('variant_unavailable', 'That product does not have an exact color and size mapping.');
    }
    if (!variantId) fail('variant_unavailable', 'That product does not have a confirmed variant.');
    // A missing non-default color image must never silently use a different color.
    const images = colorImages?.[item.id];
    const image = Array.isArray(images) && images[item.colorIndex] ? images[item.colorIndex] : item.colorIndex === 0 ? card.img : null;
    return { ...item, name: String(p.name).slice(0, 160), color, variantKey, variantId: String(variantId), image: ownedImage(image) };
  });
  return { ...choice, breedName: STYLE_BREEDS[choice.breed], breedImage: ownedImage(`img/vid/show_${choice.breed}.jpg`), items };
}

export function publicConfig(settings) {
  return { enabled: settings.enabled, ready: settings.ready, reason: settings.reason,
    pack: { credits: STYLE_PACK.credits, cents: STYLE_PACK.cents, currency: STYLE_PACK.currency },
    creditCost: 1, purchasePath: '/style-render/pack', maxItems: STYLE_MAX_ITEMS,
    breeds: Object.entries(STYLE_BREEDS).map(([id, name]) => ({ id, name })), poses: Object.keys(STYLE_POSES) };
}

export function createStyleService({ settings, store, queue, payments, catalogData, signResult, now = Date.now, audit = () => {} }) {
  const available = () => { if (!settings.ready) throw new StyleError(503, 'render_unavailable', 'Paid outfit rendering is not available yet. No payment or credit was taken.'); };
  const replay = async (job, owner, requestHash) => {
    if (job.owner !== owner || job.requestHash !== requestHash) throw new StyleError(409, 'request_changed', 'This request ID already belongs to another selection. Use a new ID.');
    if (job.status === 'queued') await queue.send(job.jobId).catch(() => audit({ event: 'style_dispatch_pending', jobId: job.jobId }));
    const balance = await store.getPack(owner);
    return { jobId: job.jobId, status: job.status, statusPath: '/style-render/' + job.jobId, creditsRemaining: balance?.available ?? 0, replayed: true };
  };
  return {
    config: () => publicConfig(settings),
    async purchase(body) {
      available(); exactKeys(body, ['requestId']);
      return payments.createPack(requestIdOf(body.requestId));
    },
    async create(session, body) {
      available();
      const { requestId, choice, requestHash } = normalizeSelection(body);
      const owner = ownerOf(session), jobId = jobIdOf(owner, requestId);
      const previous = await store.getJob(jobId);
      if (previous) return replay(previous, owner, requestHash);
      const selection = resolveSelection(choice, await catalogData());
      const payment = await payments.verifyPack(session);
      await store.ensurePack(owner, payment, now());
      const result = await store.reserveJob({ owner, jobId, requestHash, selection, paymentIntentId: payment.paymentIntentId, now: now() });
      if (result.replayed) return replay(result.job, owner, requestHash);
      // The same transaction creates a DynamoDB-stream outbox record. This immediate
      // send reduces latency; duplicate sends are harmless, and a failed send is recoverable.
      await queue.send(jobId).catch(() => audit({ event: 'style_dispatch_pending', jobId }));
      audit({ event: 'style_reserved', jobId });
      return { jobId, status: 'queued', statusPath: '/style-render/' + jobId, creditsRemaining: result.balance.available, replayed: false };
    },
    async status(session, jobId) {
      if (!settings.configured) throw new StyleError(503, 'status_unavailable', 'Render status is temporarily unavailable.');
      if (!isJobId(jobId)) throw new StyleError(404, 'not_found', 'Render not found.');
      const owner = ownerOf(session);
      let job = await store.getJob(jobId);
      if (!job || job.owner !== owner) throw new StyleError(404, 'not_found', 'Render not found.');
      if (job.status === 'queued' && now() - job.createdAt > STYLE_QUEUE_EXPIRY_MS) {
        await store.expireQueued(jobId, now() - STYLE_QUEUE_EXPIRY_MS, now());
        job = await store.getJob(jobId);
      } else if ((job.status === 'queued' && now() - job.updatedAt > 60_000)
        || (job.status === 'running' && (job.leaseUntil ? job.leaseUntil < now() : now() - job.updatedAt > 60_000))) {
        await queue.send(jobId).catch(() => audit({ event: 'style_dispatch_pending', jobId }));
      }
      let result = null, error = job.error || null;
      if (job.status === 'succeeded') {
        if (!job.resultKey || now() > job.resultExpiresAt) error = { code: 'result_expired', message: 'This image is no longer retained. Its completed render was charged once.' };
        else result = { url: await signResult(job.resultKey), expiresIn: STYLE_RESULT_SECONDS };
      }
      const balance = await store.getPack(owner);
      const selection = { breed: job.selection.breed, pose: job.selection.pose, items: job.selection.items.map(({ id, colorIndex, size, name, color }) => ({ id, colorIndex, size, name, color })) };
      return { jobId, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt,
        selection, result, error, creditState: job.creditState, creditsRemaining: balance?.available ?? 0 };
    },
  };
}
