// Double opt-in only. This module has no network or AWS dependency.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { DOG_BREEDS } from '../style-core.mjs';

export const CLUB_CONSENT_VERSION = 'weekly-style-v1';
export const CLUB_CONSENT_TEXT = 'I agree to receive one PajamasDog email each week with new arrivals, recommended looks, and member perks. I can unsubscribe at any time.';
export const CLUB_CONFIRM_MS = 24 * 60 * 60 * 1000;
export const CLUB_PENDING_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CLUB_EVENT_TYPE = 'PajamasDog Weekly Style Club';
export const CLUB_EVENT_SOURCE = 'pajamasdog.style-club';
const breeds = new Set(DOG_BREEDS.map(b => b.id));
const DAY = 86_400_000;
const pendingResult = () => ({ ok: true, status: 'pending_confirmation' });

export class ClubError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || /[\s<>\r\n\u0000-\u001f]/.test(email)) return null;
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0] || parts[0].length > 64 || parts[0].startsWith('.') || parts[0].endsWith('.') || parts[0].includes('..')) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(parts[0])) return null;
  const labels = parts[1].split('.');
  if (labels.length < 2 || labels.some(x => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))) return null;
  return email;
}

export function httpsURL(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.hash ? u : null;
  } catch { return null; }
}

export function styleClubSettings(env = process.env) {
  const site = httpsURL(env.STYLE_CLUB_SITE_URL || env.SITE_URL || 'https://pajamasdog.com');
  const api = httpsURL(env.STYLE_CLUB_API_BASE_URL);
  const from = normalizeEmail(env.STYLE_CLUB_FROM_EMAIL);
  const address = String(env.STYLE_CLUB_POSTAL_ADDRESS || '').trim();
  const name = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : '';
  const contactList = name(env.STYLE_CLUB_CONTACT_LIST);
  const topic = name(env.STYLE_CLUB_TOPIC || 'weekly-style');
  const table = String(env.STYLE_CLUB_TABLE || '').trim();
  const secretConfigured = (typeof env.STYLE_CLUB_HASH_SECRET === 'string' && env.STYLE_CLUB_HASH_SECRET.length >= 32)
    || /^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:\d{12}:secret:/.test(env.STYLE_CLUB_HASH_SECRET_ARN || '');
  const enabled = env.STYLE_CLUB_ENABLED === 'true';
  const configured = !!(site && api && site.pathname === '/' && api.pathname === '/' && !site.search && !api.search
    && from && address.length >= 12 && address.length <= 500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(address)
    && table && contactList && topic && secretConfigured);
  return { enabled, configured, ready: enabled && configured, frequency: 'weekly', site: site?.origin || '',
    api: api?.origin || '', from: from || '', postalAddress: address, contactList, topic, table,
    configurationSet: String(env.STYLE_CLUB_SES_CONFIGURATION_SET || '').trim(),
    reason: !enabled ? 'disabled' : !configured ? 'not_configured' : null };
}

export const publicClubConfig = settings => ({ enabled: settings.ready === true, frequency: 'weekly' });
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const validToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
export function privateIdentity(value, secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new ClubError(503, 'not_configured', 'Weekly email signup is not available yet.');
  return createHmac('sha256', secret).update(value).digest('hex');
}
export const explicitlyOptedIn = (contact, topic) => !!contact && contact.UnsubscribeAll !== true
  && contact.TopicPreferences?.some(p => p.TopicName === topic && p.SubscriptionStatus === 'OPT_IN') === true;

export function createStyleClubService({ settings, store, mailer, hashSecret, now = Date.now,
  makeToken = () => randomBytes(32).toString('base64url'), audit = () => {} }) {
  const requireReady = () => { if (!settings.ready) throw new ClubError(503, 'signup_unavailable', 'Weekly email signup is not available yet.'); };
  async function rate(kind, identity, period, limit, time) {
    const bucket = Math.floor(time / period);
    const key = `RATE#${kind}#${bucket}#${privateIdentity(identity, hashSecret)}`;
    const allowed = await store.useRate({ key, limit, ttl: Math.ceil(((bucket + 1) * period + DAY) / 1000), now: time });
    if (!allowed) throw new ClubError(429, 'try_later', 'Please wait before trying again.');
  }
  async function join(input, { ip = 'unknown' } = {}) {
    requireReady();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ClubError(400, 'invalid_request', 'Enter an email address and choose the consent checkbox.');
    // A filled honeypot has the same public response but causes no storage or email operation.
    if (typeof input.hp === 'string' && input.hp.trim()) return pendingResult();
    const email = normalizeEmail(input.email);
    if (!email) throw new ClubError(400, 'invalid_email', 'Enter a valid email address.');
    if (input.consent !== true) throw new ClubError(400, 'consent_required', 'Choose the weekly email consent checkbox to subscribe.');
    if (input.source !== 'discover') throw new ClubError(400, 'invalid_source', 'Please use the signup form.');
    const breed = typeof input.breed === 'string' ? input.breed : '';
    const region = typeof input.region === 'string' ? input.region.toUpperCase() : '';
    if ((breed && !breeds.has(breed)) || (region && !/^[A-Z]{2}$/.test(region))) throw new ClubError(400, 'invalid_preference', 'Choose a listed breed and a two-letter destination country.');
    const time = now(), emailId = privateIdentity('email:' + email, hashSecret);
    await rate('join-ip', 'ip:' + String(ip).slice(0, 100), 3_600_000, 10, time);
    await rate('join-email', 'email:' + email, DAY, 3, time);
    await rate('join-global', 'weekly-style-signups', DAY, 500, time);
    const token = makeToken();
    if (!validToken(token)) throw new Error('Invalid confirmation token generator');
    const hash = tokenHash(token);
    const pending = { tokenHash: hash, emailId, email, breed, region, source: 'discover',
      consentVersion: CLUB_CONSENT_VERSION, consentText: CLUB_CONSENT_TEXT, requestedAt: time,
      expiresAt: time + CLUB_CONFIRM_MS, nextJoinAt: time + 600_000,
      requestIPHash: privateIdentity('ip:' + String(ip).slice(0, 100), hashSecret),
      ttl: Math.ceil((time + CLUB_PENDING_RETENTION_MS) / 1000) };
    const created = await store.preparePending(pending);
    if (!created) return pendingResult();
    const confirmationURL = new URL('/style-club/confirm', settings.api);
    confirmationURL.searchParams.set('token', token);
    try {
      const result = await mailer.sendConfirmation({ to: email, confirmationURL: confirmationURL.href, settings });
      if (!result?.messageId) throw new Error('Acceptance not confirmed');
      await store.recordConfirmationMail(hash, result.messageId, now());
    } catch {
      // The durable pending claim is already present. Do not blindly resend an uncertain send.
      try { await store.reviewConfirmationMail(hash, now()); } catch {}
      audit({ event: 'style_club_confirmation_mail_review' });
    }
    return pendingResult();
  }
  async function confirm(token, { ip = 'unknown' } = {}) {
    requireReady();
    if (!validToken(token)) throw new ClubError(400, 'invalid_confirmation', 'This confirmation link is not valid.');
    const time = now();
    await rate('confirm-ip', 'ip:' + String(ip).slice(0, 100), 3_600_000, 30, time);
    const hash = tokenHash(token);
    const claim = await store.claimConfirmation(hash, time);
    if (claim.status === 'confirmed') return { ok: true, status: 'already_confirmed' };
    if (claim.status === 'expired' || claim.status === 'missing') throw new ClubError(410, 'confirmation_expired', 'This confirmation link has expired. Please request a new one.');
    if (claim.status !== 'claimed') throw new ClubError(409, 'confirmation_review', 'This confirmation is being checked. It will not be applied a second time.');
    const record = claim.record;
    try {
      await mailer.confirmTopic({ email: record.email });
      await store.finishConfirmation(record, time);
    } catch {
      try { await store.reviewConfirmation(hash, now()); } catch {}
      audit({ event: 'style_club_consent_review' });
      throw new ClubError(503, 'confirmation_review', 'Your confirmation needs a check before weekly emails can begin. It will not be applied a second time.');
    }
    audit({ event: 'style_club_consent_confirmed' });
    return { ok: true, status: 'confirmed' };
  }
  return { join, confirm };
}
