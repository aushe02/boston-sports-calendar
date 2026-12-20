import { z } from 'zod';
import { teams } from '../config/teams';
import { dateSchema, instantSchema, SourceError, type Game, type ScheduleAdapter, type SourceValidator } from './types';
import { fetchText } from './fetch';
import { mlbBroadcasts } from './broadcasts';

const club = z.object({ team: z.object({ id: z.number().int(), name: z.string().min(1) }) });
const gameRow = z.object({
  gamePk: z.number().int(), season: z.string(), gameType: z.string(), gameDate: instantSchema, officialDate: dateSchema,
  status: z.object({ detailedState: z.string(), abstractGameState: z.string(), startTimeTBD: z.boolean().optional() }),
  teams: z.object({ home: club, away: club }), venue: z.object({ name: z.string(), location: z.object({ city: z.string().optional(), stateAbbrev: z.string().optional() }).optional() }).optional(),
  isNeutralSite: z.boolean().optional(), ifNecessary: z.string().optional(), publicFacing: z.boolean().optional(),
  rescheduleDate: instantSchema.optional(), rescheduleGameDate: dateSchema.optional(),
  rescheduledFrom: instantSchema.optional(), rescheduledFromDate: dateSchema.optional(),
  broadcasts: z.unknown().optional(),
});
const schedule = z.object({ totalGames: z.number().int().nonnegative(), dates: z.array(z.object({ date: dateSchema, games: z.array(gameRow) })) });
type Row = z.infer<typeof gameRow>;
const types: Record<string, Game['seasonType']> = { S: 'preseason', R: 'regular', E: 'exhibition', F: 'postseason', D: 'postseason', L: 'postseason', W: 'postseason', C: 'postseason', P: 'postseason' };
function validatedRows(body: unknown, from: string, to: string): Row[] {
  const data = schedule.parse(body);
  if (data.dates.reduce((sum, day) => sum + day.games.length, 0) !== data.totalGames) throw new SourceError('truncated-response');
  return data.dates.flatMap(day => {
    if (day.date < from || day.date > to) throw new SourceError('wrong-date-range');
    for (const row of day.games) {
      if (row.officialDate !== day.date && !(/postponed/i.test(row.status.detailedState) && row.rescheduleGameDate === row.officialDate)) throw new SourceError('wrong-date-range');
    }
    return day.games;
  });
}
function isReplacement(original: Row, replacement: Row): boolean {
  return /postponed/i.test(original.status.detailedState) && original.rescheduleDate === replacement.gameDate && replacement.rescheduledFrom === original.gameDate && original.teams.home.team.id === replacement.teams.home.team.id && original.teams.away.team.id === replacement.teams.away.team.id;
}
function normalizeRows(rows: Row[]): Game[] {
  const byId = new Map<number, Row>();
  for (const row of rows) {
    const prior = byId.get(row.gamePk);
    if (!prior || isReplacement(prior, row)) byId.set(row.gamePk, row);
    else if (!isReplacement(row, prior)) {
      const { broadcasts: priorBroadcasts, ...priorSchedule } = prior;
      const { broadcasts: rowBroadcasts, ...rowSchedule } = row;
      if (JSON.stringify(priorSchedule) !== JSON.stringify(rowSchedule)) throw new SourceError('conflicting-identity');
      // Broadcast hydration can return separate TV/radio entries for the same
      // schedule row. Merge only those optional listings, never game identities.
      byId.set(row.gamePk, { ...row, broadcasts: [...(Array.isArray(priorBroadcasts) ? priorBroadcasts : []), ...(Array.isArray(rowBroadcasts) ? rowBroadcasts : [])] });
    }
  }
  return [...byId.values()].flatMap((row): Game[] => {
    const home = row.teams.home.team.id === 111;
    const away = row.teams.away.team.id === 111;
    if (!home && !away) throw new SourceError('wrong-team');
    if (home && away || !types[row.gameType] || row.publicFacing === false) return [];
    const opponent = home ? row.teams.away.team : row.teams.home.team;
    if (opponent.id <= 0 || /^(TBD|TBA|Winner)/i.test(opponent.name)) return [];
    const detail = row.status.detailedState;
    let status: Game['status'];
    if (/cancelled|canceled/i.test(detail)) status = 'cancelled';
    else if (/postponed|suspended/i.test(detail)) status = 'postponed';
    else if (/^final|game over|completed/i.test(detail) || row.status.abstractGameState === 'Final') status = 'completed';
    else if (row.status.startTimeTBD || row.ifNecessary === 'Y') status = 'tentative';
    else if (['Preview', 'Live'].includes(row.status.abstractGameState)) status = 'scheduled';
    else throw new SourceError('unknown-status');
    let start: Game['start'];
    if (status === 'postponed' && row.rescheduleDate && row.rescheduleDate !== row.gameDate && row.rescheduleGameDate) {
      status = row.status.startTimeTBD ? 'tentative' : 'scheduled';
      start = row.status.startTimeTBD ? { kind: 'date-only', date: row.rescheduleGameDate } : { kind: 'timed', startUtc: row.rescheduleDate };
    } else if (status === 'postponed' || status === 'cancelled') start = { kind: 'unknown' };
    else start = row.status.startTimeTBD ? { kind: 'date-only', date: row.officialDate } : { kind: 'timed', startUtc: row.gameDate };
    return [{ team: 'redsox', league: 'MLB', source: teams.redsox.source, sourceId: String(row.gamePk), season: row.season, seasonType: types[row.gameType], opponent: opponent.name, opponentId: String(opponent.id), designation: row.isNeutralSite ? 'neutral' : home ? 'home' : 'away', start, venue: row.venue?.name, city: [row.venue?.location?.city, row.venue?.location?.stateAbbrev].filter(Boolean).join(', ') || undefined, gameUrl: `https://www.mlb.com/gameday/${row.gamePk}`, broadcasts: mlbBroadcasts(row.broadcasts), status }];
  });
}
export function parseMlb(body: unknown, from: string, to: string): Game[] {
  return normalizeRows(validatedRows(body, from, to));
}
export const mlbAdapter: ScheduleAdapter = {
  async fetchSchedule(team, from, to, previous) {
    if (team !== 'redsox') throw new SourceError('wrong-adapter');
    const responses: { body: string; from: string; to: string }[] = [];
    const coverage = [];
    const validators: Record<string, SourceValidator> = {};
    let unchanged = !!previous;
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
      const start = from > `${year}-01-01` ? from : `${year}-01-01`;
      const end = to < `${year}-12-31` ? to : `${year}-12-31`;
      const url = new URL(teams.redsox.url);
      url.search = new URLSearchParams({ sportId: '1', teamId: '111', startDate: start, endDate: end, hydrate: 'venue(location),broadcasts' }).toString();
      // MLB does not advertise validators. Retrieve each range body so linked
      // postponement rows can still be reconciled across range boundaries.
      const fetched = await fetchText(url.href, 'json', previous?.validators[url.href], false);
      if (fetched.body === undefined) throw new SourceError('unexpected-304');
      validators[url.href] = fetched.validator;
      unchanged &&= fetched.unchanged;
      responses.push({ body: fetched.body, from: start, to: end });
      coverage.push({ from: start, to: end, complete: true });
    }
    const sameRange = previous && Object.keys(previous.validators).length === Object.keys(validators).length;
    const games = unchanged && sameRange ? previous.games : normalizeRows(responses.flatMap(response => validatedRows(JSON.parse(response.body), response.from, response.to)));
    return { team, games, coverage, fetchedAt: new Date().toISOString(), validators };
  },
};
