import test from 'node:test';
import assert from 'node:assert/strict';

process.env.STRIPE_SECRET_KEY = 'test-only-no-network';
process.env.PRINTIFY_TOKEN = 'test-only-no-network';
process.env.PRINTIFY_SHOP = 'test-shop';
process.env.CJ_API_KEY = 'test-only-no-network';
process.env.STAGE = 'live';
const { sendPrintifyTracking, sendTracking, safeTrackingUrl, trackingMail } = await import('../server/tracking.mjs');
const { sendPrintifyTracking: otherWorker } = await import('../server/tracking.mjs?other-worker');
const { handler } = await import('../server/checkout.mjs');
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

function orderFixture(label = 'A') {
  const id = 'pf_order_' + label, sid = 'cs_live_order' + label;
  const order = { id, status: 'partially-fulfilled', metadata: { shop_order_id: sid },
    line_items: [{ id: 'line-hoodie', quantity: 1, metadata: { title: 'Printed hoodie' } }, { id: 'line-tag', quantity: 1, metadata: { title: 'Engraved tag' } }],
    shipments: [{ carrier: 'USPS', number: 'PF-' + label + '-1', url: 'https://carrier.example.invalid/parcel1', line_item_ids: ['line-hoodie'] }] };
  const session = { id: sid, payment_status: 'paid', livemode: true, amount_total: 9796, currency: 'usd',
    metadata: { item_0: 'pf-hoodie|M|1|Black-M', item_2: 'pd-01|M|1|Blue-M', pd_fulfillment: JSON.stringify({ pf: { id }, done: true }) },
    customer_details: { email: `buyer${label}@example.invalid`, name: 'Fixture Buyer' },
    collected_information: { shipping_details: { name: 'Fixture Buyer', address: { country: 'US' } } },
    payment_intent: { id: 'pi_order' + label, latest_charge: { id: 'ch_order' + label, refunded: false, amount_refunded: 0 }, metadata: { tracking_sent: 'CJ-PREVIOUS' } } };
  return { order, session };
}

function fixture(t) {
  const a = orderFixture();
  const f = { orders: [a.order], sessions: new Map([[a.session.id, a.session]]), session: a.session,
    calls: [], emails: [], logs: [], cjOrders: [], cjAuthFail: false, pfListFail: false, stripeFail: false, checkpointFailures: 0, emailFailures: new Set() };
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => f.logs.push(args.join(' ')));
  globalThis.testSendEmail = async input => {
    const email = input.Destination.ToAddresses[0];
    if (f.emailFailures.has(email)) throw new Error('Mock SES unavailable');
    f.emails.push(input); return { MessageId: 'mock-email' };
  };
  t.after(() => { delete globalThis.testSendEmail; process.env.PRINTIFY_TOKEN = 'test-only-no-network'; });
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url), method = init.method || 'GET';
    f.calls.push({ url: u.href, path: u.pathname, method, body: init.body ? String(init.body) : '' });
    if (u.hostname === 'api.printify.com') {
      assert.equal(method, 'GET'); assert.equal(u.pathname, '/v1/shops/test-shop/orders.json');
      assert.equal(u.searchParams.get('limit'), '50');
      if (f.pfListFail) return response({ status: 'error' }, 503);
      if (f.pageData) return response(f.pageData(u.searchParams));
      return response({ data: f.orders.filter(o => o.status === u.searchParams.get('status')), next_page_url: null });
    }
    if (u.hostname === 'api.stripe.com') {
      if (f.stripeFail) return response({ error: { message: 'Mock Stripe unavailable' } }, 503);
      if (u.pathname.endsWith('/line_items')) return response({ data: [{ description: 'Order summary item', quantity: 1 }] });
      const sid = u.pathname.match(/^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)$/)?.[1];
      if (sid) return response(structuredClone(f.sessions.get(sid) || { error: { message: 'Mock session not found' } }));
      const pid = u.pathname.match(/^\/v1\/payment_intents\/(pi_[A-Za-z0-9_]+)$/)?.[1];
      if (pid && method === 'POST') {
        const pi = [...f.sessions.values()].find(s => s.payment_intent.id === pid)?.payment_intent;
        assert.ok(pi);
        if (f.checkpointFailures > 0) { f.checkpointFailures--; return response({ error: { message: 'Mock checkpoint failure' } }, 503); }
        for (const [key, value] of new URLSearchParams(init.body)) {
          assert.ok(['metadata[tracking_sent]', 'metadata[pf_tracking_sent]'].includes(key));
          pi.metadata[key.slice(9, -1)] = value;
        }
        return response(structuredClone(pi));
      }
    }
    if (u.hostname === 'developers.cjdropshipping.com') {
      if (u.pathname.endsWith('/getAccessToken')) return response(f.cjAuthFail ? {} : { data: { accessToken: 'mock-token' } }, f.cjAuthFail ? 503 : 200);
      if (u.pathname.endsWith('/shopping/order/list')) return response({ data: { list: f.cjOrders } });
    }
    assert.fail(`Unmocked request blocked: ${method} ${u.hostname}${u.pathname}`);
  });
  return f;
}

test('verified Printify shipment sends only its parcel items and records an independent checkpoint', async t => {
  const f = fixture(t); const done = await sendPrintifyTracking();
  assert.equal(done.length, 1); assert.equal(f.emails.length, 1);
  const mail = f.emails[0].Content.Simple;
  assert.match(mail.Body.Html.Data, /Items linked to this tracking number/);
  assert.match(mail.Body.Text.Data, /Printed hoodie/); assert.doesNotMatch(mail.Body.Text.Data, /Engraved tag|Order summary item/);
  assert.match(mail.Body.Text.Data, /Other items may arrive separately/);
  assert.doesNotMatch(mail.Body.Text.Data, /7–12|7–15|partner warehouse|whole order/);
  assert.equal(f.emails[0].Destination.ToAddresses[0], 'buyerA@example.invalid');
  assert.equal(f.session.payment_intent.metadata.tracking_sent, 'CJ-PREVIOUS');
  assert.equal(JSON.parse(f.session.payment_intent.metadata.pf_tracking_sent).length, 1);
  assert.ok(f.calls.filter(c => c.url.includes('api.printify.com')).every(c => c.method === 'GET'));
  assert.ok(f.logs.every(l => !l.includes('buyerA@') && !l.includes(f.session.id) && !l.includes('Fixture Buyer')));
});

test('sequential replay, duplicate provider rows and carrier case changes do not resend', async t => {
  const f = fixture(t); f.orders[0].shipments.push({ ...f.orders[0].shipments[0], carrier: 'usps' });
  assert.equal((await sendPrintifyTracking()).length, 1);
  assert.equal((await otherWorker()).length, 0);
  assert.equal(f.emails.length, 1);
});

test('split parcels and a later replacement get distinct tracking notices', async t => {
  const f = fixture(t);
  await sendPrintifyTracking();
  f.orders[0].shipments.push({ carrier: 'UPS', number: 'PF-A-2', url: 'https://carrier.example.invalid/parcel2', line_item_ids: ['line-tag'] });
  assert.equal((await sendPrintifyTracking()).length, 1);
  assert.match(f.emails[1].Content.Simple.Body.Text.Data, /Engraved tag/);
  assert.doesNotMatch(f.emails[1].Content.Simple.Body.Text.Data, /Printed hoodie/);
  f.orders[0].shipments.push({ carrier: 'UPS', number: 'PF-A-REPLACEMENT', line_item_ids: ['line-tag'] });
  assert.equal((await sendPrintifyTracking()).length, 1);
  assert.equal(JSON.parse(f.session.payment_intent.metadata.pf_tracking_sent).length, 3);
});

for (const [name, mutate] of [
  ['unpaid', f => { f.session.payment_status = 'unpaid'; }],
  ['test mode', f => { f.session.livemode = false; }],
  ['different session', f => { f.session.id = 'cs_live_another'; }],
  ['missing order checkpoint', f => { delete f.session.metadata.pd_fulfillment; }],
  ['different supplier order', f => { f.session.metadata.pd_fulfillment = '{"pf":{"id":"another"}}'; }],
  ['full refund', f => { f.session.payment_intent.latest_charge.refunded = true; }],
  ['partial refund', f => { f.session.payment_intent.latest_charge.amount_refunded = 100; }],
  ['missing buyer email', f => { delete f.session.customer_details.email; }]
]) {
  test(`${name} cannot send or checkpoint a new Printify tracking email`, async t => {
    const f = fixture(t); mutate(f);
    assert.deepEqual(await sendPrintifyTracking(), []);
    assert.equal(f.emails.length, 0); assert.ok(f.calls.every(c => c.method !== 'POST'));
    assert.ok(f.logs.some(l => l.includes('PRINTIFY_TRACKING_REVIEW')));
  });
}

test('pending, cancelled, foreign and test-session supplier orders never send tracking', async t => {
  const f = fixture(t);
  for (const status of ['on-hold', 'in-production', 'canceled']) { f.orders[0].status = status; assert.deepEqual(await sendPrintifyTracking(), []); }
  f.orders[0].status = 'fulfilled';
  for (const sid of ['cs_test_example', 'shopify-order', '']) { f.orders[0].metadata.shop_order_id = sid; assert.deepEqual(await sendPrintifyTracking(), []); }
  assert.equal(f.emails.length, 0); assert.ok(f.calls.every(c => !c.url.includes('api.stripe.com')));
});

test('unsafe or missing tracking URLs produce carrier/number text without a tracking link', async t => {
  const f = fixture(t); f.orders[0].shipments[0].url = 'javascript:alert(1)';
  delete f.orders[0].shipments[0].line_item_ids;
  await sendPrintifyTracking();
  const mail = f.emails[0].Content.Simple;
  assert.doesNotMatch(mail.Body.Html.Data, /javascript:|Track my package|Items linked to this tracking number/);
  assert.match(mail.Body.Text.Data, /Carrier: USPS/); assert.match(mail.Body.Text.Data, /Tracking number: PF-A-1/);
  assert.doesNotMatch(mail.Body.Text.Data, /Printed hoodie|Engraved tag/);
});

test('shared URL validation accepts HTTPS and rejects executable, HTTP and credential URLs', () => {
  for (const value of ['javascript:alert(1)', 'data:text/html,x', 'http://carrier.example/1', 'https://name:secret@carrier.example/1', 'bad', null]) assert.equal(safeTrackingUrl(value), '');
  assert.equal(safeTrackingUrl('https://carrier.example/1?q=a&b=c'), 'https://carrier.example/1?q=a&b=c');
  assert.doesNotMatch(trackingMail({ name: 'Test', items: [], track: '123', url: 'javascript:alert(1)', country: 'US' }).html, /javascript:/);
});

test('SES failure leaves its checkpoint empty but does not block another order', async t => {
  const f = fixture(t), b = orderFixture('B'); f.orders.push(b.order); f.sessions.set(b.session.id, b.session);
  f.emailFailures.add('buyerA@example.invalid');
  await assert.rejects(sendPrintifyTracking(), /incomplete/);
  assert.equal(f.session.payment_intent.metadata.pf_tracking_sent, undefined);
  assert.equal(JSON.parse(b.session.payment_intent.metadata.pf_tracking_sent).length, 1);
  f.emailFailures.clear(); await sendPrintifyTracking();
  assert.equal(f.emails.length, 2);
});

test('checkpoint failure after SES delivery is retryable and documents the duplicate-mail boundary', async t => {
  const f = fixture(t); f.checkpointFailures = 1;
  await assert.rejects(sendPrintifyTracking(), /incomplete/);
  assert.equal(f.emails.length, 1); assert.equal(f.session.payment_intent.metadata.pf_tracking_sent, undefined);
  await sendPrintifyTracking(); assert.equal(f.emails.length, 2);
  assert.equal(JSON.parse(f.session.payment_intent.metadata.pf_tracking_sent).length, 1);
});

test('API failure, missing charge details and a full checkpoint do not become silent success', async t => {
  const f = fixture(t); f.pfListFail = true;
  await assert.rejects(sendPrintifyTracking(), /incomplete/); f.pfListFail = false;
  f.stripeFail = true; await assert.rejects(sendPrintifyTracking(), /incomplete/); f.stripeFail = false;
  delete f.session.payment_intent.latest_charge.id; await assert.rejects(sendPrintifyTracking(), /incomplete/);
  f.session.payment_intent.latest_charge.id = 'ch_mock';
  f.session.payment_intent.metadata.pf_tracking_sent = JSON.stringify(Array.from({ length: 26 }, (_, i) => i.toString(36).padStart(16, '0')));
  await assert.rejects(sendPrintifyTracking(), /incomplete/); assert.equal(f.emails.length, 0);
});

test('pagination is followed on the fixed provider host and completed checkpoints survive a later page failure', async t => {
  const f = fixture(t);
  f.pageData = q => q.get('status') === 'fulfilled' ? { data: [], next_page_url: null }
    : { data: [f.orders[0]], next_page_url: 'https://untrusted.example.invalid/ignored' };
  await assert.rejects(sendPrintifyTracking(), /incomplete/);
  assert.equal(f.emails.length, 1); assert.equal(JSON.parse(f.session.payment_intent.metadata.pf_tracking_sent).length, 1);
  assert.equal(f.calls.filter(c => c.url.includes('status=partially-fulfilled')).length, 10);
  assert.ok(f.calls.every(c => !c.url.includes('untrusted.example')));
});

test('same-process tracking runs coalesce; separate workers can still duplicate mail', async t => {
  const f = fixture(t);
  await Promise.all([sendPrintifyTracking(), sendPrintifyTracking()]); assert.equal(f.emails.length, 1);
  delete f.session.payment_intent.metadata.pf_tracking_sent; f.emails.length = 0;
  await Promise.all([sendPrintifyTracking(), otherWorker()]);
  assert.ok(f.emails.length >= 1 && f.emails.length <= 2);
});

test('CJ tracking retains its existing marker and uses a safe HTTPS fallback', async t => {
  const f = fixture(t); f.cjOrders = [{ orderNum: f.session.id, orderStatus: 'SHIPPED', trackNumber: 'CJ-NEW', trackingUrl: 'javascript:alert(1)' }];
  assert.equal((await sendTracking('mock-token')).length, 1);
  assert.equal(f.session.payment_intent.metadata.tracking_sent, 'CJ-NEW');
  assert.equal(f.session.payment_intent.metadata.pf_tracking_sent, undefined);
  const mail = f.emails[0].Content.Simple.Body;
  assert.match(mail.Html.Data, /https:\/\/t\.17track\.net/); assert.doesNotMatch(mail.Html.Data, /javascript:/);
  assert.match(mail.Text.Data, /Order summary — items may arrive separately/);
});

test('CJ failure does not block Printify progress and a scheduled retry preserves it', async t => {
  const f = fixture(t); f.cjAuthFail = true;
  await assert.rejects(handler({ source: 'aws.events' }), /Scheduled tracking incomplete/);
  assert.equal(f.emails.length, 1); assert.equal(JSON.parse(f.session.payment_intent.metadata.pf_tracking_sent).length, 1);
  f.cjAuthFail = false;
  assert.deepEqual(await handler({ source: 'aws.events' }), { ok: true, sent: 0 });
  assert.equal(f.emails.length, 1);
});

test('Printify failure does not undo CJ tracking completion', async t => {
  const f = fixture(t); f.pfListFail = true;
  f.cjOrders = [{ orderNum: f.session.id, orderStatus: 'SHIPPED', trackNumber: 'CJ-NEW' }];
  await assert.rejects(handler({ source: 'aws.events' }), /Scheduled tracking incomplete/);
  assert.equal(f.session.payment_intent.metadata.tracking_sent, 'CJ-NEW'); assert.equal(f.emails.length, 1);
  f.pfListFail = false;
  assert.deepEqual(await handler({ source: 'aws.events' }), { ok: true, sent: 1 });
  assert.equal(f.emails.length, 2); assert.equal(f.session.payment_intent.metadata.tracking_sent, 'CJ-NEW');
});

test('a deployment without an existing Printify token leaves the CJ-only configuration usable', async t => {
  const f = fixture(t); delete process.env.PRINTIFY_TOKEN;
  assert.deepEqual(await sendPrintifyTracking(), []); assert.equal(f.calls.length, 0);
});

test('a multi-unit order line split between parcels never claims all units shipped in one parcel', async t => {
  const f = fixture(t); f.orders[0].line_items[0].quantity = 3;
  f.orders[0].shipments.push({ carrier: 'USPS', number: 'PF-A-SPLIT', line_item_ids: ['line-hoodie'] });
  await sendPrintifyTracking(); assert.equal(f.emails.length, 2);
  for (const mail of f.emails) {
    assert.match(mail.Content.Simple.Body.Text.Data, /Items linked to this tracking number/);
    assert.match(mail.Content.Simple.Body.Text.Data, /Printed hoodie/);
    assert.doesNotMatch(mail.Content.Simple.Body.Text.Data, /Printed hoodie x|Engraved tag/);
    assert.doesNotMatch(mail.Content.Simple.Body.Html.Data, /× 3|× undefined/);
  }
});

test('missing or malformed supplier order IDs cannot match a missing Stripe checkpoint', async t => {
  const f = fixture(t); delete f.session.metadata.pd_fulfillment;
  for (const id of [undefined, null, '', ' ', 123]) {
    f.orders[0].id = id;
    assert.deepEqual(await sendPrintifyTracking(), []);
  }
  assert.equal(f.emails.length, 0);
  assert.ok(f.calls.every(c => !c.url.includes('api.stripe.com')));
  assert.ok(f.logs.some(l => l.includes('supplier_order_id_missing')));
});
