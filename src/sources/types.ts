import { z } from 'zod';
import { teams, type TeamKey } from '../config/teams';

export const dateSchema = z.iso.date();
export const instantSchema = z.iso.datetime({ offset: true });
const text = z.string().trim().min(1).max(500);
const broadcastSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(['national', 'regional', 'unknown']),
});
export type Broadcast = z.infer<typeof broadcastSchema>;
export const gameSchema = z.object({
  team: z.enum(['celtics', 'bruins', 'redsox', 'patriots']),
  league: z.enum(['NBA', 'NHL', 'MLB', 'NFL']),
  source: text, sourceId: text, season: text,
  seasonType: z.enum(['preseason', 'regular', 'postseason', 'exhibition']).optional(),
  opponent: text, opponentId: text.optional(),
  designation: z.enum(['home', 'away', 'neutral', 'unknown']),
  nominalDesignation: z.enum(['home', 'away']).optional(),
  start: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('timed'), startUtc: instantSchema, endUtc: instantSchema.optional() }),
    z.object({ kind: z.literal('date-only'), date: dateSchema }),
    z.object({ kind: z.literal('unknown') }),
  ]),
  venue: text.optional(), city: text.optional(), gameUrl: z.url({ protocol: /^https$/ }).optional(),
  broadcast: text.optional(), broadcasts: z.array(broadcastSchema).max(32).optional(),
  status: z.enum(['scheduled', 'tentative', 'postponed', 'cancelled', 'completed']),
  upstreamUpdatedAt: instantSchema.optional(),
}).superRefine((game, ctx) => {
  if (game.league !== teams[game.team].league || game.opponent === teams[game.team].name) {
    ctx.addIssue({ code: 'custom', message: 'Wrong team or opponent' });
  }
  if (game.start.kind === 'unknown' && !['postponed', 'cancelled', 'tentative'].includes(game.status)) {
    ctx.addIssue({ code: 'custom', message: 'Unknown start for confirmed game' });
  }
});
export type Game = z.infer<typeof gameSchema>;
export interface Coverage { from: string; to: string; complete: boolean }
export interface SourceValidator { etag?: string; lastModified?: string; digest?: string }
export interface SourceCache {
  version: number;
  validators: Record<string, SourceValidator>;
  games: Game[];
  coverage: Coverage[];
}
// Increment when changing how upstream representations are interpreted.
export const sourceCacheVersion = 2;
export interface FetchResult {
  team: TeamKey;
  games: Game[];
  coverage: Coverage[];
  fetchedAt: string;
  etag?: string;
  lastModified?: string;
  validators?: Record<string, SourceValidator>;
}
export interface ScheduleAdapter {
  fetchSchedule(team: TeamKey, from: string, to: string, previous?: SourceCache): Promise<FetchResult>;
}
export class SourceError extends Error {
  constructor(readonly category: string) { super(category); }
}
