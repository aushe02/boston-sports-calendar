import { describe, it, expect } from 'vitest';
import ICAL from 'ical.js';
import { reconcile, visibleEvents } from '../src/calendar/reconcile';
import { identity, normalizeResult, localDate, windowFor, nflPhase } from '../src/calendar/normalize';
import { renderCalendar } from '../src/calendar/render';
import { game, source, now, later } from './fixtures';
import type { Game } from '../src/sources/types';

const result = (games: Game[], complete = true) => source('redsox', games, complete).fetchSchedule('redsox', '', '');
describe('reconciliation', () => {
  it('preserves unchanged bytes and revisions; revises changed time and venue once', async () => {
    const original = game('redsox');
    const first = await reconcile([], await result([original]), now);
    const second = await reconcile(first, await result([original]), later);
    expect(renderCalendar(visibleEvents(first, now))).toEqual(renderCalendar(visibleEvents(second, later)));
    const changed = await reconcile(second, await result([{ ...original, venue: 'New venue', start: { kind: 'timed', startUtc: '2026-12-21T00:00:00Z' } }]), later);
    expect(changed[0].uid).toBe(first[0].uid);
    expect(changed[0].publication).toMatchObject({ sequence: 1, modifiedAt: later });
  });
  it('updates broadcast descriptions without changing the published game identity', async () => {
    const original = game('redsox');
    const first = await reconcile([], await result([original]), now);
    const changed = await reconcile(first, await result([{ ...original, broadcasts: [{ name: 'Apple TV', scope: 'national' }] }]), later);
    expect(changed[0].uid).toBe(first[0].uid);
    expect(changed[0].publication?.sequence).toBe(1);
    const calendar = new ICAL.Component(ICAL.parse(renderCalendar(visibleEvents(changed, later))));
    expect(calendar.getFirstSubcomponent('vevent')?.getFirstPropertyValue('description')).toContain('Streaming: Apple TV');
  });
  it('keeps identity through date-only confirmation, postponement, cancellation and revival', async () => {
    const original = game('redsox', { start: { kind: 'date-only', date: '2026-12-20' }, status: 'tentative' });
    const first = await reconcile([], await result([original]), now);
    expect(first[0].publication?.fields).toContain('DTEND;VALUE=DATE:20261221');
    const timed = game('redsox');
    const second = await reconcile(first, await result([timed]), later);
    const postponed = await reconcile(second, await result([{ ...timed, status: 'postponed', start: { kind: 'unknown' } }]), later);
    expect(postponed[0].publication?.fields).toContain('STATUS:CANCELLED');
    expect(postponed[0].publication?.fields[0]).toBe(second[0].publication?.fields[0]);
    expect(visibleEvents(postponed, '2027-01-10T00:00:00Z')).toHaveLength(1);
    expect(visibleEvents(postponed, '2027-01-20T00:00:00Z')).toHaveLength(0);
    const revived = await reconcile(postponed, await result([timed]), '2027-01-20T00:00:00Z');
    expect(revived[0].uid).toBe(first[0].uid);
    expect(revived[0].publication?.sequence).toBe(3);
  });
  it('reconciles regenerated Patriots UUIDs by unique season, phase, opponent and designated side', async () => {
    const home = game('patriots', { sourceId: 'uuid-a', opponent: 'New York Jets' });
    const away = game('patriots', { sourceId: 'uuid-b', opponent: 'New York Jets', designation: 'away' });
    const playoff = game('patriots', { sourceId: 'uuid-c', opponent: 'New York Jets', start: { kind: 'timed', startUtc: '2027-01-17T18:00:00Z' }, seasonType: 'postseason' });
    const input = async (games: Game[]) => normalizeResult(await source('patriots', games, false).fetchSchedule('patriots', '', ''), 'patriots');
    const first = await reconcile([], await input([home, away, playoff]), now);
    const second = await reconcile(first, await input([{ ...home, sourceId: 'uuid-d', start: { kind: 'timed', startUtc: '2026-12-21T18:00:00Z' }, venue: 'Changed venue' }, { ...away, sourceId: 'uuid-e' }, { ...playoff, sourceId: 'uuid-f' }]), later);
    expect(second.map(record => record.uid)).toEqual(first.map(record => record.uid));
    expect(second.map(record => record.publication?.sequence)).toEqual([1, 0, 0]);
    expect(second[0].aliases).toContain(identity(home));
    expect(second[0].aliases).toContain(identity({ ...home, sourceId: 'uuid-d' }));
    await expect(input([home, { ...home, sourceId: 'ambiguous' }])).rejects.toThrow('ambiguous-nfl-matchup');
    expect(nflPhase('2027-01-10', '2026')).toBe('regular');
    expect(nflPhase('2027-01-16', '2026')).toBe('postseason');
    expect(nflPhase('2026-01-04', '2025')).toBe('regular');
    expect(nflPhase('2026-01-10', '2025')).toBe('postseason');
  });
  it('safely deduplicates exact duplicates and explicit provider migration, preserves doubleheaders', async () => {
    const firstGame = game('redsox');
    const double = game('redsox', { sourceId: 'double' });
    const validated = normalizeResult(await result([firstGame, firstGame, double]), 'redsox');
    expect(validated.games).toHaveLength(2);
    const first = await reconcile([], validated, now);
    const migrated = { ...firstGame, source: 'replacement-provider', sourceId: 'new-id' };
    const second = await reconcile(first, await result([migrated, double]), later, { [identity(migrated)]: identity(firstGame) });
    expect(second[0].uid).toBe(first[0].uid);
    expect(second[0].publication?.sequence).toBe(0);
    expect(second[0].aliases).toHaveLength(2);
    expect(second[1].uid).not.toBe(second[0].uid);
    expect(() => normalizeResult({ ...validated, games: [firstGame, { ...firstGame, venue: 'Conflict' }] }, 'redsox')).toThrow('conflicting-identity');
  });
  it('requires two complete covering absences and rejects suspicious wipes', async () => {
    const games = ['a', 'b', 'c', 'd', 'e'].map(sourceId => game('redsox', { sourceId }));
    let records = await reconcile([], await result(games), now);
    await expect(reconcile(records, await result([]), later)).rejects.toThrow('suspicious-game-loss');
    records = await reconcile(records, await result(games.slice(1), false), later);
    expect(records[0].absences).toBe(0);
    records = await reconcile(records, await result(games.slice(1)), later);
    expect(records[0].absences).toBe(1);
    records = await reconcile(records, await result(games.slice(1)), '2026-12-18T00:00:00Z');
    expect(records[0].publication?.fields).toContain('STATUS:CANCELLED');
  });
  it('uses Boston local dates at UTC crossings and season rollover', async () => {
    expect(localDate('2027-03-14T03:00:00Z')).toBe('2027-03-13');
    expect(localDate('2027-11-07T03:00:00Z')).toBe('2027-11-06');
    const old = game('redsox', { sourceId: 'postseason', start: { kind: 'timed', startUtc: '2026-12-01T01:00:00Z' }, seasonType: 'postseason' });
    const next = game('redsox', { sourceId: 'new-season', start: { kind: 'timed', startUtc: '2027-04-01T01:00:00Z' }, season: '2027' });
    const first = await reconcile([], await result([old]), now);
    const second = await reconcile(first, await result([next]), later);
    expect(visibleEvents(second, later)).toHaveLength(2);
    expect(windowFor(new Date('2027-01-01T01:00:00Z')).today).toBe('2026-12-31');
  });
});
