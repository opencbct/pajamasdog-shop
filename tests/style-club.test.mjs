import test, { before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import { CLUB_CONFIRM_MS, CLUB_EVENT_SOURCE, CLUB_EVENT_TYPE, ClubError, createStyleClubService, normalizeEmail, styleClubSettings, tokenHash } from '../server/style-club-core.mjs';
import { dispatchWeeklyCampaign, validateCampaign } from '../server/style-club-campaign.mjs';
import { createStyleClubHandler, createWeeklyClubHandler } from '../server/style-club.mjs';
import { SesStyleClubMailer, campaignContent } from '../server/style-club-mailer.mjs';
import { DynamoStyleClubStore } from '../server/style-club-store.mjs';
import { fixture, settings, signup, TIME, SECRET, optedIn, campaignFixture, catalogFixture } from './style-club-fixtures.mjs';

before(() => {
  const blocked = () => { throw new Error('NETWORK BLOCKED IN STYLE CLUB TESTS'); };
  mock.method(globalThis, 'fetch', blocked);
  for (const target of [http, https]) { mock.method(target, 'request', blocked); mock.method(target, 'get', blocked); }
  mock.method(net, 'connect', blocked); mock.method(net, 'createConnection', blocked); mock.method(tls, 'connect', blocked);
});
after(() => mock.restoreAll());
const event = (method, path, body, headers = {}) => ({ rawPath: path, requestContext: { http: { method, sourceIp: '192.0.2.1' } }, headers, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
const scheduled = { source: CLUB_EVENT_SOURCE, 'detail-type': CLUB_EVENT_TYPE };
const send = (f, options = {}) => dispatchWeeklyCampaign({ ...f, campaign: campaignFixture(), catalogData: catalogFixture(), ...options });

test('feature stays disabled without an explicit sender, physical address, durable stores and secret', () => {
  assert.equal(settings.ready, true);
  assert.equal(styleClubSettings({}).ready, false);
  assert.equal(styleClubSettings({ STYLE_CLUB_ENABLED: 'true' }).ready, false);
  assert.equal(normalizeEmail(' Reader@Example.Test '), 'reader@example.test');
  for (const value of ['x\r\nBcc:a@example.test', 'bad..local@example.test', 'x@localhost', 'javascript:alert(1)']) assert.equal(normalizeEmail(value), null);
});

test('disabled config and the empty draft campaign perform no dependency initialization', async () => {
  let calls = 0;
  const dependencyFactory = () => { calls++; throw new Error('must not initialize'); };
  const handler = createStyleClubHandler({ env: {}, dependencyFactory });
  const config = await handler(event('GET', '/style-club/config'));
  assert.deepEqual(JSON.parse(config.body), { enabled: false, frequency: 'weekly' });
  assert.equal((await handler(event('POST', '/style-club/join', signup()))).statusCode, 503);
  const draft = JSON.parse(readFileSync(new URL('../marketing/weekly-campaign.json', import.meta.url)));
  const weekly = createWeeklyClubHandler({ dependencies: { settings }, dependencyFactory, campaignReader: () => draft, catalogReader: () => { throw new Error('must not read catalog'); } });
  assert.equal((await weekly(scheduled)).reason, 'campaign_not_approved');
  assert.equal(calls, 0);
});

test('explicit consent, real breed key, source, and email are required; honeypot sends nothing', async () => {
  const f = fixture(), service = createStyleClubService(f);
  for (const bad of [signup({ consent: false }), signup({ consent: 'true' }), signup({ breed: 'made-up' }), signup({ source: 'checkout-import' }), signup({ email: '<unsafe>@example.test' })]) {
    await assert.rejects(service.join(bad), e => e instanceof ClubError && e.status === 400);
  }
  assert.deepEqual(await service.join(signup({ hp: 'bot' })), { ok: true, status: 'pending_confirmation' });
  assert.equal(f.store.tokens.size, 0); assert.equal(f.mailer.confirmations.length, 0);
});

test('pending requests persist a token hash and consent wording; duplicate joins do not send again', async () => {
  const f = fixture();
  await createStyleClubService(f).join(signup({ email: ' Reader@Example.Test ' }), { ip: '192.0.2.1' });
  await createStyleClubService(f).join(signup(), { ip: '192.0.2.2' });
  assert.equal(f.mailer.confirmations.length, 1); assert.equal(f.store.tokens.size, 1);
  const token = f.mailer.token(), record = [...f.store.tokens.values()][0];
  assert.equal(record.tokenHash, tokenHash(token)); assert.equal(record.email, 'reader@example.test');
  assert.equal(record.consentVersion, 'weekly-style-v1'); assert.match(record.consentText, /each week/);
  assert.ok(!JSON.stringify(record).includes(token)); assert.equal(f.mailer.confirmCalls, 0);
});

test('GET confirmation is scanner-safe: a visible POST form with no storage or mail calls', async () => {
  let calls = 0;
  const handler = createStyleClubHandler({ dependencies: { settings }, dependencyFactory: () => { calls++; throw new Error('no calls'); } });
  const result = await handler({ ...event('GET', '/style-club/confirm'), queryStringParameters: { token: 'A'.repeat(43) } });
  assert.equal(result.statusCode, 200); assert.match(result.body, /method="post"/); assert.match(result.body, /Confirm weekly emails/);
  assert.doesNotMatch(result.body, /<script|http-equiv="refresh"/i); assert.equal(calls, 0);
  assert.equal(result.headers['referrer-policy'], 'no-referrer'); assert.equal(result.headers['cache-control'], 'no-store');
});

test('confirmation consumes once, records durable consent, and replay cannot resubscribe an opt-out', async () => {
  const f = fixture(), service = createStyleClubService(f);
  await service.join(signup()); const token = f.mailer.token();
  assert.deepEqual(await service.confirm(token), { ok: true, status: 'confirmed' });
  assert.equal(f.store.consents.length, 1); assert.equal(f.store.subscribers.size, 1);
  f.mailer.contacts.get('reader@example.test').UnsubscribeAll = true;
  assert.deepEqual(await service.confirm(token), { ok: true, status: 'already_confirmed' });
  assert.equal(f.mailer.confirmCalls, 1); assert.equal(f.mailer.contacts.get('reader@example.test').UnsubscribeAll, true);
});

test('expired confirmation and cross-origin POST cannot change SES preferences', async () => {
  const f = fixture(); await createStyleClubService(f).join(signup());
  await assert.rejects(createStyleClubService({ ...f, now: () => TIME + CLUB_CONFIRM_MS + 1 }).confirm(f.mailer.token()), e => e.status === 410);
  const handler = createStyleClubHandler({ dependencies: f });
  const result = await handler(event('POST', '/style-club/confirm', { token: f.mailer.token(), confirm: true }, { origin: 'https://attacker.example.test', 'content-type': 'application/json' }));
  assert.equal(result.statusCode, 403); assert.equal(f.mailer.confirmCalls, 0);
  assert.equal((await handler(event('POST', '/style-club/confirm', { token: f.mailer.token() }, { 'content-type': 'application/json' }))).statusCode, 400);
});

test('rate limits survive new service instances and bound repeated address requests', async () => {
  const f = fixture();
  for (let i = 0; i < 3; i++) await createStyleClubService(f).join(signup(), { ip: '192.0.2.' + i });
  await assert.rejects(createStyleClubService(f).join(signup(), { ip: '192.0.2.10' }), e => e.status === 429);
  assert.equal(f.mailer.confirmations.length, 1);
});

test('confirmation send ambiguity or checkpoint failure is held and never blindly resent', async () => {
  for (const failure of ['provider', 'checkpoint']) {
    const f = fixture(); if (failure === 'provider') f.mailer.failConfirmation = true; else f.store.failMailCheckpoint = true;
    const service = createStyleClubService(f);
    await service.join(signup()); await service.join(signup());
    assert.equal(f.mailer.confirmations.length, 1); assert.equal([...f.store.tokens.values()][0].mailStatus, 'needs_review');
    assert.equal(f.store.subscribers.size, 0);
  }
});

test('uncertain SES consent or consent checkpoint cannot auto-confirm or create an eligible subscriber', async () => {
  for (const failure of ['provider', 'checkpoint']) {
    const f = fixture(); await createStyleClubService(f).join(signup());
    if (failure === 'provider') f.mailer.failConfirmTopic = true; else f.store.failConsentCheckpoint = true;
    const service = createStyleClubService(f);
    await assert.rejects(service.confirm(f.mailer.token()), e => e.code === 'confirmation_review');
    await assert.rejects(service.confirm(f.mailer.token()), e => e.status === 409);
    assert.equal(f.mailer.confirmCalls, 1); assert.equal([...f.store.subscribers.values()].filter(s => s.status === 'confirmed').length, 0);
  }
});

test('campaign requires quality evidence, exact variants/prices, real arrivals, freshness and verified destinations', () => {
  const validate = (campaign, catalogData = catalogFixture()) => validateCampaign(campaign, { settings, catalogData, now: TIME });
  assert.equal(validate(campaignFixture()).items[0].variantKey, 'Blue-S');
  const mutations = [c => { c.status = 'draft'; }, c => { c.items[0].variantKey = 'Blue-XL'; }, c => { c.items[0].priceCents++; },
    c => { c.items[0].regions = ['GB']; }, c => { c.items[0].section = 'new_arrivals'; }, c => { c.items[0].expiresAt = new Date(TIME - 1).toISOString(); },
    c => { c.items[0].evidenceURL = 'javascript:alert(1)'; }, c => { c.items.push(structuredClone(c.items[0])); }];
  for (const mutate of mutations) { const c = campaignFixture(); mutate(c); assert.throws(() => validate(c), ClubError); }
  const noQuality = catalogFixture(); noQuality.config.qualityReviews = [];
  assert.throws(() => validate(campaignFixture(), noQuality), /quality approval/);
  const c = campaignFixture(); c.items[0].section = 'new_arrivals'; c.items[0].arrivedAt = new Date(TIME - 1000).toISOString();
  assert.equal(validate(c).items[0].section, 'new_arrivals');
});

test('weekly send requires explicit SES opt-in AND a durable confirmed subscriber; regional filtering is strict', async () => {
  const f = fixture();
  for (const [email, region] of [['yes@example.test', 'US'], ['uk@example.test', 'GB'], ['out@example.test', 'US'], ['default@example.test', 'US']]) { f.store.addSubscriber(email, region); f.mailer.contacts.set(email, optedIn(email)); }
  f.mailer.contacts.get('out@example.test').UnsubscribeAll = true;
  f.mailer.contacts.get('default@example.test').TopicPreferences = [];
  f.mailer.contacts.get('default@example.test').TopicDefaultPreferences = [{ TopicName: settings.topic, SubscriptionStatus: 'OPT_IN' }];
  f.mailer.contacts.set('imported@example.test', optedIn('imported@example.test'));
  const result = await send(f);
  assert.equal(result.accepted, 1); assert.deepEqual(f.mailer.campaigns.map(m => m.to), ['yes@example.test']);
  assert.match(f.mailer.campaigns[0].campaign.items[0].url, /breed=maltese/);
  assert.ok(!JSON.stringify(f.auditEvents).includes('@'));
});

test('completed campaign and concurrent invocations cannot send a sequential duplicate', async () => {
  const f = fixture(); f.store.addSubscriber('one@example.test'); f.mailer.contacts.set('one@example.test', optedIn('one@example.test'));
  await Promise.all([send(f), send(f)]); await send(f);
  assert.equal(f.mailer.campaigns.length, 1); assert.equal([...f.store.deliveries.values()][0].status, 'accepted');
  const changed = campaignFixture(); changed.id = 'another-weekly-campaign';
  await assert.rejects(send(f, { campaign: changed }), e => e.code === 'campaign_changed');
});

test('durable pagination resumes a partial page without repeating accepted recipients', async () => {
  const f = fixture();
  for (let i = 0; i < 3; i++) { const email = `reader${i}@example.test`; f.store.addSubscriber(email); f.mailer.contacts.set(email, optedIn(email)); }
  assert.equal((await send(f, { maxRecipients: 1 })).status, 'paused');
  assert.equal((await send(f, { maxRecipients: 1 })).status, 'paused');
  assert.equal((await send(f, { maxRecipients: 1 })).status, 'complete');
  assert.equal(f.mailer.campaigns.length, 3); assert.equal(new Set(f.mailer.campaigns.map(m => m.to)).size, 3);
});

test('ambiguous weekly acceptance or failed checkpoint is held; recovery advances to other recipients', async () => {
  for (const failure of ['provider', 'checkpoint']) {
    const f = fixture();
    for (const email of ['one@example.test', 'two@example.test']) { f.store.addSubscriber(email); f.mailer.contacts.set(email, optedIn(email)); }
    if (failure === 'provider') f.mailer.failCampaign = true;
    else { f.store.failDeliveryCheckpoint = true; f.store.failReviewCheckpoint = true; }
    const first = await send(f, { maxRecipients: 1 }); assert.equal(first.heldForReview, 1);
    f.mailer.failCampaign = false; f.store.failDeliveryCheckpoint = false; f.store.failReviewCheckpoint = false;
    await send(f, { maxRecipients: 1 });
    assert.deepEqual(f.mailer.campaigns.map(m => m.to), ['one@example.test', 'two@example.test']);
  }
});

function commandHarness(handle) {
  const commands = Object.fromEntries(['GetContactListCommand', 'GetContactCommand', 'CreateContactCommand', 'UpdateContactCommand', 'ListContactsCommand', 'SendEmailCommand',
    'PutCommand', 'GetCommand', 'UpdateCommand', 'TransactWriteCommand'].map(name => [name, class { constructor(input) { this.name = name; this.input = input; } }]));
  const calls = [];
  return { commands, calls, client: { async send(command) { calls.push(command); return handle(command); } } };
}
test('SES listing uses explicit topic opt-ins; marketing is single-recipient with managed unsubscribe', async () => {
  const h = commandHarness(command => command.name === 'GetContactListCommand' ? { Topics: [{ TopicName: settings.topic, DefaultSubscriptionStatus: 'OPT_OUT' }] }
    : command.name === 'ListContactsCommand' ? { Contacts: [] } : { MessageId: 'SES-test-only' });
  const mailer = new SesStyleClubMailer({ ...h, settings });
  await mailer.listOptedIn();
  const c = validateCampaign(campaignFixture(), { settings, catalogData: catalogFixture(), now: TIME });
  await mailer.sendCampaign({ to: 'reader@example.test', campaign: c, settings });
  const listing = h.calls.find(c => c.name === 'ListContactsCommand').input;
  assert.equal(listing.Filter.FilteredStatus, 'OPT_IN'); assert.equal(listing.Filter.TopicFilter.UseDefaultIfPreferenceUnavailable, false);
  const sent = h.calls.find(c => c.name === 'SendEmailCommand').input;
  assert.deepEqual(sent.Destination, { ToAddresses: ['reader@example.test'] });
  assert.deepEqual(sent.ListManagementOptions, { ContactListName: settings.contactList, TopicName: settings.topic });
  assert.equal(JSON.stringify(sent.Content).match(/\{\{amazonSESUnsubscribeUrl\}\}/g).length, 2);
});

test('new confirmation preserves other preferences and global opt-out cannot reactivate other topics', async () => {
  for (const globalOut of [false, true]) {
    const h = commandHarness(command => command.name === 'GetContactListCommand' ? { Topics: [{ TopicName: settings.topic, DefaultSubscriptionStatus: 'OPT_OUT' }] }
      : command.name === 'GetContactCommand' ? { UnsubscribeAll: globalOut, TopicPreferences: [{ TopicName: settings.topic, SubscriptionStatus: 'OPT_OUT' }, { TopicName: 'another-topic', SubscriptionStatus: 'OPT_IN' }] } : {});
    const mailer = new SesStyleClubMailer({ ...h, settings }); await mailer.confirmTopic({ email: 'reader@example.test' });
    const update = h.calls.find(c => c.name === 'UpdateContactCommand').input;
    assert.equal(update.UnsubscribeAll, false);
    assert.equal(update.TopicPreferences.find(p => p.TopicName === settings.topic).SubscriptionStatus, 'OPT_IN');
    assert.equal(update.TopicPreferences.find(p => p.TopicName === 'another-topic').SubscriptionStatus, globalOut ? 'OPT_OUT' : 'OPT_IN');
  }
});

test('unsafe SES topic configuration fails closed and confirmation messages are not marketing sends', async () => {
  const bad = commandHarness(() => ({ Topics: [{ TopicName: settings.topic, DefaultSubscriptionStatus: 'OPT_IN' }] }));
  await assert.rejects(new SesStyleClubMailer({ ...bad, settings }).listOptedIn(), /opt-out-by-default/);
  const good = commandHarness(c => c.name === 'GetContactListCommand' ? { Topics: [{ TopicName: settings.topic, DefaultSubscriptionStatus: 'OPT_OUT' }] } : { MessageId: 'test' });
  await new SesStyleClubMailer({ ...good, settings }).sendConfirmation({ to: 'reader@example.test', confirmationURL: 'https://api.example.test/style-club/confirm?token=test', settings });
  const sent = good.calls.find(c => c.name === 'SendEmailCommand').input;
  assert.equal(sent.ListManagementOptions, undefined); assert.doesNotMatch(JSON.stringify(sent.Content), /Member perks|Buy now/);
});

test('DynamoDB duplicate delivery claim is resolved with a strongly consistent read', async () => {
  const prior = { pk: 'DELIVERY#test#opaque', status: 'sending', claimId: 'previous-attempt' };
  const h = commandHarness(c => { if (c.name === 'PutCommand') { const e = new Error('existing'); e.name = 'ConditionalCheckFailedException'; throw e; } return { Item: prior }; });
  const store = new DynamoStyleClubStore({ ...h, table: 'test-table' });
  const result = await store.claimDelivery({ campaignId: 'test', contentHash: 'test', recipientId: 'opaque', now: TIME });
  assert.equal(result.claimed, false); assert.equal(result.record.status, 'sending');
  assert.equal(h.calls.find(c => c.name === 'GetCommand').input.ConsistentRead, true);
});

test('email content escapes approved text and preserves required fee disclosure', () => {
  const c = validateCampaign(campaignFixture(), { settings, catalogData: catalogFixture(), now: TIME });
  c.subject = '<Test>'; c.items[0].name = '<script>alert(1)</script>'; c.items[0].requiredFeeCents = 999;
  const content = campaignContent({ campaign: c, settings });
  assert.doesNotMatch(content.Simple.Body.Html.Data, /<script>/);
  assert.match(content.Simple.Body.Html.Data, /&lt;script&gt;/); assert.match(content.Simple.Body.Text.Data, /includes required customization/);
});
