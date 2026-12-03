import { Telegraf, Context } from 'telegraf';
import fetch from 'node-fetch';
import * as https from 'https';
import { _sendMessage, MESSAGE_TYPES } from '../utils/sendMessage';
import { renderSeason, SeasonalAnime } from '../utils/seasonImage';

const JIKAN_URL = 'https://api.jikan.moe/v4/seasons';
const ANILIST_URL = 'https://graphql.anilist.co';
const TIMEOUT_MS = 8000;
const LIST_SIZE = 9;

const agent = new https.Agent({ family: 4 });

type Season = 'winter' | 'spring' | 'summer' | 'fall';

interface SeasonalResult {
  source: 'MyAnimeList' | 'AniList';
  anime: SeasonalAnime[];
}

const currentSeason = (date: Date): Season => {
  const month = date.getMonth();
  if (month < 3) return 'winter';
  if (month < 6) return 'spring';
  if (month < 9) return 'summer';
  return 'fall';
};

// Jikan (MyAnimeList). Scores are 0-10. Its order isn't by popularity, so sort by members.
const fetchFromJikan = async (year: number, season: Season): Promise<SeasonalAnime[]> => {
  const res = await fetch(`${JIKAN_URL}/${year}/${season}?sfw=true`, {
    agent,
    timeout: TIMEOUT_MS,
  });
  if (!res.ok) throw new Error(`Jikan responded ${res.status}`);
  const json: any = await res.json();
  if (!Array.isArray(json?.data)) throw new Error('Jikan response has no data array');

  // Jikan can list the same show more than once; keep the first of each.
  const seen = new Set<number>();
  return json.data
    .filter((a: any) => !seen.has(a.mal_id) && seen.add(a.mal_id))
    .sort((a: any, b: any) => (b.members ?? 0) - (a.members ?? 0))
    .slice(0, LIST_SIZE)
    .map(
      (a: any): SeasonalAnime => ({
        title: a.title,
        score: a.score ?? null,
        imageUrl: a.images?.jpg?.large_image_url ?? a.images?.jpg?.image_url,
        format: a.type ?? undefined,
        episodes: a.episodes,
        genres: (a.genres ?? []).map((g: any) => g.name),
      })
    );
};

// AniList, used when Jikan is down. averageScore is 0-100, shown as 0-10 to match Jikan.
const fetchFromAniList = async (year: number, season: Season): Promise<SeasonalAnime[]> => {
  const query = `query ($season: MediaSeason, $year: Int, $perPage: Int) {
    Page(perPage: $perPage) {
      media(season: $season, seasonYear: $year, type: ANIME, isAdult: false, sort: POPULARITY_DESC) {
        title { romaji }
        averageScore
        format
        episodes
        genres
        coverImage { extraLarge color }
      }
    }
  }`;
  const res = await fetch(ANILIST_URL, {
    method: 'POST',
    agent,
    timeout: TIMEOUT_MS,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query,
      variables: { season: season.toUpperCase(), year, perPage: LIST_SIZE },
    }),
  });
  if (!res.ok) throw new Error(`AniList responded ${res.status}`);
  const json: any = await res.json();
  const media = json?.data?.Page?.media;
  if (!Array.isArray(media)) throw new Error('AniList response has no media array');
  return media.map(
    (m: any): SeasonalAnime => ({
      title: m.title.romaji,
      score: m.averageScore != null ? m.averageScore / 10 : null,
      imageUrl: m.coverImage?.extraLarge,
      accent: m.coverImage?.color ?? undefined,
      format: m.format ?? undefined,
      episodes: m.episodes,
      genres: m.genres ?? [],
    })
  );
};

// After Jikan fails, go straight to AniList for a while instead of waiting out
// the timeout on every /season.
const JIKAN_RETRY_AFTER_MS = 10 * 60 * 1000;
let jikanDownSince = 0;

const fetchSeasonal = async (year: number, season: Season): Promise<SeasonalResult> => {
  if (Date.now() - jikanDownSince > JIKAN_RETRY_AFTER_MS) {
    try {
      const anime = await fetchFromJikan(year, season);
      jikanDownSince = 0;
      return { source: 'MyAnimeList', anime };
    } catch (err) {
      jikanDownSince = Date.now();
      console.warn('⚠️ Jikan failed, using AniList for the next 10 min:', (err as Error).message);
    }
  }
  return { source: 'AniList', anime: await fetchFromAniList(year, season) };
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const setupSeasonCommand = (bot: Telegraf<Context>) => {
  bot.command('season', async (ctx) => {
    const year = new Date().getFullYear();
    const season = currentSeason(new Date());

    await _sendMessage(ctx, MESSAGE_TYPES.text, `Okay, getting your ${season} ${year} seasonals...`);

    let result: SeasonalResult;
    try {
      result = await fetchSeasonal(year, season);
    } catch (err) {
      console.error('❌ /season failed:', err);
      await _sendMessage(ctx, MESSAGE_TYPES.text, "Couldn't fetch seasonal data 😢");
      return;
    }

    const { anime, source } = result;
    if (anime.length === 0) {
      await _sendMessage(ctx, MESSAGE_TYPES.text, `No anime listed for ${season} ${year} yet.`);
      return;
    }

    const tsundere = `It's not like I made this list for you, b-baka!`;
    try {
      const png = await renderSeason(
        anime,
        `${capitalize(season)} ${year} anime`,
        `Top ${anime.length} by popularity  ·  ${source}`
      );
      await ctx.replyWithPhoto({ source: png }, { caption: tsundere });
    } catch (err) {
      // Text list: only used if the picture can't be drawn or sent.
      console.error('❌ /season could not send the picture, sending text instead:', err);
      const list = anime.map((a) => `- ${a.title} [Score: ${a.score ?? 'N/A'}]`).join('\n');
      await _sendMessage(ctx, MESSAGE_TYPES.text, `${list}\n\n${tsundere}`);
    }
  });
};
