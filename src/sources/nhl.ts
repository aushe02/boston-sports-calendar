import { z } from 'zod';
import { teams } from '../config/teams';
import { dateSchema, instantSchema, SourceError, type Game, type ScheduleAdapter, type SourceValidator } from './types';
import { fetchText } from './fetch';
import { nhlBroadcasts } from './broadcasts';

const name = z.object({ default: z.string().min(1) });
const club = z.object({ id: z.number().int(), abbrev: z.string(), commonName: name, placeName: name });
const schedule = z.object({ currentSeason: z.number().int(), games: z.array(z.object({
  id: z.number().int(), season: z.number().int(), gameType: z.number().int(), gameDate: dateSchema,
  startTimeUTC: instantSchema.optional(), gameState: z.string(), gameScheduleState: z.string(),
  awayTeam: club, homeTeam: club, venue: name.optional(), venueLocation: name.optional(), neutralSite: z.boolean().optional(), gameCenterLink: z.string().optional(),
  tvBroadcasts: z.unknown().optional(),
})) });
export function parseNhl(body: unknown, season: number): Game[] {
  const data = schedule.parse(body);
  if (data.currentSeason !== season) throw new SourceError('wrong-season');
  return data.games.flatMap((row): Game[] => {
    if (row.season !== season) throw new SourceError('wrong-season');
    const home = row.homeTeam.id === 6 && row.homeTeam.abbrev === 'BOS';
    const away = row.awayTeam.id === 6 && row.awayTeam.abbrev === 'BOS';
    if (home === away) throw new SourceError('wrong-team');
    if (![1, 2, 3].includes(row.gameType)) return [];
    const opponent = home ? row.awayTeam : row.homeTeam;
    if (opponent.id <= 0 || /TBD|TBA/.test(opponent.abbrev)) return [];
    let status: Game['status'];
    switch (row.gameScheduleState) {
      case 'PPD': status = 'postponed'; break;
      case 'CNCL': status = 'cancelled'; break;
      case 'TBD': status = 'tentative'; break;
      case 'OK': status = ['FINAL', 'OFF'].includes(row.gameState) ? 'completed' : 'scheduled'; break;
      default: throw new SourceError('unknown-status');
    }
    if (!['FUT', 'PRE', 'LIVE', 'CRIT', 'FINAL', 'OFF'].includes(row.gameState)) throw new SourceError('unknown-status');
    const start: Game['start'] = status === 'postponed' || status === 'cancelled' ? { kind: 'unknown' } : row.startTimeUTC && status !== 'tentative' ? { kind: 'timed', startUtc: row.startTimeUTC } : { kind: 'date-only', date: row.gameDate };
    return [{ team: 'bruins', league: 'NHL', source: teams.bruins.source, sourceId: String(row.id), season: String(season), seasonType: row.gameType === 1 ? 'preseason' : row.gameType === 2 ? 'regular' : 'postseason', opponent: `${opponent.placeName.default} ${opponent.commonName.default}`, opponentId: String(opponent.id), designation: row.neutralSite ? 'neutral' : home ? 'home' : 'away', start, venue: row.venue?.default, city: row.venueLocation?.default, gameUrl: row.gameCenterLink && /^\/gamecenter\/[a-z0-9-]+\/\d{4}\/\d{2}\/\d{2}\/\d+$/.test(row.gameCenterLink) ? `https://www.nhl.com${row.gameCenterLink}` : teams.bruins.schedule, broadcasts: nhlBroadcasts(row.tvBroadcasts), status }];
  });
}
export function nhlSeasonStart(date: string): number {
  return Number(date.slice(0, 4)) - (date.slice(5, 7) < '07' ? 1 : 0);
}
export const nhlAdapter: ScheduleAdapter = {
  async fetchSchedule(team, from, to, previous) {
    if (team !== 'bruins') throw new SourceError('wrong-adapter');
    const games: Game[] = [];
    const coverage = [];
    const validators: Record<string, SourceValidator> = {};
    let unchanged = !!previous;
    for (let year = nhlSeasonStart(from); year <= nhlSeasonStart(to); year++) {
      const season = Number(`${year}${year + 1}`);
      const url = `${teams.bruins.url}${season}`;
      const retrieved = await fetchText(url, 'json', previous?.validators[url]);
      validators[url] = retrieved.validator;
      const batch = retrieved.unchanged && previous ? previous.games.filter(game => game.season === String(season)) : parseNhl(JSON.parse(retrieved.body!), season);
      unchanged &&= retrieved.unchanged;
      games.push(...batch);
      coverage.push({ from: `${year}-07-01`, to: `${year + 1}-06-30`, complete: batch.length > 0 });
    }
    if (!games.length) throw new SourceError('empty-season');
    const sameRange = previous && Object.keys(previous.validators).length === Object.keys(validators).length;
    return { team, games: unchanged && sameRange ? previous.games : games, coverage, fetchedAt: new Date().toISOString(), validators };
  },
};
