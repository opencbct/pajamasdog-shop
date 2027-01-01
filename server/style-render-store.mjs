// AWS SDK v3 adapter. Command constructors are injected so offline tests need no SDK.
import { randomUUID } from 'node:crypto';
import { StyleError, STYLE_PACK, STYLE_MAX_FAILURES, STYLE_MAX_RESERVED } from './style-render-core.mjs';

const terminal = new Set(['succeeded', 'failed', 'needs_review']);
const conflict = e => ['ConditionalCheckFailedException', 'TransactionCanceledException'].includes(e?.name);

export class DynamoStyleStore {
  constructor({ client, commands, table }) { this.client = client; this.commands = commands; this.table = table; }
  send(name, input) { return this.client.send(new this.commands[name](name === 'TransactWriteCommand' ? input : { TableName: this.table, ...input })); }
  async get(pk) { return (await this.send('GetCommand', { Key: { pk }, ConsistentRead: true })).Item || null; }
  getJob(id) { return this.get('JOB#' + id); }
  getPack(owner) { return this.get('PACK#' + owner); }
  async ensurePack(owner, payment, now) {
    const item = { pk: 'PACK#' + owner, kind: 'style_pack_v1', owner, total: STYLE_PACK.credits,
      available: STYLE_PACK.credits, reserved: 0, spent: 0, failedCount: 0, blocked: false,
      paymentIntentId: payment.paymentIntentId, live: payment.live, createdAt: now, updatedAt: now };
    try { await this.send('PutCommand', { Item: item, ConditionExpression: 'attribute_not_exists(pk)' }); }
    catch (e) { if (!conflict(e)) throw e; }
    const existing = await this.getPack(owner);
    if (!existing || existing.total !== STYLE_PACK.credits || existing.paymentIntentId !== payment.paymentIntentId || existing.live !== payment.live) throw new StyleError(409, 'pack_mismatch', 'This picture pack needs a support review.');
    return existing;
  }
  async reserveJob({ owner, jobId, requestHash, selection, paymentIntentId, now }) {
    const job = { pk: 'JOB#' + jobId, kind: 'style_job', jobId, owner, requestHash, selection, paymentIntentId,
      status: 'queued', phase: 'pending', creditState: 'reserved', createdAt: now, updatedAt: now };
    try {
      await this.send('TransactWriteCommand', { ClientRequestToken: randomUUID(), TransactItems: [
        { Put: { TableName: this.table, Item: job, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Update: { TableName: this.table, Key: { pk: 'PACK#' + owner },
          UpdateExpression: 'SET #available = #available - :one, #reserved = #reserved + :one, updatedAt = :now',
          ConditionExpression: '#available >= :one AND #reserved < :maxReserved AND #failures < :maxFailures AND #blocked = :false',
          ExpressionAttributeNames: { '#available': 'available', '#reserved': 'reserved', '#failures': 'failedCount', '#blocked': 'blocked' },
          ExpressionAttributeValues: { ':one': 1, ':maxReserved': STYLE_MAX_RESERVED, ':maxFailures': STYLE_MAX_FAILURES, ':false': false, ':now': now } } },
      ] });
    } catch (e) {
      // Resolve ambiguous SDK/network completion through a strongly consistent read.
      // The permanent job key, not DynamoDB's short token window, provides idempotency.
      const existing = await this.getJob(jobId);
      if (existing) {
        if (existing.owner !== owner || existing.requestHash !== requestHash) throw new StyleError(409, 'request_changed', 'This request ID already belongs to another selection.');
        return { job: existing, balance: await this.getPack(owner), replayed: true };
      }
      const p = await this.getPack(owner);
      if (p?.blocked || p?.failedCount >= STYLE_MAX_FAILURES) throw new StyleError(409, 'pack_review', 'Rendering is paused for this pack after repeated failures. Returned credits are preserved; contact support.');
      if (p?.available < 1) throw new StyleError(402, 'no_credits', 'This picture pack has no unused credits.');
      if (p?.reserved >= STYLE_MAX_RESERVED) throw new StyleError(429, 'renders_pending', 'Wait for your pending pictures to finish before starting more.');
      throw new StyleError(503, 'reservation_retry', 'The request could not be confirmed. Retry with the same request ID.');
    }
    return { job, balance: await this.getPack(owner), replayed: false };
  }
  async claim(jobId, leaseOwner, now, leaseMs = 150_000) {
    try {
      const r = await this.send('UpdateCommand', { Key: { pk: 'JOB#' + jobId },
        UpdateExpression: 'SET #status = :running, leaseOwner = :lease, leaseUntil = :until, updatedAt = :now',
        ConditionExpression: '(#status = :queued OR #status = :running) AND (attribute_not_exists(leaseUntil) OR leaseUntil < :now)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':queued': 'queued', ':running': 'running', ':lease': leaseOwner, ':until': now + leaseMs, ':now': now },
        ReturnValues: 'ALL_NEW' });
      return r.Attributes;
    } catch (e) { if (conflict(e)) return null; throw e; }
  }
  async updateLeased(job, fields, now, extraCondition = '', extraValues = {}) {
    const names = { '#status': 'status' }, values = { ':running': 'running', ':lease': job.leaseOwner, ':now': now, ...extraValues };
    const sets = ['updatedAt = :now'];
    Object.entries(fields).forEach(([key, value], i) => { names['#f' + i] = key; values[':f' + i] = value; sets.push(`#f${i} = :f${i}`); });
    const r = await this.send('UpdateCommand', { Key: { pk: job.pk }, UpdateExpression: 'SET ' + sets.join(', '),
      ConditionExpression: '#status = :running AND leaseOwner = :lease' + extraCondition,
      ExpressionAttributeNames: names, ExpressionAttributeValues: values, ReturnValues: 'ALL_NEW' });
    return r.Attributes;
  }
  markStarting(job, now) { return this.updateLeased(job, { phase: 'starting' }, now, ' AND phase = :pending', { ':pending': 'pending' }); }
  recordTask(job, taskId, now) { return this.updateLeased(job, { phase: 'polling', providerTaskId: taskId }, now, ' AND phase = :starting', { ':starting': 'starting' }); }
  async release(job, now) {
    try { await this.send('UpdateCommand', { Key: { pk: job.pk }, UpdateExpression: 'SET updatedAt = :now REMOVE leaseOwner, leaseUntil',
      ConditionExpression: '#status = :running AND leaseOwner = :lease', ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':running': 'running', ':lease': job.leaseOwner, ':now': now } }); }
    catch (e) { if (!conflict(e)) throw e; }
  }
  async settle(job, outcome, now, options = {}) {
    const success = outcome.status === 'succeeded';
    const names = { '#status': 'status', '#error': 'error' };
    const values = { ':reserved': 'reserved', ':final': success ? 'spent' : 'returned', ':status': outcome.status, ':now': now };
    let set = 'SET #status = :status, creditState = :final, updatedAt = :now';
    if (success) {
      values[':key'] = outcome.resultKey; values[':expires'] = outcome.resultExpiresAt;
      set += ', resultKey = :key, resultExpiresAt = :expires';
      delete names['#error'];
    } else { values[':error'] = outcome.error; set += ', #error = :error'; }
    let condition = 'creditState = :reserved';
    if (options.expireBefore !== undefined) {
      condition += ' AND #status = :queued AND createdAt <= :cutoff';
      values[':queued'] = 'queued'; values[':cutoff'] = options.expireBefore;
    } else {
      condition += ' AND #status = :running AND leaseOwner = :lease';
      values[':running'] = 'running'; values[':lease'] = job.leaseOwner;
    }
    const packUpdate = success ? 'SET #reserved = #reserved - :one, #spent = #spent + :one, updatedAt = :now'
      : 'SET #reserved = #reserved - :one, #available = #available + :one, #failures = #failures + :one, updatedAt = :now';
    try {
      await this.send('TransactWriteCommand', { ClientRequestToken: randomUUID(), TransactItems: [
        { Update: { TableName: this.table, Key: { pk: job.pk }, UpdateExpression: set + ' REMOVE leaseOwner, leaseUntil',
          ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values } },
        { Update: { TableName: this.table, Key: { pk: 'PACK#' + job.owner }, UpdateExpression: packUpdate,
          ConditionExpression: '#reserved >= :one',
          ExpressionAttributeNames: success ? { '#reserved': 'reserved', '#spent': 'spent' } : { '#reserved': 'reserved', '#available': 'available', '#failures': 'failedCount' },
          ExpressionAttributeValues: { ':one': 1, ':now': now } } },
      ] });
    } catch (e) {
      const current = await this.getJob(job.jobId);
      if (current && terminal.has(current.status) && current.creditState !== 'reserved') return current;
      throw e;
    }
    return this.getJob(job.jobId);
  }
  succeed(job, resultKey, resultExpiresAt, now) { return this.settle(job, { status: 'succeeded', resultKey, resultExpiresAt }, now); }
  fail(job, error, now) { return this.settle(job, { status: 'failed', error }, now); }
  async expireQueued(jobId, cutoff, now) {
    const job = await this.getJob(jobId);
    if (!job || job.status !== 'queued' || job.createdAt > cutoff) return job;
    try { return await this.settle(job, { status: 'failed', error: { code: 'queue_expired', message: 'The renderer did not start in time. Your picture credit was returned.' } }, now, { expireBefore: cutoff }); }
    catch (e) { if (conflict(e)) return this.getJob(jobId); throw e; }
  }
  async review(job, error, now) {
    try {
      await this.send('TransactWriteCommand', { ClientRequestToken: randomUUID(), TransactItems: [
        { Update: { TableName: this.table, Key: { pk: job.pk },
          UpdateExpression: 'SET #status = :review, #error = :error, updatedAt = :now REMOVE leaseOwner, leaseUntil',
          ConditionExpression: '#status = :running AND leaseOwner = :lease AND creditState = :reserved',
          ExpressionAttributeNames: { '#status': 'status', '#error': 'error' },
          ExpressionAttributeValues: { ':review': 'needs_review', ':error': error, ':now': now, ':running': 'running', ':lease': job.leaseOwner, ':reserved': 'reserved' } } },
        { Update: { TableName: this.table, Key: { pk: 'PACK#' + job.owner }, UpdateExpression: 'SET #blocked = :true, updatedAt = :now', ExpressionAttributeNames: { '#blocked': 'blocked' },
          ExpressionAttributeValues: { ':true': true, ':now': now } } },
      ] });
    } catch (e) { const current = await this.getJob(job.jobId); if (current && terminal.has(current.status)) return current; throw e; }
    return this.getJob(job.jobId);
  }
}
