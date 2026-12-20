import ICAL from 'ical.js';
import { teams } from '../config/teams';
import type { Game } from '../sources/types';
import { addDays } from './normalize';
import { viewingDetails } from './viewing';
import type { ViewingMarkets } from '../sources/viewing-markets';

export interface Publication {
  uid: string;
  fields: string[];
  date: string;
  sequence: number;
  modifiedAt: string;
}
const encoder = new TextEncoder();
export const maxCalendarBytes = 1024 * 1024;
export function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}
export function fold(line: string): string {
  if (/^[\x00-\x7f]*$/.test(line)) {
    if (line.length <= 75) return line;
    let result = line.slice(0, 75);
    for (let i = 75; i < line.length; i += 74) result += '\r\n ' + line.slice(i, i + 74);
    return result;
  }
  if (encoder.encode(line).length <= 75) return line;
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const code = char.codePointAt(0)!;
    const length = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + length > 75) { result += '\r\n '; bytes = 1; }
    result += char;
    bytes += length;
  }
  return result;
}
function utc(value: string): string { return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); }
function date(value: string): string { return value.replace(/-/g, ''); }
const property = (name: string, value: string) => `${name}:${escapeText(value)}`;
export function emittedFields(game: Game, markets: ViewingMarkets = {}): string[] {
  const meta = teams[game.team];
  const cancelled = game.status === 'cancelled' || game.status === 'postponed';
  const tentative = game.status === 'tentative' || game.start.kind === 'date-only';
  const fields: string[] = [];
  let estimated = false;
  if (game.start.kind === 'timed') {
    const end = game.start.endUtc ?? new Date(Date.parse(game.start.startUtc) + meta.minutes * 60000).toISOString();
    estimated = !game.start.endUtc;
    fields.push(`DTSTART:${utc(game.start.startUtc)}`, `DTEND:${utc(end)}`);
  } else if (game.start.kind === 'date-only') {
    fields.push(`DTSTART;VALUE=DATE:${date(game.start.date)}`, `DTEND;VALUE=DATE:${date(addDays(game.start.date, 1))}`);
  } else throw new Error('Cannot render an unknown date');
  const separator = game.designation === 'away' ? '@' : 'vs.';
  const summary = `${meta.emoji} ${meta.short} ${separator} ${game.opponent}${game.designation === 'neutral' ? ' (Neutral site)' : ''}${game.start.kind === 'date-only' ? ' (Time TBD)' : ''}${cancelled ? game.status === 'postponed' ? ' (Postponed)' : ' (Cancelled)' : game.status === 'tentative' && game.start.kind !== 'date-only' ? ' (Tentative)' : ''}`;
  const details = [ `${meta.league}${game.seasonType ? ` ${game.seasonType} season` : ''}`, `Opponent: ${game.opponent}`, `Site: ${game.designation}`, game.status === 'postponed' ? 'Postponed; awaiting rescheduling.' : undefined, game.status === 'cancelled' ? 'Game cancelled or removed from the confirmed schedule.' : undefined, estimated ? 'End time estimated.' : undefined, game.broadcast ? `Broadcast: ${game.broadcast}` : undefined, ...viewingDetails(game, markets), game.gameUrl ].filter(Boolean).join('\n');
  fields.push(property('SUMMARY', summary), property('DESCRIPTION', details));
  if (game.venue || game.city) fields.push(property('LOCATION', [game.venue, game.city].filter(Boolean).join(', ')));
  fields.push(`CATEGORIES:${escapeText(meta.league)},${escapeText(meta.name)}`);
  if (game.gameUrl) fields.push(property('URL', game.gameUrl));
  fields.push(`STATUS:${cancelled ? 'CANCELLED' : tentative ? 'TENTATIVE' : 'CONFIRMED'}`, 'TRANSP:TRANSPARENT');
  return fields;
}
export function renderCalendar(events: Publication[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Boston Sports Calendar//US-EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Boston Sports', 'X-WR-TIMEZONE:America/New_York', 'X-PUBLISHED-TTL:PT6H', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H'];
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const ordered = events.map(event => ({ event, start: event.fields[0].slice(event.fields[0].indexOf(':') + 1) }))
    .sort((a, b) => compare(a.start, b.start) || a.event.uid.localeCompare(b.event.uid));
  for (const { event } of ordered) {
    lines.push('BEGIN:VEVENT', property('UID', event.uid), `DTSTAMP:${utc(event.modifiedAt)}`, `LAST-MODIFIED:${utc(event.modifiedAt)}`, `SEQUENCE:${event.sequence}`, ...event.fields, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const calendar = lines.map(fold).join('\r\n') + '\r\n';
  validateCalendar(calendar, events.length);
  return calendar;
}
export function validateCalendar(calendar: string, count: number): void {
  if (encoder.encode(calendar).length > maxCalendarBytes) throw new Error('Calendar exceeds size limit');
  const parsed = new ICAL.Component(ICAL.parse(calendar));
  if (parsed.name !== 'vcalendar' || parsed.getFirstPropertyValue('version') !== '2.0') throw new Error('Invalid calendar');
  const events = parsed.getAllSubcomponents('vevent');
  if (events.length !== count || parsed.getAllSubcomponents().length !== count) throw new Error('Invalid event count');
  const uids = new Set<string>();
  for (const event of events) {
    const uid = event.getFirstPropertyValue('uid');
    const start = event.getFirstPropertyValue('dtstart');
    const end = event.getFirstPropertyValue('dtend');
    if (typeof uid !== 'string' || uids.has(uid) || !(start instanceof ICAL.Time) || !(end instanceof ICAL.Time) || start.isDate !== end.isDate || end.compare(start) <= 0 || !event.hasProperty('dtstamp') || !event.hasProperty('last-modified') || !event.hasProperty('sequence') || !event.hasProperty('summary')) throw new Error('Invalid event');
    uids.add(uid);
  }
}
