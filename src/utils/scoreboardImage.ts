import * as path from 'path';
import * as https from 'https';
import fetch from 'node-fetch';
import { createCanvas, GlobalFonts, Image, loadImage, SKRSContext2D } from '@napi-rs/canvas';
import dayjs from 'dayjs';
import { MatchParticipant, MatchSummary } from './riotApi';
import { championIconUrl, championName, ensureChampionNames } from './championNames';

// Draws a match scoreboard as a PNG: both teams, players sorted by lane,
// with champion and lane icons, KDA, CS and gold.

// Works from src/utils (ts-node) and dist/utils (built).
const FONT_DIR = path.join(__dirname, '..', '..', 'assets', 'fonts');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSans-Regular.ttf'), 'Noto Sans');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSans-Bold.ttf'), 'Noto Sans');
const font = (size: number, bold = false) => `${bold ? 'bold ' : ''}${size}px "Noto Sans"`;

const agent = new https.Agent({ family: 4 });

const POSITION_ICON_BASE =
  'https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions';
const POSITION_ICONS: Record<string, string> = {
  TOP: 'icon-position-top.png',
  JUNGLE: 'icon-position-jungle.png',
  MIDDLE: 'icon-position-middle.png',
  BOTTOM: 'icon-position-bottom.png',
  UTILITY: 'icon-position-utility.png',
};
const ROLE_ORDER: Record<string, number> = { TOP: 1, JUNGLE: 2, MIDDLE: 3, BOTTOM: 4, UTILITY: 5 };

const COLORS = {
  background: '#11141c',
  rowA: '#1a1f2b',
  rowB: '#222838',
  highlightRow: '#3a3320',
  highlightEdge: '#e8b64c',
  text: '#eef1f7',
  muted: '#8b93a7',
  blue: '#3d7bff',
  red: '#ff4d5e',
  victory: '#3ecf8e',
  defeat: '#ff5c6c',
  remake: '#9aa3b5',
};

// Layout, in pixels.
const WIDTH = 900;
const PAD = 24;
const HEADER_H = 86;
const TEAM_HEADER_H = 48;
const COLUMN_HEADER_H = 28;
const ROW_H = 64;
const TEAM_GAP = 20;
const COL = {
  lane: PAD + 8,
  champ: PAD + 52,
  name: PAD + 116,
  kda: 600, // centre
  cs: 728, // centre
  gold: WIDTH - PAD - 16, // right edge
};

// Icons rarely change; keep them for the life of the process.
const imageCache = new Map<string, Promise<Image | undefined>>();
const getImage = (url: string | undefined) => {
  if (!url) return Promise.resolve(undefined);
  let cached = imageCache.get(url);
  if (!cached) {
    cached = fetch(url, { agent })
      .then(async (res) => (res.ok ? loadImage(Buffer.from(await res.arrayBuffer())) : undefined))
      .catch(() => undefined);
    imageCache.set(url, cached);
  }
  return cached;
};

const sortByRole = (a: MatchParticipant, b: MatchParticipant) =>
  (ROLE_ORDER[a.position] ?? 6) - (ROLE_ORDER[b.position] ?? 6);

const ellipsize = (ctx: SKRSContext2D, text: string, maxWidth: number) => {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
};

const roundedRect = (ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
};

const formatGold = (gold: number) => `${(gold / 1000).toFixed(1)}k`;
const kdaRatio = (p: MatchParticipant) =>
  p.deaths === 0 ? 'Perfect' : `${((p.kills + p.assists) / p.deaths).toFixed(2)} KDA`;

const drawText = (
  ctx: SKRSContext2D,
  text: string,
  x: number,
  y: number,
  opts: { size: number; bold?: boolean; color?: string; align?: CanvasTextAlign }
) => {
  ctx.font = font(opts.size, opts.bold);
  ctx.fillStyle = opts.color ?? COLORS.text;
  ctx.textAlign = opts.align ?? 'left';
  ctx.fillText(text, x, y);
};

const drawTeam = async (
  ctx: SKRSContext2D,
  match: MatchSummary,
  players: MatchParticipant[],
  top: number,
  teamColor: string,
  teamLabel: string,
  highlight?: MatchParticipant
) => {
  const minutes = Math.max(match.durationSec / 60, 1);
  const win = players[0]?.win;

  // Team header: coloured edge, name, result and total kills.
  ctx.fillStyle = COLORS.rowB;
  roundedRect(ctx, PAD, top, WIDTH - PAD * 2, TEAM_HEADER_H, 10);
  ctx.fill();
  ctx.fillStyle = teamColor;
  roundedRect(ctx, PAD, top, 6, TEAM_HEADER_H, 3);
  ctx.fill();
  drawText(ctx, teamLabel, PAD + 20, top + 32, { size: 22, bold: true, color: teamColor });
  const result = match.remake ? 'REMAKE' : win ? 'VICTORY' : 'DEFEAT';
  const resultColor = match.remake ? COLORS.remake : win ? COLORS.victory : COLORS.defeat;
  ctx.font = font(22, true);
  const labelWidth = ctx.measureText(teamLabel).width;
  drawText(ctx, result, PAD + 36 + labelWidth, top + 32, {
    size: 18,
    bold: true,
    color: resultColor,
  });
  const kills = players.reduce((sum, p) => sum + p.kills, 0);
  const deaths = players.reduce((sum, p) => sum + p.deaths, 0);
  const assists = players.reduce((sum, p) => sum + p.assists, 0);
  drawText(ctx, `${kills} / ${deaths} / ${assists}`, COL.gold, top + 32, {
    size: 18,
    bold: true,
    color: COLORS.muted,
    align: 'right',
  });

  // Column titles.
  const titlesY = top + TEAM_HEADER_H + 20;
  const title = { size: 13, bold: true, color: COLORS.muted } as const;
  drawText(ctx, 'PLAYER', COL.name, titlesY, title);
  drawText(ctx, 'KDA', COL.kda, titlesY, { ...title, align: 'center' });
  drawText(ctx, 'CS', COL.cs, titlesY, { ...title, align: 'center' });
  drawText(ctx, 'GOLD', COL.gold, titlesY, { ...title, align: 'right' });

  const icons = await Promise.all(
    players.map((p) =>
      Promise.all([
        getImage(championIconUrl(p.champion)),
        getImage(
          POSITION_ICONS[p.position] && `${POSITION_ICON_BASE}/${POSITION_ICONS[p.position]}`
        ),
      ])
    )
  );

  players.forEach((p, i) => {
    const y = top + TEAM_HEADER_H + COLUMN_HEADER_H + i * ROW_H;
    const isYou = p === highlight;

    // Alternating row colours; the searched player gets a gold tint and edge.
    ctx.fillStyle = isYou ? COLORS.highlightRow : i % 2 === 0 ? COLORS.rowA : COLORS.rowB;
    ctx.fillRect(PAD, y, WIDTH - PAD * 2, ROW_H);
    if (isYou) {
      ctx.fillStyle = COLORS.highlightEdge;
      ctx.fillRect(PAD, y, 4, ROW_H);
    }

    const [champIcon, laneIcon] = icons[i];
    if (laneIcon) ctx.drawImage(laneIcon, COL.lane, y + ROW_H / 2 - 14, 28, 28);
    if (champIcon) {
      ctx.save();
      roundedRect(ctx, COL.champ, y + 8, 48, 48, 8);
      ctx.clip();
      ctx.drawImage(champIcon, COL.champ, y + 8, 48, 48);
      ctx.restore();
    }

    ctx.font = font(20, true);
    const name = ellipsize(ctx, p.name, COL.kda - COL.name - 80);
    drawText(ctx, name, COL.name, y + 29, {
      size: 20,
      bold: true,
      color: isYou ? COLORS.highlightEdge : COLORS.text,
    });
    drawText(ctx, championName(p.champion), COL.name, y + 51, { size: 15, color: COLORS.muted });

    drawText(ctx, `${p.kills} / ${p.deaths} / ${p.assists}`, COL.kda, y + 29, {
      size: 20,
      bold: true,
      align: 'center',
    });
    drawText(ctx, kdaRatio(p), COL.kda, y + 51, { size: 14, color: COLORS.muted, align: 'center' });

    drawText(ctx, String(p.cs), COL.cs, y + 29, { size: 20, bold: true, align: 'center' });
    drawText(ctx, `${(p.cs / minutes).toFixed(1)}/min`, COL.cs, y + 51, {
      size: 14,
      color: COLORS.muted,
      align: 'center',
    });

    drawText(ctx, formatGold(p.gold), COL.gold, y + 39, { size: 20, bold: true, align: 'right' });
  });
};

const teamHeight = (count: number) => TEAM_HEADER_H + COLUMN_HEADER_H + count * ROW_H;

export const renderScoreboard = async (
  match: MatchSummary,
  queueName: string,
  highlight?: MatchParticipant
): Promise<Buffer> => {
  await ensureChampionNames();
  const blue = match.participants.filter((p) => p.teamId === 100).sort(sortByRole);
  const red = match.participants.filter((p) => p.teamId === 200).sort(sortByRole);
  const teams = [
    { players: blue, color: COLORS.blue, label: 'Blue team' },
    { players: red, color: COLORS.red, label: 'Red team' },
  ].filter((t) => t.players.length > 0);

  const height =
    HEADER_H +
    teams.reduce((sum, t) => sum + teamHeight(t.players.length), 0) +
    TEAM_GAP * (teams.length - 1) +
    PAD;
  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, WIDTH, height);

  const duration = `${Math.floor(match.durationSec / 60)}:${String(match.durationSec % 60).padStart(2, '0')}`;
  drawText(ctx, queueName, PAD, 44, { size: 28, bold: true });
  drawText(ctx, `${dayjs(match.startTime).format('DD/MM/YY HH:mm')}  ·  ${duration}`, PAD, 70, {
    size: 17,
    color: COLORS.muted,
  });

  let top = HEADER_H;
  for (const team of teams) {
    await drawTeam(ctx, match, team.players, top, team.color, team.label, highlight);
    top += teamHeight(team.players.length) + TEAM_GAP;
  }

  return canvas.encode('png');
};
