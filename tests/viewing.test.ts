import { expect, it } from 'vitest';
import ICAL from 'ical.js';
import { viewingDetails as renderViewingDetails } from '../src/calendar/viewing';
import { emittedFields, renderCalendar } from '../src/calendar/render';
import { parseTeamCalendar } from '../src/sources/ics';
import { parseNhl } from '../src/sources/nhl';
import { parseMlb } from '../src/sources/mlb';
import { game, ics, event, nhlGame, mlbGame, mlbResponse, now } from './fixtures';
import type { Game } from '../src/sources/types';

const viewingDetails = (match: Game) => renderViewingDetails(match, { NBA: ['knicks', 'nets'], NHL: ['buffalo sabres'], MLB: ['147'] });

it('extracts NBA national and regional listings, without mistaking regional Prime or Peacock for nationwide streams', () => {
  const description = 'Watch This Game: https://example.com/watch\\n- NBCSB/PCK-BOS\\n- ANF / Peachtree Sports Net / Prime Video - ATL\\n- NBA TV Canada\\n\\nListen to This Game:\\n- ESPN Radio';
  const [regional] = parseTeamCalendar('celtics', ics(event('UID:nba@16106127380022600001', 'SUMMARY:Boston Celtics @ Atlanta Hawks', 'DTSTART:20261220T000000Z', `DESCRIPTION:${description}`)));
  const details = viewingDetails(regional).join('\n');
  expect(details).toContain('YouTube TV: No confirmed Main/Sports channel');
  expect(details).toContain('NBA League Pass (NBA app or Prime Video paid add-on; out-of-market)');
  expect(details).toContain('Prime Video - ATL (regional)');
  expect(details).not.toContain('NBA TV Canada');
  expect(details).not.toContain('ESPN Radio');
  expect(details).not.toContain('https://example.com');

  const [national] = parseTeamCalendar('celtics', ics(event('UID:prime', 'SUMMARY:Miami Heat @ Boston Celtics', 'DTSTART:20261220T000000Z', 'DESCRIPTION:Watch This Game: https://example.com/watch\\n- Prime Video\\n- ESPN')));
  const nationalDetails = viewingDetails(national).join('\n');
  expect(nationalDetails).toContain('YouTube TV: ESPN (national listing; Main/Sports plan)');
  expect(nationalDetails).toContain('Streaming: Prime Video');
  expect(nationalDetails).not.toContain('NBA League Pass');

  const knicks = game('celtics', { opponent: 'New York Knicks', broadcasts: [{ name: 'MSG / DAZN', scope: 'regional' }] });
  expect(viewingDetails(knicks).join('\n')).toContain('MSG on DAZN (local coverage)');
  expect(viewingDetails(knicks).join('\n')).toContain('NBA League Pass local blackout');
  expect(viewingDetails(knicks).join('\n')).not.toContain('NBA League Pass (NBA app');
  const nets = game('celtics', { opponent: 'Brooklyn Nets', broadcasts: [{ name: 'YES / DAZN', scope: 'regional' }] });
  expect(viewingDetails(nets).join('\n')).toContain('YES on DAZN (local coverage)');
});

it('distinguishes national NFL streams from uncertain local Sunday afternoon coverage', () => {
  const body = ics(
    event('UID:prime', 'SUMMARY:New York Jets at New England Patriots', 'DTSTART:20261218T010000Z', 'DESCRIPTION:Watch the game on Prime Video\\n--\\nListen live on ESPN Radio'),
    event('UID:cbs', 'SUMMARY:New England Patriots at Miami Dolphins', 'DTSTART:20261220T180000Z', 'DESCRIPTION:Watch the game on CBS or Game Pass: https://example.com/tracking'),
    event('UID:espn', 'SUMMARY:New England Patriots at Buffalo Bills', 'DTSTART:20261222T010000Z', 'DESCRIPTION:Watch the game on ESPN / ABC / ESPN2 / NFL NETWORK'),
  );
  const [prime, cbs, espn] = parseTeamCalendar('patriots', body);
  expect(viewingDetails(prime).join('\n')).toContain('Streaming: Prime Video');
  const local = viewingDetails(cbs).join('\n');
  expect(local).toContain('CBS (verify local coverage/blackouts)');
  expect(local).toContain('NFL Sunday Ticket (YouTube add-on; only if out-of-market Sunday afternoon)');
  expect(local).not.toContain('Game Pass');
  expect(local).not.toContain('tracking');
  expect(viewingDetails(espn).join('\n')).toContain('ABC, ESPN, ESPN2 (national listing; Main/Sports plan)');
  expect(viewingDetails(espn).join('\n')).not.toContain('Sunday Ticket');
});

it('filters Canadian NHL broadcasts and differentiates national rights, regional streams, and local Sabres games', () => {
  const rows = [
    { ...nhlGame, tvBroadcasts: [{ network: 'NESN', market: 'A', countryCode: 'US' }, { network: 'Prime', market: 'N', countryCode: 'CA' }, { network: 'Prime Video', market: 'H', countryCode: 'US' }] },
    { ...nhlGame, id: 2026020002, tvBroadcasts: [{ network: 'TNT', market: 'N', countryCode: 'US' }] },
    { ...nhlGame, id: 2026020003, tvBroadcasts: [{ network: 'NHLN', market: 'N', countryCode: 'US' }, { network: 'NESN', market: 'A', countryCode: 'US' }] },
    { ...nhlGame, id: 2026020004, homeTeam: { id: 7, abbrev: 'BUF', placeName: { default: 'Buffalo' }, commonName: { default: 'Sabres' } }, tvBroadcasts: [{ network: 'MSG-B', market: 'H', countryCode: 'US' }, { network: 'NESN', market: 'A', countryCode: 'US' }] },
  ];
  const [regional, tnt, nhln, sabres] = parseNhl({ currentSeason: 20262027, games: rows }, 20262027);
  expect(regional.broadcasts).toEqual([{ name: 'NESN', scope: 'regional' }, { name: 'Prime Video', scope: 'regional' }]);
  expect(viewingDetails(regional).join('\n')).toContain('Streaming: ESPN+ (out-of-market)');
  expect(viewingDetails(tnt).join('\n')).toContain('YouTube TV: TNT (national listing; Main/Sports plan)');
  expect(viewingDetails(tnt).join('\n')).toContain('Streaming: HBO Max');
  expect(viewingDetails(nhln).join('\n')).toContain('excluded from out-of-market ESPN+ coverage');
  expect(viewingDetails(nhln).join('\n')).not.toContain('Streaming: ESPN+');
  expect(viewingDetails(sabres).join('\n')).toContain('MSG+ on DAZN (local coverage)');
  expect(viewingDetails(sabres).join('\n')).not.toContain('Streaming: ESPN+');
});

it('uses MLB TV and streaming metadata while ignoring radio and unannounced games', () => {
  const [national, local, missing, regional] = parseMlb(mlbResponse(
    { ...mlbGame, broadcasts: [{ name: 'NBC/Peacock', type: 'TV', isNational: true }, { name: 'WEEI', type: 'FM', isNational: false }] } as typeof mlbGame,
    { ...mlbGame, gamePk: 100002, broadcasts: [{ name: 'NESN', type: 'TV', isNational: false }] } as typeof mlbGame,
    { ...mlbGame, gamePk: 100003 },
    { ...mlbGame, gamePk: 100004, teams: { ...mlbGame.teams, away: { team: { id: 114, name: 'Cleveland Guardians' } } }, broadcasts: [{ name: 'NESN', type: 'TV', isNational: false }] } as typeof mlbGame,
  ), '2027-03-01', '2027-03-31');
  expect(viewingDetails(national).join('\n')).toContain('YouTube TV: NBC (national listing; Main/Sports plan)');
  expect(viewingDetails(national).join('\n')).toContain('Streaming: Peacock');
  expect(viewingDetails(national).join('\n')).not.toContain('WEEI');
  expect(viewingDetails(local).join('\n')).toContain('MLB.TV local blackout');
  expect(viewingDetails(local).join('\n')).not.toContain('Streaming: MLB.TV');
  expect(viewingDetails(regional).join('\n')).toContain('MLB.TV (MLB or ESPN app; out-of-market)');
  expect(viewingDetails(missing).join('\n')).toContain('Broadcast details TBD');
});

it('renders the viewing information in DESCRIPTION and omits stale guidance for cancelled games', () => {
  const publication = { uid: 'broadcast@example', fields: emittedFields(game('patriots', { broadcasts: [{ name: 'Prime Video', scope: 'national' }] })), date: '2026-12-20', sequence: 0, modifiedAt: now };
  const parsed = new ICAL.Component(ICAL.parse(renderCalendar([publication]))).getFirstSubcomponent('vevent')!;
  expect(parsed.getFirstPropertyValue('description')).toContain('Where to watch:\nYouTube TV: No confirmed Main/Sports channel');
  expect(parsed.getFirstPropertyValue('description')).toContain('Streaming: Prime Video');
  expect(viewingDetails(game('patriots', { status: 'cancelled', broadcasts: [{ name: 'Prime Video', scope: 'national' }] }))).toEqual([]);
});
