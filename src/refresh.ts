import { teamKeys, type TeamKey } from './config/teams';
import { localDate, normalizeResult, windowFor } from './calendar/normalize';
import { reconcile, revisePublications, visibleEvents, type Migrations } from './calendar/reconcile';
import { renderCalendar } from './calendar/render';
import { sha256 } from './hash';
import { icsAdapter } from './sources/ics';
import { mlbAdapter } from './sources/mlb';
import { nhlAdapter } from './sources/nhl';
import { SourceError, sourceCacheVersion, type ScheduleAdapter } from './sources/types';
import { readSnapshot, writeSnapshot, type Env, type Snapshot, type TeamState } from './storage';
import { loadViewingMarkets } from './sources/viewing-markets';

export const adapters: Record<TeamKey, ScheduleAdapter> = { celtics: icsAdapter, bruins: nhlAdapter, redsox: mlbAdapter, patriots: icsAdapter };
// Add only explicitly verified equivalences when migrating providers or upstream IDs.
export const identityMigrations: Migrations = {};
// Increment when changing the output format. Existing revisions remain tied to emitted fields.
const renderVersion = 3;
const emptyTeam = (): TeamState => ({ records: [], coverage: [] });
export class RefreshError extends Error {
  constructor(readonly category: string, cause?: unknown) { super(category, { cause }); }
}
export async function refreshCalendar(env: Env, sources = adapters, clock = new Date()): Promise<Snapshot> {
  const now = clock.toISOString();
  const { today, from, to } = windowFor(clock);
  const previous = await readSnapshot(env).catch(error => { throw new RefreshError('storage-read', error); });
  const markets = await loadViewingMarkets(env.VIEWING_ZIP);
  const forceRevision = previous?.renderVersion !== renderVersion || JSON.stringify(previous?.viewingMarkets ?? {}) !== JSON.stringify(markets);
  const snapshot: Snapshot = previous ? { ...previous, teams: { ...previous.teams } } : { version: 1, lastRefreshAttemptAt: now, teams: { celtics: emptyTeam(), bruins: emptyTeam(), redsox: emptyTeam(), patriots: emptyTeam() } };
  snapshot.viewingMarkets = markets;
  snapshot.lastRefreshAttemptAt = now;
  let successful = 0;
  // One sequential request chain per team, so no more than four simultaneous upstream requests.
  await Promise.all(teamKeys.map(async team => {
    const started = Date.now();
    const old = snapshot.teams[team];
    try {
      const cache = old.sourceCache?.version === sourceCacheVersion ? old.sourceCache : undefined;
      const fetched = await sources[team].fetchSchedule(team, from, to, cache);
      const unchanged = fetched.team === team && fetched.games === cache?.games;
      const result = unchanged ? fetched : normalizeResult(fetched, team);
      // Stored, validated source games can be reused within the same output
      // window. Pending absences must still count a second authoritative fetch.
      const sameWindow = old.lastSuccessfulFetchAt && localDate(old.lastSuccessfulFetchAt) === today;
      const skipReconcile = unchanged && sameWindow && !forceRevision && !old.records.some(record => record.absences > 0) && Object.keys(identityMigrations).length === 0;
      const records = skipReconcile ? old.records : await reconcile(old.records, result, now, identityMigrations, forceRevision, markets);
      snapshot.teams[team] = { records, coverage: result.coverage, lastSuccessfulFetchAt: now, etag: result.etag, lastModified: result.lastModified, sourceCache: result.validators ? { version: sourceCacheVersion, validators: result.validators, games: result.games, coverage: result.coverage } : undefined };
      successful++;
      console.log(JSON.stringify({ event: 'team-refresh', team, status: 'ok', count: result.games.length, cacheReused: unchanged, durationMs: Date.now() - started, staleAgeMs: 0 }));
    } catch (error) {
      const category = error instanceof SourceError ? error.category : 'invalid-source-data';
      snapshot.teams[team] = { ...old, records: forceRevision ? revisePublications(old.records, now, markets) : old.records, lastError: category };
      console.log(JSON.stringify({ event: 'team-refresh', team, status: 'error', category, count: old.records.length, durationMs: Date.now() - started, staleAgeMs: old.lastSuccessfulFetchAt ? Date.parse(now) - Date.parse(old.lastSuccessfulFetchAt) : null }));
    }
  }));
  if (teamKeys.every(team => snapshot.teams[team].lastSuccessfulFetchAt) && (successful > 0 || forceRevision)) {
    const events = teamKeys.flatMap(team => visibleEvents(snapshot.teams[team].records, now));
    if (!events.length) throw new RefreshError('empty-candidate');
    const prior = previous?.calendarModifiedAt ? teamKeys.flatMap(team => visibleEvents(previous.teams[team].records, previous.calendarModifiedAt!)) : [];
    const publications = new Set(prior);
    // Reconciliation reuses Publication objects until a material emitted field changes.
    const unchanged = previous?.calendar && previous.renderVersion === renderVersion && events.length === prior.length && events.every(event => publications.has(event));
    if (!unchanged) {
      let calendar: string;
      try { calendar = renderCalendar(events); }
      catch (error) { throw new RefreshError('invalid-calendar', error); }
      if (calendar !== previous?.calendar) {
        snapshot.calendar = calendar;
        snapshot.etag = `"${await sha256(calendar)}"`;
        snapshot.calendarModifiedAt = now;
      }
      snapshot.renderVersion = renderVersion;
    }
  }
  await writeSnapshot(env, snapshot).catch(error => { throw new RefreshError('storage-write', error); });
  return snapshot;
}
