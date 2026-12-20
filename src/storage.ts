import type { TeamKey } from './config/teams';
import type { EventRecord } from './calendar/reconcile';
import type { Coverage, SourceCache } from './sources/types';
import type { ViewingMarkets } from './sources/viewing-markets';

export const snapshotKey = 'snapshot:v1';
export interface TeamState {
  records: EventRecord[];
  lastSuccessfulFetchAt?: string;
  coverage: Coverage[];
  etag?: string;
  lastModified?: string;
  sourceCache?: SourceCache;
  lastError?: string;
}
export interface Snapshot {
  version: 1;
  renderVersion?: number;
  viewingMarkets?: ViewingMarkets;
  calendar?: string;
  etag?: string;
  calendarModifiedAt?: string;
  lastRefreshAttemptAt: string;
  teams: Record<TeamKey, TeamState>;
}
export interface Env { CALENDAR_KV: KVNamespace; VIEWING_ZIP?: string }
export async function readSnapshot(env: Env): Promise<Snapshot | null> {
  const snapshot = await env.CALENDAR_KV.get<Snapshot>(snapshotKey, 'json');
  if (snapshot && snapshot.version !== 1) throw new Error('Unsupported snapshot version');
  return snapshot;
}
export async function writeSnapshot(env: Env, snapshot: Snapshot): Promise<void> {
  const data = JSON.stringify(snapshot);
  if (new TextEncoder().encode(data).length > 10 * 1024 * 1024) throw new Error('Snapshot exceeds size limit');
  await env.CALENDAR_KV.put(snapshotKey, data);
}
