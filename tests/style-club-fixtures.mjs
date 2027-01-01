import { randomUUID } from 'node:crypto';
import { ClubError, privateIdentity, styleClubSettings } from '../server/style-club-core.mjs';
import { weekOf } from '../server/style-club-campaign.mjs';

export const TIME = Date.parse('2027-01-05T16:00:00Z');
export const SECRET = 'test-only-style-club-secret-not-production-123456789';
export const settings = styleClubSettings({ STYLE_CLUB_ENABLED: 'true', STYLE_CLUB_FROM_EMAIL: 'weekly@example.test',
  STYLE_CLUB_POSTAL_ADDRESS: 'TEST FIXTURE ONLY, 100 Example Street, Example City', STYLE_CLUB_API_BASE_URL: 'https://api.example.test',
  STYLE_CLUB_SITE_URL: 'https://shop.example.test', STYLE_CLUB_TABLE: 'test-table', STYLE_CLUB_CONTACT_LIST: 'test-weekly', STYLE_CLUB_HASH_SECRET: SECRET });
export const signup = overrides => ({ email: 'reader@example.test', consent: true, breed: 'maltese', region: 'US', source: 'discover', hp: '', ...overrides });
export const clone = value => structuredClone(value);
export class MemoryClubStore {
  constructor() { this.rates = new Map(); this.tokens = new Map(); this.requests = new Map(); this.subscribers = new Map(); this.consents = []; this.campaigns = new Map(); this.weeks = new Map(); this.deliveries = new Map(); }
  async useRate({ key, limit }) { const n = this.rates.get(key) || 0; if (n >= limit) return false; this.rates.set(key, n + 1); return true; }
  async preparePending(record) {
    const old = this.requests.get(record.emailId);
    if (old && old.expiresAt > record.requestedAt && !(old.status === 'confirmed' && old.nextJoinAt <= record.requestedAt)) return false;
    this.tokens.set(record.tokenHash, { ...clone(record), pk: 'TOKEN#' + record.tokenHash, status: 'pending', mailStatus: 'claimed' });
    this.requests.set(record.emailId, { ...clone(record), status: 'pending' });
    return true;
  }
  async recordConfirmationMail(hash, messageId) { if (this.failMailCheckpoint) throw new Error('checkpoint unavailable'); Object.assign(this.tokens.get(hash), { mailStatus: 'accepted', confirmationMessageId: messageId }); }
  async reviewConfirmationMail(hash) { this.tokens.get(hash).mailStatus = 'needs_review'; }
  async claimConfirmation(hash, now) {
    const token = this.tokens.get(hash);
    if (!token) return { status: 'missing' };
    if (token.status === 'confirmed') return { status: 'confirmed' };
    if (token.expiresAt <= now) return { status: 'expired' };
    if (token.status !== 'pending' || this.requests.get(token.emailId)?.tokenHash !== hash) return { status: 'needs_review' };
    token.status = 'confirming'; token.claimId = randomUUID(); token.confirmedActionAt = now;
    this.requests.get(token.emailId).status = 'confirming';
    this.subscribers.set(token.emailId, { email: token.email, emailId: token.emailId, status: 'confirming' });
    return { status: 'claimed', record: clone(token) };
  }
  async finishConfirmation(record, now) {
    if (this.failConsentCheckpoint) throw new Error('checkpoint unavailable');
    this.tokens.get(record.tokenHash).status = 'confirmed'; this.requests.get(record.emailId).status = 'confirmed';
    this.subscribers.set(record.emailId, { email: record.email, emailId: record.emailId, status: 'confirmed', breed: record.breed, region: record.region, confirmedAt: now, consentVersion: record.consentVersion });
    this.consents.push({ ...clone(record), confirmedAt: now });
  }
  async reviewConfirmation(hash) { this.tokens.get(hash).status = 'needs_review'; }
  async getSubscriber(id) { return clone(this.subscribers.get(id) || null); }
  addSubscriber(email, region = 'US') { const id = privateIdentity('email:' + email, SECRET); this.subscribers.set(id, { email, emailId: id, status: 'confirmed', breed: 'maltese', region }); return id; }
  async registerCampaign(campaign) {
    const week = this.weeks.get(campaign.weekOf), current = this.campaigns.get(campaign.id);
    if (week && (week.id !== campaign.id || week.contentHash !== campaign.contentHash) || current && current.contentHash !== campaign.contentHash) throw new ClubError(409, 'campaign_changed', 'review');
    if (!current) this.campaigns.set(campaign.id, { ...clone(campaign), pk: 'CAMPAIGN#' + campaign.id, status: 'ready', cursor: null });
    this.weeks.set(campaign.weekOf, clone(campaign));
  }
  async claimCampaign(id, leaseOwner) { const c = this.campaigns.get(id); if (c.status !== 'ready') return null; Object.assign(c, { status: 'running', leaseOwner }); return clone(c); }
  async checkpointCampaign(campaign, cursor) { this.campaigns.get(campaign.id).cursor = cursor; }
  async releaseCampaign(campaign, { cursor, completed }) { Object.assign(this.campaigns.get(campaign.id), { cursor, status: completed ? 'completed' : 'ready', leaseOwner: null }); }
  async claimDelivery({ campaignId, contentHash, recipientId, now }) {
    const pk = `${campaignId}:${recipientId}`, old = this.deliveries.get(pk);
    if (old) return { claimed: false, record: clone(old) };
    const record = { pk, campaignId, contentHash, recipientId, status: 'sending', claimedAt: now, claimId: randomUUID() };
    this.deliveries.set(pk, record); return { claimed: true, record: clone(record) };
  }
  async finishDelivery(record, messageId) { if (this.failDeliveryCheckpoint) throw new Error('checkpoint unavailable'); Object.assign(this.deliveries.get(record.pk), { status: 'accepted', messageId }); }
  async reviewDelivery(record) { if (this.failReviewCheckpoint) throw new Error('review checkpoint unavailable'); this.deliveries.get(record.pk).status = 'needs_review'; }
}
export class MemoryClubMailer {
  constructor() { this.confirmations = []; this.campaigns = []; this.contacts = new Map(); this.confirmCalls = 0; this.pageSize = 50; }
  async sendConfirmation(request) { this.confirmations.push(clone(request)); if (this.failConfirmation) throw new Error('acceptance unknown'); return { messageId: 'confirm-' + this.confirmations.length }; }
  async confirmTopic({ email }) { this.confirmCalls++; if (this.failConfirmTopic) throw new Error('acceptance unknown'); this.contacts.set(email, optedIn(email)); }
  async getContact(email) { return clone(this.contacts.get(email) || null); }
  async listOptedIn({ nextToken }) { const all = [...this.contacts.values()], start = Number(nextToken || 0), end = start + this.pageSize; return { contacts: clone(all.slice(start, end)), nextToken: end < all.length ? String(end) : null }; }
  async sendCampaign(request) { this.campaigns.push(clone(request)); if (this.failCampaign) throw new Error('acceptance unknown'); return { messageId: 'campaign-' + this.campaigns.length }; }
  token(index = 0) { return new URL(this.confirmations[index].confirmationURL).searchParams.get('token'); }
}
export const optedIn = email => ({ EmailAddress: email, UnsubscribeAll: false, TopicPreferences: [{ TopicName: settings.topic, SubscriptionStatus: 'OPT_IN' }] });
export function catalogFixture() {
  return { feed: [{ id: 'test-coat', src: 'pd', cat: 'clothing', name: 'Test coat', pet: 'dog', colors: ['Blue'], sizes: ['S'], tags: ['raincoat'], img: 'products/test.webp' }], prices: {}, colorImages: {},
    config: { variantCatalog: { 'test-coat': { colors: ['Blue'], sizes: ['S'], variants: [{ key: 'Blue-S', colorIndex: 0, size: 'S', priceCents: 2500 }] } },
      qualityReviews: [{ productId: 'test-coat', status: 'approved', reviewedAt: new Date(TIME - 60000).toISOString(), expiresAt: new Date(TIME + 5 * 86400000).toISOString(),
        evidence: ['design', 'materials', 'service', 'brand'].map(criterion => ({ criterion, sourceType: 'primary', url: 'https://brand.example.test/product', note: 'Fixture only' })) }] } };
}
export function campaignFixture() {
  return { schemaVersion: 1, id: 'test-2027-week-01', status: 'approved', weekOf: weekOf(TIME), approvedAt: new Date(TIME - 60000).toISOString(), approvedBy: 'TEST REVIEWER',
    validFrom: new Date(TIME - 60000).toISOString(), validUntil: new Date(TIME + 2 * 86400000).toISOString(), subject: 'Test weekly styles', intro: 'A test campaign, never sent.',
    items: [{ productId: 'test-coat', variantKey: 'Blue-S', colorIndex: 0, size: 'S', priceCents: 2500, currency: 'USD', regions: ['US', 'CA'], section: 'recommended_looks',
      verifiedAt: new Date(TIME - 60000).toISOString(), expiresAt: new Date(TIME + 2 * 86400000).toISOString(), evidenceURL: 'https://brand.example.test/product' }], perks: [] };
}
export function fixture() {
  const store = new MemoryClubStore(), mailer = new MemoryClubMailer(), auditEvents = [];
  return { settings, store, mailer, hashSecret: SECRET, now: () => TIME, audit: event => auditEvents.push(event), auditEvents };
}
