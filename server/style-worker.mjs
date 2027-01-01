// SQS image-only worker; no invocation occurs during development/tests.
import { randomUUID } from 'node:crypto';
import { isJobId, StyleError, STYLE_RESULT_DAYS, STYLE_QUEUE_EXPIRY_MS, STYLE_JOB_REVIEW_MS } from './style-render-core.mjs';
import { ProviderRejected, ProviderUnknown, RenderInputError } from './style-render-providers.mjs';
import { createAwsStyleDependencies, createStyleDispatcher } from './style-render-aws.mjs';

const finished = new Set(['succeeded', 'failed', 'needs_review']);
const reviewError = { code: 'provider_acceptance_unknown', message: 'The image request needs a review. It will not be sent again automatically, and no completion is being claimed.' };

export function createStyleWorker({ store, payments, provider, results, queue, settings, now = Date.now,
  sleep = ms => new Promise(r => setTimeout(r, ms)), audit = () => {}, maxPolls = 25, deadLetter = false }) {
  async function process(jobId) {
    const previous = await store.getJob(jobId);
    if (!previous || finished.has(previous.status)) return;
    let job = await store.claim(jobId, randomUUID(), now(), 360_000);
    if (!job) return;
    if (job.phase === 'starting' && !job.providerTaskId) {
      await store.review(job, reviewError, now()); audit({ event: 'style_needs_review', jobId }); return;
    }
    if (job.phase === 'pending') {
      if (deadLetter || !settings.ready || now() - job.createdAt > STYLE_QUEUE_EXPIRY_MS) {
        await store.fail(job, { code: deadLetter ? 'queue_failed' : !settings.ready ? 'render_paused' : 'queue_expired', message: 'The renderer did not start. Your picture credit was returned.' }, now());
        audit({ event: 'style_credit_returned', jobId }); return;
      }
      try { await payments.ensureEligible(job.paymentIntentId); }
      catch (e) {
        if (!(e instanceof StyleError) || e.status !== 402) throw e;
        await store.fail(job, { code: 'payment_not_eligible', message: 'The pack payment is no longer eligible. No image request was made.' }, now()); return;
      }
      let payload;
      try { payload = await provider.prepare(job.selection); }
      catch (e) {
        if (!(e instanceof RenderInputError)) throw e;
        await store.fail(job, { code: 'reference_unavailable', message: 'A selected reference image could not be loaded. Your picture credit was returned.' }, now()); return;
      }
      job = await store.markStarting(job, now());
      let taskId;
      try { taskId = await provider.start(payload); }
      catch (e) {
        if (e instanceof ProviderRejected) {
          await store.fail(job, { code: 'render_rejected', message: 'The image request was rejected. Your picture credit was returned.' }, now());
          audit({ event: 'style_credit_returned', jobId }); return;
        }
        if (e instanceof ProviderUnknown) {
          await store.review(job, reviewError, now()); audit({ event: 'style_needs_review', jobId }); return;
        }
        throw e;
      }
      // If this persistence fails, a later worker sees phase=starting and stops for
      // review. It must not create another chargeable provider task.
      job = await store.recordTask(job, taskId, now());
      audit({ event: 'style_started', jobId });
    }
    if (!job.providerTaskId) {
      await store.review(job, reviewError, now()); return;
    }
    if (now() - job.createdAt > STYLE_JOB_REVIEW_MS) {
      await store.review(job, { code: 'render_timeout_review', message: 'This image took longer than expected and needs a review. It will not be generated a second time.' }, now());
      audit({ event: 'style_needs_review', jobId }); return;
    }
    for (let i = 0; i < (deadLetter ? 1 : maxPolls); i++) {
      let task;
      try { task = await provider.get(job.providerTaskId); }
      catch (e) {
        if (!deadLetter) throw e;
        await store.review(job, { code: 'provider_unreachable_review', message: 'The provider result could not be confirmed and needs a review. The image will not be generated again automatically.' }, now());
        audit({ event: 'style_needs_review', jobId }); return;
      }
      if (task.status === 'SUCCEEDED') {
        if (!Array.isArray(task.output) || task.output.length !== 1 || typeof task.output[0] !== 'string') {
          await store.review(job, { code: 'result_unconfirmed', message: 'The provider result needs a review. No finished image is available yet.' }, now()); return;
        }
        const image = await provider.download(task.output[0]);
        const resultKey = await results.put(jobId, image);
        await store.succeed(job, resultKey, now() + STYLE_RESULT_DAYS * 86_400_000, now());
        audit({ event: 'style_succeeded', jobId }); return;
      }
      if (task.status === 'FAILED' || task.status === 'CANCELLED') {
        await store.fail(job, { code: 'render_failed', message: 'The provider did not complete this image. Your picture credit was returned.' }, now());
        audit({ event: 'style_credit_returned', jobId }); return;
      }
      if (!['PENDING', 'THROTTLED', 'RUNNING'].includes(task.status)) {
        await store.review(job, { code: 'provider_status_unknown', message: 'The provider status needs a review. No finished image is being claimed.' }, now()); return;
      }
      if (!deadLetter && i + 1 < maxPolls) await sleep(2000);
    }
    if (deadLetter) {
      await store.review(job, { code: 'provider_pending_review', message: 'This image is taking longer than expected and needs a review. It will not be generated a second time.' }, now());
      audit({ event: 'style_needs_review', jobId }); return;
    }
    // Queue before releasing the lease: a crash cannot leave an unqueued polling job.
    await queue.send(jobId, 10);
    await store.release(job, now());
  }
  return async event => {
    const failures = [];
    for (const record of event.Records || []) {
      let jobId;
      try { const body = JSON.parse(record.body || '{}'); if (!isJobId(body.jobId) || Object.keys(body).some(k => k !== 'jobId')) throw new Error('message'); jobId = body.jobId; }
      catch { if (record.messageId) failures.push({ itemIdentifier: record.messageId }); continue; }
      try { await process(jobId); }
      catch { audit({ event: 'style_worker_retry', jobId }); failures.push({ itemIdentifier: record.messageId }); }
    }
    return { batchItemFailures: failures };
  };
}

export function createOutboxDispatcher(send) {
  return async event => {
    const failures = [];
    for (const record of event.Records || []) {
      const image = record.dynamodb?.NewImage;
      if (record.eventName !== 'INSERT' || image?.kind?.S !== 'style_job' || !isJobId(image?.jobId?.S)) continue;
      try { await send(image.jobId.S); }
      catch { failures.push({ itemIdentifier: record.dynamodb.SequenceNumber }); }
    }
    return { batchItemFailures: failures };
  };
}

let normal, recovery, outbox;
export const handler = async event => {
  normal ||= createAwsStyleDependencies({ worker: true }).then(createStyleWorker).catch(e => { normal = null; throw e; });
  return (await normal)(event);
};
export const deadLetter = async event => {
  recovery ||= createAwsStyleDependencies({ worker: true }).then(d => createStyleWorker({ ...d, deadLetter: true })).catch(e => { recovery = null; throw e; });
  return (await recovery)(event);
};
export const dispatch = async event => {
  outbox ||= createStyleDispatcher().then(createOutboxDispatcher).catch(e => { outbox = null; throw e; });
  return (await outbox)(event);
};
