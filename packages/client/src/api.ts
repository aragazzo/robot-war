// The server API. Same origin in production; in development Vite proxies /api to the server.
import type { BrainGraph, MatchRecord, Outcome, Profile } from '@rbm/sim';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach the server. Is it running?", 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `Server error ${res.status}`, res.status);
  return data as T;
}

export interface ServerBuild {
  id: string;
  name: string;
  graph: BrainGraph;
  updated_at: string;
}

export interface Me {
  user: { username: string; rating: number; games: number };
  profile: Profile;
  builds: ServerBuild[];
  simVersion: string;
}

export interface Reward {
  xp: number;
  credits: number;
  levelsGained: number;
  daily: number;
}

export interface MatchSummary {
  id: string;
  kind: 'ranked' | 'challenge';
  createdAt: string;
  side: 0 | 1;
  opponent: string;
  outcome: Outcome;
  ratingDelta: number | null;
  reward: Reward | null;
}

export interface FightResult {
  match: MatchSummary;
  record: MatchRecord;
  stateHash: string;
  profile: Profile;
  rating: number;
}

export interface StoredMatch {
  record: MatchRecord;
  stateHash: string;
  kind: string;
  createdAt: string;
  winner: number;
  ratings: (number | null)[];
}

export interface Leader {
  username: string;
  rating: number;
  games: number;
  isBot: boolean;
  level: number | null;
}

export const api = {
  me: () => call<Me>('GET', '/me'),
  register: (username: string, password: string) => call<Me>('POST', '/register', { username, password }),
  login: (username: string, password: string) => call<Me>('POST', '/login', { username, password }),
  logout: () => call<{ ok: true }>('POST', '/logout', {}),
  robot: (op: unknown) => call<{ profile: Profile }>('POST', '/robot', { op }),
  saveBuild: (b: { id?: string; name: string; graph: BrainGraph }) => call<{ build: ServerBuild }>('POST', '/builds', b),
  deleteBuild: (id: string) => call<{ ok: true }>('DELETE', `/builds/${encodeURIComponent(id)}`),
  challenge: (key: string, name: string, graph: BrainGraph) => call<FightResult>('POST', '/challenge', { key, name, graph }),
  ranked: (name: string, graph: BrainGraph) => call<FightResult>('POST', '/ranked', { name, graph }),
  matches: () => call<{ matches: MatchSummary[] }>('GET', '/matches'),
  match: (id: string) => call<StoredMatch>('GET', `/matches/${encodeURIComponent(id)}`),
  leaderboard: () => call<{ players: Leader[] }>('GET', '/leaderboard'),
};
