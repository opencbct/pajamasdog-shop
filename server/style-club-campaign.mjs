// An approved file is a reviewed campaign, not a command to discover or invent products.
import { createHash, randomUUID } from 'node:crypto';
import { createCatalog, quoteSelection, partnerLink, shippingEligibility } from '../style-core.mjs';
import { ClubError, httpsURL, privateIdentity, explicitlyOptedIn, normalizeEmail } from './style-club-core.mjs';

const WEEK = 7 * 86_400_000;
const fail = (code, message) => { throw new ClubError(409, code, message); };
const plain = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
const cents = v => Number.isSafeInteger(v) && v >= 0;
export function weekOf(time) {
  const d = new Date(time); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function freshness(record, now) {
  const checked = Date.parse(record.verifiedAt), expiry = Date.parse(record.expiresAt);
  return Number.isFinite(checked) && checked <= now && now - checked <= WEEK && Number.isFinite(expiry) && expiry > now && expiry > checked && expiry - checked <= WEEK;
}

export function validateCampaign(campaign, { catalogData, settings, now = Date.now() }) {
  if (!campaign || campaign.status !== 'approved') fail('campaign_not_approved', 'No approved weekly campaign is available.');
  if (campaign.schemaVersion !== 1 || !/^[a-z0-9][a-z0-9_-]{3,79}$/.test(campaign.id || '')) fail('invalid_campaign', 'Campaign identity is missing.');
  const approved = Date.parse(campaign.approvedAt), starts = Date.parse(campaign.validFrom), expires = Date.parse(campaign.validUntil);
  if (!plain(campaign.approvedBy, 120) || !Number.isFinite(approved) || approved > now || now - approved > WEEK
    || !Number.isFinite(starts) || starts > now || !Number.isFinite(expires) || expires <= now || expires <= starts || expires - starts > WEEK
    || campaign.weekOf !== weekOf(now) || weekOf(starts) !== campaign.weekOf) fail('campaign_not_current', 'Campaign approval or scheduled week is not current.');
  const subject = plain(campaign.subject, 120), intro = plain(campaign.intro, 500);
  if (!subject || !intro || !Array.isArray(campaign.items) || !campaign.items.length || campaign.items.length > 8) fail('campaign_empty', 'An approved subject, introduction and one to eight products are required.');
  const config = catalogData.config || {};
  const products = createCatalog({ ...catalogData, now });
  const byId = new Map(products.map(p => [p.id, p]));
  const seen = new Set();
  const items = campaign.items.map(item => {
    const p = byId.get(item?.productId);
    if (!p || !p.quality.approved || !['new_arrivals', 'recommended_looks'].includes(item.section)) fail('product_not_approved', 'A campaign product lacks a current documented quality approval.');
    if (!plain(item.variantKey, 160) || !freshness(item, now) || !httpsURL(item.evidenceURL)) fail('product_not_current', 'A product needs a recent exact-variant check and primary evidence URL.');
    if (!Array.isArray(item.regions) || !item.regions.length || item.regions.length > 60 || item.regions.some(r => !/^[A-Z]{2}$/.test(r))) fail('product_region_missing', 'Every campaign item needs verified destination countries.');
    if (!cents(item.priceCents) || !/^[A-Z]{3}$/.test(item.currency || '')) fail('price_invalid', 'Use the verified merchant price in its original currency.');
    if (item.section === 'new_arrivals') {
      const arrival = Date.parse(item.arrivedAt);
      if (!Number.isFinite(arrival) || arrival > now || now - arrival > WEEK) fail('arrival_not_verified', 'New-arrival language needs a real arrival timestamp from this week.');
    }
    const identity = `${item.productId}|${item.variantKey}|${item.offerId || 'direct'}`;
    if (seen.has(identity)) fail('duplicate_product', 'Do not repeat a product variant to fill a campaign.');
    seen.add(identity);
    let url, label, requiredFeeCents = 0;
    const selection = { colorIndex: item.colorIndex, size: item.size || '' };
    if (item.offerId) {
      const offers = [...new Set(item.regions)].map(region => partnerLink(p, { region, config, now, selection: p.source === 'pd' ? selection : undefined, offerId: item.offerId }));
      if (offers.some(o => !o || o.matchKind !== 'exact_product' || o.variantKey !== item.variantKey || !o.variantMatched
        || o.priceCents !== item.priceCents || o.currency !== item.currency)) fail('offer_not_exact', 'The configured offer must match the same exact product variant, price and currency in every destination.');
      if (offers.some(o => o.url !== offers[0].url)) fail('offer_url_changed', 'Use one verified merchant offer per campaign item.');
      url = offers[0].url; label = item.variantKey;
    } else {
      const quote = quoteSelection(p, { ...selection, quantity: 1, requireQualityApproval: true });
      if (!quote.ok || quote.selection.variantKey !== item.variantKey || quote.totalCents !== item.priceCents || quote.currency !== item.currency) fail('variant_price_changed', 'The selected catalog variant or total required price has changed.');
      if (item.regions.some(region => shippingEligibility(p, { region, config, now, selection }).mode !== 'direct' || !shippingEligibility(p, { region, config, now, selection }).eligible)) fail('direct_region_invalid', 'Direct checkout is limited to supported destinations.');
      const target = new URL('/discover.html', settings.site); target.searchParams.set('product', p.id);
      url = target.href; label = [quote.selection.colorLabel, quote.selection.size].filter(Boolean).join(' / ');
      requiredFeeCents = quote.customFeeCents;
    }
    return { productId: p.id, variantKey: item.variantKey, name: p.name, section: item.section,
      priceCents: item.priceCents, currency: item.currency, variantLabel: label, requiredFeeCents, url,
      regions: [...new Set(item.regions)], expiresAt: Math.min(Date.parse(item.expiresAt), Date.parse(p.quality.expiresAt)) };
  });
  if (campaign.perks !== undefined && !Array.isArray(campaign.perks)) fail('perk_not_verified', 'Perks must be a reviewed list.');
  const perks = (campaign.perks || []).map(perk => {
    if (!plain(perk.title, 120) || !plain(perk.description, 400) || !httpsURL(perk.url) || !httpsURL(perk.evidenceURL)
      || !freshness(perk, now) || !Array.isArray(perk.regions) || !perk.regions.length || perk.regions.some(r => !/^[A-Z]{2}$/.test(r))) fail('perk_not_verified', 'Every perk needs approved terms, a current evidence URL and destination countries.');
    return { title: perk.title.trim(), description: perk.description.trim(), url: perk.url, regions: [...new Set(perk.regions)], expiresAt: Date.parse(perk.expiresAt) };
  });
  if (perks.length > 3) fail('too_many_perks', 'A campaign supports up to three reviewed perks.');
  return { id: campaign.id, weekOf: campaign.weekOf, subject, intro, items, perks,
    contentHash: createHash('sha256').update(canonical(campaign)).digest('hex'),
    expiresAt: Math.min(expires, ...items.map(p => p.expiresAt), ...perks.map(p => p.expiresAt)) };
}

export function forSubscriber(campaign, subscriber, settings) {
  // Breed affects the destination's model preference only. It never establishes garment fit.
  const region = subscriber.region || '';
  const items = campaign.items.filter(p => p.regions.includes(region)).map(p => {
    const u = new URL(p.url);
    if (u.origin === settings.site && u.pathname === '/discover.html') {
      if (subscriber.breed) u.searchParams.set('breed', subscriber.breed);
      if (region) u.searchParams.set('region', region);
    }
    return { ...p, url: u.href };
  });
  return { ...campaign, items, perks: campaign.perks.filter(p => p.regions.includes(region)) };
}

export async function dispatchWeeklyCampaign({ settings, store, mailer, hashSecret, campaign, catalogData,
  now = Date.now, audit = () => {}, maxRecipients = 200, shouldStop = () => false }) {
  if (!settings.ready) return { status: 'skipped', reason: 'disabled' };
  let validated;
  try { validated = validateCampaign(campaign, { catalogData, settings, now: now() }); }
  catch (e) { if (e instanceof ClubError) return { status: 'skipped', reason: e.code }; throw e; }
  await store.registerCampaign(validated, now());
  const claimed = await store.claimCampaign(validated.id, randomUUID(), now(), 900_000);
  if (!claimed) return { status: 'unchanged', reason: 'completed_or_running' };
  let cursor = claimed.cursor || null, completed = false, processed = 0, pages = 0;
  const seenCursors = new Set();
  const stats = { accepted: 0, heldForReview: 0, skipped: 0 };
  try {
    do {
      if (shouldStop() || now() >= validated.expiresAt || pages++ >= 20) break;
      if (seenCursors.has(cursor)) throw new Error('Contact pagination did not advance');
      seenCursors.add(cursor);
      const page = await mailer.listOptedIn({ nextToken: cursor || undefined, pageSize: 50 });
      let pageFinished = true;
      for (const contact of page.contacts || []) {
        if (shouldStop() || processed >= maxRecipients || now() >= validated.expiresAt) { pageFinished = false; break; }
        if (!explicitlyOptedIn(contact, settings.topic)) { stats.skipped++; continue; }
        const email = normalizeEmail(contact.EmailAddress);
        if (!email) { stats.skipped++; continue; }
        const recipientId = privateIdentity('email:' + email, hashSecret);
        const subscriber = await store.getSubscriber(recipientId);
        if (!subscriber || subscriber.status !== 'confirmed' || subscriber.email !== email) { stats.skipped++; continue; }
        const message = forSubscriber(validated, subscriber, settings);
        if (!message.items.length) { stats.skipped++; continue; }
        // SES remains authoritative for unsubscribes, including preferences changed after listing.
        if (!explicitlyOptedIn(await mailer.getContact(email), settings.topic)) { stats.skipped++; continue; }
        const delivery = await store.claimDelivery({ campaignId: validated.id, contentHash: validated.contentHash, recipientId, now: now() });
        if (!delivery.claimed) {
          if (['sending', 'needs_review'].includes(delivery.record?.status)) {
            stats.heldForReview++;
            if (delivery.record.status === 'sending') try { await store.reviewDelivery(delivery.record, now()); } catch {}
          } else stats.skipped++;
          continue;
        }
        processed++;
        try {
          const result = await mailer.sendCampaign({ to: email, campaign: message, settings });
          if (!result?.messageId) throw new Error('Acceptance not confirmed');
          await store.finishDelivery(delivery.record, result.messageId, now());
          stats.accepted++;
        } catch {
          try { await store.reviewDelivery(delivery.record, now()); } catch {}
          stats.heldForReview++;
          audit({ event: 'style_club_delivery_review', campaignId: validated.id });
        }
      }
      if (!pageFinished) break; // Restart this page; recipient claims suppress repeats.
      cursor = page.nextToken || null;
      await store.checkpointCampaign(claimed, cursor, now());
      if (!cursor) { completed = true; break; }
    } while (processed < maxRecipients && !shouldStop());
    await store.releaseCampaign(claimed, { cursor, completed }, now());
  } catch {
    try { await store.releaseCampaign(claimed, { cursor, completed: false }, now()); } catch {}
    audit({ event: 'style_club_campaign_paused', campaignId: validated.id });
    return { status: 'paused', campaignId: validated.id, ...stats };
  }
  audit({ event: completed ? 'style_club_campaign_completed' : 'style_club_campaign_paused', campaignId: validated.id, ...stats });
  return { status: completed ? 'complete' : 'paused', campaignId: validated.id, ...stats };
}
