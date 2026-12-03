import * as path from 'path';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';

// Global (bot-wide) alias -> Riot account map for /lol.
// Kept in its own file next to data.json, since data.json is keyed by chat id.

export interface LolAlias {
  alias: string; // lowercase, unique
  gameName: string;
  tagLine: string;
  puuid: string;
  addedBy?: string;
}

interface LolAliasSchema {
  aliases: LolAlias[];
}

const dataPath = process.env.DATA_PATH ?? 'data.json';
const filePath = path.join(path.dirname(dataPath), 'lol-aliases.json');

const db = new Low<LolAliasSchema>(new JSONFile<LolAliasSchema>(filePath), { aliases: [] });
let loaded = false;

const load = async () => {
  if (loaded) return;
  await db.read();
  db.data ||= { aliases: [] };
  db.data.aliases ||= [];
  loaded = true;
};

export const normalizeAlias = (alias: string) => alias.trim().toLowerCase();

export const listAliases = async (): Promise<LolAlias[]> => {
  await load();
  return [...db.data.aliases].sort((a, b) => a.alias.localeCompare(b.alias));
};

export const getAlias = async (alias: string): Promise<LolAlias | undefined> => {
  await load();
  const key = normalizeAlias(alias);
  return db.data.aliases.find((a) => a.alias === key);
};

/** Returns false if the alias is already taken. */
export const addAlias = async (entry: LolAlias): Promise<boolean> => {
  await load();
  if (db.data.aliases.some((a) => a.alias === entry.alias)) return false;
  db.data.aliases.push(entry);
  await db.write();
  return true;
};

/** Returns false if the alias does not exist. */
export const updateAlias = async (
  alias: string,
  account: Pick<LolAlias, 'gameName' | 'tagLine' | 'puuid'>
): Promise<boolean> => {
  await load();
  const existing = db.data.aliases.find((a) => a.alias === normalizeAlias(alias));
  if (!existing) return false;
  Object.assign(existing, account);
  await db.write();
  return true;
};

/** Returns false if the alias does not exist. */
export const deleteAlias = async (alias: string): Promise<boolean> => {
  await load();
  const key = normalizeAlias(alias);
  const before = db.data.aliases.length;
  db.data.aliases = db.data.aliases.filter((a) => a.alias !== key);
  if (db.data.aliases.length === before) return false;
  await db.write();
  return true;
};
