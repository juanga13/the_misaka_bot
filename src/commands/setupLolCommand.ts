import { Telegraf, Context, Markup } from 'telegraf';
import dayjs from 'dayjs';
import { _sendMessage, MESSAGE_TYPES } from '../utils/sendMessage';
import {
  addAlias,
  deleteAlias,
  getAlias,
  listAliases,
  normalizeAlias,
  updateAlias,
} from '../utils/lolAliasStore';
import {
  getAccountByRiotId,
  getMatch,
  getMatchCluster,
  getMatches,
  getMatchIds,
  MatchParticipant,
  MatchSummary,
  RiotAccount,
  RiotApiError,
} from '../utils/riotApi';
import { championName, ensureChampionNames } from '../utils/championNames';

const MATCH_COUNT = 20;
// Callback data (max 64 bytes): "lol:m:<matchId>:<participant index>" and "lol:b" (back to list).
const CALLBACK_MATCH = 'lol:m:';
const CALLBACK_BACK = 'lol:b';
const ALIAS_PATTERN = /^[a-z0-9_.-]{1,32}$/;

const HELP_TEXT = `'/lol' options:

- /lol mh [alias] → last ${MATCH_COUNT} matches; tap a number for the full scoreboard
- /lol add [alias] [Name#TAG] → save an alias
- /lol change [alias] [Name#TAG] → point an alias at another player
- /lol del [alias] → delete an alias
- /lol list → every saved alias

Example: /lol add pepe Pepito 123#las`;

const QUEUES: Record<number, string> = {
  400: 'Normal Draft',
  420: 'Ranked Solo/Duo',
  430: 'Normal Blind',
  440: 'Ranked Flex',
  450: 'ARAM',
  490: 'Quickplay',
  700: 'Clash',
  900: 'URF',
  1700: 'Arena',
  1900: 'URF',
};

// Short names for the match list.
const QUEUES_SHORT: Record<number, string> = {
  400: 'Draft',
  420: 'Solo',
  430: 'Blind',
  440: 'Flex',
  450: 'ARAM',
  490: 'Quick',
  700: 'Clash',
  900: 'URF',
  1700: 'Arena',
  1900: 'URF',
};

const ROLE_ORDER: Record<string, number> = { TOP: 1, JUNGLE: 2, MIDDLE: 3, BOTTOM: 4, UTILITY: 5 };
const ROLE_EMOJI: Record<string, string> = {
  TOP: '⚔️',
  JUNGLE: '🌿',
  MIDDLE: '🔥',
  BOTTOM: '🔫',
  UTILITY: '🛡️',
};
const NO_ROLE_EMOJI = '▫️'; // modes without lanes, e.g. ARAM

// Match id prefix -> League of Graphs region slug.
const LOG_REGIONS: Record<string, string> = {
  NA1: 'na',
  BR1: 'br',
  LA1: 'lan',
  LA2: 'las',
  EUW1: 'euw',
  EUN1: 'eune',
  TR1: 'tr',
  RU: 'ru',
  ME1: 'me',
  KR: 'kr',
  JP1: 'jp',
  OC1: 'oce',
  PH2: 'ph',
  SG2: 'sg',
  TH2: 'th',
  TW2: 'tw',
  VN2: 'vn',
};

const leagueOfGraphsUrl = (matchId: string) => {
  const [platform, gameId] = matchId.split('_');
  const region = LOG_REGIONS[platform.toUpperCase()];
  return region && gameId ? `https://www.leagueofgraphs.com/match/${region}/${gameId}` : undefined;
};

/**
 * What a match-list message shows, so "Back" can redraw it after the message was turned
 * into a scoreboard. Kept in memory only: after a restart, old lists can't go back.
 */
interface ListState {
  puuid: string;
  gameName: string;
  tagLine: string;
  matchIds: string[];
}
const LIST_STATE_LIMIT = 200;
const listStates = new Map<string, ListState>();
const listKey = (chatId: number, messageId: number) => `${chatId}:${messageId}`;
const rememberList = (key: string, state: ListState) => {
  listStates.set(key, state);
  if (listStates.size > LIST_STATE_LIMIT) {
    listStates.delete(listStates.keys().next().value as string);
  }
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const formatDate = (ms: number) => dayjs(ms).format('DD/MM/YY HH:mm');
const formatKda = (p: MatchParticipant) => `${p.kills}/${p.deaths}/${p.assists}`;
const formatGold = (gold: number) => `${(gold / 1000).toFixed(1)}k`;
const formatDuration = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

const resultLabel = (match: MatchSummary, win: boolean) =>
  match.remake ? '⚪ Remake' : win ? '✅ Victory' : '❌ Defeat';

/** "Pepito 123#las" -> { gameName: "Pepito 123", tagLine: "las" } */
const parseRiotId = (text: string) => {
  const hash = text.lastIndexOf('#');
  if (hash <= 0 || hash === text.length - 1) return undefined;
  return { gameName: text.slice(0, hash).trim(), tagLine: text.slice(hash + 1).trim() };
};

/** Turns API failures into something worth showing in the chat. */
const describeError = (err: unknown): string => {
  if (err instanceof RiotApiError) {
    if (err.status === 0) return 'The Riot API key is missing. Tell whoever runs me to set it.';
    if (err.status === 401 || err.status === 403)
      return 'Riot rejected my API key. It needs renewing.';
    if (err.status === 404) return "Riot can't find that player or match.";
    if (err.status === 429) return 'Riot says I am asking too much. Try again in a minute.';
  }
  console.error('[lol]', err);
  return 'Something went wrong talking to Riot 😢';
};

const lookupAccount = async (
  ctx: Context,
  riotIdText: string
): Promise<RiotAccount | undefined> => {
  const riotId = parseRiotId(riotIdText);
  if (!riotId) {
    await _sendMessage(ctx, MESSAGE_TYPES.text, `'${riotIdText}' is not a Riot ID. Use Name#TAG.`);
    return undefined;
  }
  try {
    return await getAccountByRiotId(riotId.gameName, riotId.tagLine);
  } catch (err) {
    await _sendMessage(ctx, MESSAGE_TYPES.text, describeError(err));
    return undefined;
  }
};

const sendMatchHistory = async (ctx: Context, target: string) => {
  let account: Pick<RiotAccount, 'puuid' | 'gameName' | 'tagLine'> | undefined =
    await getAlias(target);

  // Also accept a raw Riot ID, so an alias isn't mandatory.
  if (!account) {
    if (!target.includes('#')) {
      return _sendMessage(
        ctx,
        MESSAGE_TYPES.text,
        `No alias '${target}'. Save one with /lol add ${target} Name#TAG, or see /lol list.`
      );
    }
    account = await lookupAccount(ctx, target);
    if (!account) return;
  }

  await ctx.sendChatAction('typing');

  try {
    const cluster = await getMatchCluster(account.puuid);
    const matchIds = await getMatchIds(cluster, account.puuid, MATCH_COUNT);
    if (matchIds.length === 0) {
      return _sendMessage(ctx, MESSAGE_TYPES.text, 'No matches found for that player.');
    }
    const state: ListState = {
      puuid: account.puuid,
      gameName: account.gameName,
      tagLine: account.tagLine,
      matchIds,
    };
    const { text, keyboard } = await renderMatchList(state);
    const sent = await ctx.replyWithHTML(text, keyboard);
    rememberList(listKey(sent.chat.id, sent.message_id), state);
  } catch (err) {
    await _sendMessage(ctx, MESSAGE_TYPES.text, describeError(err));
  }
};

const renderMatchList = async (state: ListState) => {
  await ensureChampionNames();
  const matches = await getMatches(state.matchIds);

  const lines = matches.map((m, i) => {
    // Number in monospace, 1-9 padded, so the result emoji line up with 10-20.
    const num = `<code>${String(i + 1).padStart(2)}.</code>`;
    const me = m.participants.find((p) => p.puuid === state.puuid);
    if (!me) return `${num} (player not in match data)`;
    const queue = QUEUES_SHORT[m.queueId] ?? 'Other';
    return (
      `${num} ${resultLabel(m, me.win)} · <b>${escapeHtml(championName(me.champion))}</b> · ` +
      `${formatKda(me)} · <i>${queue}</i> · ${formatDate(m.startTime)}`
    );
  });

  const header =
    `<b>${escapeHtml(state.gameName)}#${escapeHtml(state.tagLine)}</b> — ` +
    `last ${matches.length} matches\n\n`;
  const footer = '\n\nTap a number for the full scoreboard.';

  // Remember where the player sits in each match so the scoreboard can highlight them.
  const buttons = matches.map((m, i) => {
    const index = m.participants.findIndex((p) => p.puuid === state.puuid);
    return Markup.button.callback(String(i + 1), `${CALLBACK_MATCH}${m.matchId}:${index}`);
  });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(buttons.slice(i, i + 5));

  return { text: header + lines.join('\n') + footer, keyboard: Markup.inlineKeyboard(rows) };
};

const sortByRole = (a: MatchParticipant, b: MatchParticipant) =>
  (ROLE_ORDER[a.position] ?? 6) - (ROLE_ORDER[b.position] ?? 6);

const DIVIDER = '┄'.repeat(32);

const fit = (s: string, width: number) =>
  s.length > width ? `${s.slice(0, width - 1)}…` : s.padEnd(width);

/**
 * One team, two monospace lines per player so it fits a phone screen:
 *   ⚔️ jakemun        Dr. Mundo
 *      2/10/5       199cs  11.4k
 * The lane emoji starts the name line; the searched player gets a ">" before their name.
 */
const formatTeam = (
  match: MatchSummary,
  teamId: number,
  label: string,
  highlight?: MatchParticipant
) => {
  const players = match.participants.filter((p) => p.teamId === teamId).sort(sortByRole);
  if (players.length === 0) return '';
  const result = resultLabel(match, players[0].win);
  // Inline <code> per line instead of a <pre> block: same alignment, but no "copy" frame.
  // A divider separates players, since Telegram has no row colours.
  const rows = players.map((p) => {
    const emoji = ROLE_EMOJI[p.position] ?? NO_ROLE_EMOJI;
    const marker = p === highlight ? '>' : ' ';
    const line1 = `${marker}${fit(p.name, 14)} ${championName(p.champion)}`;
    const line2 = `   ${formatKda(p).padEnd(10)}${`${p.cs}cs`.padStart(6)}${formatGold(p.gold).padStart(8)}`;
    return `${emoji}<code>${escapeHtml(line1)}</code>\n<code>${escapeHtml(line2)}</code>`;
  });
  return `${label} — ${result}\n${rows.join(`\n<code>${DIVIDER}</code>\n`)}`;
};

const formatMatchDetail = (match: MatchSummary, highlight?: MatchParticipant) => {
  const queue = QUEUES[match.queueId] ?? `Queue ${match.queueId}`;
  const header =
    `<b>${escapeHtml(queue)}</b> · ${formatDate(match.startTime)} · ` +
    `${formatDuration(match.durationSec)}`;
  const you = highlight ? `\n<b>${escapeHtml(highlight.name)}</b> marked with &gt;` : '';
  const teams = [
    formatTeam(match, 100, '🔵 <b>Blue team</b>', highlight),
    formatTeam(match, 200, '🔴 <b>Red team</b>', highlight),
  ]
    .filter(Boolean)
    .join('\n\n');
  return `${header}${you}\n\n${teams}`;
};

const matchDetailKeyboard = (matchId: string, canGoBack: boolean) => {
  const row = [];
  if (canGoBack) row.push(Markup.button.callback('◀ Back to list', CALLBACK_BACK));
  const url = leagueOfGraphsUrl(matchId);
  if (url) row.push(Markup.button.url('League of Graphs ↗', url));
  return Markup.inlineKeyboard([row]);
};

/** Telegram refuses edits that change nothing (e.g. a double tap); that is not an error. */
const isNotModified = (err: unknown) =>
  err instanceof Error && err.message.includes('message is not modified');

export const setupLolCommand = (bot: Telegraf<Context>) => {
  bot.command('lol', async (ctx) => {
    // Drop "/lol" (or "/lol@botname") and split the rest on whitespace.
    const args = ctx.message.text.trim().split(/\s+/).slice(1);
    const sub = (args[0] ?? 'help').toLowerCase();

    switch (sub) {
      case 'help':
        return _sendMessage(ctx, MESSAGE_TYPES.text, HELP_TEXT);

      case 'list': {
        const aliases = await listAliases();
        if (aliases.length === 0) {
          return _sendMessage(
            ctx,
            MESSAGE_TYPES.text,
            'No aliases yet. Try /lol add pepe Name#TAG'
          );
        }
        const list = aliases.map((a) => `- ${a.alias} → ${a.gameName}#${a.tagLine}`).join('\n');
        return _sendMessage(ctx, MESSAGE_TYPES.text, `LoL aliases:\n${list}`);
      }

      case 'add':
      case 'change': {
        const alias = normalizeAlias(args[1] ?? '');
        const riotIdText = args.slice(2).join(' ');
        if (!alias || !riotIdText) {
          return _sendMessage(ctx, MESSAGE_TYPES.text, `Usage: /lol ${sub} [alias] [Name#TAG]`);
        }
        if (!ALIAS_PATTERN.test(alias)) {
          return _sendMessage(
            ctx,
            MESSAGE_TYPES.text,
            'Aliases are one word: letters, numbers, _ . - (max 32).'
          );
        }

        const existing = await getAlias(alias);
        if (sub === 'add' && existing) {
          return _sendMessage(
            ctx,
            MESSAGE_TYPES.text,
            `'${alias}' is already ${existing.gameName}#${existing.tagLine}. Use /lol change to repoint it.`
          );
        }
        if (sub === 'change' && !existing) {
          return _sendMessage(
            ctx,
            MESSAGE_TYPES.text,
            `No alias '${alias}'. Use /lol add instead.`
          );
        }

        const account = await lookupAccount(ctx, riotIdText);
        if (!account) return;
        const { puuid, gameName, tagLine } = account;

        if (sub === 'add') {
          const addedBy = ctx.from?.username || ctx.from?.first_name;
          const ok = await addAlias({ alias, gameName, tagLine, puuid, addedBy });
          if (!ok) return _sendMessage(ctx, MESSAGE_TYPES.text, `'${alias}' was just taken.`);
          return _sendMessage(ctx, MESSAGE_TYPES.text, `Saved: ${alias} → ${gameName}#${tagLine}`);
        }

        const ok = await updateAlias(alias, { puuid, gameName, tagLine });
        if (!ok) return _sendMessage(ctx, MESSAGE_TYPES.text, `No alias '${alias}'.`);
        return _sendMessage(ctx, MESSAGE_TYPES.text, `Changed: ${alias} → ${gameName}#${tagLine}`);
      }

      case 'del':
      case 'delete':
      case 'remove': {
        const alias = args[1];
        if (!alias) return _sendMessage(ctx, MESSAGE_TYPES.text, 'Usage: /lol del [alias]');
        const ok = await deleteAlias(alias);
        return _sendMessage(
          ctx,
          MESSAGE_TYPES.text,
          ok ? `Deleted '${normalizeAlias(alias)}'.` : `No alias '${normalizeAlias(alias)}'.`
        );
      }

      case 'mh': {
        const target = args.slice(1).join(' ');
        if (!target) return _sendMessage(ctx, MESSAGE_TYPES.text, 'Usage: /lol mh [alias]');
        return sendMatchHistory(ctx, target);
      }

      default:
        return _sendMessage(ctx, MESSAGE_TYPES.text, `Unknown subcommand. Try '/lol help'.`);
    }
  });

  // Tapping a number turns the list message into that match's scoreboard.
  bot.action(new RegExp(`^${CALLBACK_MATCH}([A-Za-z0-9]+_\\d+):(-?\\d+)$`), async (ctx) => {
    const [, matchId, indexText] = ctx.match;
    await ctx.answerCbQuery('Loading match...').catch(() => undefined);
    try {
      await ensureChampionNames();
      const match = await getMatch(matchId);
      const highlight = match.participants[Number(indexText)];
      const message = ctx.callbackQuery.message;
      const canGoBack = !!message && listStates.has(listKey(message.chat.id, message.message_id));
      await ctx.editMessageText(formatMatchDetail(match, highlight), {
        parse_mode: 'HTML',
        ...matchDetailKeyboard(matchId, canGoBack),
      });
    } catch (err) {
      if (!isNotModified(err)) await ctx.reply(describeError(err));
    }
  });

  bot.action(CALLBACK_BACK, async (ctx) => {
    const message = ctx.callbackQuery.message;
    const state = message && listStates.get(listKey(message.chat.id, message.message_id));
    if (!state) {
      return ctx.answerCbQuery('This list is too old, run /lol mh again.').catch(() => undefined);
    }
    await ctx.answerCbQuery().catch(() => undefined);
    try {
      const { text, keyboard } = await renderMatchList(state);
      await ctx.editMessageText(text, { parse_mode: 'HTML', ...keyboard });
    } catch (err) {
      if (!isNotModified(err)) await ctx.reply(describeError(err));
    }
  });
};
