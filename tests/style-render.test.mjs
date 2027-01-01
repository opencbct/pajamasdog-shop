import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createStyleService, normalizeSelection, resolveSelection, ownerOf, StyleError, STYLE_QUEUE_EXPIRY_MS, STYLE_JOB_REVIEW_MS } from '../server/style-render-core.mjs';
import { createStyleHandler } from '../server/style-render.mjs';
import { createStyleWorker, createOutboxDispatcher } from '../server/style-worker.mjs';
import { createStripePayments, createRunwayProvider, ProviderUnknown } from '../server/style-render-providers.mjs';
import { readStyleCatalog, styleSettings } from '../server/style-render-aws.mjs';
import { createCatalog } from '../style-core.mjs';
import { SESSION, OTHER_SESSION, REQUEST, TASK, data, selection, fixtures, eventFor } from './style-render-fixtures.mjs';

test('disabled config and purchase do not load AWS or call payment providers', async () => {
  let calls = 0;
  const handler = createStyleHandler({ env: {}, dependencyFactory: () => { calls++; throw new Error('must not load'); } });
  const config = await handler({ rawPath: '/style-render/config', httpMethod: 'GET' });
  assert.equal(JSON.parse(config.body).ready, false);
  assert.equal(JSON.parse(config.body).purchasePath, '/style-render/pack');
  assert.deepEqual(JSON.parse(config.body).pack, { credits: 30, cents: 299, currency: 'usd' });
  assert.equal((await handler({ rawPath: '/style-render/pack', httpMethod: 'POST', body: '{}' })).statusCode, 503);
  assert.equal(calls, 0);
});

test('configuration requires explicit enabled, reviewed, environment and all infrastructure', () => {
  const env = { STYLE_RENDER_ENABLED: 'true', STYLE_RENDER_REVIEWED: 'true', STYLE_PAYMENT_MODE: 'test', STYLE_RENDER_TABLE: 'table', STYLE_RENDER_QUEUE_URL: 'queue', STYLE_RENDER_BUCKET: 'bucket', STYLE_STRIPE_SECRET_ARN: 'stripe', STYLE_RUNWAY_SECRET_ARN: 'runway' };
  assert.equal(styleSettings(env).ready, true);
  assert.equal(styleSettings({ ...env, STYLE_RENDER_REVIEWED: 'false' }).ready, false);
  assert.equal(styleSettings({ ...env, STYLE_PAYMENT_MODE: '' }).ready, false);
});

test('schema forbids uploads, client prices, asset URLs and unknown breeds before reserving', async () => {
  const f = fixtures(), service = createStyleService(f.deps);
  for (const body of [{ ...selection(), photo: 'data:image/png;base64,no' }, { ...selection(), price: 1 }, { ...selection(), breed: 'https://attacker.test' }, { ...selection(), items: [{ ...selection().items[0], image: 'http://127.0.0.1/' }] }]) {
    await assert.rejects(service.create(SESSION, body), StyleError);
  }
  assert.equal(f.counters.verified, 0); assert.equal(f.store.jobs.size, 0);
});

test('exact catalog variant and matching color image are mandatory', () => {
  const valid = normalizeSelection(selection()).choice;
  const resolved = resolveSelection(valid, data);
  assert.equal(resolved.breedImage, 'img/vid/show_bulldog.jpg');
  assert.equal(resolved.items[0].image, 'img/coat-blue.webp');
  assert.throws(() => resolveSelection({ ...valid, items: [{ id: 'coat', colorIndex: 0, size: 'L' }] }, data), /combination/);
  const missing = { ...data, colorImages: {} };
  assert.throws(() => resolveSelection({ ...valid, items: [{ id: 'coat', colorIndex: 1, size: 'L' }] }, missing), /verified product image/);
});

test('shared legacy product exclusion is enforced before payment verification or credit reservation', async () => {
  const current = readStyleCatalog(), id = 'cj-81625200';
  assert.ok(current.config.excludedProductIds.includes(id));
  assert.ok(current.catalog.items[id].variants['Christmas Snowman-S']);
  const f = fixtures(); f.deps.catalogData = async () => current;
  await assert.rejects(createStyleService(f.deps).create(SESSION, {
    ...selection(), items: [{ id, colorIndex: 0, size: 'S' }],
  }), e => e.code === 'item_unavailable');
  assert.equal(f.counters.verified, 0); assert.equal(f.store.packs.size, 0); assert.equal(f.store.jobs.size, 0);
});

test('missing shared exclusion policy fails closed before payment verification', async () => {
  const f = fixtures(); f.deps.catalogData = async () => ({ ...data, config: {} });
  await assert.rejects(createStyleService(f.deps).create(SESSION, selection()), e => e.status === 503 && e.code === 'catalog_unavailable');
  assert.equal(f.counters.verified, 0); assert.equal(f.store.jobs.size, 0);
});

test('real catalog valid variant retains its matching image while unavailable combination is rejected', () => {
  const current = readStyleCatalog(), id = 'cj-37931520';
  const choice = { breed: 'bulldog', pose: 'sit', items: [{ id, colorIndex: 0, size: 'S' }] };
  const resolved = resolveSelection(choice, current).items[0];
  assert.equal(resolved.color, 'BrownC'); assert.equal(resolved.variantKey, 'BrownC-S');
  assert.equal(resolved.variantId, current.catalog.items[id].variants['BrownC-S']);
  assert.equal(resolved.image, current.colorImages[id][0]);
  assert.throws(() => resolveSelection({ ...choice, items: [{ id, colorIndex: 0, size: 'L' }] }, current), e => e.code === 'variant_unavailable');
});

test('every accepted real-catalog render selection is present in the current discovery catalog', () => {
  const current = readStyleCatalog();
  const prices = JSON.parse(readFileSync(new URL('../products/prices.json', import.meta.url)));
  const discovery = createCatalog({ ...current, prices });
  const choices = new Set(discovery.flatMap(p => p.variants.map(v => `${p.id}|${v.colorIndex}|${v.size}`)));
  let accepted = 0;
  for (const p of current.feed) {
    const product = current.catalog.items[p.id]; if (!product) continue;
    for (let colorIndex = 0; colorIndex < (product.colors?.length || 1); colorIndex++) {
      for (const size of product.sizes?.length ? product.sizes : ['']) {
        try { resolveSelection({ breed: 'bulldog', pose: 'sit', items: [{ id: p.id, colorIndex, size }] }, current); }
        catch (e) { assert.ok(e instanceof StyleError); continue; }
        accepted++;
        assert.ok(choices.has(`${p.id}|${colorIndex}|${size}`), `Rendering must not re-enable a discovery-excluded choice: ${p.id}/${colorIndex}/${size}`);
      }
    }
  }
  assert.ok(accepted > 0);
});

test('concurrent identical requests reserve one credit and reuse the permanent job', async () => {
  const f = fixtures(), service = createStyleService(f.deps);
  const answers = await Promise.all(Array.from({ length: 15 }, () => service.create(SESSION, selection())));
  assert.equal(new Set(answers.map(x => x.jobId)).size, 1);
  assert.equal((await f.store.getPack(ownerOf(SESSION))).available, 29);
  assert.equal(f.store.jobs.size, 1);
  await assert.rejects(service.create(SESSION, { ...selection(), breed: 'golden' }), e => e.code === 'request_changed');
});

test('last credit cannot be reserved by two different requests', async () => {
  const f = fixtures(), service = createStyleService(f.deps), owner = ownerOf(SESSION);
  await f.store.ensurePack(owner, { paymentIntentId: 'pi_fixture12345678', live: false }, f.deps.now());
  Object.assign(f.store.packs.get(owner), { available: 1, spent: 29 });
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => service.create(SESSION, { ...selection(), requestId: randomUUID() })));
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal((await f.store.getPack(owner)).available, 0);
});

test('queue failure retains a durable pending job and stream dispatcher reports retry', async () => {
  const f = fixtures(); f.deps.queue.send = async () => { throw new Error('queue down'); };
  const job = await createStyleService(f.deps).create(SESSION, selection());
  assert.equal(job.status, 'queued'); assert.equal(job.creditsRemaining, 29);
  const dispatch = createOutboxDispatcher(f.deps.queue.send);
  const result = await dispatch({ Records: [{ eventName: 'INSERT', dynamodb: { SequenceNumber: '7', NewImage: { kind: { S: 'style_job' }, jobId: { S: job.jobId } } } }] });
  assert.deepEqual(result.batchItemFailures, [{ itemIdentifier: '7' }]);
});

test('status access requires owning paid-pack session; tokens are absent from jobs/logs', async () => {
  const f = fixtures(), service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  await assert.rejects(service.status(OTHER_SESSION, job.jobId), e => e.status === 404);
  assert.equal((await service.status(SESSION, job.jobId)).status, 'queued');
  assert.ok(!JSON.stringify([...f.store.jobs.values(), ...f.audits]).includes(SESSION));
});

test('worker saves an image before charging credit and duplicate delivery never regenerates', async () => {
  const f = fixtures(), service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  const worker = createStyleWorker(f.deps);
  assert.deepEqual(await worker(eventFor(job.jobId)), { batchItemFailures: [] });
  await worker(eventFor(job.jobId));
  assert.equal(f.counters.starts, 1); assert.equal(f.saved.length, 1);
  const status = await service.status(SESSION, job.jobId);
  assert.equal(status.status, 'succeeded'); assert.equal(status.creditState, 'spent'); assert.equal(status.result.expiresIn, 300);
  assert.deepEqual(Object.fromEntries(['available', 'reserved', 'spent'].map(k => [k, f.store.packs.get(ownerOf(SESSION))[k]])), { available: 29, reserved: 0, spent: 1 });
});

test('failed provider task returns its credit exactly once', async () => {
  const f = fixtures(); f.deps.provider.get = async () => ({ status: 'FAILED' });
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection()), worker = createStyleWorker(f.deps);
  await worker(eventFor(job.jobId)); await worker(eventFor(job.jobId));
  assert.equal((await service.status(SESSION, job.jobId)).creditState, 'returned');
  const p = await f.store.getPack(ownerOf(SESSION)); assert.equal(p.available, 30); assert.equal(p.reserved, 0); assert.equal(p.failedCount, 1);
});

test('ambiguous provider acceptance pauses job and pack instead of retrying generation', async () => {
  const f = fixtures(); f.deps.provider.start = async () => { f.counters.starts++; throw new ProviderUnknown(); };
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection()), worker = createStyleWorker(f.deps);
  await worker(eventFor(job.jobId)); await worker(eventFor(job.jobId));
  assert.equal(f.counters.starts, 1); assert.equal((await service.status(SESSION, job.jobId)).status, 'needs_review');
  assert.equal(f.store.packs.get(ownerOf(SESSION)).blocked, true);
  await assert.rejects(service.create(SESSION, { ...selection(), requestId: randomUUID() }), e => e.code === 'pack_review');
});

test('crash after provider submission but before task persistence never creates again', async () => {
  const f = fixtures(), service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  const claimed = await f.store.claim(job.jobId, 'crashed', f.deps.now(), 1000); await f.store.markStarting(claimed, f.deps.now()); f.advance(1001);
  await createStyleWorker(f.deps)(eventFor(job.jobId));
  assert.equal(f.counters.starts, 0); assert.equal((await service.status(SESSION, job.jobId)).status, 'needs_review');
});

test('polling continuation reuses stored provider task and pending status is never success', async () => {
  const f = fixtures(); f.deps.provider.get = async () => ({ status: 'RUNNING' });
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection()), worker = createStyleWorker(f.deps);
  await worker(eventFor(job.jobId));
  assert.equal((await service.status(SESSION, job.jobId)).result, null);
  assert.equal(f.sent.at(-1).delay, 10);
  f.deps.provider.get = async () => ({ status: 'SUCCEEDED', output: ['https://example.cloudfront.net/image.png'] });
  await worker(eventFor(job.jobId)); assert.equal(f.counters.starts, 1);
  assert.equal((await service.status(SESSION, job.jobId)).status, 'succeeded');
});

test('storage failure cannot fabricate success; retry uses existing task', async () => {
  const f = fixtures(), service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  const put = f.deps.results.put; f.deps.results.put = async () => { throw new Error('storage'); };
  const worker = createStyleWorker(f.deps);
  assert.equal((await worker(eventFor(job.jobId))).batchItemFailures.length, 1);
  assert.equal((await service.status(SESSION, job.jobId)).status, 'running');
  f.deps.results.put = put; f.advance(360001); await worker(eventFor(job.jobId));
  assert.equal(f.counters.starts, 1); assert.equal((await service.status(SESSION, job.jobId)).status, 'succeeded');
});

test('payment refunded before worker start prevents any provider expense', async () => {
  const f = fixtures(); f.deps.payments.ensureEligible = async () => { throw new StyleError(402, 'payment_not_eligible', 'refunded'); };
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  await createStyleWorker(f.deps)(eventFor(job.jobId));
  assert.equal(f.counters.starts, 0); assert.equal(f.counters.prepares, 0); assert.equal((await service.status(SESSION, job.jobId)).creditState, 'returned');
});

test('expired running lease is recoverable from status without another provider submission', async () => {
  const f = fixtures(); f.deps.provider.get = async () => ({ status: 'RUNNING' });
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  await createStyleWorker(f.deps)(eventFor(job.jobId));
  const before = f.sent.length;
  f.advance(60_001);
  await service.status(SESSION, job.jobId);
  assert.equal(f.sent.length, before + 1); assert.equal(f.counters.starts, 1);
});

test('provider polling has a finite review deadline and never fabricates completion', async () => {
  const f = fixtures(); f.deps.provider.get = async () => ({ status: 'RUNNING' });
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection()), worker = createStyleWorker(f.deps);
  await worker(eventFor(job.jobId)); f.advance(STYLE_JOB_REVIEW_MS + 1); await worker(eventFor(job.jobId));
  const status = await service.status(SESSION, job.jobId);
  assert.equal(status.status, 'needs_review'); assert.equal(status.result, null); assert.equal(f.counters.starts, 1);
  assert.equal(status.creditState, 'reserved');
});

test('dead-letter provider outage becomes a review instead of an endless retry', async () => {
  const f = fixtures(); f.deps.provider.get = async () => ({ status: 'RUNNING' });
  const service = createStyleService(f.deps), job = await service.create(SESSION, selection());
  await createStyleWorker(f.deps)(eventFor(job.jobId));
  f.deps.provider.get = async () => { throw new Error('provider down'); };
  assert.deepEqual(await createStyleWorker({ ...f.deps, deadLetter: true })(eventFor(job.jobId)), { batchItemFailures: [] });
  assert.equal((await service.status(SESSION, job.jobId)).status, 'needs_review'); assert.equal(f.counters.starts, 1);
});

test('unstarted dead-letter or expired queued job returns credit without generation', async () => {
  for (const mode of ['dead', 'expired']) {
    const f = fixtures(), service = createStyleService(f.deps), job = await service.create(SESSION, selection());
    if (mode === 'dead') await createStyleWorker({ ...f.deps, deadLetter: true })(eventFor(job.jobId));
    else { f.advance(STYLE_QUEUE_EXPIRY_MS + 1); await service.status(SESSION, job.jobId); }
    assert.equal((await service.status(SESSION, job.jobId)).creditState, 'returned'); assert.equal(f.counters.starts, 0);
  }
});

function paidSession() {
  return { id: SESSION, livemode: false, mode: 'payment', status: 'complete', payment_status: 'paid', currency: 'usd', amount_total: 299,
    metadata: { kind: 'style_pack_v1', credits: '30', pack_cents: '299', ledger_version: '1' },
    payment_intent: { id: 'pi_fixture12345678', status: 'succeeded', livemode: false, currency: 'usd', amount: 299, amount_received: 299,
      latest_charge: { paid: true, refunded: false, disputed: false, amount_refunded: 0 } } };
}
test('Stripe verification rejects unpaid, refunded, disputed, wrong-mode, wrong-price and legacy packs', async () => {
  const base = paidSession();
  for (const mutate of [s => { s.payment_status = 'unpaid'; }, s => { s.payment_intent.latest_charge.refunded = true; },
    s => { s.payment_intent.latest_charge.disputed = true; }, s => { s.livemode = true; }, s => { s.amount_total = 1; }, s => { s.metadata.kind = 'pack'; }]) {
    const s = structuredClone(base); mutate(s);
    const payments = createStripePayments({ getKey: async () => 'fixture-secret', site: 'https://pajamasdog.com', paymentMode: 'test', fetch: async () => new Response(JSON.stringify(s)) });
    await assert.rejects(payments.verifyPack(SESSION), StyleError);
  }
  const payments = createStripePayments({ getKey: async () => 'fixture-secret', site: 'https://pajamasdog.com', paymentMode: 'test', fetch: async () => new Response(JSON.stringify(base)) });
  assert.equal((await payments.verifyPack(SESSION)).credits, 30);
});

test('new pack checkout preserves price and uses Stripe idempotency and isolated metadata', async () => {
  let request;
  const payments = createStripePayments({ getKey: async () => 'fixture-secret', site: 'https://pajamasdog.com', paymentMode: 'test',
    fetch: async (url, options) => { request = options; return new Response(JSON.stringify({ id: SESSION, livemode: false, url: 'https://checkout.stripe.com/c/pay/fixture' })); } });
  await payments.createPack(REQUEST);
  assert.equal(request.headers['Idempotency-Key'], 'style-pack-v1:' + REQUEST);
  assert.equal(request.body.get('line_items[0][price_data][unit_amount]'), '299');
  assert.equal(request.body.get('metadata[credits]'), '30'); assert.equal(request.body.get('metadata[kind]'), 'style_pack_v1');
});

test('Runway client prepares only selected owned image refs and fixed image-only model', async () => {
  const calls = [];
  const png = Buffer.from([137,80,78,71,13,10,26,10]);
  const provider = createRunwayProvider({ site: 'https://pajamasdog.com', getKey: async () => 'fixture-secret', fetch: async (url, options) => {
    calls.push({ url, options });
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  } });
  const payload = await provider.prepare(resolveSelection(normalizeSelection(selection()).choice, data));
  assert.equal(payload.model, 'nano_banana_2.1'); assert.equal(payload.outputCount, 1); assert.equal(payload.referenceImages.length, 2);
  assert.deepEqual(calls.map(c => c.url), ['https://pajamasdog.com/img/vid/show_bulldog.jpg', 'https://pajamasdog.com/img/coat-blue.webp']);
  assert.ok(calls.every(c => !c.options.headers?.authorization));
  await assert.rejects(provider.download('http://169.254.169.254/latest/meta-data/'));
  assert.equal(calls.length, 2);
});

test('public handler uses header credentials and returns sanitized errors', async () => {
  const f = fixtures(), handler = createStyleHandler({ dependencies: f.deps });
  const noHeader = await handler({ rawPath: '/style-render', httpMethod: 'POST', body: JSON.stringify(selection()), rawQueryString: 's=' + SESSION });
  assert.equal(noHeader.statusCode, 401);
  const result = await handler({ rawPath: '/style-render', httpMethod: 'POST', headers: { Authorization: 'Bearer ' + SESSION }, body: JSON.stringify(selection()) });
  assert.equal(result.statusCode, 202); assert.ok(!result.body.includes(SESSION));
  assert.equal(result.headers['cache-control'], 'no-store');
});
