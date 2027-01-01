import { ClubError, CLUB_CONSENT_TEXT, CLUB_EVENT_TYPE, CLUB_EVENT_SOURCE, styleClubSettings, publicClubConfig, validToken, createStyleClubService } from './style-club-core.mjs';
import { dispatchWeeklyCampaign, validateCampaign } from './style-club-campaign.mjs';
import { escapeHTML } from './style-club-mailer.mjs';
import { createAwsStyleClubDependencies, readWeeklyCampaign, readClubCatalog } from './style-club-aws.mjs';

const headersOf = event => Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
function response(statusCode, body, { html = false, origin = '' } = {}) {
  return { statusCode, headers: { 'content-type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    ...(html ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } : {}),
    ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' } : {}) },
    body: html ? body : JSON.stringify(body) };
}
const page = (title, content) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(title)} · PajamasDog</title><style>body{font:17px/1.6 system-ui,sans-serif;max-width:38rem;margin:8vh auto;padding:24px;color:#30352f;background:#faf8f3}h1{font-size:2rem}button{font:inherit;padding:12px 20px;border:0;border-radius:30px;background:#374837;color:white;cursor:pointer}a{color:#374837}</style><main><p>PajamasDog · Weekly style emails</p><h1>${escapeHTML(title)}</h1>${content}</main></html>`;
function bodyOf(event, headers) {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  if (Buffer.byteLength(raw) > 4096) throw new ClubError(413, 'request_too_large', 'The signup request is too large.');
  if ((headers['content-type'] || '').split(';')[0].trim() === 'application/x-www-form-urlencoded') {
    const fields = new URLSearchParams(raw);
    return { token: fields.get('token'), confirm: fields.get('confirm') === 'yes' };
  }
  try { return JSON.parse(raw); } catch { throw new ClubError(400, 'invalid_json', 'Send a valid signup request.'); }
}
export function createStyleClubHandler({ env = process.env, dependencies, dependencyFactory = createAwsStyleClubDependencies } = {}) {
  let pending;
  return async event => {
    const settings = dependencies?.settings || styleClubSettings(env);
    const method = event.requestContext?.http?.method || event.httpMethod || '';
    const path = (event.rawPath || event.path || '').replace(/\/$/, '');
    const headers = headersOf(event);
    const origin = [settings.site, settings.api].includes(headers.origin) ? headers.origin : '';
    const html = path === '/style-club/confirm' && !(headers.accept || '').includes('application/json') && !(headers['content-type'] || '').includes('application/json');
    const ip = event.requestContext?.http?.sourceIp || event.requestContext?.identity?.sourceIp || 'unknown';
    try {
      if (method === 'OPTIONS') return response(204, null, { origin });
      if (method === 'GET' && path === '/style-club/config') return response(200, publicClubConfig(settings), { origin });
      if (!['/style-club/join', '/style-club/confirm'].includes(path) || !['GET', 'POST'].includes(method) || (method === 'GET' && path !== '/style-club/confirm')) return response(404, { error: { code: 'not_found', message: 'Route not found.' } }, { origin });
      if (!settings.ready) throw new ClubError(503, 'signup_unavailable', 'Weekly email signup is not available yet.');
      if (method === 'POST' && headers.origin && !origin) throw new ClubError(403, 'origin_rejected', 'Use the PajamasDog subscription form.');
      if (method === 'GET') {
        const token = event.queryStringParameters?.token || new URLSearchParams(event.rawQueryString || '').get('token');
        if (!validToken(token)) throw new ClubError(400, 'invalid_confirmation', 'This confirmation link is not valid.');
        // Link scanners may GET this page. No SDK, storage write, or subscription change occurs.
        return response(200, page('Confirm your subscription', `<p>${escapeHTML(CLUB_CONSENT_TEXT)}</p><form method="post" action="/style-club/confirm"><input type="hidden" name="token" value="${escapeHTML(token)}"><button type="submit" name="confirm" value="yes">Confirm weekly emails</button></form>`), { html: true });
      }
      const body = bodyOf(event, headers);
      if (path === '/style-club/confirm' && body?.confirm !== true) throw new ClubError(400, 'confirmation_required', 'Press the confirmation button to subscribe.');
      if (path === '/style-club/join' && typeof body?.hp === 'string' && body.hp.trim()) return response(202, { ok: true, status: 'pending_confirmation' }, { origin });
      if (!pending) pending = Promise.resolve(dependencies || dependencyFactory({ env })).catch(e => { pending = null; throw e; });
      const service = createStyleClubService(await pending);
      const result = path === '/style-club/join' ? await service.join(body, { ip }) : await service.confirm(body.token, { ip });
      if (html) {
        const copy = result.status === 'already_confirmed' ? 'This confirmation link has already been used. It does not change your current email preferences.' : 'Your weekly subscription is confirmed. You can unsubscribe from any weekly email.';
        return response(200, page('Thank you', `<p>${copy}</p><p><a href="${escapeHTML(settings.site + '/discover.html')}">Explore dog styles</a></p>`), { html: true });
      }
      return response(path === '/style-club/join' ? 202 : 200, result, { origin });
    } catch (e) {
      const error = e instanceof ClubError ? e : new ClubError(503, 'temporarily_unavailable', 'This request could not be confirmed. Please try again later.');
      return html ? response(error.status, page('Subscription update', `<p>${escapeHTML(error.message)}</p>`), { html: true })
        : response(error.status, { error: { code: error.code, message: error.message } }, { origin });
    }
  };
}

export function createWeeklyClubHandler({ env = process.env, dependencies, dependencyFactory = createAwsStyleClubDependencies,
  campaignReader = readWeeklyCampaign, catalogReader = readClubCatalog } = {}) {
  let pending;
  return async (event, context = {}) => {
    if (event?.requestContext || event?.['detail-type'] !== CLUB_EVENT_TYPE || event?.source !== CLUB_EVENT_SOURCE) return { status: 'skipped', reason: 'not_a_club_schedule' };
    const settings = dependencies?.settings || styleClubSettings(env);
    if (!settings.ready) return { status: 'skipped', reason: 'disabled' };
    try {
      const campaign = await campaignReader();
      if (campaign?.status !== 'approved') return { status: 'skipped', reason: 'campaign_not_approved' };
      const catalogData = await catalogReader();
      validateCampaign(campaign, { catalogData, settings, now: dependencies?.now ? dependencies.now() : Date.now() });
      if (!pending) pending = Promise.resolve(dependencies || dependencyFactory({ env })).catch(e => { pending = null; throw e; });
      return await dispatchWeeklyCampaign({ ...await pending, campaign, catalogData,
        shouldStop: () => typeof context.getRemainingTimeInMillis === 'function' && context.getRemainingTimeInMillis() < 10_000 });
    } catch (e) { return { status: e instanceof ClubError ? 'skipped' : 'paused', reason: e instanceof ClubError ? e.code : 'dependencies_unavailable' }; }
  };
}

export const handler = createStyleClubHandler();
export const weekly = createWeeklyClubHandler();
export default handler;
