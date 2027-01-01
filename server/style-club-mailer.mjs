// SES v2 adapter. No SDK import or send occurs on module import.
import { CLUB_CONSENT_TEXT, explicitlyOptedIn } from './style-club-core.mjs';

export const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const UNSUBSCRIBE = '{{amazonSESUnsubscribeUrl}}';
const simple = (subject, text, html) => ({ Simple: { Subject: { Data: subject, Charset: 'UTF-8' },
  Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: html, Charset: 'UTF-8' } } } });

export function confirmationContent({ confirmationURL, settings }) {
  const text = `Confirm your PajamasDog weekly emails\n\n${CLUB_CONSENT_TEXT}\n\nOpen this link and press the confirmation button:\n${confirmationURL}\n\nThe link expires in 24 hours. Opening the link alone does not subscribe you. If you did not request this, you can ignore this email.\n\nPajamasDog\n${settings.postalAddress}`;
  const html = `<h1>Confirm your weekly style emails</h1><p>${escapeHTML(CLUB_CONSENT_TEXT)}</p><p><a href="${escapeHTML(confirmationURL)}">Review and confirm your subscription</a></p><p>The link expires in 24 hours. You will subscribe only after pressing the confirmation button. If you did not request this email, you can ignore it.</p><p>PajamasDog<br>${escapeHTML(settings.postalAddress).replace(/\n/g, '<br>')}</p>`;
  return simple('Confirm your PajamasDog weekly emails', text, html);
}

export function campaignContent({ campaign, settings }) {
  const price = p => `${p.currency} ${(p.priceCents / 100).toFixed(2)}`;
  const sections = [['new_arrivals', 'New arrivals'], ['recommended_looks', 'Recommended looks']];
  const text = [campaign.intro];
  const html = [`<h1>${escapeHTML(campaign.subject)}</h1><p>${escapeHTML(campaign.intro)}</p>`];
  for (const [key, title] of sections) {
    const items = campaign.items.filter(p => p.section === key);
    if (!items.length) continue;
    text.push(title);
    html.push(`<h2>${title}</h2><ul>`);
    for (const p of items) {
      const description = `${p.name} — ${p.variantLabel} — ${price(p)}${p.requiredFeeCents ? ' (includes required customization)' : ''}`;
      text.push(`${description}\n${p.url}`);
      html.push(`<li><a href="${escapeHTML(p.url)}">${escapeHTML(p.name)}</a><br>${escapeHTML(p.variantLabel)} · ${escapeHTML(price(p))}${p.requiredFeeCents ? ' (includes required customization)' : ''}</li>`);
    }
    html.push('</ul>');
  }
  if (campaign.perks.length) {
    text.push('Member perks'); html.push('<h2>Member perks</h2><ul>');
    for (const p of campaign.perks) { text.push(`${p.title}: ${p.description}\n${p.url}`); html.push(`<li><a href="${escapeHTML(p.url)}">${escapeHTML(p.title)}</a> — ${escapeHTML(p.description)}</li>`); }
    html.push('</ul>');
  }
  const note = 'Prices refer to the listed variant. Check current availability, taxes and shipping at the product page. Choose a size using the product measurements; a breed preference does not establish fit.';
  text.push(note, `You requested weekly PajamasDog style emails.\nUnsubscribe or manage preferences: ${UNSUBSCRIBE}`, `PajamasDog\n${settings.postalAddress}`);
  html.push(`<p>${note}</p><p>You requested weekly PajamasDog style emails. <a href="${UNSUBSCRIBE}">Unsubscribe or manage preferences</a>.</p><p>PajamasDog<br>${escapeHTML(settings.postalAddress).replace(/\n/g, '<br>')}</p>`);
  // Exactly one SES placeholder in each alternative body: two total, the SES limit.
  return simple(campaign.subject, text.join('\n\n'), html.join('\n'));
}

export class SesStyleClubMailer {
  constructor({ client, commands, settings }) { this.client = client; this.commands = commands; this.settings = settings; this.listReady = null; }
  send(name, input) { return this.client.send(new this.commands[name](input)); }
  async ensureList() {
    if (!this.listReady) this.listReady = this.send('GetContactListCommand', { ContactListName: this.settings.contactList }).then(list => {
      const topic = list.Topics?.find(t => t.TopicName === this.settings.topic);
      if (!topic || topic.DefaultSubscriptionStatus !== 'OPT_OUT' || topic.SubscriptionManagement === 'DISABLED'
        || list.Topics.some(t => t.DefaultSubscriptionStatus !== 'OPT_OUT')) throw new Error('A dedicated opt-out-by-default contact list is required');
      return true;
    }).catch(e => { this.listReady = null; throw e; });
    return this.listReady;
  }
  async getContact(email) {
    await this.ensureList();
    try { return await this.send('GetContactCommand', { ContactListName: this.settings.contactList, EmailAddress: email }); }
    catch (e) { if (e?.name === 'NotFoundException') return null; throw e; }
  }
  async confirmTopic({ email }) {
    await this.ensureList();
    let current = await this.getContact(email);
    const create = { ContactListName: this.settings.contactList, EmailAddress: email,
      TopicPreferences: [{ TopicName: this.settings.topic, SubscriptionStatus: 'OPT_IN' }], UnsubscribeAll: false };
    if (!current) {
      try { await this.send('CreateContactCommand', create); return; }
      catch (e) { if (e?.name !== 'AlreadyExistsException') throw e; current = await this.getContact(email); }
    }
    if (!current) throw new Error('Contact state could not be confirmed');
    if (explicitlyOptedIn(current, this.settings.topic)) return;
    // UpdateContact replaces the full preference array. Preserve other explicit
    // preferences; a former global opt-out must not reactivate other topics.
    const preferences = new Map((current.TopicPreferences || []).map(p => [p.TopicName,
      { TopicName: p.TopicName, SubscriptionStatus: current.UnsubscribeAll ? 'OPT_OUT' : p.SubscriptionStatus }]));
    preferences.set(this.settings.topic, { TopicName: this.settings.topic, SubscriptionStatus: 'OPT_IN' });
    await this.send('UpdateContactCommand', { ...create, TopicPreferences: [...preferences.values()],
      ...(typeof current.AttributesData === 'string' ? { AttributesData: current.AttributesData } : {}) });
  }
  async listOptedIn({ nextToken, pageSize = 50 } = {}) {
    await this.ensureList();
    const result = await this.send('ListContactsCommand', { ContactListName: this.settings.contactList,
      Filter: { FilteredStatus: 'OPT_IN', TopicFilter: { TopicName: this.settings.topic, UseDefaultIfPreferenceUnavailable: false } },
      PageSize: pageSize, ...(nextToken ? { NextToken: nextToken } : {}) });
    return { contacts: result.Contacts || [], nextToken: result.NextToken || null };
  }
  async sendConfirmation({ to, confirmationURL, settings = this.settings }) {
    await this.ensureList();
    const result = await this.send('SendEmailCommand', { FromEmailAddress: settings.from,
      Destination: { ToAddresses: [to] }, Content: confirmationContent({ confirmationURL, settings }),
      ...(settings.configurationSet ? { ConfigurationSetName: settings.configurationSet } : {}) });
    return { messageId: result.MessageId };
  }
  async sendCampaign({ to, campaign, settings = this.settings }) {
    await this.ensureList();
    const result = await this.send('SendEmailCommand', { FromEmailAddress: settings.from,
      Destination: { ToAddresses: [to] }, Content: campaignContent({ campaign, settings }),
      ListManagementOptions: { ContactListName: settings.contactList, TopicName: settings.topic },
      ...(settings.configurationSet ? { ConfigurationSetName: settings.configurationSet } : {}) });
    return { messageId: result.MessageId };
  }
}
