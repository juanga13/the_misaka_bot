import fetch from 'node-fetch';
import * as https from 'https';

// Match data gives champion ids like "DrMundo" or "MonkeyKing"; Data Dragon maps them
// to display names ("Dr. Mundo", "Wukong") and icons. Refreshed once a day.

const agent = new https.Agent({ family: 4 });
const DDRAGON = 'https://ddragon.leagueoflegends.com';
const REFRESH_MS = 24 * 60 * 60 * 1000;

interface Champion {
  id: string; // Data Dragon's spelling, used in icon file names
  name: string;
}

let champions = new Map<string, Champion>(); // lowercase id -> champion
let version: string | undefined;
let loadedAt = 0;
let loading: Promise<void> | undefined;

const load = async () => {
  const versions = (await (
    await fetch(`${DDRAGON}/api/versions.json`, { agent })
  ).json()) as string[];
  const res = await fetch(`${DDRAGON}/cdn/${versions[0]}/data/en_US/champion.json`, { agent });
  const json: any = await res.json();
  const next = new Map<string, Champion>();
  for (const champ of Object.values<any>(json.data)) {
    next.set(champ.id.toLowerCase(), { id: champ.id, name: champ.name });
  }
  champions = next;
  version = versions[0];
  loadedAt = Date.now();
};

/** Make sure champion data is loaded; failures are logged and the raw ids are used instead. */
export const ensureChampionNames = async () => {
  if (Date.now() - loadedAt < REFRESH_MS) return;
  loading ??= load()
    .catch((err) => console.error('[lol] could not load champion names:', err))
    .finally(() => (loading = undefined));
  await loading;
};

export const championName = (id: string) => champions.get(id.toLowerCase())?.name ?? id;

/** Square icon URL, or undefined if champion data could not be loaded. */
export const championIconUrl = (id: string) => {
  if (!version) return undefined;
  const ddragonId = champions.get(id.toLowerCase())?.id ?? id;
  return `${DDRAGON}/cdn/${version}/img/champion/${ddragonId}.png`;
};
