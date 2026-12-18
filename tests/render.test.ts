import ICAL from 'ical.js';
import { it, expect } from 'vitest';
import { teamKeys } from '../src/config/teams';
import { emittedFields, renderCalendar } from '../src/calendar/render';
import { game, now } from './fixtures';

it('renders a single valid, escaped UTF-8 calendar with all teams and no injected properties', () => {
  const events = teamKeys.map((team, i) => ({ uid: `${team}-${i}@example`, date: '2026-12-20', sequence: 0, modifiedAt: now, fields: emittedFields(game(team, { designation: i % 2 ? 'away' : 'home', opponent: 'Équipe, 🏀; \\ rival\r\nATTENDEE:fake' + 'é'.repeat(80) })) }));
  const output = renderCalendar(events);
  expect(output.endsWith('\r\n')).toBe(true);
  expect(output.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  for (const line of output.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  const calendar = new ICAL.Component(ICAL.parse(output));
  expect(calendar.getFirstPropertyValue('x-wr-calname')).toBe('Boston Sports');
  expect(calendar.getAllSubcomponents('vevent')).toHaveLength(4);
  for (const event of calendar.getAllSubcomponents('vevent')) {
    expect(event.hasProperty('attendee')).toBe(false);
    expect(event.getAllSubcomponents()).toHaveLength(0);
    expect(event.getFirstPropertyValue('summary')).toContain('Équipe, 🏀; \\ rival\nATTENDEE:fake');
    expect(event.getFirstPropertyValue('transp')).toBe('TRANSPARENT');
    expect(event.getFirstPropertyValue('description')).toContain('End time estimated.');
  }
});
