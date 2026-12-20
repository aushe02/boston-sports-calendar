import { z } from 'zod';
import { fetchViewingLookup } from './fetch';
import type { Game } from './types';

// Missing entries represent an unknown territory, rather than an empty market.
export type ViewingMarkets = Partial<Record<'NBA' | 'NHL' | 'MLB', string[]>>;
const nbaResponse = z.object({ results: z.array(z.object({ name: z.string().min(1) })) });
const nhlResponse = z.array(z.object({ teamName: z.object({ default: z.string().min(1) }) }));
const mlbResponse = z.object({ teams: z.array(z.string().min(1)) });
// MLB's ZIP lookup returns club abbreviations; schedule rows use numeric IDs.
const mlbIds: Record<string, string> = {
  ARI: '109', ATL: '144', BAL: '110', BOS: '111', CHC: '112', CWS: '145', CHW: '145',
  CIN: '113', CLE: '114', COL: '115', DET: '116', HOU: '117', KC: '118', KCR: '118',
  LAA: '108', LAD: '119', MIA: '146', MIL: '158', MIN: '142', NYM: '121', NYY: '147',
  ATH: '133', OAK: '133', PHI: '143', PIT: '134', SD: '135', SDP: '135', SF: '137',
  SFG: '137', SEA: '136', STL: '138', TB: '139', TBR: '139', TEX: '140', TOR: '141',
  WSH: '120', WAS: '120', WSN: '120',
};

async function lookup(address: string, parse: (body: unknown) => string[]): Promise<string[] | undefined> {
  try {
    return [...new Set(parse(await fetchViewingLookup(address)))].sort();
  } catch {
    return undefined;
  }
}

export async function loadViewingMarkets(zip?: string): Promise<ViewingMarkets> {
  const code = typeof zip === 'string' ? zip.trim() : '';
  if (!/^\d{5}$/.test(code)) return {};
  const [NBA, NHL, MLB] = await Promise.all([
    lookup(`https://content-api-prod.nba.com/public/1/leagues/nba/blackouts?zip=${code}`, body => nbaResponse.parse(body).results.map(team => team.name.toLowerCase())),
    lookup(`https://api-web.nhle.com/v1/postal-lookup/${code}`, body => nhlResponse.parse(body).map(team => team.teamName.default.toLowerCase())),
    lookup(`https://content.mlb.com/data/blackouts/${code}.json`, body => mlbResponse.parse(body).teams.map(team => {
      const id = mlbIds[team];
      if (!id) throw new Error('Unknown MLB club');
      return id;
    })),
  ]);
  return { NBA, NHL, MLB };
}

export function localMarket(game: Game, markets: ViewingMarkets): boolean | undefined {
  if (game.league === 'NBA') {
    return markets.NBA?.some(name => name === 'celtics' || game.opponent.toLowerCase().endsWith(` ${name}`));
  }
  if (game.league === 'NHL') {
    return markets.NHL?.some(name => name === 'boston bruins' || game.opponent.toLowerCase() === name);
  }
  if (game.league === 'MLB') {
    if (markets.MLB?.includes('111')) return true;
    return game.opponentId ? markets.MLB?.includes(game.opponentId) : undefined;
  }
  return undefined;
}
