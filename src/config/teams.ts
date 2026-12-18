export const teams = {
  celtics: { league: 'NBA', name: 'Boston Celtics', short: 'Celtics', emoji: '🏀', minutes: 150, source: 'nba-calendar', url: 'https://cdn.nba.com/teams/calendars/celtics.ics', schedule: 'https://www.nba.com/celtics/schedule' },
  bruins: { league: 'NHL', name: 'Boston Bruins', short: 'Bruins', emoji: '🏒', minutes: 165, source: 'nhl-schedule', url: 'https://api-web.nhle.com/v1/club-schedule-season/BOS/', schedule: 'https://www.nhl.com/bruins/schedule' },
  redsox: { league: 'MLB', name: 'Boston Red Sox', short: 'Red Sox', emoji: '⚾', minutes: 180, source: 'mlb-schedule', url: 'https://statsapi.mlb.com/api/v1/schedule', schedule: 'https://www.mlb.com/redsox/schedule' },
  patriots: { league: 'NFL', name: 'New England Patriots', short: 'Patriots', emoji: '🏈', minutes: 210, source: 'patriots-calendar', url: 'https://www.patriots.com/api/addToCalendar/ag/d?text=', schedule: 'https://www.patriots.com/schedule/' },
} as const;
export type TeamKey = keyof typeof teams;
export const teamKeys = Object.keys(teams) as TeamKey[];
