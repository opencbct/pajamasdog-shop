import { StyleError, STYLE_PACK, STYLE_MAX_FAILURES, STYLE_MAX_RESERVED } from '../server/style-render-core.mjs';

const copy = value => value === undefined ? undefined : structuredClone(value);
export const SESSION = 'cs_test_stylepackfixture12345678';
export const OTHER_SESSION = 'cs_test_anotherfixture12345678';
export const REQUEST = '14b5b706-d495-45dc-b6a6-0326dd715555';
export const TASK = '4baa1763-7254-4f6c-9923-a4d167c5806b';
export const ready = { enabled: true, reviewed: true, configured: true, ready: true, reason: null, site: 'https://pajamasdog.com', paymentMode: 'test' };
export const selection = () => ({ requestId: REQUEST, breed: 'bulldog', pose: 'sit', items: [{ id: 'coat', colorIndex: 0, size: 'S' }] });
export const data = {
  config: { schemaVersion: 1, excludedProductIds: [] },
  catalog: { currency: 'usd', items: {
    coat: { name: 'Winter coat', colors: ['Blue', 'Pink'], sizes: ['S', 'L'], variants: { 'Blue-S': 'v1', 'Pink-L': 'v2' }, price: 2999 },
    hat: { name: 'Cozy hat', colors: ['Red'], sizes: [], variants: { Red: 'v3' }, price: 1999 },
  } },
  feed: [{ id: 'coat', src: 'pd', img: 'img/coat.webp' }, { id: 'hat', src: 'pd', img: 'img/hat.webp' }],
  colorImages: { coat: ['img/coat-blue.webp', 'img/coat-pink.webp'] },
};

// Transactional interface double: synchronous state changes model the adapter's
// all-or-nothing reservation/settlement contract, with separate adapter-shape tests.
export class MemoryStyleStore {
  constructor() { this.jobs = new Map(); this.packs = new Map(); }
  async getJob(id) { return copy(this.jobs.get(id) || null); }
  async getPack(owner) { return copy(this.packs.get(owner) || null); }
  async ensurePack(owner, payment, now) {
    if (!this.packs.has(owner)) this.packs.set(owner, { owner, total: STYLE_PACK.credits, available: STYLE_PACK.credits,
      reserved: 0, spent: 0, failedCount: 0, blocked: false, paymentIntentId: payment.paymentIntentId, live: payment.live, createdAt: now });
    return this.getPack(owner);
  }
  async reserveJob({ owner, jobId, requestHash, selection: chosen, paymentIntentId, now }) {
    const old = this.jobs.get(jobId);
    if (old) return { job: copy(old), balance: await this.getPack(owner), replayed: true };
    const p = this.packs.get(owner);
    if (p.blocked || p.failedCount >= STYLE_MAX_FAILURES) throw new StyleError(409, 'pack_review', 'Review required.');
    if (p.available < 1) throw new StyleError(402, 'no_credits', 'No credits.');
    if (p.reserved >= STYLE_MAX_RESERVED) throw new StyleError(429, 'renders_pending', 'Pending.');
    p.available--; p.reserved++;
    const job = { pk: 'JOB#' + jobId, jobId, owner, requestHash, selection: copy(chosen), paymentIntentId,
      status: 'queued', phase: 'pending', creditState: 'reserved', createdAt: now, updatedAt: now };
    this.jobs.set(jobId, job);
    return { job: copy(job), balance: copy(p), replayed: false };
  }
  async claim(id, leaseOwner, now, duration = 360000) {
    const j = this.jobs.get(id);
    if (!j || !['queued', 'running'].includes(j.status) || (j.leaseUntil && j.leaseUntil >= now)) return null;
    Object.assign(j, { status: 'running', leaseOwner, leaseUntil: now + duration, updatedAt: now }); return copy(j);
  }
  leased(job) { const j = this.jobs.get(job.jobId); if (j.status !== 'running' || j.leaseOwner !== job.leaseOwner) throw new Error('lease'); return j; }
  async markStarting(job, now) { const j = this.leased(job); j.phase = 'starting'; j.updatedAt = now; return copy(j); }
  async recordTask(job, providerTaskId, now) { const j = this.leased(job); Object.assign(j, { phase: 'polling', providerTaskId, updatedAt: now }); return copy(j); }
  async release(job, now) { const j = this.leased(job); delete j.leaseOwner; delete j.leaseUntil; j.updatedAt = now; }
  settle(job, status, now, extras = {}) {
    const j = this.jobs.get(job.jobId); if (j.creditState !== 'reserved') return copy(j);
    const p = this.packs.get(j.owner); p.reserved--;
    if (status === 'succeeded') p.spent++; else { p.available++; p.failedCount++; }
    Object.assign(j, { status, creditState: status === 'succeeded' ? 'spent' : 'returned', updatedAt: now }, extras);
    delete j.leaseOwner; delete j.leaseUntil; return copy(j);
  }
  async succeed(job, resultKey, resultExpiresAt, now) { this.leased(job); return this.settle(job, 'succeeded', now, { resultKey, resultExpiresAt }); }
  async fail(job, error, now) { this.leased(job); return this.settle(job, 'failed', now, { error }); }
  async expireQueued(id, cutoff, now) { const j = this.jobs.get(id); if (j?.status === 'queued' && j.createdAt <= cutoff) return this.settle(j, 'failed', now, { error: { code: 'queue_expired' } }); return copy(j); }
  async review(job, error, now) { const j = this.leased(job); Object.assign(j, { status: 'needs_review', error, updatedAt: now }); delete j.leaseOwner; delete j.leaseUntil; this.packs.get(j.owner).blocked = true; return copy(j); }
}

export function fixtures() {
  const store = new MemoryStyleStore(), sent = [], audits = [], saved = [], counters = { verified: 0, starts: 0, prepares: 0, intents: 0 };
  let time = 1_800_000_000_000;
  const deps = { settings: ready, store, catalogData: async () => copy(data), now: () => time,
    audit: e => audits.push(e), queue: { send: async (id, delay = 0) => sent.push({ id, delay }) }, signResult: async key => 'https://private.example/' + key + '?signature=fixture',
    payments: { verifyPack: async () => { counters.verified++; return { paymentIntentId: 'pi_fixture12345678', live: false }; },
      ensureEligible: async () => { counters.intents++; }, createPack: async () => ({ id: SESSION, url: 'https://checkout.stripe.com/c/pay/fixture' }) },
    provider: { prepare: async s => { counters.prepares++; return s; }, start: async () => { counters.starts++; return TASK; },
      get: async () => ({ status: 'SUCCEEDED', output: ['https://example.cloudfront.net/out.png'] }),
      download: async () => ({ bytes: Buffer.from([137,80,78,71,13,10,26,10]), mime: 'image/png' }) },
    results: { put: async (id, image) => { saved.push({ id, mime: image.mime }); return 'results/' + id; } }, sleep: async () => {}, maxPolls: 1 };
  return { deps, store, sent, audits, saved, counters, advance: n => { time += n; } };
}
export const eventFor = jobId => ({ Records: [{ messageId: 'message-fixture', body: JSON.stringify({ jobId }) }] });
