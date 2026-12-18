import fs from 'node:fs';
import crypto from 'node:crypto';
import ICAL from 'ical.js';

const filename = process.argv[2];
if (!filename) throw new Error('Usage: npm run verify -- path/to/calendar.ics');
const bytes = fs.readFileSync(filename);
const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const lines = text.split('\r\n');
if (!text.endsWith('\r\n') || text.replace(/\r\n/g, '').match(/[\r\n]/) || lines.some(line => Buffer.byteLength(line) > 75)) throw new Error('Invalid line endings or folding');
const calendar = new ICAL.Component(ICAL.parse(text));
if (calendar.name !== 'vcalendar' || calendar.getFirstPropertyValue('version') !== '2.0' || calendar.getFirstPropertyValue('x-wr-calname') !== 'Boston Sports') throw new Error('Unexpected calendar');
const events = calendar.getAllSubcomponents('vevent');
if (!events.length || events.length !== calendar.getAllSubcomponents().length) throw new Error('Missing or invalid events');
const teams = new Map(['NBA', 'NHL', 'MLB', 'NFL'].map(league => [league, { count: 0, next: null }]));
const uids = new Set();
for (const event of events) {
  const uid = event.getFirstPropertyValue('uid');
  const start = event.getFirstPropertyValue('dtstart');
  const end = event.getFirstPropertyValue('dtend');
  const league = event.getFirstProperty('categories')?.getValues()[0];
  const team = teams.get(league);
  if (!team || !uid || uids.has(uid) || !(start instanceof ICAL.Time) || !(end instanceof ICAL.Time) || end.compare(start) <= 0 || start.isDate !== end.isDate || !event.hasProperty('dtstamp') || !event.hasProperty('last-modified') || !event.hasProperty('sequence') || !event.hasProperty('summary') || event.hasProperty('attendee') || event.getAllSubcomponents().length) throw new Error(`Invalid event: ${uid}`);
  uids.add(uid);
  team.count++;
  const timestamp = start.toJSDate().getTime();
  if (timestamp > Date.now() && event.getFirstPropertyValue('status') !== 'CANCELLED' && (!team.next || timestamp < team.next.timestamp)) team.next = { timestamp, start: start.toString(), summary: event.getFirstPropertyValue('summary') };
}
console.log(JSON.stringify({ events: events.length, bytes: bytes.length, etag: `"${crypto.createHash('sha256').update(bytes).digest('hex')}"`, teams: Object.fromEntries(teams) }, null, 2));
