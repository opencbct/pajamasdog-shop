// Route this prefix before the existing checkout routes. Config stays SDK-free.
import { createStyleService, publicConfig, sessionFrom, StyleError } from './style-render-core.mjs';
import { styleSettings, createAwsStyleDependencies } from './style-render-aws.mjs';

const response = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json',
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, body: JSON.stringify(body) });
function bodyOf(event) {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  if (Buffer.byteLength(raw) > 12_000) throw new StyleError(413, 'request_too_large', 'Send only the breed and product selections.');
  try { return JSON.parse(raw); } catch { throw new StyleError(400, 'invalid_json', 'Send a JSON selection.'); }
}

export function createStyleHandler({ env = process.env, dependencies, dependencyFactory = createAwsStyleDependencies } = {}) {
  let pending;
  return async event => {
    const method = event.requestContext?.http?.method || event.httpMethod || '';
    const path = (event.rawPath || event.path || '').replace(/\/$/, '');
    const settings = dependencies?.settings || styleSettings(env);
    try {
      if (method === 'GET' && path === '/style-render/config') return response(200, publicConfig(settings));
      const create = method === 'POST' && path === '/style-render';
      const purchase = method === 'POST' && path === '/style-render/pack';
      const status = method === 'GET' && /^\/style-render\/sty_[a-f0-9]{40}$/.test(path);
      if (!create && !purchase && !status) return response(404, { error: { code: 'not_found', message: 'Route not found.' } });
      if ((create || purchase) && !settings.ready) throw new StyleError(503, 'render_unavailable', 'Paid outfit rendering is not available yet. No payment or credit was taken.');
      if (status && !settings.configured) throw new StyleError(503, 'status_unavailable', 'Render status is temporarily unavailable.');
      const session = purchase ? null : sessionFrom(event);
      const body = status ? null : bodyOf(event);
      if (!pending) pending = Promise.resolve(dependencies || dependencyFactory({ env })).catch(e => { pending = null; throw e; });
      const service = createStyleService(await pending);
      if (purchase) return response(200, await service.purchase(body));
      if (create) return response(202, await service.create(session, body));
      return response(200, await service.status(session, path.slice('/style-render/'.length)));
    } catch (e) {
      // Never log the event, headers, Stripe sessions, provider URLs or raw errors.
      if (e instanceof StyleError) return response(e.status, { error: { code: e.code, message: e.message } });
      return response(503, { error: { code: 'temporarily_unavailable', message: 'The request could not be confirmed. Keep the same request ID and try again.' } });
    }
  };
}

export const handler = createStyleHandler();
export default handler;
