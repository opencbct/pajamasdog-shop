// Lazily loaded adapters: importing the public config route loads no AWS SDK.
import { readFileSync } from 'node:fs';
import { DynamoStyleStore } from './style-render-store.mjs';
import { createRunwayProvider, createStripePayments } from './style-render-providers.mjs';
import { StyleError, STYLE_RESULT_SECONDS } from './style-render-core.mjs';

export function styleSettings(env = process.env) {
  let site = '';
  try { const u = new URL(env.SITE_URL || 'https://pajamasdog.com'); if (u.protocol === 'https:' && !u.username && !u.password && !u.port) site = u.origin; } catch {}
  const enabled = env.STYLE_RENDER_ENABLED === 'true';
  const reviewed = env.STYLE_RENDER_REVIEWED === 'true';
  const mode = env.STYLE_PAYMENT_MODE;
  const configured = !!(site && ['live', 'test'].includes(mode) && env.STYLE_RENDER_TABLE && env.STYLE_RENDER_QUEUE_URL && env.STYLE_RENDER_BUCKET
    && (env.STRIPE_SECRET_KEY || env.STYLE_STRIPE_SECRET_ARN) && (env.RUNWAY_API_KEY || env.STYLE_RUNWAY_SECRET_ARN));
  return { enabled, reviewed, configured, ready: enabled && reviewed && configured, site, paymentMode: mode,
    reason: !enabled ? 'disabled' : !reviewed ? 'operator_review_required' : !configured ? 'not_configured' : null };
}

export const styleAudit = event => console.info(JSON.stringify(event)); // only allowlisted callers: event + opaque job ID
let catalog;
export function readStyleCatalog() {
  if (!catalog) catalog = {
    catalog: JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url))),
    feed: JSON.parse(readFileSync(new URL('../products/feed.json', import.meta.url))),
    colorImages: JSON.parse(readFileSync(new URL('../products/colorimgs.json', import.meta.url))),
    config: JSON.parse(readFileSync(new URL('../products/style-config.json', import.meta.url))),
  };
  return catalog;
}

export async function createAwsStyleDependencies({ env = process.env, worker = false } = {}) {
  const [ddb, document, sqs, s3, presigner, secrets] = await Promise.all([
    import('@aws-sdk/client-dynamodb'), import('@aws-sdk/lib-dynamodb'), import('@aws-sdk/client-sqs'),
    import('@aws-sdk/client-s3'), import('@aws-sdk/s3-request-presigner'), import('@aws-sdk/client-secrets-manager'),
  ]);
  const settings = styleSettings(env);
  const documentClient = document.DynamoDBDocumentClient.from(new ddb.DynamoDBClient({ maxAttempts: 3 }), { marshallOptions: { removeUndefinedValues: true } });
  const store = new DynamoStyleStore({ client: documentClient, commands: document, table: env.STYLE_RENDER_TABLE });
  const queueClient = new sqs.SQSClient({ maxAttempts: 3 });
  const storage = new s3.S3Client({ maxAttempts: 3 });
  const secretClient = new secrets.SecretsManagerClient({ maxAttempts: 2 });
  function secretGetter(direct, arn, fields) {
    let cached;
    return async () => {
      if (direct) return direct;
      if (!arn) throw new Error('Secret is not configured');
      if (!cached) cached = secretClient.send(new secrets.GetSecretValueCommand({ SecretId: arn })).then(r => {
        let value = r.SecretString || '';
        if (value.trim().startsWith('{')) { const parsed = JSON.parse(value); value = fields.map(f => parsed[f]).find(v => typeof v === 'string') || ''; }
        if (!value || value.length > 1024) throw new Error('Invalid secret');
        return value.trim();
      }).catch(e => { cached = null; throw e; });
      return cached;
    };
  }
  const payments = createStripePayments({ site: settings.site, paymentMode: settings.paymentMode,
    getKey: secretGetter(env.STRIPE_SECRET_KEY, env.STYLE_STRIPE_SECRET_ARN, ['STRIPE_SECRET_KEY']) });
  const queue = { send: (jobId, delay = 0) => queueClient.send(new sqs.SendMessageCommand({ QueueUrl: env.STYLE_RENDER_QUEUE_URL,
    MessageBody: JSON.stringify({ jobId }), DelaySeconds: delay })) };
  const signResult = async key => {
    if (!/^results\/sty_[a-f0-9]{40}$/.test(key)) throw new StyleError(503, 'result_unavailable', 'The saved image is temporarily unavailable.');
    try { await storage.send(new s3.HeadObjectCommand({ Bucket: env.STYLE_RENDER_BUCKET, Key: key })); }
    catch { throw new StyleError(503, 'result_unavailable', 'The saved image is temporarily unavailable.'); }
    return presigner.getSignedUrl(storage, new s3.GetObjectCommand({ Bucket: env.STYLE_RENDER_BUCKET, Key: key,
      ResponseCacheControl: 'private, no-store', ResponseContentDisposition: 'inline; filename="pajamasdog-outfit"' }), { expiresIn: STYLE_RESULT_SECONDS });
  };
  const results = {
    async put(jobId, { bytes, mime }) {
      const key = 'results/' + jobId;
      try { await storage.send(new s3.PutObjectCommand({ Bucket: env.STYLE_RENDER_BUCKET, Key: key, Body: bytes,
        ContentType: mime, CacheControl: 'private, no-store', ServerSideEncryption: 'AES256', Metadata: { job: jobId }, IfNoneMatch: '*' })); }
      catch (e) {
        if (e?.$metadata?.httpStatusCode !== 412 && e?.name !== 'PreconditionFailed') throw e;
        const existing = await storage.send(new s3.HeadObjectCommand({ Bucket: env.STYLE_RENDER_BUCKET, Key: key }));
        if (existing.Metadata?.job !== jobId || existing.ContentType !== mime || !existing.ContentLength) throw new Error('Saved result mismatch');
      }
      return key;
    },
  };
  const provider = worker ? createRunwayProvider({ site: settings.site,
    outputHosts: (env.STYLE_RUNWAY_OUTPUT_HOSTS || 'cloudfront.net,runwayml.com,runway.com').split(',').map(x => x.trim()).filter(Boolean),
    getKey: secretGetter(env.RUNWAY_API_KEY, env.STYLE_RUNWAY_SECRET_ARN, ['RUNWAY_API_KEY', 'RUNWAYML_API_SECRET']) }) : null;
  return { settings, store, queue, payments, provider, results, catalogData: readStyleCatalog, signResult, audit: styleAudit };
}

export async function createStyleDispatcher(env = process.env) {
  const { SQSClient, SendMessageCommand } = await import('@aws-sdk/client-sqs');
  const client = new SQSClient({ maxAttempts: 3 });
  return jobId => client.send(new SendMessageCommand({ QueueUrl: env.STYLE_RENDER_QUEUE_URL, MessageBody: JSON.stringify({ jobId }) }));
}
