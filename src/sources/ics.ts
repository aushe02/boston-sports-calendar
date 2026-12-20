import ICAL from 'ical.js';
import { teams, type TeamKey } from '../config/teams';
import { localDate, nflPhase } from '../calendar/normalize';
import { type Game, type ScheduleAdapter, SourceError } from './types';
import { fetchText } from './fetch';
import { calendarBroadcasts } from './broadcasts';

function toUtc(time: ICAL.Time): string {
  if (time.zone === ICAL.Timezone.localTimezone) throw new SourceError('floating-time');
  return time.toJSDate().toISOString();
}
function startTime(component: ICAL.Component, name: string): ICAL.Time | undefined {
  const property = component.getFirstProperty(name);
  if (!property) return;
  const value = property.getFirstValue();
  if (!(value instanceof ICAL.Time)) throw new SourceError('invalid-time');
  const tzid = property.getParameter('tzid');
  if (typeof tzid === 'string' && !value.isDate && value.zone === ICAL.Timezone.localTimezone) {
    const zone = component.parent?.getAllSubcomponents('vtimezone').find(z => z.getFirstPropertyValue('tzid') === tzid);
    if (!zone) throw new SourceError('unknown-timezone');
    value.zone = new ICAL.Timezone({ component: zone, tzid });
  }
  return value;
}
function statusFor(component: ICAL.Component): Game['status'] {
  const status = String(component.getFirstPropertyValue('status') ?? '').toUpperCase();
  if (status === 'CANCELLED') return 'cancelled';
  if (status === 'TENTATIVE') return 'tentative';
  return 'scheduled';
}
export function parseTeamCalendar(team: 'celtics' | 'patriots', body: string): Game[] {
  const parsed = new ICAL.Component(ICAL.parse(body));
  if (parsed.name !== 'vcalendar') throw new SourceError('invalid-calendar');
  const meta = teams[team];
  const games: Game[] = [];
  for (const event of parsed.getAllSubcomponents('vevent')) {
    const summary = event.getFirstPropertyValue('summary');
    if (typeof summary !== 'string') throw new SourceError('invalid-summary');
    const sides = summary.trim().split(team === 'celtics' ? /\s+@\s+/ : /\s+at\s+/i);
    if (sides.length !== 2 || !sides.includes(meta.name)) continue;
    const home = sides[1] === meta.name;
    const opponent = sides[home ? 0 : 1].trim();
    if (!opponent || /^(TBD|TBA|To Be Determined|Winner|All Stars?)\b/i.test(opponent)) continue;
    const uid = event.getFirstPropertyValue('uid');
    if (typeof uid !== 'string' || !uid) throw new SourceError('missing-id');
    if (event.hasProperty('rrule') || event.hasProperty('recurrence-id')) throw new SourceError('recurring-game');
    let status = statusFor(event);
    const date = startTime(event, 'dtstart');
    let start: Game['start'];
    if (!date) {
      if (status !== 'cancelled' && status !== 'tentative') throw new SourceError('missing-start');
      start = { kind: 'unknown' };
    } else if (date.isDate) {
      start = { kind: 'date-only', date: date.toString() };
      if (status !== 'cancelled') status = 'tentative';
    } else {
      let end = startTime(event, 'dtend');
      const duration = event.getFirstPropertyValue('duration');
      if (!end && duration instanceof ICAL.Duration) { end = date.clone(); end.addDuration(duration); }
      start = { kind: 'timed', startUtc: toUtc(date), endUtc: end && !end.isDate ? toUtc(end) : undefined };
    }
    const day = start.kind === 'timed' ? localDate(start.startUtc) : start.kind === 'date-only' ? start.date : undefined;
    const description = String(event.getFirstPropertyValue('description') ?? '');
    const nbaId = team === 'celtics' ? /^nba@1610612738(\d{10})$/.exec(uid)?.[1] : undefined;
    // The NBA game ID encodes game type. Summer league is a separate roster/competition.
    if (nbaId?.startsWith('15')) continue;
    if (nbaId?.startsWith('003')) continue;
    const nbaType: Game['seasonType'] = nbaId?.startsWith('001') ? 'preseason' : nbaId?.startsWith('002') ? 'regular' : nbaId?.startsWith('004') || nbaId?.startsWith('005') ? 'postseason' : undefined;
    const seasonYear = day ? Number(day.slice(0, 4)) - (Number(day.slice(5, 7)) < (team === 'patriots' ? 3 : 7) ? 1 : 0) : undefined;
    const location = event.getFirstPropertyValue('location');
    const locationParts = typeof location === 'string' ? location.split(team === 'celtics' ? ' - ' : ', ') : [];
    const venue = locationParts.shift();
    const city = locationParts.join(', ') || undefined;
    // The club identifies its Munich venue as an international neutral site.
    const neutral = team === 'patriots' && venue === 'FC Bayern Munich Stadium';
    const nflType = day && seasonYear ? nflPhase(day, String(seasonYear)) : undefined;
    const seasonType = team === 'celtics' ? nbaType : nflType;
    const gameUrl = nbaId && description.includes(`https://www.nba.com/celtics/game/${nbaId}`) ? `https://www.nba.com/celtics/game/${nbaId}` : meta.schedule;
    games.push({ team, league: meta.league, source: meta.source, sourceId: uid, season: seasonYear ? String(seasonYear) : 'unknown', seasonType, opponent, designation: neutral ? 'neutral' : home ? 'home' : 'away', nominalDesignation: team === 'patriots' ? home ? 'home' : 'away' : undefined, start, venue, city, gameUrl, broadcasts: calendarBroadcasts(team, description, seasonType), status });
  }
  if (!games.length) throw new SourceError('empty-or-wrong-team');
  return games;
}
export const icsAdapter: ScheduleAdapter = {
  async fetchSchedule(team, from, to, previous) {
    if (team !== 'celtics' && team !== 'patriots') throw new SourceError('wrong-adapter');
    const url = teams[team].url;
    const retrieved = await fetchText(url, 'ics', previous?.validators[url]);
    // Club feeds have no explicit season coverage contract. Never infer cancellation from absence.
    const games = retrieved.unchanged && previous ? previous.games : parseTeamCalendar(team, retrieved.body!);
    if (games.length < 3) throw new SourceError('implausible-game-count');
    return { team, games, coverage: [{ from, to, complete: false }], fetchedAt: new Date().toISOString(), etag: retrieved.validator.etag, lastModified: retrieved.validator.lastModified, validators: { [url]: retrieved.validator } };
  },
};
