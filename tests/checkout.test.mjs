import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.STRIPE_SECRET_KEY = 'test-only-no-network';
process.env.STRIPE_WEBHOOK_SECRET = 'test-only-webhook-signing';
process.env.CJ_API_KEY = 'test-only-no-network';
process.env.PRINTIFY_TOKEN = 'test-only-no-network';
process.env.STAGE = 'test';
const { handler } = await import('../server/checkout.mjs');
const { handler: otherWorker } = await import('../server/checkout.mjs?other-worker');
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const request = (path, body) => ({ rawPath: path, body: JSON.stringify(body), headers: {}, requestContext: { http: { method: 'POST' } } });

function webhook(s, type = 'checkout.session.completed', { age = 0, base64 = false, signatures = false } = {}) {
  const body = JSON.stringify({ id: 'evt_test', created: Math.floor(Date.now() / 1000), type, data: { object: s } });
  const t = Math.floor(Date.now() / 1000) - age;
  const sig = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  return { rawPath: '/webhook', body: base64 ? Buffer.from(body).toString('base64') : body, isBase64Encoded: base64,
    headers: { 'Stripe-Signature': `t=${t},${signatures ? 'v1=' + '0'.repeat(64) + ', ' : ''}v1=${sig}` } };
}

function fixture(t, options = {}) {
  const session = { id: 'cs_test_checkoutfixture', payment_status: 'paid', livemode: false, amount_total: 9697, currency: 'usd', payment_intent: 'pi_test',
    metadata: { item_0: 'pd-01|M|1|Blue-M', item_1: 'pf-hoodie|M|1|Black-M', name_1: 'Milo|img_test|bold|#ffffff' },
    customer_details: { email: 'buyer@example.invalid', phone: '+12025550100' },
    collected_information: { shipping_details: { name: 'Test Buyer', address: { country: 'US', state: 'CA', city: 'Test City', line1: '1 Test Street', postal_code: '90001' } } } };
  if (options.metadata) session.metadata = options.metadata;
  const state = { session, calls: [], emails: [], logs: [], cj: new Map(), pf: new Map(), creates: [], failures: new Set(), saves: 0 };
  t.mock.method(console, 'log', (...args) => state.logs.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => state.logs.push(args.join(' ')));
  globalThis.testSendEmail = async input => {
    const owner = input.Destination.ToAddresses[0] === 'orders@opencbct.com';
    if (options.mailFailOnce && !owner && !state.failures.has('mail')) { state.failures.add('mail'); throw new Error('Test mail failure'); }
    state.emails.push(input); return { MessageId: 'mock-message' };
  };
  t.after(() => { delete globalThis.testSendEmail; process.env.STAGE = 'test'; });
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url), body = init.body ? String(init.body) : '', method = init.method || 'GET';
    state.calls.push({ host: u.hostname, path: u.pathname, method, body });
    if (u.hostname === 'api.stripe.com') {
      if (u.pathname === '/v1/checkout/sessions' && method === 'POST') {
        state.creates.push(new URLSearchParams(body));
        return response({ id: session.id, url: 'https://checkout.stripe.com/c/pay/mock' });
      }
      if (u.pathname.endsWith('/line_items')) return response(options.lineFailure ? { error: { message: 'mock failure' } } : { data: [{ description: 'Test order', quantity: 1 }] }, options.lineFailure ? 503 : 200);
      if (u.pathname === '/v1/checkout/sessions/' + session.id) {
        if (method === 'POST') {
          state.saves++;
          if (options.saveFailOnce && !state.failures.has('save')) { state.failures.add('save'); return response({ error: { message: 'mock failure' } }, 503); }
          session.metadata.pd_fulfillment = new URLSearchParams(body).get('metadata[pd_fulfillment]');
        }
        return response(structuredClone(session));
      }
    }
    if (u.hostname === 'developers.cjdropshipping.com') {
      if (u.pathname.endsWith('/getAccessToken')) return response({ data: { accessToken: 'mock-token' } });
      if (u.pathname.endsWith('/createOrderV2')) {
        const b = JSON.parse(body); assert.equal(b.payType, 3); assert.equal(b.orderNumber, session.id);
        if (options.cjFailOnce && !state.failures.has('cj')) { state.failures.add('cj'); return response({ result: false, code: 1603000 }); }
        if (options.cjExisting) return response({ result: false, code: 1603003 });
        if (!state.cj.has(b.orderNumber)) state.cj.set(b.orderNumber, { orderId: 'CJTEST12345', orderAmount: 14.2, orderNum: b.orderNumber });
        if (options.cjTimeoutOnce && !state.failures.has('cj-timeout')) { state.failures.add('cj-timeout'); throw new TypeError('mock response lost after create'); }
        return response({ result: true, code: 200, data: state.cj.get(b.orderNumber) });
      }
      if (u.pathname.endsWith('/getOrderDetail')) return response({ code: 200, data: { orderId: 'CJTEST12345', orderNum: options.cjMismatch ? 'other-order' : session.id, orderStatus: options.cjExisting, orderAmount: 14.2 } });
    }
    if (u.hostname === 'api.printify.com') {
      if (u.pathname.endsWith('/uploads/images.json')) return response({ id: 'img_test' });
      if (u.pathname.endsWith('/uploads/img_test.json')) return response({ preview_url: 'https://images.example.invalid/name.png' });
      if (u.pathname.endsWith('/orders.json') && method === 'POST') {
        const b = JSON.parse(body); assert.equal(b.external_id, session.id); assert.equal(b.shipping_method, 1);
        if (options.pfFailOnce && !state.failures.has('pf')) { state.failures.add('pf'); return response({ status: 'error', code: 8103 }, 400); }
        if (state.pf.has(b.external_id)) return response({ code: 8503, order: { id: 'PFTEST12345', external_id: options.pfMismatch ? 'other-order' : b.external_id } }, 409);
        state.pf.set(b.external_id, { id: 'PFTEST12345', metadata: { shop_order_id: b.external_id }, status: 'on-hold' });
        if (options.pfTimeoutOnce && !state.failures.has('pf-timeout')) { state.failures.add('pf-timeout'); throw new TypeError('mock response lost after create'); }
        return response(state.pf.get(b.external_id));
      }
      if (u.pathname.endsWith('/orders/PFTEST12345.json')) return response(state.pf.get(session.id));
    }
    assert.fail(`Unmocked request blocked: ${method} ${u.hostname}${u.pathname}`);
  });
  return state;
}

test('checkout charges catalog prices and mandatory name fees, never client prices', async t => {
  const f = fixture(t);
  const r = await handler(request('/checkout', { items: [
    { id: 'pd-01', size: 'M', qty: 1, price: 1 },
    { id: 'pf-hoodie', size: 'M', custom: { name: 'Milo' }, design: 'data:image/png;base64,dGVzdA==' }
  ] }));
  assert.equal(r.statusCode, 200); assert.equal(JSON.parse(r.body).id, f.session.id);
  const form = f.creates[0];
  assert.deepEqual([0, 1, 2].map(i => form.get(`line_items[${i}][price_data][unit_amount]`)), ['2699', '5999', '999']);
  assert.equal(form.get('metadata[item_1]'), 'pf-hoodie|M|1|Black-M');
  assert.equal(form.get('metadata[name_1]'), 'Milo|img_test||');
  assert.equal(f.cj.size + f.pf.size + f.emails.length, 0);
});

test('invalid carts, malformed JSON, sizes and missing names never create checkout', async t => {
  const f = fixture(t);
  for (const body of [null, {}, { items: {} }, { items: [] }, { items: [null] }, { items: [{ id: 'missing' }] }, { items: [{ id: 'pd-01', size: 'bad' }] }, { items: Array(21).fill({ id: 'pd-01', size: 'M' }) }, { items: [{ id: 'pf-tag' }] }]) {
    assert.equal((await handler(request('/checkout', body))).statusCode, 400);
  }
  assert.equal((await handler({ rawPath: '/checkout', body: '{' })).statusCode, 400);
  assert.equal(f.creates.length, 0);
});

test('catalog checkout metadata flows through a signed paid event to both suppliers and verification', async t => {
  const f = fixture(t);
  const custom = { name: 'Milo', font: 'bold', color: '#ffffff' }, design = 'data:image/png;base64,dGVzdA==';
  assert.equal((await handler(request('/checkout', { items: [line('pd-01', 'M'),
    { ...line('pf-hoodie', 'M'), custom, design }, { ...line('pf-bandana', 'M'), custom, design }, { ...line('pf-tag', ''), custom, design }
  ] }))).statusCode, 200);
  const form = f.creates[0];
  f.session.metadata = Object.fromEntries([...form].filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
  f.session.amount_total = [0, 1, 2, 3, 4, 5, 6].reduce((sum, i) => sum + Number(form.get(`line_items[${i}][price_data][unit_amount]`)), 0);
  assert.equal(f.session.amount_total, 15493);
  assert.deepEqual(Object.keys(f.session.metadata).filter(k => k.startsWith('item_')), ['item_0', 'item_1', 'item_3', 'item_5']);
  assert.equal((await handler(webhook(f.session))).statusCode, 200);
  const pfOrder = JSON.parse(f.calls.find(c => c.path.endsWith('/orders.json')).body);
  assert.equal(pfOrder.line_items.length, 3); assert.equal(f.cj.size, 1); assert.equal(f.pf.size, 1);
  const verified = await handler({ rawPath: '/order-verify', rawQueryString: 's=' + f.session.id });
  assert.deepEqual(JSON.parse(verified.body), { ok: true });
  function line(id, size) { return { id, size, qty: 1, c: 0 }; }
});

test('forged and stale webhooks cannot contact providers', async t => {
  const f = fixture(t);
  const forged = webhook(f.session); forged.body = forged.body.replace('paid', 'unpaid');
  assert.equal((await handler(forged)).statusCode, 400);
  assert.equal((await handler(webhook(f.session, undefined, { age: 600 }))).statusCode, 400);
  assert.equal(f.calls.length, 0);
});

test('rotated signatures, case-insensitive header and base64 preserve raw verification', async t => {
  const f = fixture(t);
  assert.equal((await handler(webhook(f.session, undefined, { base64: true, signatures: true }))).statusCode, 200);
  assert.equal(f.cj.size, 1); assert.equal(f.pf.size, 1);
});

test('unpaid, packs, unrelated events and live-stage test sessions do not fulfill', async t => {
  const f = fixture(t);
  for (const s of [{ ...f.session, payment_status: 'unpaid' }, { ...f.session, metadata: { kind: 'pack' } }]) assert.equal((await handler(webhook(s))).statusCode, 200);
  assert.equal((await handler(webhook(f.session, 'payment_intent.succeeded'))).statusCode, 200);
  process.env.STAGE = 'live';
  assert.equal((await handler(webhook(f.session))).statusCode, 200);
  assert.equal(f.cj.size + f.pf.size + f.emails.length, 0);
});

test('async success fetches current paid state and creates supplier orders, not delivery', async t => {
  const f = fixture(t);
  assert.equal((await handler(webhook(f.session, 'checkout.session.async_payment_succeeded'))).statusCode, 200);
  const state = JSON.parse(f.session.metadata.pd_fulfillment);
  assert.equal(state.done, true); assert.equal(state.owner, true); assert.equal(state.buyer, true);
  assert.equal(f.emails.length, 2);
  assert.ok(f.logs.some(l => l.startsWith('PAID_ORDER ')));
  assert.ok(f.logs.some(l => l.startsWith('SUPPLIER_ORDERS_CREATED ')));
  assert.ok(f.logs.every(l => !l.includes(f.session.id) && !l.includes('buyer@example') && !l.includes('Test Street')));
  assert.ok(f.calls.every(c => !/payBalance|send_to_production|confirmOrder/.test(c.path)));
});

test('webhook snapshot marked paid cannot fulfill a currently unpaid Stripe session', async t => {
  const f = fixture(t); const event = webhook(f.session); f.session.payment_status = 'unpaid';
  assert.equal((await handler(event)).statusCode, 200);
  assert.equal(f.cj.size + f.pf.size + f.emails.length, 0);
});

test('sequential replay after a Lambda restart skips supplier orders and messages', async t => {
  const f = fixture(t); const event = webhook(f.session);
  assert.equal((await handler(event)).statusCode, 200);
  assert.equal((await otherWorker(event)).statusCode, 200);
  assert.equal(f.calls.filter(c => c.path.endsWith('/createOrderV2')).length, 1);
  assert.equal(f.calls.filter(c => c.path.endsWith('/orders.json')).length, 1);
  assert.equal(f.emails.length, 2);
});

test('a completed order replay does not depend on a product remaining in the current catalog', async t => {
  const f = fixture(t, { metadata: { item_0: 'retired-product||1|', pd_fulfillment: '{"done":true}' } });
  assert.equal((await handler(webhook(f.session))).statusCode, 200);
  assert.equal(f.cj.size + f.pf.size + f.emails.length, 0);
});

test('concurrent calls in one Lambda coalesce', async t => {
  const f = fixture(t); const event = webhook(f.session);
  const results = await Promise.all([handler(event), handler(event), handler(event)]);
  assert.ok(results.every(r => r.statusCode === 200));
  assert.equal(f.cj.size, 1); assert.equal(f.pf.size, 1); assert.equal(f.emails.length, 2);
});

test('separate Lambda instances keep one supplier order via stable provider IDs', async t => {
  const f = fixture(t); const event = webhook(f.session);
  const results = await Promise.all([handler(event), otherWorker(event)]);
  assert.ok(results.every(r => r.statusCode === 200));
  assert.equal(f.cj.size, 1); assert.equal(f.pf.size, 1);
  // SES and metadata cannot be committed atomically; duplicate mail remains possible.
  assert.ok(f.emails.length >= 2 && f.emails.length <= 4);
});

for (const option of ['cjFailOnce', 'pfFailOnce', 'cjTimeoutOnce', 'pfTimeoutOnce', 'saveFailOnce']) {
  test(`${option}: retryable failure then recovery without another supplier order`, async t => {
    const f = fixture(t, { [option]: true }); const event = webhook(f.session);
    assert.equal((await handler(event)).statusCode, 500);
    assert.equal(f.emails.length, 0);
    assert.equal((await otherWorker(event)).statusCode, 200);
    assert.equal(f.cj.size, 1); assert.equal(f.pf.size, 1); assert.equal(f.emails.length, 2);
    assert.equal(JSON.parse(f.session.metadata.pd_fulfillment).done, true);
  });
}

test('Printify duplicate response must belong to the same checkout', async t => {
  const f = fixture(t, { pfTimeoutOnce: true, pfMismatch: true }); const event = webhook(f.session);
  assert.equal((await handler(event)).statusCode, 500);
  assert.equal((await handler(event)).statusCode, 500);
  assert.equal(f.pf.size, 1); assert.equal(f.emails.length, 0);
});

for (const status of ['SHIPPED', 'CANCELLED']) {
  test(`existing CJ ${status} order is looked up before acknowledging a replay`, async t => {
    const f = fixture(t, { cjExisting: status, metadata: { item_0: 'pd-01|M|1|Blue-M' } });
    assert.equal((await handler(webhook(f.session))).statusCode, status === 'SHIPPED' ? 200 : 500);
    assert.ok(f.calls.some(c => c.path.endsWith('/getOrderDetail')));
    assert.equal(f.emails.length, status === 'SHIPPED' ? 2 : 0);
  });
}

test('buyer mail retry preserves owner mail and both supplier checkpoints', async t => {
  const f = fixture(t, { mailFailOnce: true }); const event = webhook(f.session);
  assert.equal((await handler(event)).statusCode, 500);
  assert.equal(f.emails.length, 1); assert.equal(JSON.parse(f.session.metadata.pd_fulfillment).owner, true);
  assert.equal((await otherWorker(event)).statusCode, 200);
  assert.equal(f.emails.length, 2);
  assert.equal(f.calls.filter(c => c.path.endsWith('/createOrderV2')).length, 1);
});

test('Printify-only owner notice does not report a CJ failure', async t => {
  const f = fixture(t, { metadata: { item_0: 'pf-tag||1|Circle Black', name_0: 'Milo|img_test|bold|#000000' } });
  assert.equal((await handler(webhook(f.session))).statusCode, 200);
  assert.equal(f.cj.size, 0); assert.equal(f.pf.size, 1);
  assert.match(f.emails[0].Content.Simple.Subject.Data, /Printify/);
  assert.doesNotMatch(f.emails[0].Content.Simple.Body.Html.Data, /CJ 주문 생성 실패|CJ 실패/);
  assert.doesNotMatch(f.emails[1].Content.Simple.Body.Html.Data, /It leaves our partner warehouse/);
  assert.match(f.emails[1].Content.Simple.Body.Html.Data, /tracking number when your parcel ships/);
});

test('missing paid artwork remains retryable', async t => {
  const f = fixture(t, { metadata: { item_0: 'pf-tag||1|Circle Black' } });
  assert.equal((await handler(webhook(f.session))).statusCode, 500);
  assert.equal(f.pf.size + f.emails.length, 0);
});

test('unavailable Stripe line items cannot silently send an empty confirmation', async t => {
  const f = fixture(t, { lineFailure: true });
  assert.equal((await handler(webhook(f.session))).statusCode, 500);
  assert.equal(f.emails.length, 0);
  assert.equal(JSON.parse(f.session.metadata.pd_fulfillment).done, undefined);
});

test('order verification discloses no customer details and rejects unpaid/pack sessions', async t => {
  const f = fixture(t);
  const verify = () => handler({ rawPath: '/order-verify', rawQueryString: 's=' + f.session.id });
  assert.deepEqual(JSON.parse((await verify()).body), { ok: true });
  f.session.payment_status = 'unpaid'; assert.deepEqual(JSON.parse((await verify()).body), { ok: false });
  f.session.payment_status = 'paid'; f.session.metadata.kind = 'pack'; assert.deepEqual(JSON.parse((await verify()).body), { ok: false });
  assert.equal((await handler({ rawPath: '/order-verify', rawQueryString: 's=invalid' })).statusCode, 400);
  assert.equal(f.cj.size + f.pf.size + f.emails.length, 0);
});
