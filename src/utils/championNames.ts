import fetch from 'node-fetch';
import * as https from 'https';

// Match data gives champion ids like "DrMundo" or "MonkeyKing"; Data Dragon maps them
// to display names ("Dr. Mundo", "Wukong"). Refreshed once a day.

const agent = new https.Agent({ family: 4 });
const DDRAGON = 'https://ddragon.leagueoflegends.com';
const REFRESH_MS = 24 * 60 * 60 * 1000;

let names = new Map<string, string>(); // lowercase id -> display name
let loadedAt = 0;
let loading: Promise<void> | undefined;

const load = async () => {
  const versions = (await (
    await fetch(`${DDRAGON}/api/versions.json`, { agent })
  ).json()) as string[];
  const res = await fetch(`${DDRAGON}/cdn/${versions[0]}/data/en_US/champion.json`, { agent });
  const json: any = await res.json();
  const next = new Map<string, string>();
  for (const champ of Object.values<any>(json.data)) next.set(champ.id.toLowerCase(), champ.name);
  names = next;
  loadedAt = Date.now();
};

/** Make sure names are loaded; failures are logged and the raw ids are used instead. */
export const ensureChampionNames = async () => {
  if (Date.now() - loadedAt < REFRESH_MS) return;
  loading ??= load()
    .catch((err) => console.error('[lol] could not load champion names:', err))
    .finally(() => (loading = undefined));
  await loading;
};

export const championName = (id: string) => names.get(id.toLowerCase()) ?? id;
