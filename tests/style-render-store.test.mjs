import test from 'node:test';
import assert from 'node:assert/strict';
import { DynamoStyleStore } from '../server/style-render-store.mjs';

const names = ['GetCommand', 'PutCommand', 'UpdateCommand', 'TransactWriteCommand'];
const commands = Object.fromEntries(names.map(name => [name, class { constructor(input) { this.name = name; this.input = input; } }]));
const job = { pk: 'JOB#sty_' + 'a'.repeat(40), jobId: 'sty_' + 'a'.repeat(40), owner: 'owner-fixture', requestHash: 'choice', status: 'running', creditState: 'reserved', leaseOwner: 'lease-fixture' };
const pack = { total: 30, available: 29, reserved: 1, spent: 0, failedCount: 0, blocked: false, paymentIntentId: 'pi_fixture12345678', live: false };
function adapter(reply = () => ({})) {
  const calls = [];
  const client = { send: async command => { calls.push(command); return reply(command, calls.length); } };
  return { calls, store: new DynamoStyleStore({ client, commands, table: 'style-ledger-fixture' }) };
}
const canceled = () => Object.assign(new Error('conditional conflict'), { name: 'TransactionCanceledException' });

test('Dynamo reservation atomically creates permanent idempotency record and conditionally debits pack', async () => {
  const { calls, store } = adapter(c => c.name === 'GetCommand' ? { Item: pack } : {});
  await store.reserveJob({ owner: job.owner, jobId: job.jobId, requestHash: job.requestHash, selection: { breed: 'poodle' }, paymentIntentId: pack.paymentIntentId, now: 1000 });
  const transaction = calls.find(c => c.name === 'TransactWriteCommand').input;
  assert.equal(transaction.TableName, undefined);
  assert.equal(transaction.TransactItems.length, 2);
  const [insert, debit] = transaction.TransactItems;
  assert.equal(insert.Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal(insert.Put.Item.creditState, 'reserved');
  assert.notEqual(insert.Put.Item.pk, debit.Update.Key.pk);
  assert.match(debit.Update.ConditionExpression, /#available >= :one/);
  assert.match(debit.Update.ConditionExpression, /#reserved < :maxReserved/);
  assert.match(debit.Update.ConditionExpression, /#failures < :maxFailures/);
  assert.match(debit.Update.ConditionExpression, /#blocked = :false/);
  assert.ok(calls.filter(c => c.name === 'GetCommand').every(c => c.input.ConsistentRead === true));
});

test('uncertain Dynamo transaction response resolves existing job without a second debit', async () => {
  const { calls, store } = adapter(c => {
    if (c.name === 'TransactWriteCommand') throw new Error('connection lost after commit');
    return { Item: c.input.Key.pk.startsWith('JOB#') ? job : pack };
  });
  const result = await store.reserveJob({ owner: job.owner, jobId: job.jobId, requestHash: job.requestHash, selection: {}, paymentIntentId: pack.paymentIntentId, now: 1000 });
  assert.equal(result.replayed, true); assert.equal(result.balance.available, 29);
  assert.equal(calls.filter(c => c.name === 'TransactWriteCommand').length, 1);
  await assert.rejects(store.reserveJob({ owner: job.owner, jobId: job.jobId, requestHash: 'different', now: 1000 }), e => e.code === 'request_changed');
});

test('existing pack balance cannot be reset to thirty by verification retry', async () => {
  const { calls, store } = adapter(c => { if (c.name === 'PutCommand') throw canceled(); return { Item: { ...pack, available: 4, spent: 25 } }; });
  const result = await store.ensurePack(job.owner, { paymentIntentId: pack.paymentIntentId, live: false }, 1000);
  assert.equal(result.available, 4);
  assert.equal(calls[0].input.ConditionExpression, 'attribute_not_exists(pk)');
  await assert.rejects(store.ensurePack(job.owner, { paymentIntentId: 'pi_different12345678', live: false }, 1000), e => e.code === 'pack_mismatch');
});

test('credit return is guarded by worker lease, reserved credit and atomic pack adjustment', async () => {
  const { calls, store } = adapter(c => c.name === 'GetCommand' ? { Item: { ...job, status: 'failed', creditState: 'returned' } } : {});
  await store.fail(job, { code: 'render_failed', message: 'Returned' }, 1000);
  const transaction = calls.find(c => c.name === 'TransactWriteCommand').input;
  const [settle, balance] = transaction.TransactItems.map(i => i.Update);
  assert.match(settle.ConditionExpression, /creditState = :reserved/);
  assert.match(settle.ConditionExpression, /leaseOwner = :lease/);
  assert.equal(settle.ExpressionAttributeValues[':final'], 'returned');
  assert.match(balance.UpdateExpression, /#available = #available \+ :one/);
  assert.match(balance.UpdateExpression, /#reserved = #reserved - :one/);
  assert.equal(balance.ConditionExpression, '#reserved >= :one');
});

test('duplicate terminal settlement observes committed result without another credit adjustment', async () => {
  const { calls, store } = adapter(c => { if (c.name === 'TransactWriteCommand') throw canceled(); return { Item: { ...job, status: 'failed', creditState: 'returned' } }; });
  const result = await store.fail(job, { code: 'failed' }, 1000);
  assert.equal(result.creditState, 'returned');
  assert.equal(calls.filter(c => c.name === 'TransactWriteCommand').length, 1);
  assert.equal(calls.at(-1).input.ConsistentRead, true);
});

test('unknown provider acceptance atomically blocks pack while retaining credit reservation', async () => {
  const { calls, store } = adapter(c => c.name === 'GetCommand' ? { Item: { ...job, status: 'needs_review' } } : {});
  await store.review(job, { code: 'provider_acceptance_unknown' }, 1000);
  const [pause, block] = calls.find(c => c.name === 'TransactWriteCommand').input.TransactItems.map(i => i.Update);
  assert.match(pause.ConditionExpression, /leaseOwner = :lease AND creditState = :reserved/);
  assert.equal(pause.ExpressionAttributeValues[':review'], 'needs_review');
  assert.doesNotMatch(pause.UpdateExpression, /creditState =/);
  assert.equal(block.ExpressionAttributeValues[':true'], true);
  assert.equal(block.ExpressionAttributeNames['#blocked'], 'blocked');
});
