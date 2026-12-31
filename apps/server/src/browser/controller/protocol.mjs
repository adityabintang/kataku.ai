// Shared by the Node controller and its fixed-command relay. No model code is evaluated.
export const PROTOCOL_VERSION = 1;
export const MAX_REQUEST_BYTES = 16384;
export class ControllerError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const invalid = () => { throw new ControllerError('invalid_input', 'Invalid browser action or arguments.'); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function keys(value, allowed) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) invalid();
}
function text(value, max) { if (typeof value !== 'string' || !value.length || value.length > max || /[\u0000-\u001f]/.test(value)) invalid(); return value; }
function integer(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}
export function parseAction(input) {
  if (!object(input)) invalid();
  const action = input.action ?? 'open_url';
  switch (action) {
    case 'open_url': keys(input, ['action','url']); return { action, url: text(input.url, 4096) };
    case 'snapshot': case 'get_links': case 'go_back': case 'close':
      keys(input, ['action']); return { action };
    case 'extract_text':
      keys(input, ['action','cursor']);
      if (input.cursor !== undefined && !/^[a-f0-9]{16}:\d{1,6}$/.test(input.cursor)) invalid();
      return { action, ...(input.cursor === undefined ? {} : { cursor: input.cursor }) };
    case 'click':
      keys(input, ['action','ref']);
      if (typeof input.ref !== 'string' || !/^[a-f0-9]{16}:e\d{1,2}$/.test(input.ref)) invalid();
      return { action, ref: input.ref };
    case 'scroll':
      keys(input, ['action','direction','pixels']);
      if (!['up','down'].includes(input.direction)) invalid();
      return { action, direction: input.direction, pixels: integer(input.pixels, 600, 1, 1800) };
    case 'wait':
      keys(input, ['action','timeoutMs']); return { action, timeoutMs: integer(input.timeoutMs, 500, 0, 2000) };
    case 'screenshot':
      keys(input, ['action','fullPage']);
      if (input.fullPage !== undefined && input.fullPage !== false) invalid();
      return { action, fullPage: false };
    default: invalid();
  }
}
export function parseEnvelope(value) {
  keys(value, ['protocol','id','token','identity','lease','action']);
  if (value.protocol !== PROTOCOL_VERSION) invalid();
  const id = text(value.id, 128);
  const token = text(value.token, 64);
  if (!/^[a-f0-9]{64}$/.test(token)) invalid();
  keys(value.identity, ['organizationId','userId','conversationId','runId']);
  for (const name of ['organizationId','userId','conversationId','runId']) {
    if (typeof value.identity[name] !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.identity[name])) invalid();
  }
  keys(value.lease, ['owner','version','expiresAt']);
  text(value.lease.owner, 128);
  if (value.lease.version === undefined) invalid();
  integer(value.lease.version, undefined, 1, Number.MAX_SAFE_INTEGER);
  if (!Number.isFinite(value.lease.expiresAt)) invalid();
  return { ...value, id, action: parseAction(value.action) };
}
export function safeUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new ControllerError('blocked_url', 'URL is not valid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new ControllerError('blocked_url', 'Only public HTTP(S) navigation without credentials is supported.');
  url.hash = '';
  for(const key of [...url.searchParams.keys()])
    if(/token|password|passwd|secret|credential|authorization|signature|session|csrf|^(api.?key|key|sig|auth|code|fbclid|gclid|utm_.+)$/i.test(key))url.searchParams.delete(key);
  if(url.href.length>2048)throw new ControllerError('blocked_url','Public source URL is too long to preserve safely.');
  return url.href;
}
export function safeText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
export function errorResult(error) {
  if (error instanceof ControllerError) return { ok: false, error: { code: error.code, message: error.message } };
  // Engine/SDK exceptions can include endpoints, profile paths and request data.
  const timeout = error?.name === 'TimeoutError';
  return { ok: false, error: { code: timeout ? 'navigation_timeout' : 'render_failed', message: timeout ? 'Browser operation timed out.' : 'Browser operation failed.' } };
}
