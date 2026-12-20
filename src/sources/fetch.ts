import { teams } from '../config/teams';
import { sha256 } from '../hash';
import { dateSchema, SourceError, type SourceValidator } from './types';

const maxBytes = 2 * 1024 * 1024;
const timeoutMs = 10_000;
export function allowedUrl(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return false;
  if (url.href === teams.celtics.url || url.href === teams.patriots.url) return true;
  if (url.origin === 'https://api-web.nhle.com') return /^\/v1\/club-schedule-season\/BOS\/\d{8}$/.test(url.pathname) && !url.search;
  if (url.origin !== 'https://statsapi.mlb.com' || url.pathname !== '/api/v1/schedule') return false;
  const params = url.searchParams;
  const from = params.get('startDate');
  const to = params.get('endDate');
  return params.size === 5 && params.get('teamId') === '111' && params.get('sportId') === '1' && params.get('hydrate') === 'venue(location),broadcasts' && dateSchema.safeParse(from).success && dateSchema.safeParse(to).success && from! <= to! && from!.slice(0, 4) === to!.slice(0, 4);
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function readLimited(response: Response): Promise<string> {
  if (Number(response.headers.get('Content-Length')) > maxBytes || !response.body) {
    await response.body?.cancel();
    throw new SourceError('response-size');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new SourceError('response-size');
      try { body += decoder.decode(value, { stream: true }); }
      catch { throw new SourceError('invalid-encoding'); }
    }
    try { return body + decoder.decode(); }
    catch { throw new SourceError('invalid-encoding'); }
  } finally { await reader.cancel().catch(() => {}); }
}

// ZIP lookups use fixed provider endpoints, one bounded request each, and no
// redirects. Do not expose request URLs or error details to the public feed.
export async function fetchViewingLookup(address: string): Promise<unknown> {
  if (!/^https:\/\/(?:content-api-prod\.nba\.com\/public\/1\/leagues\/nba\/blackouts\?zip=\d{5}|api-web\.nhle\.com\/v1\/postal-lookup\/\d{5}|content\.mlb\.com\/data\/blackouts\/\d{5}\.json)$/.test(address)) {
    throw new SourceError('unsafe-url');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(address, { redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceError('viewing-lookup');
    }
    return JSON.parse(await readLimited(response));
  } finally { clearTimeout(timer); }
}
type Retrieved = { body: string; unchanged: boolean; validator: SourceValidator } | { body?: undefined; unchanged: true; validator: SourceValidator };
function validators(response: Response): SourceValidator {
  const etag = response.headers.get('ETag');
  const modified = response.headers.get('Last-Modified');
  return {
    etag: etag && etag.length <= 256 && /^(W\/)?"[^"\r\n]*"$/.test(etag) ? etag : undefined,
    lastModified: modified && modified.length <= 64 && Number.isFinite(Date.parse(modified)) ? modified : undefined,
  };
}
export async function fetchText(address: string, kind: 'json' | 'ics', previous?: SourceValidator, conditional = true): Promise<Retrieved> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let retryMs = 0;
    try {
      let url = new URL(address);
      const origin = url.origin;
      const original = url.href;
      let response: Response;
      let sentConditional = false;
      for (let redirects = 0; ; redirects++) {
        if (!allowedUrl(url) || url.origin !== origin) throw new SourceError('unsafe-url');
        const headers = new Headers({ Accept: kind === 'json' ? 'application/json' : 'text/calendar, application/octet-stream;q=0.8' });
        if (conditional && url.href === original) {
          if (previous?.etag) headers.set('If-None-Match', previous.etag);
          else if (previous?.lastModified) headers.set('If-Modified-Since', previous.lastModified);
        }
        sentConditional = headers.has('If-None-Match') || headers.has('If-Modified-Since');
        response = await fetch(url.href, { redirect: 'manual', signal: controller.signal, headers });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const target = response.headers.get('Location');
        await response.body?.cancel();
        if (!target || redirects >= 2) throw new SourceError('redirect');
        url = new URL(target, url);
      }
      if (response.status === 304) {
        if (!sentConditional || !previous) throw new SourceError('unexpected-304');
        const updated = validators(response);
        return { unchanged: true, validator: { etag: updated.etag ?? previous.etag, lastModified: updated.lastModified ?? previous.lastModified, digest: previous.digest } };
      }
      if (!response.ok) {
        const retryAfter = response.headers.get('Retry-After');
        const retrySeconds = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) : Math.max(0, (Date.parse(retryAfter) - Date.now()) / 1000)) : 0;
        await response.body?.cancel();
        if ((response.status === 429 || response.status >= 500) && attempt === 0 && retrySeconds <= 10) retryMs = Math.max(250, retrySeconds * 1000);
        else throw new SourceError(`http-${response.status}`);
      } else {
        if (response.headers.get('Content-Type')?.toLowerCase().includes('text/html')) {
          await response.body?.cancel();
          throw new SourceError('html-response');
        }
        const body = await readLimited(response);
        const digest = await sha256(body);
        return { body, unchanged: digest === previous?.digest, validator: { ...(url.href === original ? validators(response) : {}), digest } };
      }
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (attempt === 1) throw new SourceError(controller.signal.aborted ? 'timeout' : 'network');
      retryMs = 250;
    } finally { clearTimeout(timer); }
    await delay(retryMs + Math.random() * 250);
  }
  throw new SourceError('network');
}
