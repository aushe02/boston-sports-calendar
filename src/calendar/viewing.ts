import type { Game } from '../sources/types';
import { localMarket, type ViewingMarkets } from '../sources/viewing-markets';

// YouTube TV's Main and Sports plans carry these national sports networks.
// Local affiliate game assignments and account-specific entitlements are not
// supplied by the schedule feeds, even when a channel is in the lineup.
const youtubeTvChannels = new Set(['ABC', 'CBS', 'FOX', 'NBC', 'ESPN', 'ESPN2', 'FS1', 'FS2', 'NBCSN', 'TNT', 'TBS', 'truTV', 'NBA TV', 'NFL Network']);
const directStreams = new Set(['Prime Video', 'Peacock', 'Netflix', 'Apple TV', 'HBO Max', 'ESPN+', 'Hulu', 'Disney+', 'FOX One', 'ESPN app', 'Roku Channel']);
const kickoffFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });

function sundayAfternoon(game: Game): boolean {
  if (game.start.kind !== 'timed') return false;
  const parts = kickoffFormatter.formatToParts(new Date(game.start.startUtc));
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  return parts.find(part => part.type === 'weekday')?.value === 'Sun' && hour >= 12 && hour < 18;
}

export function viewingDetails(game: Game, markets: ViewingMarkets = {}): string[] {
  if (game.status === 'cancelled' || game.status === 'postponed') return [];
  const broadcasts = game.broadcasts ?? [];
  if (!broadcasts.length) return [game.broadcast ? 'Where to watch: Local coverage unverified.' : 'Where to watch: Broadcast details TBD.'];

  const national = new Set(broadcasts.filter(b => b.scope === 'national').map(b => b.name));
  const listed = broadcasts.filter(b => youtubeTvChannels.has(b.name));
  const regionalCheck = (name: string, scope: string) => scope !== 'national' || name === 'NBA TV' || name === 'NFL Network' || game.league === 'MLB' && name === 'FOX';
  const nationalTV = listed.filter(b => !regionalCheck(b.name, b.scope)).map(b => b.name);
  const localTV = listed.filter(b => regionalCheck(b.name, b.scope)).map(b => b.name);
  const tv = [nationalTV.length ? `${nationalTV.join(', ')} (national listing; Main/Sports plan)` : undefined,
    localTV.length ? `${localTV.join(', ')} (verify local coverage/blackouts)` : undefined].filter(Boolean).join('; ');

  const streams = new Set([...national].filter(name => directStreams.has(name)));
  const regional = broadcasts.some(b => b.scope === 'regional');
  const notes: string[] = [];
  const local = localMarket(game, markets);
  const outOfMarket = local === false ? 'out-of-market' : 'out-of-market only; check local blackout';

  if (game.league === 'NBA') {
    if (local && regional) {
      const network = game.opponent === 'New York Knicks' && markets.NBA?.includes('knicks') ? 'MSG' : game.opponent === 'Brooklyn Nets' && markets.NBA?.includes('nets') ? 'YES' : undefined;
      if (network && broadcasts.some(b => b.scope === 'regional' && b.name.startsWith(network))) streams.add(`${network} on DAZN (local coverage)`);
      notes.push('NBA League Pass local blackout for this matchup.');
    } else if (regional && !national.size && game.seasonType !== 'postseason') {
      streams.add(`NBA League Pass (NBA app or Prime Video paid add-on; ${outOfMarket})`);
    }
  }

  if (game.league === 'NHL') {
    if (national.has('TNT') || national.has('truTV')) streams.add('HBO Max');
    if (national.has('ESPN') || national.has('ABC')) streams.add('ESPN app');
    if (national.has('ESPN+')) streams.add('Hulu');
    if (local && regional) {
      if (game.opponent === 'Buffalo Sabres' && markets.NHL?.includes('buffalo sabres') && broadcasts.some(b => b.scope === 'regional' && ['MSG Buffalo', 'MSG'].includes(b.name))) streams.add('MSG+ on DAZN (local coverage)');
      notes.push('Regional games are subject to the local ESPN+ blackout for this matchup.');
    } else if (regional && !national.size && game.seasonType !== 'postseason') streams.add(`ESPN+ (${outOfMarket})`);
    if (national.has('NHL Network')) {
      streams.add('NHL Network via Sling Sports Extra or eligible Fubo plan (check blackout)');
      notes.push('NHL Network games are excluded from out-of-market ESPN+ coverage.');
    }
  }

  if (game.league === 'MLB' && regional && !national.size && game.seasonType !== 'postseason') {
    if (local) {
      notes.push('MLB.TV local blackout for this matchup; check the listed local broadcaster.');
      if (game.opponent === 'New York Yankees' && markets.MLB?.includes('147') && broadcasts.some(b => b.name.startsWith('YES'))) streams.add('YES on DAZN (local coverage; check eligibility)');
    } else streams.add(`MLB.TV (MLB or ESPN app; ${outOfMarket})`);
  }
  if (game.league === 'MLB' && national.has('MLB Network')) streams.add('MLB+ / MLB Network (select out-of-market games; check blackout)');

  if (game.league === 'NFL' && game.seasonType === 'regular' && localTV.some(name => name === 'CBS' || name === 'FOX')) {
    if (sundayAfternoon(game) || game.start.kind === 'date-only') streams.add('NFL Sunday Ticket (YouTube add-on; only if out-of-market Sunday afternoon)');
  }

  const broadcast = broadcasts.map(b => `${b.name}${b.scope === 'regional' ? ' (regional)' : b.scope === 'unknown' ? ' (coverage varies)' : ''}`).join(', ');
  return [
    'Where to watch:',
    `YouTube TV: ${tv || 'No confirmed Main/Sports channel in the published listing.'}`,
    ...(streams.size ? [`Streaming: ${[...streams].join('; ')}. Subscription/eligibility may apply.`] : []),
    ...notes,
    `Broadcast: ${broadcast}`,
  ];
}
