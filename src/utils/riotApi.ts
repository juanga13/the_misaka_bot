import fetch from 'node-fetch';
import * as https from 'https';

// Thin client for the parts of the Riot API that /lol needs.
// Docs: https://developer.riotgames.com/apis

const agent = new https.Agent({ family: 4 });

// Account lookups work against any regional cluster; americas is closest to us.
const ACCOUNT_CLUSTER = 'americas';

// Platform (shard) -> regional cluster used by match-v5.
const PLATFORM_TO_CLUSTER: Record<string, string> = {
  na1: 'americas',
  br1: 'americas',
  la1: 'americas',
  la2: 'americas',
  euw1: 'europe',
  eun1: 'europe',
  tr1: 'europe',
  ru: 'europe',
  me1: 'europe',
  kr: 'asia',
  jp1: 'asia',
  oc1: 'sea',
  ph2: 'sea',
  sg2: 'sea',
  th2: 'sea',
  tw2: 'sea',
  vn2: 'sea',
};

export class RiotApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export interface RiotAccount {
  puuid: string;
  gameName: string;
  tagLine: string;
}

export interface MatchParticipant {
  puuid: string;
  name: string;
  champion: string;
  teamId: number; // 100 = blue, 200 = red
  position: string; // TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY or '' (e.g. ARAM)
  kills: number;
  deaths: number;
  assists: number;
  cs: number;
  gold: number;
  win: boolean;
}

export interface MatchSummary {
  matchId: string;
  startTime: number; // epoch ms
  durationSec: number;
  queueId: number;
  remake: boolean;
  participants: MatchParticipant[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const riotGet = async <T>(url: string, attempt = 0): Promise<T> => {
  const key = process.env.RIOT_API_KEY;
  if (!key) throw new RiotApiError(0, 'RIOT_API_KEY is not set');

  const res = await fetch(url, { agent, headers: { 'X-Riot-Token': key } });

  if (res.status === 429 && attempt < 3) {
    const retryAfter = Number(res.headers.get('retry-after') ?? '1');
    await sleep((Number.isFinite(retryAfter) ? retryAfter : 1) * 1000 + 100);
    return riotGet<T>(url, attempt + 1);
  }
  if (!res.ok) {
    throw new RiotApiError(res.status, `Riot API ${res.status} for ${url.split('?')[0]}`);
  }
  return (await res.json()) as T;
};

export const getAccountByRiotId = (gameName: string, tagLine: string) =>
  riotGet<RiotAccount>(
    `https://${ACCOUNT_CLUSTER}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/` +
      `${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`
  );

export const getAccountByPuuid = (puuid: string) =>
  riotGet<RiotAccount>(
    `https://${ACCOUNT_CLUSTER}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${puuid}`
  );

/**
 * Regional cluster where this player's LoL matches live.
 * Falls back to americas if the region lookup fails.
 */
export const getMatchCluster = async (puuid: string): Promise<string> => {
  try {
    const { region } = await riotGet<{ region: string }>(
      `https://${ACCOUNT_CLUSTER}.api.riotgames.com/riot/account/v1/region/by-game/lol/by-puuid/${puuid}`
    );
    return PLATFORM_TO_CLUSTER[region?.toLowerCase()] ?? 'americas';
  } catch (err) {
    if (err instanceof RiotApiError && (err.status === 401 || err.status === 403)) throw err;
    return 'americas';
  }
};

/** Match ids look like LA2_1234567890: the prefix names the platform. */
export const clusterForMatchId = (matchId: string): string =>
  PLATFORM_TO_CLUSTER[matchId.split('_')[0].toLowerCase()] ?? 'americas';

export const getMatchIds = (cluster: string, puuid: string, count = 20) =>
  riotGet<string[]>(
    `https://${cluster}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids` +
      `?start=0&count=${count}`
  );

// Match data never changes, so keep a trimmed copy of recent ones in memory.
const MATCH_CACHE_LIMIT = 300;
const matchCache = new Map<string, MatchSummary>();

const toSummary = (matchId: string, raw: any): MatchSummary => {
  const info = raw.info;
  return {
    matchId,
    startTime: info.gameStartTimestamp ?? info.gameCreation,
    durationSec: info.gameDuration,
    queueId: info.queueId,
    remake: info.participants.some((p: any) => p.gameEndedInEarlySurrender),
    participants: info.participants.map(
      (p: any): MatchParticipant => ({
        puuid: p.puuid,
        name: p.riotIdGameName || p.summonerName || '?',
        champion: p.championName,
        teamId: p.teamId,
        position: p.teamPosition || '',
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        cs: (p.totalMinionsKilled ?? 0) + (p.neutralMinionsKilled ?? 0),
        gold: p.goldEarned,
        win: p.win,
      })
    ),
  };
};

export const getMatch = async (matchId: string): Promise<MatchSummary> => {
  const cached = matchCache.get(matchId);
  if (cached) return cached;

  const raw = await riotGet<any>(
    `https://${clusterForMatchId(matchId)}.api.riotgames.com/lol/match/v5/matches/${matchId}`
  );
  const summary = toSummary(matchId, raw);

  matchCache.set(matchId, summary);
  if (matchCache.size > MATCH_CACHE_LIMIT) {
    matchCache.delete(matchCache.keys().next().value as string);
  }
  return summary;
};

/** Fetch several matches, a few at a time, to stay inside the dev key's 20 req/s. */
export const getMatches = async (matchIds: string[], concurrency = 4): Promise<MatchSummary[]> => {
  const results: MatchSummary[] = new Array(matchIds.length);
  let next = 0;
  const worker = async () => {
    while (next < matchIds.length) {
      const i = next++;
      results[i] = await getMatch(matchIds[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, matchIds.length) }, worker));
  return results;
};
