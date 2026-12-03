import { Telegraf, Context } from 'telegraf';
import fetch from 'node-fetch';
import * as https from 'https';
import { _sendMessage, MESSAGE_TYPES } from '../utils/sendMessage';

// Ported from legacy/bot.js. Picsum answers with a redirect to a CDN, and Telegram
// does not reliably fetch photos by such URLs, so we download the image and upload it.
const PICSUM_URL = 'https://picsum.photos/600/400';
const COOLDOWN_MS = 10_000;
const agent = new https.Agent({ family: 4 });

const lastUse = new Map<number, number>();

export const setupImageCommand = (bot: Telegraf<Context>) => {
  bot.command('image', async (ctx) => {
    const chatId = ctx.chat.id;
    const now = Date.now();
    if (now - (lastUse.get(chatId) ?? 0) < COOLDOWN_MS) return;
    lastUse.set(chatId, now);

    try {
      // Cache-buster so consecutive calls don't get the same picture.
      const res = await fetch(`${PICSUM_URL}?random=${now}`, { agent, timeout: 10_000 });
      if (!res.ok) throw new Error(`picsum responded ${res.status}`);
      const source = await res.buffer();
      await ctx.replyWithPhoto({ source });
    } catch (err) {
      console.error('❌ /image failed:', err);
      await _sendMessage(ctx, MESSAGE_TYPES.text, "Couldn't get you a picture 😢");
    }
  });
};
