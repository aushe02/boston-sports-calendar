import { z } from 'zod';
import type { Broadcast, Game } from './types';

const aliases: Record<string, string> = {
  ABC: 'ABC', CBS: 'CBS', FOX: 'FOX', NBC: 'NBC', ESPN: 'ESPN', ESPN2: 'ESPN2', 'ESPN+': 'ESPN+',
  FS1: 'FS1', FS2: 'FS2', NBCSN: 'NBCSN', TNT: 'TNT', TBS: 'TBS', NESN: 'NESN', MSG: 'MSG',
  'PRIME VIDEO': 'Prime Video', 'AMAZON PRIME VIDEO': 'Prime Video', PEACOCK: 'Peacock', NETFLIX: 'Netflix',
  'APPLE TV': 'Apple TV', 'APPLE TV+': 'Apple TV', 'HBO MAX': 'HBO Max', HULU: 'Hulu', 'DISNEY+': 'Disney+',
  'ESPN APP': 'ESPN app', 'FOX ONE': 'FOX One', 'NBC SPORTS NETWORK': 'NBCSN', 'NBC SPORTS BOSTON': 'NBC Sports Boston',
  'NBCSB/PCK-BOS': 'NBC Sports Boston / Peacock (Boston)', 'NBA TV': 'NBA TV', 'NFL NETWORK': 'NFL Network',
  NHLN: 'NHL Network', 'NHL NETWORK': 'NHL Network', NESNPLUS: 'NESN+', 'MSG-B': 'MSG Buffalo',
  'MLB NETWORK': 'MLB Network', MLBN: 'MLB Network', TELEMUNDO: 'Telemundo', UNIVERSO: 'Universo', TRUTV: 'truTV', 'ROKU CHANNEL': 'Roku Channel',
};
const nationalNBA = new Set(['ABC', 'NBC', 'ESPN', 'ESPN2', 'NBCSN', 'NBA TV', 'Prime Video', 'Peacock', 'Telemundo']);
const nationalNFL = new Set(['ESPN', 'ESPN2', 'ESPN+', 'ABC', 'NBC', 'NFL Network', 'Prime Video', 'Peacock', 'Netflix', 'ESPN DEPORTES', 'Telemundo', 'Universo']);

function cleanName(value: string): string | undefined {
  const name = value.trim().replace(/,?\s+(?:presented|powered) by .+$/i, '').trim();
  if (!name || name.length > 100 || /[\r\n\x00-\x1f<>]|:\/\/|^(?:TBD|TBA|N\/A|Game Pass)$/i.test(name)) return;
  return aliases[name.toUpperCase()] ?? name;
}
function uniqueBroadcasts(values: Broadcast[]): Broadcast[] | undefined {
  const byName = new Map<string, Broadcast>();
  for (const value of values) {
    const previous = byName.get(value.name);
    if (!previous || value.scope === 'national') byName.set(value.name, value);
  }
  const result = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return result.length ? result.slice(0, 32) : undefined;
}

export function calendarBroadcasts(team: 'celtics' | 'patriots', description: string, seasonType?: Game['seasonType']): Broadcast[] | undefined {
  const values: Broadcast[] = [];
  if (team === 'celtics') {
    // Only the official watch section contains TV listings; ignore radio, ticket and promotional links.
    const section = description.split('Watch This Game:')[1]?.split(/\r?\n\s*\r?\n|Listen to This Game:|Follow this game/i)[0];
    for (const line of section?.split(/\r?\n/).slice(1) ?? []) {
      const raw = /^\s*-\s+(.+)$/.exec(line)?.[1];
      if (!raw || /^(?:NBA TV Canada|TSN\b|SN(?:\d|\+|\s|\/|$)|RDS\b)/i.test(raw)) continue;
      const name = cleanName(raw);
      if (name) values.push({ name, scope: nationalNBA.has(name) ? 'national' : 'regional' });
    }
  } else {
    const watch = /^Watch the game on ([^\r\n]+)/mi.exec(description)?.[1];
    const channels = watch?.replace(/\s+or Game Pass(?::.*)?$/i, '').split(/\s*\/\s*/) ?? [];
    for (const raw of channels) {
      const name = cleanName(raw);
      if (!name) continue;
      const national = nationalNFL.has(name) && !(seasonType === 'preseason' && ['ABC', 'NBC'].includes(name));
      // CBS and FOX Sunday games are assigned to affiliates; postseason games are national.
      const scope = national || seasonType === 'postseason' && ['CBS', 'FOX'].includes(name) ? 'national' : 'unknown';
      values.push({ name, scope });
    }
  }
  return uniqueBroadcasts(values);
}

const nhlBroadcast = z.object({ network: z.string(), countryCode: z.string(), market: z.string() });
export function nhlBroadcasts(raw: unknown): Broadcast[] | undefined {
  const values: Broadcast[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const parsed = nhlBroadcast.safeParse(item);
    if (!parsed.success || parsed.data.countryCode !== 'US') continue;
    const name = cleanName(parsed.data.network);
    if (name) values.push({ name, scope: parsed.data.market === 'N' ? 'national' : ['H', 'A'].includes(parsed.data.market) ? 'regional' : 'unknown' });
  }
  return uniqueBroadcasts(values);
}

const mlbBroadcast = z.object({ name: z.string(), type: z.string(), isNational: z.boolean().optional() });
export function mlbBroadcasts(raw: unknown): Broadcast[] | undefined {
  const values: Broadcast[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const parsed = mlbBroadcast.safeParse(item);
    if (!parsed.success || parsed.data.type !== 'TV') continue;
    const scope = parsed.data.isNational === true ? 'national' : parsed.data.isNational === false ? 'regional' : 'unknown';
    // National simulcast labels such as NBC/Peacock name distinct services.
    const labels = scope === 'national' ? parsed.data.name.split(/\s*\/\s*/) : [parsed.data.name];
    for (const label of labels) {
      const name = cleanName(label);
      if (name) values.push({ name, scope });
    }
  }
  return uniqueBroadcasts(values);
}
