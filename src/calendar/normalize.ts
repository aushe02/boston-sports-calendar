import { gameSchema, type Game, type FetchResult, SourceError, dateSchema } from '../sources/types';
import { teams, type TeamKey } from '../config/teams';

const bostonDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
export function localDate(instant: string | Date): string {
  return bostonDate.format(new Date(instant));
}
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function windowFor(now: Date) {
  const today = localDate(now);
  return { today, from: addDays(today, -30), to: addDays(today, 400) };
}
export function gameDate(game: Game): string | undefined {
  if (game.start.kind === 'date-only') return game.start.date;
  if (game.start.kind === 'timed') return localDate(game.start.startUtc);
}
export function identity(game: Game): string {
  return JSON.stringify([game.team, game.source, game.sourceId]);
}
// The NFL publishes an 18-week regular season starting the week of Labor Day.
// Teams meet at most once per designated home/away matchup during the regular
// season, and the postseason is single elimination. The phase, rather than the
// specific kickoff date, disambiguates a regular-season rematch in the playoffs.
export function nflPhase(day: string, season: string): Game['seasonType'] {
  const year = Number(season);
  if (!Number.isInteger(year) || year < 2021) return;
  const september = new Date(`${year}-09-01T12:00:00Z`);
  const laborDay = addDays(`${year}-09-01`, (8 - september.getUTCDay()) % 7);
  const regularEnd = addDays(laborDay, 17 * 7 + 6);
  if (day >= `${year}-07-01` && day < laborDay) return 'preseason';
  if (day >= laborDay && day <= regularEnd) return 'regular';
  if (day > regularEnd && day < `${year + 1}-03-01`) return 'postseason';
}
export function equivalentIdentity(game: Game): string | undefined {
  if (game.team !== 'patriots' || game.source !== teams.patriots.source) return;
  const day = gameDate(game);
  const phase = day ? nflPhase(day, game.season) : game.seasonType;
  const side = game.nominalDesignation ?? game.designation;
  if (!phase || (side !== 'home' && side !== 'away') || game.season === 'unknown') return;
  return JSON.stringify([game.team, game.source, 'verified-nfl-matchup', game.season, phase, side, game.opponent.toLowerCase()]);
}
export function normalizeResult(result: FetchResult, team: TeamKey): FetchResult {
  if (result.team !== team || !result.coverage.length || result.games.length > 1000) throw new SourceError('invalid-coverage');
  if (!result.games.length && !result.coverage.some(span => span.complete)) throw new SourceError('unverified-empty-schedule');
  for (const span of result.coverage) {
    if (!dateSchema.safeParse(span.from).success || !dateSchema.safeParse(span.to).success || span.from > span.to || typeof span.complete !== 'boolean') throw new SourceError('invalid-coverage');
  }
  const unique = new Map<string, Game>();
  const equivalents = new Map<string, string>();
  for (const raw of result.games) {
    const game = gameSchema.parse(raw);
    if (game.team !== team || game.league !== teams[team].league) throw new SourceError('wrong-team');
    if (game.start.kind === 'timed') {
      game.start.startUtc = new Date(game.start.startUtc).toISOString();
      if (game.start.endUtc) {
        const length = Date.parse(game.start.endUtc) - Date.parse(game.start.startUtc);
        if (length <= 0 || length > 24 * 3600000) delete game.start.endUtc;
        else game.start.endUtc = new Date(game.start.endUtc).toISOString();
      }
    }
    const key = identity(game);
    const previous = unique.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(game)) throw new SourceError('conflicting-identity');
    const equivalent = equivalentIdentity(game);
    if (equivalent) {
      const priorIdentity = equivalents.get(equivalent);
      if (priorIdentity && priorIdentity !== key) throw new SourceError('ambiguous-nfl-matchup');
      equivalents.set(equivalent, key);
    }
    unique.set(key, game);
  }
  return { ...result, games: [...unique.values()] };
}
