import { describe, it, expect, vi, afterEach } from 'vitest';
import { icsAdapter, parseTeamCalendar } from '../src/sources/ics';
import { parseNhl, nhlSeasonStart, nhlAdapter } from '../src/sources/nhl';
import { parseMlb, mlbAdapter } from '../src/sources/mlb';
import { fetchText } from '../src/sources/fetch';
import { teams } from '../src/config/teams';
import { event, ics, nhlGame, mlbGame, mlbResponse } from './fixtures';
import { sourceCacheVersion, type FetchResult, type SourceCache } from '../src/sources/types';

function cache(result: FetchResult): SourceCache {
  return { version: sourceCacheVersion, validators: result.validators!, games: result.games, coverage: result.coverage };
}

afterEach(() => vi.unstubAllGlobals());
describe('provider adapters', () => {
  it('uses ICS UID, duration, date-only and side; ignores non-game content', () => {
    const body = ics(event('UID:nba@16106127380022600001', 'SUMMARY:Boston Celtics @ Brooklyn Nets', 'DTSTART:20261220T000000Z', 'DURATION:PT3H'), event('UID:two', 'SUMMARY:Miami Heat @ Boston Celtics', 'DTSTART;VALUE=DATE:20261221'), event('UID:advert', 'SUMMARY:Buy tickets', 'DTSTART:20261220T000000Z'), event('UID:placeholder', 'SUMMARY:TBD @ Boston Celtics', 'DTSTART:20261220T000000Z'));
    const games = parseTeamCalendar('celtics', body);
    expect(games).toHaveLength(2);
    expect(games[0]).toMatchObject({ designation: 'away', seasonType: 'regular', start: { kind: 'timed', startUtc: '2026-12-20T00:00:00.000Z', endUtc: '2026-12-20T03:00:00.000Z' } });
    expect(games[1]).toMatchObject({ designation: 'home', status: 'tentative', start: { kind: 'date-only', date: '2026-12-21' } });
  });
  it('resolves embedded VTIMEZONE across both DST changes and rejects unknown floating times', () => {
    const zone = ['BEGIN:VTIMEZONE','TZID:America/New_York','BEGIN:STANDARD','DTSTART:19701101T020000','RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU','TZOFFSETFROM:-0400','TZOFFSETTO:-0500','END:STANDARD','BEGIN:DAYLIGHT','DTSTART:19700308T020000','RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU','TZOFFSETFROM:-0500','TZOFFSETTO:-0400','END:DAYLIGHT','END:VTIMEZONE'].join('\r\n');
    const games = parseTeamCalendar('patriots', ics(zone, event('UID:spring', 'SUMMARY:New England Patriots at New York Jets', 'DTSTART;TZID=America/New_York:20270314T193000'), event('UID:fall', 'SUMMARY:New York Jets at New England Patriots', 'DTSTART;TZID=America/New_York:20271107T193000')));
    expect(games.map(g => g.start)).toMatchObject([{ startUtc: '2027-03-14T23:30:00.000Z' }, { startUtc: '2027-11-08T00:30:00.000Z' }]);
    expect(() => parseTeamCalendar('patriots', ics(event('UID:a', 'SUMMARY:New England Patriots at New York Jets', 'DTSTART:20261220T193000')))).toThrow('floating-time');
  });
  it('validates NHL season, status, side and next season coverage', async () => {
    expect(parseNhl({ currentSeason: 20262027, games: [nhlGame] }, 20262027)[0]).toMatchObject({ sourceId: '2026020001', designation: 'away', opponent: 'New Jersey Devils' });
    expect(() => parseNhl({ currentSeason: 20262027, games: [{ ...nhlGame, awayTeam: nhlGame.homeTeam }] }, 20262027)).toThrow('wrong-team');
    expect(nhlSeasonStart('2027-01-01')).toBe(2026);
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith('20262027') ? { currentSeason: 20262027, games: [nhlGame] } : { currentSeason: 20272028, games: [] }));
    vi.stubGlobal('fetch', fetch);
    const result = await nhlAdapter.fetchSchedule('bruins', '2026-12-01', '2027-12-01');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.coverage.map(c => c.complete)).toEqual([true, false]);
  });
  it('preserves doubleheaders and explicit MLB TBD flags, including valid midnight', () => {
    const games = parseMlb(mlbResponse(mlbGame, { ...mlbGame, gamePk: 100002, status: { ...mlbGame.status, startTimeTBD: true } }), '2027-03-01', '2027-03-31');
    expect(games.map(g => g.sourceId)).toEqual(['100001', '100002']);
    expect(games[0].start).toMatchObject({ kind: 'timed', startUtc: '2027-03-10T00:00:00Z' });
    expect(games[1].start).toEqual({ kind: 'date-only', date: '2027-03-09' });
    expect(() => parseMlb({ ...mlbResponse(mlbGame), totalGames: 3 }, '2027-03-01', '2027-03-31')).toThrow('truncated-response');
  });
  it('reconciles a postponed MLB row and its explicitly linked replacement with the same gamePk', () => {
    const original = { ...mlbGame, officialDate: '2027-03-10', status: { ...mlbGame.status, detailedState: 'Postponed', abstractGameState: 'Final' }, rescheduleDate: '2027-03-10T20:00:00Z', rescheduleGameDate: '2027-03-10' };
    const replacement = { ...mlbGame, officialDate: '2027-03-10', gameDate: original.rescheduleDate, rescheduledFrom: mlbGame.gameDate, rescheduledFromDate: '2027-03-09' };
    const body = { totalGames: 2, dates: [{ date: '2027-03-09', games: [original] }, { date: '2027-03-10', games: [replacement] }] };
    expect(parseMlb(body, '2027-03-01', '2027-03-31')).toMatchObject([{ sourceId: String(mlbGame.gamePk), status: 'scheduled', start: { kind: 'timed', startUtc: original.rescheduleDate } }]);
    expect(parseMlb({ totalGames: 1, dates: [body.dates[0]] }, '2027-03-01', '2027-03-31')[0].start).toMatchObject({ startUtc: original.rescheduleDate });
  });
  it('queries MLB calendar years individually, including valid empty offseason', async () => {
    const mock = vi.fn(async (address: string) => {
      const url = new URL(address);
      return Response.json(url.searchParams.get('startDate')?.startsWith('2027') ? mlbResponse(mlbGame) : { totalGames: 0, dates: [] });
    });
    vi.stubGlobal('fetch', mock);
    const result = await mlbAdapter.fetchSchedule('redsox', '2026-11-17', '2027-12-31');
    expect(mock).toHaveBeenCalledTimes(2);
    expect(new URL(mock.mock.calls[0][0]).searchParams.get('hydrate')).toBe('venue(location),broadcasts');
    expect(result.games).toHaveLength(1);
    expect(result.coverage.every(span => span.complete)).toBe(true);
  });
  it('reuses validated ICS games on 304, with a new rolling coverage window', async () => {
    const body = ics(...['Chicago Bulls', 'Miami Heat', 'Brooklyn Nets'].map((opponent, index) => event(`UID:${index}`, `SUMMARY:${opponent} @ Boston Celtics`, 'DTSTART:20261220T000000Z')));
    const mock = vi.fn().mockResolvedValueOnce(new Response(body, { headers: { ETag: '"celtics-v1"' } })).mockResolvedValueOnce(new Response(null, { status: 304 }));
    vi.stubGlobal('fetch', mock);
    const first = await icsAdapter.fetchSchedule('celtics', '2026-11-17', '2027-12-31');
    const second = await icsAdapter.fetchSchedule('celtics', '2026-11-18', '2028-01-01', cache(first));
    expect(new Headers(mock.mock.calls[1][1].headers).get('If-None-Match')).toBe('"celtics-v1"');
    expect(second.games).toBe(first.games);
    expect(second.coverage).toEqual([{ from: '2026-11-18', to: '2028-01-01', complete: false }]);
  });
  it('uses cached NHL seasons independently when a different season changes', async () => {
    const future = { ...nhlGame, id: 2027020001, season: 20272028, gameDate: '2027-10-01', startTimeUTC: '2027-10-01T19:00:00Z' };
    const mock = vi.fn()
      .mockResolvedValueOnce(Response.json({ currentSeason: 20262027, games: [nhlGame] }, { headers: { ETag: 'W/"current"' } }))
      .mockResolvedValueOnce(Response.json({ currentSeason: 20272028, games: [] }, { headers: { ETag: '"next-empty"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(Response.json({ currentSeason: 20272028, games: [future] }, { headers: { ETag: '"next-published"' } }));
    vi.stubGlobal('fetch', mock);
    const first = await nhlAdapter.fetchSchedule('bruins', '2026-12-01', '2027-12-01');
    const second = await nhlAdapter.fetchSchedule('bruins', '2026-12-01', '2027-12-01', cache(first));
    expect(new Headers(mock.mock.calls[2][1].headers).get('If-None-Match')).toBe('W/"current"');
    expect(second.games.map(game => game.sourceId)).toEqual(['2026020001', '2027020001']);
    expect(second.coverage.map(span => span.complete)).toEqual([true, true]);
  });
  it('reuses MLB games only if every requested range has the same verified body digest', async () => {
    let changed = false;
    const mock = vi.fn(async (address: string) => {
      const url = new URL(address);
      return Response.json(url.searchParams.get('startDate')?.startsWith('2027') ? mlbResponse(changed ? { ...mlbGame, gamePk: 100002 } : mlbGame) : { totalGames: 0, dates: [] });
    });
    vi.stubGlobal('fetch', mock);
    const first = await mlbAdapter.fetchSchedule('redsox', '2026-11-17', '2027-12-31');
    const second = await mlbAdapter.fetchSchedule('redsox', '2026-11-17', '2027-12-31', cache(first));
    expect(second.games).toBe(first.games);
    changed = true;
    const third = await mlbAdapter.fetchSchedule('redsox', '2026-11-17', '2027-12-31', cache(second));
    expect(third.games.map(game => game.sourceId)).toEqual(['100002']);
  });
});
describe('bounded retrieval', () => {
  it('retries transient 5xx once and handles 429 Retry-After', async () => {
    const mock = vi.fn().mockResolvedValueOnce(new Response('error', { status: 502 })).mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch', mock);
    expect((await fetchText(teams.celtics.url, 'ics')).body).toBe('ok');
    expect(mock).toHaveBeenCalledTimes(2);
    mock.mockReset().mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('http-429');
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('rejects unsafe redirects, oversized streams and ordinary errors', async () => {
    const mock = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/private' } }));
    vi.stubGlobal('fetch', mock);
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('unsafe-url');
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockReset().mockResolvedValue(new Response('x'.repeat(2 * 1024 * 1024 + 1)));
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('response-size');
    mock.mockReset().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('http-403');
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('does not treat an unsolicited 304 or invalid encoding as a successful source response', async () => {
    const mock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 304 })).mockResolvedValueOnce(new Response(new Uint8Array([0xff])));
    vi.stubGlobal('fetch', mock);
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('unexpected-304');
    await expect(fetchText(teams.celtics.url, 'ics')).rejects.toThrow('invalid-encoding');
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it('aborts hung sources after the bounded timeout, retries once, and reports timeout', async () => {
    vi.useFakeTimers();
    try {
      const mock = vi.fn((_address: string, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }));
      vi.stubGlobal('fetch', mock);
      const pending = fetchText(teams.celtics.url, 'ics');
      const assertion = expect(pending).rejects.toThrow('timeout');
      await vi.advanceTimersByTimeAsync(22_000);
      await assertion;
      expect(mock).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});
