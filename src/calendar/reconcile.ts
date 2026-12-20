import { type Game, type FetchResult, SourceError } from '../sources/types';
import { addDays, equivalentIdentity, gameDate, identity, windowFor } from './normalize';
import { emittedFields, type Publication } from './render';
import type { ViewingMarkets } from '../sources/viewing-markets';

export interface EventRecord {
  uid: string;
  aliases: string[];
  game: Game;
  publication?: Publication;
  absences: number;
  cancelledAt?: string;
  lastSeenAt: string;
}
// Only verified, operator-supplied equivalent IDs can migrate an existing identity.
// Keys and values use identity(game), never an opponent/date heuristic.
export type Migrations = Readonly<Record<string, string>>;
function covered(result: FetchResult, day: string): boolean {
  return result.coverage.some(span => span.complete && day >= span.from && day <= span.to);
}
export function validateLoss(previous: EventRecord[], result: FetchResult, today: string, migrations: Migrations = {}): void {
  const incoming = new Set(result.games.flatMap(game => [identity(game), equivalentIdentity(game), migrations[identity(game)]].filter(Boolean)));
  const from = result.team === 'patriots' ? addDays(today, -30) : today;
  const future = previous.filter(record => (gameDate(record.game) ?? '') >= from && !record.cancelledAt);
  const lost = future.filter(record => ![...record.aliases, equivalentIdentity(record.game)].some(alias => alias && incoming.has(alias)));
  if (lost.length && (result.team === 'patriots' || lost.length === future.length || (lost.length >= 3 && lost.length / future.length >= 0.2))) throw new SourceError('suspicious-game-loss');
}
function revise(record: EventRecord, now: string, markets: ViewingMarkets): void {
  const day = gameDate(record.game);
  if (!day) return;
  const fields = emittedFields(record.game, markets);
  const prior = record.publication;
  if (prior && JSON.stringify(prior.fields) === JSON.stringify(fields)) return;
  record.publication = { uid: record.uid, fields, date: day, sequence: prior ? prior.sequence + 1 : 0, modifiedAt: now };
}
export function revisePublications(records: EventRecord[], now: string, markets: ViewingMarkets): EventRecord[] {
  return records.map(record => {
    const revised = { ...record };
    if (revised.publication) revise(revised, now, markets);
    return revised;
  });
}
export async function reconcile(previous: EventRecord[], result: FetchResult, now: string, migrations: Migrations = {}, forceRevision = false, markets: ViewingMarkets = {}): Promise<EventRecord[]> {
  const { today, from, to } = windowFor(new Date(now));
  validateLoss(previous, result, today, migrations);
  const records = previous.map(record => ({ ...record, aliases: [...record.aliases], game: { ...record.game } }));
  const aliases = new Map<string, EventRecord>();
  for (const record of records) {
    const equivalent = equivalentIdentity(record.game);
    if (equivalent && !record.aliases.includes(equivalent)) record.aliases.push(equivalent);
    for (const alias of record.aliases) {
      if (aliases.has(alias) && aliases.get(alias) !== record) throw new SourceError('ambiguous-migration');
      aliases.set(alias, record);
    }
  }
  const seen = new Set<string>();
  for (let game of result.games) {
    const alias = identity(game);
    const equivalent = equivalentIdentity(game);
    const mapped = migrations[alias];
    const candidates = new Set([aliases.get(alias), equivalent ? aliases.get(equivalent) : undefined, mapped ? aliases.get(mapped) : undefined].filter(Boolean));
    if (candidates.size > 1) throw new SourceError('ambiguous-migration');
    let record = [...candidates][0];
    const incomingDay = gameDate(game);
    if (!record && incomingDay && (incomingDay < from || incomingDay > to)) continue;
    if (!record) {
      record = { uid: `${game.league.toLowerCase()}-${encodeURIComponent(game.source)}-${encodeURIComponent(equivalent ?? game.sourceId)}@boston-sports-calendar`, aliases: [alias], game, lastSeenAt: now, absences: 0 };
      records.push(record);
    }
    if (seen.has(record.uid)) {
      if (record.game.start.kind === 'unknown' || game.start.kind === 'unknown' || JSON.stringify(emittedFields(record.game, markets)) !== JSON.stringify(emittedFields(game, markets))) throw new SourceError('ambiguous-migration');
      if (!record.aliases.includes(alias)) record.aliases.push(alias);
      continue;
    }
    seen.add(record.uid);
    if (!record.aliases.includes(alias)) record.aliases.push(alias);
    if (equivalent && !record.aliases.includes(equivalent)) record.aliases.push(equivalent);
    for (const key of record.aliases) aliases.set(key, record);
    record.lastSeenAt = now;
    record.absences = 0;
    if (game.status === 'cancelled' || game.status === 'postponed') {
      record.cancelledAt ??= now;
      if (record.publication && record.game.start.kind !== 'unknown') game = { ...game, start: record.game.start };
    } else {
      // An unknown tentative replacement should cancel the old confirmed date until clarified.
      if (game.start.kind === 'unknown' && record.game.start.kind !== 'unknown' && record.publication) {
        game = { ...game, start: record.game.start, status: 'postponed' };
        record.cancelledAt ??= now;
      } else delete record.cancelledAt;
    }
    const unchanged = !forceRevision && record.publication && JSON.stringify(record.game) === JSON.stringify(game);
    record.game = game;
    if (!unchanged) revise(record, now, markets);
  }
  for (const record of records) {
    if (seen.has(record.uid) || record.cancelledAt || record.game.status === 'completed') continue;
    const day = gameDate(record.game);
    if (!day || day < today || !covered(result, day)) { record.absences = 0; continue; }
    if (++record.absences >= 2) {
      record.game.status = 'cancelled';
      record.cancelledAt = now;
      revise(record, now, markets);
    }
  }
  if (forceRevision) {
    for (const record of records) {
      if (!seen.has(record.uid) && record.publication) revise(record, now, markets);
    }
  }
  // Keep revision and alias history beyond the visible window for late rescheduling.
  return records.filter(record => {
    const reference = gameDate(record.game) ?? record.lastSeenAt.slice(0, 10);
    return reference >= addDays(today, -800) || record.lastSeenAt.slice(0, 10) >= addDays(today, -800);
  });
}
export function visibleEvents(records: EventRecord[], now: string): Publication[] {
  const { from, to } = windowFor(new Date(now));
  return records.flatMap(record => {
    if (!record.publication) return [];
    if (record.cancelledAt) return Date.parse(now) - Date.parse(record.cancelledAt) < 30 * 86400000 ? [record.publication] : [];
    return record.publication.date >= from && record.publication.date <= to ? [record.publication] : [];
  });
}
