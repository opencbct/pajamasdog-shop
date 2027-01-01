import { readFileSync } from 'node:fs';
import { styleClubSettings } from './style-club-core.mjs';
import { DynamoStyleClubStore } from './style-club-store.mjs';
import { SesStyleClubMailer } from './style-club-mailer.mjs';

export function readWeeklyCampaign() { return JSON.parse(readFileSync(new URL('../marketing/weekly-campaign.json', import.meta.url), 'utf8')); }
export function readClubCatalog() {
  const read = name => JSON.parse(readFileSync(new URL('../products/' + name, import.meta.url), 'utf8'));
  return { feed: read('feed.json'), prices: read('prices.json'), colorImages: read('colorimgs.json'), config: read('style-config.json') };
}
const events = new Set(['style_club_confirmation_mail_review', 'style_club_consent_review', 'style_club_consent_confirmed',
  'style_club_delivery_review', 'style_club_campaign_paused', 'style_club_campaign_completed']);
export function clubAudit(event) {
  if (!events.has(event?.event)) return;
  const safe = { event: event.event };
  if (/^[a-z0-9][a-z0-9_-]{3,79}$/.test(event.campaignId || '')) safe.campaignId = event.campaignId;
  for (const key of ['accepted', 'heldForReview', 'skipped']) if (Number.isSafeInteger(event[key]) && event[key] >= 0) safe[key] = event[key];
  console.info(JSON.stringify(safe));
}
export async function createAwsStyleClubDependencies({ env = process.env } = {}) {
  const settings = styleClubSettings(env);
  if (!settings.ready) throw new Error('Style club is disabled or not configured');
  const [ddb, document, ses] = await Promise.all([import('@aws-sdk/client-dynamodb'), import('@aws-sdk/lib-dynamodb'), import('@aws-sdk/client-sesv2')]);
  let hashSecret = env.STYLE_CLUB_HASH_SECRET;
  if (!hashSecret) {
    const secrets = await import('@aws-sdk/client-secrets-manager');
    const client = new secrets.SecretsManagerClient({ maxAttempts: 2 });
    const result = await client.send(new secrets.GetSecretValueCommand({ SecretId: env.STYLE_CLUB_HASH_SECRET_ARN }));
    hashSecret = result.SecretString || '';
    if (hashSecret.trim().startsWith('{')) hashSecret = JSON.parse(hashSecret).STYLE_CLUB_HASH_SECRET;
  }
  if (typeof hashSecret !== 'string' || hashSecret.length < 32 || hashSecret.length > 1024) throw new Error('Style club identity secret is invalid');
  const client = document.DynamoDBDocumentClient.from(new ddb.DynamoDBClient({ maxAttempts: 3 }), { marshallOptions: { removeUndefinedValues: true } });
  const store = new DynamoStyleClubStore({ client, commands: document, table: settings.table });
  // SES mutations have no blind SDK retry. A timeout after acceptance is ambiguous.
  const mailer = new SesStyleClubMailer({ client: new ses.SESv2Client({ maxAttempts: 1 }), commands: ses, settings });
  return { settings, store, mailer, hashSecret, audit: clubAudit };
}
