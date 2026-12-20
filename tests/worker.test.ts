import { env, exports } from 'cloudflare:workers';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { type Env, snapshotKey, readSnapshot } from '../src/storage';
import { refreshCalendar } from '../src/refresh';
import { event, game, ics, later, mlbGame, mlbResponse, nhlGame, now, schedules, source } from './fixtures';
import { SourceError, type ScheduleAdapter } from '../src/sources/types';
import { addDays, windowFor } from '../src/calendar/normalize';
import worker from '../src/index';
import { teams } from '../src/config/teams';
import { loadViewingMarkets } from '../src/sources/viewing-markets';
import ICAL from 'ical.js';

const bindings = env as unknown as Env;
const get = (path: string, options?: RequestInit) => exports.default.fetch(`https://example.test${path}`, options);
const failure = { async fetchSchedule() { throw new SourceError('http-503'); } };
beforeEach(async () => { await bindings.CALENDAR_KV.delete(snapshotKey); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it('reads the runtime ZIP, refreshes regional guidance when it changes, and never publishes it', async () => {
  const outbound = vi.fn(async (address: string) => {
    const url = new URL(address);
    const newYork = url.searchParams.get('zip') === '10001' || url.pathname.includes('10001');
    if (url.hostname === 'content-api-prod.nba.com') return Response.json({ results: [{ name: newYork ? 'knicks' : 'celtics' }] });
    if (url.hostname === 'api-web.nhle.com') return Response.json([{ teamName: { default: newYork ? 'New York Rangers' : 'Boston Bruins' } }]);
    if (url.hostname === 'content.mlb.com') return Response.json({ teams: [newYork ? 'NYY' : 'BOS'] });
    throw new Error('Unexpected outbound request');
  });
  vi.stubGlobal('fetch', outbound);
  const match = game('celtics', { opponent: 'Miami Heat', broadcasts: [{ name: 'NBC Sports Boston', scope: 'regional' }] });
  const sources = schedules({ celtics: source('celtics', [match]) });
  const first = await refreshCalendar({ CALENDAR_KV: bindings.CALENDAR_KV, VIEWING_ZIP: '10001' }, sources, new Date(now));
  const description = (calendar: string) => new ICAL.Component(ICAL.parse(calendar)).getAllSubcomponents('vevent')
    .find(event => String(event.getFirstPropertyValue('summary')).includes('Miami Heat'))?.getFirstPropertyValue('description');
  expect(description(first.calendar!)).toContain('out-of-market)');
  expect(JSON.stringify(first)).not.toContain('10001.json');
  expect(first.calendar).not.toContain('10001');
  expect(first.viewingMarkets).toEqual({ NBA: ['knicks'], NHL: ['new york rangers'], MLB: ['147'] });
  const second = await refreshCalendar({ CALENDAR_KV: bindings.CALENDAR_KV, VIEWING_ZIP: '02108' }, sources, new Date(later));
  expect(description(second.calendar!)).toContain('NBA League Pass local blackout');
  expect(second.calendar).not.toContain('02108');
  expect(second.teams.celtics.records[0].uid).toBe(first.teams.celtics.records[0].uid);
  expect(second.teams.celtics.records[0].publication?.sequence).toBe(1);
  expect(outbound).toHaveBeenCalledTimes(6);
  const unconfigured = await refreshCalendar({ CALENDAR_KV: bindings.CALENDAR_KV }, sources, new Date(later));
  expect(description(unconfigured.calendar!)).toContain('check local blackout');
  expect(outbound).toHaveBeenCalledTimes(6);
});
it('removes legacy location descriptions even when the schedule sources are unavailable', async () => {
  const first = await refreshCalendar(bindings, schedules(), new Date(now));
  const record = first.teams.celtics.records[0];
  const publication = record.publication!;
  const description = publication.fields.findIndex(field => field.startsWith('DESCRIPTION:'));
  publication.fields[description] += ' Legacy location 99999';
  first.renderVersion = 2;
  first.calendar = first.calendar!.replace('Where to watch', 'Watch 99999');
  expect(first.calendar).toContain('99999');
  await bindings.CALENDAR_KV.put(snapshotKey, JSON.stringify(first));
  const migrated = await refreshCalendar(bindings, schedules({ celtics: failure, bruins: failure, redsox: failure, patriots: failure }), new Date(later));
  expect(migrated.calendar).not.toContain('99999');
  expect(migrated.teams.celtics.records[0].publication?.fields.join('')).not.toContain('99999');
  expect(migrated.teams.celtics.records[0].uid).toBe(record.uid);
  expect(migrated.teams.celtics.records[0].publication?.sequence).toBe(publication.sequence + 1);
});
it('treats unavailable ZIP lookups as unknown and skips invalid ZIP values', async () => {
  const outbound = vi.fn(async (address: string) => {
    if (address.includes('content.mlb.com')) return Response.json({ teams: ['BOS'] });
    return new Response(null, { status: 503 });
  });
  vi.stubGlobal('fetch', outbound);
  expect(await loadViewingMarkets('invalid')).toEqual({});
  expect(outbound).not.toHaveBeenCalled();
  expect(await loadViewingMarkets('02108')).toEqual({ NBA: undefined, NHL: undefined, MLB: ['111'] });
  expect(outbound).toHaveBeenCalledTimes(3);
});
it('invokes the production cron entry point and all four source adapters inside Workers', async () => {
  vi.setSystemTime(new Date(now));
  const sample = (summaries: string[]) => ics(...summaries.map((summary, i) => event(`UID:fixture-${i}`, `SUMMARY:${summary}`, `DTSTART:202612${20 + i}T190000Z`)));
  const outbound = vi.fn(async (address: string, options?: RequestInit) => {
    if (address === teams.celtics.url) return new Headers(options?.headers).has('If-None-Match') ? new Response(null, { status: 304 }) : new Response(sample(['Boston Celtics @ Brooklyn Nets', 'Boston Celtics @ New York Knicks', 'Miami Heat @ Boston Celtics']), { headers: { ETag: '"nba"' } });
    if (address === teams.patriots.url) return new Response(sample(['New York Jets at New England Patriots', 'New England Patriots at New York Jets', 'Buffalo Bills at New England Patriots']));
    if (address === `${teams.bruins.url}20262027`) return Response.json({ currentSeason: 20262027, games: [nhlGame] });
    if (address === `${teams.bruins.url}20272028`) return Response.json({ currentSeason: 20272028, games: [] });
    const url = new URL(address);
    if (url.origin === 'https://statsapi.mlb.com') return Response.json(url.searchParams.get('startDate')?.startsWith('2027') ? mlbResponse(mlbGame) : { totalGames: 0, dates: [] });
    throw new Error('Unexpected outbound request');
  });
  vi.stubGlobal('fetch', outbound);
  const context = createExecutionContext();
  worker.scheduled(createScheduledController({ cron: '15 */6 * * *' }), bindings, context);
  await waitOnExecutionContext(context);
  const response = await get('/boston-sports.ics');
  expect(response.status).toBe(200);
  const body = await response.text();
  for (const meta of Object.values(teams)) expect(body).toContain(`CATEGORIES:${meta.league},${meta.name}`);
  expect(outbound).toHaveBeenCalledTimes(7);
  const first = await readSnapshot(bindings);
  vi.setSystemTime(new Date(later));
  const next = createExecutionContext();
  worker.scheduled(createScheduledController({ cron: '15 */6 * * *' }), bindings, next);
  await waitOnExecutionContext(next);
  const second = await readSnapshot(bindings);
  expect(second?.etag).toBe(first?.etag);
  expect(second?.calendar).toBe(first?.calendar);
  expect(second?.calendarModifiedAt).toBe(first?.calendarModifiedAt);
  expect(second?.teams.celtics.lastSuccessfulFetchAt).toBe(later);
  expect(second?.teams.celtics.sourceCache?.validators[teams.celtics.url].etag).toBe('"nba"');
  expect(outbound).toHaveBeenCalledTimes(14);
});
it('bootstraps across partial refresh, returns 503 until all four teams succeeded', async () => {
  await refreshCalendar(bindings, schedules({ patriots: failure }), new Date(now));
  expect((await get('/boston-sports.ics')).status).toBe(503);
  expect((await get('/health')).status).toBe(503);
  await refreshCalendar(bindings, schedules({ celtics: failure }), new Date(later));
  const response = await get('/boston-sports.ics');
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('Patriots');
  expect((await get('/health')).status).toBe(503);
});
it('retains last-known-good state, updates successful teams, caches identical bytes', async () => {
  const first = await refreshCalendar(bindings, schedules(), new Date(now));
  const stable = await refreshCalendar(bindings, schedules(), new Date(later));
  expect(stable.calendar).toBe(first.calendar);
  expect(stable.etag).toBe(first.etag);
  expect(stable.calendarModifiedAt).toBe(first.calendarModifiedAt);
  const changed = await refreshCalendar(bindings, schedules({ bruins: failure, redsox: source('redsox', [game('redsox', { venue: 'New venue' })]) }), new Date(later));
  expect(changed.calendar).toContain('New venue');
  expect(changed.teams.bruins.records).toEqual(stable.teams.bruins.records);
  expect(changed.etag).not.toBe(first.etag);
  const allFailed = await refreshCalendar(bindings, schedules({ bruins: failure, redsox: failure, patriots: failure, celtics: failure }), new Date('2026-12-18T00:00:00Z'));
  expect(allFailed.calendar).toBe(changed.calendar);
  expect(allFailed.etag).toBe(changed.etag);
});
it('handles GET, HEAD, conditional headers, routes and no writes or source requests', async () => {
  vi.setSystemTime(new Date(now));
  const snapshot = await refreshCalendar(bindings, schedules(), new Date());
  const response = await get('/boston-sports.ics');
  const etag = response.headers.get('ETag')!;
  expect(response.headers.get('Content-Type')).toContain('text/calendar');
  expect(response.headers.get('Last-Modified')).toBeTruthy();
  expect(await response.text()).toBe(snapshot.calendar);
  const request = vi.spyOn(globalThis, 'fetch');
  const head = await get('/boston-sports.ics', { method: 'HEAD' });
  expect(head.headers.get('ETag')).toBe(etag);
  expect(await head.text()).toBe('');
  for (const tag of [etag, `"other", W/${etag}`, '*']) {
    const conditional = await get('/boston-sports.ics', { headers: { 'If-None-Match': tag } });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe('');
  }
  expect((await get('/boston-sports.ics', { headers: { 'If-Modified-Since': response.headers.get('Last-Modified')! } })).status).toBe(304);
  expect((await get('/boston-sports.ics', { headers: { 'If-None-Match': '"other"', 'If-Modified-Since': response.headers.get('Last-Modified')! } })).status).toBe(200);
  expect((await get('/refresh')).status).toBe(404);
  expect((await get('/boston-sports.ics', { method: 'POST' })).status).toBe(405);
  expect((await get('/health')).status).toBe(200);
  expect(request).not.toHaveBeenCalled();
  expect(await readSnapshot(bindings)).toEqual(snapshot);
});
it('allows validated offseason coverage, rejects malformed team data, and retains the public snapshot on failed writes', async () => {
  const first = await refreshCalendar(bindings, schedules({ redsox: source('redsox', []) }), new Date(now));
  expect(first.calendar).toBeTruthy();
  expect(first.teams.redsox.records).toHaveLength(0);
  const malformed = source('bruins', [game('celtics')]);
  const next = await refreshCalendar(bindings, schedules({ bruins: malformed, redsox: source('redsox', [game('redsox')]) }), new Date(later));
  expect(next.teams.bruins.lastError).toBe('wrong-team');
  expect(next.teams.bruins.records).toEqual(first.teams.bruins.records);
  expect(next.calendar).not.toBe(first.calendar);
  const brokenStorage = {
    CALENDAR_KV: {
      get: bindings.CALENDAR_KV.get.bind(bindings.CALENDAR_KV),
      async put() { throw new Error('write failed'); },
    } as unknown as KVNamespace,
  };
  await expect(refreshCalendar(brokenStorage, schedules(), new Date('2026-12-18T00:00:00Z'))).rejects.toThrow('storage-write');
  expect(await readSnapshot(bindings)).toEqual(next);
});
it('reconciles cached games when the window changes or an authoritative absence is pending', async () => {
  const futureDay = addDays(windowFor(new Date(now)).to, 1);
  const future = game('celtics', { sourceId: 'future', start: { kind: 'date-only', date: futureDay }, status: 'tentative' });
  const initial = ['a', 'b', 'c', 'd', 'e'].map(sourceId => game('redsox', { sourceId }));
  const cacheable = (team: 'celtics' | 'redsox', games: ReturnType<typeof game>[], reuse = false): ScheduleAdapter => ({
    async fetchSchedule(_team, from, to, previous) {
      return { team, games: reuse ? previous!.games : games, coverage: [{ from, to, complete: team === 'redsox' }], fetchedAt: now, validators: { fixture: { etag: '"fixture"' } } };
    },
  });
  const first = await refreshCalendar(bindings, schedules({ celtics: cacheable('celtics', [game('celtics'), future]), redsox: cacheable('redsox', initial) }), new Date(now));
  expect(first.teams.celtics.records).toHaveLength(1);
  const missing = await refreshCalendar(bindings, schedules({ celtics: cacheable('celtics', [], true), redsox: cacheable('redsox', initial.slice(1)) }), new Date(later));
  expect(missing.teams.redsox.records[0].absences).toBe(1);
  const second = await refreshCalendar(bindings, schedules({ celtics: cacheable('celtics', [], true), redsox: cacheable('redsox', [], true) }), new Date('2026-12-17T19:00:00Z'));
  expect(second.teams.redsox.records[0].publication?.fields).toContain('STATUS:CANCELLED');
  const tomorrow = await refreshCalendar(bindings, schedules({ celtics: cacheable('celtics', [], true), redsox: cacheable('redsox', [], true) }), new Date('2026-12-18T12:00:00Z'));
  expect(tomorrow.teams.celtics.records).toHaveLength(2);
  expect(tomorrow.calendar).toContain(`DTSTART;VALUE=DATE:${futureDay.replace(/-/g, '')}`);
});
