import { teamKeys, teams, type TeamKey } from '../src/config/teams';
import type { Game, ScheduleAdapter } from '../src/sources/types';

export const now = '2026-12-17T12:00:00.000Z';
export const later = '2026-12-17T18:00:00.000Z';
export function game(team: TeamKey, props: Partial<Game> = {}): Game {
  return { team, league: teams[team].league, source: teams[team].source, sourceId: `${team}-1`, season: '2026', seasonType: 'regular', opponent: 'Example Opponent', designation: 'home', start: { kind: 'timed', startUtc: '2026-12-20T00:00:00Z' }, status: 'scheduled', venue: 'Example Arena', ...props };
}
export function source(team: TeamKey, games: Game[], complete = true): ScheduleAdapter {
  return { async fetchSchedule() { return { team, games, coverage: [{ from: '2026-11-01', to: '2028-01-01', complete }], fetchedAt: now }; } };
}
export function schedules(overrides: Partial<Record<TeamKey, ScheduleAdapter>> = {}): Record<TeamKey, ScheduleAdapter> {
  return { ...Object.fromEntries(teamKeys.map(team => [team, source(team, [game(team)])])) as Record<TeamKey, ScheduleAdapter>, ...overrides };
}
export const ics = (...rows: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Synthetic//EN', ...rows, 'END:VCALENDAR', ''].join('\r\n');
export const event = (...fields: string[]) => ['BEGIN:VEVENT', ...fields, 'END:VEVENT'].join('\r\n');
export const nhlGame = {
  id: 2026020001, season: 20262027, gameType: 2, gameDate: '2026-12-20', startTimeUTC: '2026-12-21T00:00:00Z', gameState: 'FUT', gameScheduleState: 'OK',
  neutralSite: false, venue: { default: 'Example Arena' }, awayTeam: { id: 6, abbrev: 'BOS', placeName: { default: 'Boston' }, commonName: { default: 'Bruins' } }, homeTeam: { id: 1, abbrev: 'NJD', placeName: { default: 'New Jersey' }, commonName: { default: 'Devils' } },
};
export const mlbGame = {
  gamePk: 100001, season: '2027', gameType: 'R', gameDate: '2027-03-10T00:00:00Z', officialDate: '2027-03-09', status: { detailedState: 'Scheduled', abstractGameState: 'Preview', startTimeTBD: false }, teams: { home: { team: { id: 111, name: 'Boston Red Sox' } }, away: { team: { id: 147, name: 'New York Yankees' } } }, venue: { name: 'Fenway Park' }, publicFacing: true,
};
export function mlbResponse(...games: typeof mlbGame[]) { return { totalGames: games.length, dates: [{ date: '2027-03-09', games }] }; }
