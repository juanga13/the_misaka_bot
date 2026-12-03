import * as path from 'path';
import * as https from 'https';
import fetch from 'node-fetch';
import { createCanvas, GlobalFonts, Image, loadImage, SKRSContext2D } from '@napi-rs/canvas';

// Draws the /season list as a JPEG: a grid of cover posters with score, title,
// and format / episodes / genres. Same look as the /lol scoreboard.

export interface SeasonalAnime {
  title: string;
  score: number | null; // 0-10
  imageUrl?: string;
  accent?: string; // cover's dominant colour, when the source gives one
  format?: string; // TV, ONA, Movie...
  episodes?: number | null;
  genres: string[];
}

// Works from src/utils (ts-node) and dist/utils (built).
const FONT_DIR = path.join(__dirname, '..', '..', 'assets', 'fonts');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSans-Regular.ttf'), 'Noto Sans');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSans-Bold.ttf'), 'Noto Sans');
const font = (size: number, bold = false) => `${bold ? 'bold ' : ''}${size}px "Noto Sans"`;

const agent = new https.Agent({ family: 4 });

const COLORS = {
  background: '#11141c',
  card: '#1a1f2b',
  cover: '#222838',
  text: '#eef1f7',
  muted: '#8b93a7',
  accent: '#e8b64c',
  badge: 'rgba(10, 12, 18, 0.82)',
};

// Layout, in pixels.
const COLUMNS = 3;
const WIDTH = 900;
const PAD = 24;
const GAP = 16;
const HEADER_H = 86;
const CARD_W = (WIDTH - PAD * 2 - GAP * (COLUMNS - 1)) / COLUMNS;
const COVER_H = Math.round(CARD_W * 1.42); // poster ratio
const TEXT_H = 96;
const CARD_H = COVER_H + TEXT_H;

// Covers don't change within a season; keep them for the life of the process.
const imageCache = new Map<string, Promise<Image | undefined>>();
const getImage = (url: string | undefined) => {
  if (!url) return Promise.resolve(undefined);
  let cached = imageCache.get(url);
  if (!cached) {
    cached = fetch(url, { agent, timeout: 10_000 })
      .then(async (res) => (res.ok ? loadImage(Buffer.from(await res.arrayBuffer())) : undefined))
      .catch(() => undefined);
    imageCache.set(url, cached);
    // Don't keep failures: the next /season should try again.
    cached.then((img) => img || imageCache.delete(url));
  }
  return cached;
};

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

const ellipsize = (ctx: SKRSContext2D, text: string, maxWidth: number) => {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
};

// Word-wraps into at most maxLines, ellipsizing the last one.
const wrap = (ctx: SKRSContext2D, text: string, maxWidth: number, maxLines: number) => {
  const lines: string[] = [];
  let line = '';
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
      continue;
    }
    if (lines.length === maxLines - 1) {
      line = `${line} ${words.slice(i).join(' ')}`;
      break;
    }
    lines.push(line);
    line = words[i];
  }
  lines.push(line);
  return lines.map((l, i) => (i === lines.length - 1 ? ellipsize(ctx, l, maxWidth) : l));
};

// Draws img to fill the box, cropping the overflow (CSS object-fit: cover).
const drawCover = (
  ctx: SKRSContext2D,
  img: Image,
  x: number,
  y: number,
  w: number,
  h: number
) => {
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
};

const FORMAT_LABELS: Record<string, string> = {
  TV_SHORT: 'TV Short',
  MOVIE: 'Movie',
  SPECIAL: 'Special',
  MUSIC: 'Music',
};
const infoLine = (a: SeasonalAnime) => {
  const parts: string[] = [];
  if (a.format) parts.push(FORMAT_LABELS[a.format] ?? a.format);
  if (a.episodes) parts.push(`${a.episodes} ep${a.episodes === 1 ? '' : 's'}`);
  if (a.genres.length) parts.push(a.genres.slice(0, 2).join(', '));
  return parts.join(' · ');
};

const drawCard = (ctx: SKRSContext2D, a: SeasonalAnime, img: Image | undefined, x: number, y: number, rank: number) => {
  // Card body, clipped to rounded corners so the cover gets them too.
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, CARD_W, CARD_H, 12);
  ctx.clip();
  ctx.fillStyle = COLORS.card;
  ctx.fillRect(x, y, CARD_W, CARD_H);
  ctx.fillStyle = COLORS.cover;
  ctx.fillRect(x, y, CARD_W, COVER_H);
  if (img) drawCover(ctx, img, x, y, CARD_W, COVER_H);
  else drawText(ctx, 'No cover', x + CARD_W / 2, y + COVER_H / 2, { size: 16, color: COLORS.muted, align: 'center' });
  // Accent strip between cover and text, in the cover's own colour.
  ctx.fillStyle = a.accent ?? COLORS.accent;
  ctx.fillRect(x, y + COVER_H, CARD_W, 4);
  ctx.restore();

  // Rank badge, top left.
  ctx.fillStyle = COLORS.badge;
  ctx.beginPath();
  ctx.roundRect(x + 10, y + 10, 40, 32, 8);
  ctx.fill();
  drawText(ctx, `#${rank}`, x + 30, y + 33, { size: 17, bold: true, align: 'center' });

  // Score badge, top right.
  const score = a.score != null ? `★ ${a.score.toFixed(1)}` : '★ N/A';
  ctx.font = font(17, true);
  const scoreW = ctx.measureText(score).width + 20;
  ctx.fillStyle = COLORS.badge;
  ctx.beginPath();
  ctx.roundRect(x + CARD_W - 10 - scoreW, y + 10, scoreW, 32, 8);
  ctx.fill();
  drawText(ctx, score, x + CARD_W - 10 - scoreW / 2, y + 33, {
    size: 17,
    bold: true,
    color: a.score != null ? COLORS.accent : COLORS.muted,
    align: 'center',
  });

  // Title (two lines max) and info line.
  const textX = x + 14;
  const textW = CARD_W - 28;
  ctx.font = font(17, true);
  const lines = wrap(ctx, a.title, textW, 2);
  lines.forEach((l, i) => drawText(ctx, l, textX, y + COVER_H + 30 + i * 23, { size: 17, bold: true }));
  ctx.font = font(14);
  drawText(ctx, ellipsize(ctx, infoLine(a), textW), textX, y + CARD_H - 14, { size: 14, color: COLORS.muted });
};

export const renderSeason = async (
  anime: SeasonalAnime[],
  heading: string,
  subheading: string
): Promise<Buffer> => {
  const rows = Math.ceil(anime.length / COLUMNS);
  const height = HEADER_H + rows * CARD_H + (rows - 1) * GAP + PAD;
  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, WIDTH, height);
  drawText(ctx, heading, PAD, 44, { size: 28, bold: true });
  drawText(ctx, subheading, PAD, 70, { size: 17, color: COLORS.muted });

  const covers = await Promise.all(anime.map((a) => getImage(a.imageUrl)));
  anime.forEach((a, i) => {
    const x = PAD + (i % COLUMNS) * (CARD_W + GAP);
    const y = HEADER_H + Math.floor(i / COLUMNS) * (CARD_H + GAP);
    drawCard(ctx, a, covers[i], x, y, i + 1);
  });

  // JPEG: covers are photos, so this is ~5x smaller than PNG and uploads faster.
  return canvas.encode('jpeg', 90);
};
