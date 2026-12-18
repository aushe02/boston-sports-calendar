import { teamKeys, teams } from './config/teams';
import { visibleEvents } from './calendar/reconcile';
import { readSnapshot, type Env, type Snapshot } from './storage';

const staleAfterMs = 24 * 60 * 60 * 1000;
function unavailable(head = false): Response {
  return new Response(head ? null : 'Calendar temporarily unavailable. Try again later.\n', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '900', 'Cache-Control': 'no-store' } });
}
function calendarResponse(request: Request, snapshot: Snapshot | null): Response {
  const head = request.method === 'HEAD';
  if (!snapshot?.calendar || !snapshot.etag || !snapshot.calendarModifiedAt) return unavailable(head);
  const modified = new Date(snapshot.calendarModifiedAt);
  const headers = { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="boston-sports.ics"', 'Cache-Control': 'public, max-age=300', ETag: snapshot.etag, 'Last-Modified': modified.toUTCString(), 'X-Content-Type-Options': 'nosniff' };
  const noneMatch = request.headers.get('If-None-Match');
  const since = request.headers.get('If-Modified-Since');
  const matches = noneMatch !== null ? noneMatch.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === snapshot.etag) : since !== null && Number.isFinite(Date.parse(since)) && Math.floor(modified.getTime() / 1000) * 1000 <= Date.parse(since);
  return new Response(head || matches ? null : snapshot.calendar, { status: matches ? 304 : 200, headers });
}
function health(snapshot: Snapshot | null): Response {
  const now = new Date().toISOString();
  const teamStatus = Object.fromEntries(teamKeys.map(team => {
    const state = snapshot?.teams[team];
    const stale = !state?.lastSuccessfulFetchAt || Date.parse(now) - Date.parse(state.lastSuccessfulFetchAt) >= staleAfterMs;
    return [team, { status: stale ? 'stale' : state?.lastError ? 'error' : 'ok', eventCount: state ? visibleEvents(state.records, snapshot!.calendarModifiedAt ?? snapshot!.lastRefreshAttemptAt).length : 0, lastSuccessfulFetchAt: state?.lastSuccessfulFetchAt ?? null, lastError: state?.lastError ?? null }];
  }));
  const degraded = !snapshot?.calendar || Object.values(teamStatus).some(team => team.status !== 'ok');
  return Response.json({ status: !snapshot?.calendar ? 'initializing' : degraded ? 'degraded' : 'ok', calendarLastChangedAt: snapshot?.calendarModifiedAt ?? null, lastRefreshAttemptAt: snapshot?.lastRefreshAttemptAt ?? null, teams: teamStatus }, { status: degraded ? 503 : 200, headers: { 'Cache-Control': 'no-store' } });
}
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!['/', '/health', '/boston-sports.ics'].includes(url.pathname)) return new Response('Not found', { status: 404 });
  const allow = url.pathname === '/boston-sports.ics' ? ['GET', 'HEAD'] : ['GET'];
  if (!allow.includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: allow.join(', ') } });
  if (url.pathname === '/') {
    const address = `${url.origin}/boston-sports.ics`;
    return new Response(`Boston Sports\n\n${teamKeys.map(team => teams[team].name).join('\n')}\n\nSubscribe by URL in your calendar app:\n${address}\n${address.replace(/^https?:/, 'webcal:')}\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  try {
    const snapshot = await readSnapshot(env);
    return url.pathname === '/health' ? health(snapshot) : calendarResponse(request, snapshot);
  } catch {
    return url.pathname === '/health' ? Response.json({ status: 'unavailable' }, { status: 503 }) : unavailable(request.method === 'HEAD');
  }
}
