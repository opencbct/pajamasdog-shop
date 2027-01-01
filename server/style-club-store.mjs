// DynamoDB adapter. Inject AWS SDK command constructors for offline verification.
import { randomUUID } from 'node:crypto';
import { ClubError } from './style-club-core.mjs';

const conflict = e => ['ConditionalCheckFailedException', 'TransactionCanceledException'].includes(e?.name);
const DAYS_400 = 400 * 86_400_000;
export class DynamoStyleClubStore {
  constructor({ client, commands, table }) { this.client = client; this.commands = commands; this.table = table; }
  send(name, input) { return this.client.send(new this.commands[name](name === 'TransactWriteCommand' ? input : { TableName: this.table, ...input })); }
  async get(pk) { return (await this.send('GetCommand', { Key: { pk }, ConsistentRead: true })).Item || null; }
  transaction(items) { return this.send('TransactWriteCommand', { ClientRequestToken: randomUUID(), TransactItems: items }); }
  async useRate({ key, limit, ttl, now }) {
    try {
      await this.send('UpdateCommand', { Key: { pk: key },
        UpdateExpression: 'SET #count = if_not_exists(#count, :zero) + :one, #kind = :kind, #ttl = :ttl, updatedAt = :now',
        ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
        ExpressionAttributeNames: { '#count': 'count', '#kind': 'kind', '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':zero': 0, ':one': 1, ':limit': limit, ':kind': 'club_rate', ':ttl': ttl, ':now': now } });
      return true;
    } catch (e) { if (conflict(e)) return false; throw e; }
  }
  async preparePending(record) {
    const token = { pk: 'TOKEN#' + record.tokenHash, kind: 'club_pending', status: 'pending', mailStatus: 'claimed', ...record };
    const request = { pk: 'REQUEST#' + record.emailId, kind: 'club_request', status: 'pending', tokenHash: record.tokenHash,
      expiresAt: record.expiresAt, nextJoinAt: record.nextJoinAt, requestedAt: record.requestedAt, ttl: record.ttl };
    try {
      await this.transaction([
        { Put: { TableName: this.table, Item: token, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName: this.table, Item: request,
          ConditionExpression: 'attribute_not_exists(pk) OR expiresAt <= :now OR (#status = :confirmed AND nextJoinAt <= :now)',
          ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':now': record.requestedAt, ':confirmed': 'confirmed' } } },
      ]);
      return true;
    } catch (e) {
      // A strongly consistent read can establish that this unique token's transaction committed.
      const saved = await this.get(token.pk);
      if (saved?.tokenHash === record.tokenHash && saved?.emailId === record.emailId) return true;
      if (conflict(e)) return false;
      throw e;
    }
  }
  async recordConfirmationMail(hash, messageId, now) {
    try {
      await this.send('UpdateCommand', { Key: { pk: 'TOKEN#' + hash },
        UpdateExpression: 'SET mailStatus = :accepted, confirmationMessageId = :message, mailUpdatedAt = :now',
        ConditionExpression: 'mailStatus = :claimed',
        ExpressionAttributeValues: { ':accepted': 'accepted', ':claimed': 'claimed', ':message': messageId, ':now': now } });
    } catch (e) {
      const saved = await this.get('TOKEN#' + hash);
      if (saved?.mailStatus === 'accepted' && saved.confirmationMessageId === messageId) return;
      throw e;
    }
  }
  async reviewConfirmationMail(hash, now) {
    try {
      await this.send('UpdateCommand', { Key: { pk: 'TOKEN#' + hash },
        UpdateExpression: 'SET mailStatus = :review, mailUpdatedAt = :now', ConditionExpression: 'mailStatus = :claimed',
        ExpressionAttributeValues: { ':review': 'needs_review', ':claimed': 'claimed', ':now': now } });
    } catch (e) { if (!conflict(e)) throw e; }
  }
  async claimConfirmation(hash, now) {
    const record = await this.get('TOKEN#' + hash);
    if (!record) return { status: 'missing' };
    if (record.status === 'confirmed') return { status: 'confirmed' };
    if (record.expiresAt <= now) return { status: 'expired' };
    if (record.status !== 'pending') return { status: 'needs_review' };
    const claimId = randomUUID();
    try {
      await this.transaction([
        { Update: { TableName: this.table, Key: { pk: record.pk },
          UpdateExpression: 'SET #status = :confirming, claimId = :claim, confirmedActionAt = :now',
          ConditionExpression: '#status = :pending AND expiresAt > :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':pending': 'pending', ':confirming': 'confirming', ':claim': claimId, ':now': now } } },
        { Update: { TableName: this.table, Key: { pk: 'REQUEST#' + record.emailId },
          UpdateExpression: 'SET #status = :confirming', ConditionExpression: 'tokenHash = :hash AND #status = :pending',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':pending': 'pending', ':confirming': 'confirming', ':hash': hash } } },
        { Update: { TableName: this.table, Key: { pk: 'SUBSCRIBER#' + record.emailId },
          UpdateExpression: 'SET #status = :confirming, #kind = :kind, emailId = :id, email = :email, pendingTokenHash = :hash, confirmedActionAt = :now',
          ExpressionAttributeNames: { '#status': 'status', '#kind': 'kind' },
          ExpressionAttributeValues: { ':confirming': 'confirming', ':kind': 'club_subscriber', ':id': record.emailId, ':email': record.email, ':hash': hash, ':now': now } } },
        { Put: { TableName: this.table, Item: { pk: `CONSENT_ACTION#${record.emailId}#${hash}`, kind: 'club_consent_action',
          emailId: record.emailId, consentVersion: record.consentVersion, consentText: record.consentText,
          requestedAt: record.requestedAt, confirmedActionAt: now, source: record.source,
          requestIPHash: record.requestIPHash, confirmationMethod: 'explicit_post' }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ]);
    } catch (e) {
      const saved = await this.get(record.pk);
      if (saved?.status === 'confirmed') return { status: 'confirmed' };
      if (saved?.status === 'confirming' && saved.claimId === claimId) return { status: 'claimed', record: saved };
      if (conflict(e)) return { status: 'needs_review' };
      throw e;
    }
    return { status: 'claimed', record: { ...record, status: 'confirming', claimId, confirmedActionAt: now } };
  }
  async finishConfirmation(record, now) {
    const subscriber = { pk: 'SUBSCRIBER#' + record.emailId, kind: 'club_subscriber', status: 'confirmed',
      emailId: record.emailId, email: record.email, breed: record.breed, region: record.region, source: record.source,
      consentVersion: record.consentVersion, confirmedAt: now, lastConsentTokenHash: record.tokenHash };
    const evidence = { pk: `CONSENT#${record.emailId}#${record.tokenHash}`, kind: 'club_consent', emailId: record.emailId,
      consentVersion: record.consentVersion, consentText: record.consentText, requestedAt: record.requestedAt,
      confirmedAt: now, source: record.source, requestIPHash: record.requestIPHash, confirmationMethod: 'explicit_post' };
    try {
      await this.transaction([
        { Update: { TableName: this.table, Key: { pk: record.pk },
          UpdateExpression: 'SET #status = :confirmed, consumedAt = :now',
          ConditionExpression: '#status = :confirming AND claimId = :claim',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':confirmed': 'confirmed', ':confirming': 'confirming', ':claim': record.claimId, ':now': now } } },
        { Update: { TableName: this.table, Key: { pk: 'REQUEST#' + record.emailId },
          UpdateExpression: 'SET #status = :confirmed', ConditionExpression: 'tokenHash = :hash AND #status = :confirming',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':confirmed': 'confirmed', ':confirming': 'confirming', ':hash': record.tokenHash } } },
        { Put: { TableName: this.table, Item: subscriber } },
        { Put: { TableName: this.table, Item: evidence, ConditionExpression: 'attribute_not_exists(pk)' } },
      ]);
    } catch (e) {
      const saved = await this.get(record.pk);
      if (saved?.status === 'confirmed') return;
      throw e;
    }
  }
  async reviewConfirmation(hash, now) {
    try {
      await this.send('UpdateCommand', { Key: { pk: 'TOKEN#' + hash },
        UpdateExpression: 'SET #status = :review, reviewAt = :now', ConditionExpression: '#status = :confirming',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':review': 'needs_review', ':confirming': 'confirming', ':now': now } });
    } catch (e) { if (!conflict(e)) throw e; }
  }
  getSubscriber(emailId) { return this.get('SUBSCRIBER#' + emailId); }
  async registerCampaign(campaign, now) {
    const item = { pk: 'CAMPAIGN#' + campaign.id, kind: 'club_campaign', campaignId: campaign.id,
      weekOf: campaign.weekOf, contentHash: campaign.contentHash, status: 'ready', cursor: null,
      createdAt: now, expiresAt: campaign.expiresAt, ttl: Math.ceil((now + DAYS_400) / 1000) };
    const week = { pk: 'WEEK#' + campaign.weekOf, kind: 'club_week', campaignId: campaign.id, contentHash: campaign.contentHash, ttl: item.ttl };
    try {
      await this.transaction([
        { Put: { TableName: this.table, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName: this.table, Item: week, ConditionExpression: 'attribute_not_exists(pk)' } },
      ]);
    } catch (e) {
      const [saved, weekly] = await Promise.all([this.get(item.pk), this.get(week.pk)]);
      if (saved?.contentHash === item.contentHash && weekly?.contentHash === item.contentHash && weekly.campaignId === campaign.id) return;
      if (saved || weekly || conflict(e)) throw new ClubError(409, 'campaign_changed', 'This week already has a different campaign. Review the ledger before changing it.');
      throw e;
    }
  }
  async claimCampaign(id, leaseOwner, now, leaseMs) {
    try {
      const result = await this.send('UpdateCommand', { Key: { pk: 'CAMPAIGN#' + id },
        UpdateExpression: 'SET #status = :running, leaseOwner = :owner, leaseUntil = :until, updatedAt = :now',
        ConditionExpression: '(#status = :ready OR #status = :running) AND expiresAt > :now AND (attribute_not_exists(leaseUntil) OR leaseUntil < :now)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':ready': 'ready', ':running': 'running', ':owner': leaseOwner, ':until': now + leaseMs, ':now': now },
        ReturnValues: 'ALL_NEW' });
      return result.Attributes;
    } catch (e) { if (conflict(e)) return null; throw e; }
  }
  checkpointCampaign(campaign, cursor, now) {
    return this.send('UpdateCommand', { Key: { pk: campaign.pk },
      UpdateExpression: 'SET #cursor = :cursor, updatedAt = :now', ConditionExpression: 'leaseOwner = :owner AND #status = :running',
      ExpressionAttributeNames: { '#cursor': 'cursor', '#status': 'status' },
      ExpressionAttributeValues: { ':cursor': cursor, ':now': now, ':owner': campaign.leaseOwner, ':running': 'running' } });
  }
  releaseCampaign(campaign, { cursor, completed }, now) {
    return this.send('UpdateCommand', { Key: { pk: campaign.pk },
      UpdateExpression: 'SET #cursor = :cursor, #status = :status, updatedAt = :now REMOVE leaseOwner, leaseUntil',
      ConditionExpression: 'leaseOwner = :owner AND #status = :running',
      ExpressionAttributeNames: { '#cursor': 'cursor', '#status': 'status' },
      ExpressionAttributeValues: { ':cursor': cursor, ':status': completed ? 'completed' : 'ready', ':now': now, ':owner': campaign.leaseOwner, ':running': 'running' } });
  }
  async claimDelivery({ campaignId, contentHash, recipientId, now }) {
    const record = { pk: `DELIVERY#${campaignId}#${recipientId}`, kind: 'club_delivery', status: 'sending',
      claimId: randomUUID(), campaignId, contentHash, recipientId, claimedAt: now, ttl: Math.ceil((now + DAYS_400) / 1000) };
    try { await this.send('PutCommand', { Item: record, ConditionExpression: 'attribute_not_exists(pk)' }); }
    catch (e) {
      const saved = await this.get(record.pk);
      if (saved?.claimId === record.claimId) return { claimed: true, record: saved };
      if (saved) return { claimed: false, record: saved };
      throw e;
    }
    return { claimed: true, record };
  }
  async finishDelivery(record, messageId, now) {
    try {
      await this.send('UpdateCommand', { Key: { pk: record.pk },
        UpdateExpression: 'SET #status = :accepted, messageId = :message, acceptedAt = :now',
        ConditionExpression: '#status = :sending AND claimId = :claim',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':accepted': 'accepted', ':sending': 'sending', ':claim': record.claimId, ':message': messageId, ':now': now } });
    } catch (e) {
      const saved = await this.get(record.pk);
      if (saved?.status === 'accepted' && saved.messageId === messageId) return;
      throw e;
    }
  }
  async reviewDelivery(record, now) {
    try {
      await this.send('UpdateCommand', { Key: { pk: record.pk },
        UpdateExpression: 'SET #status = :review, reviewAt = :now', ConditionExpression: '#status = :sending AND claimId = :claim',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':review': 'needs_review', ':sending': 'sending', ':claim': record.claimId, ':now': now } });
    } catch (e) { if (!conflict(e)) throw e; }
  }
}
