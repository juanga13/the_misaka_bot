import { Telegraf, Context } from 'telegraf';
import fetch from 'node-fetch';
import * as https from 'https';
import { MESSAGE_TYPES, _sendMessage } from '../utils/sendMessage';

// nhentai blocks scripted requests to the gallery pages (/g/<id> answers 403 to
// bots), and the old /api/gallery endpoint is retired in favour of /api/v2.
// The v2 API has a random endpoint, so every code we send exists.
const RANDOM_URL = 'https://nhentai.net/api/v2/galleries/random';
const agent = new https.Agent({ family: 4 });

export const setupNhentaiCommand = (bot: Telegraf<Context>) => {
  bot.command('nhentai', async (ctx) => {
    try {
      const res = await fetch(RANDOM_URL, { agent, timeout: 8000 });
      if (!res.ok) throw new Error(`nhentai responded ${res.status}`);
      const json: any = await res.json();
      if (typeof json?.id !== 'number') throw new Error('nhentai response has no id');

      await _sendMessage(ctx, MESSAGE_TYPES.text, `https://nhentai.net/g/${json.id}/`);
    } catch (err) {
      console.error('❌ /nhentai failed:', err);
      await _sendMessage(
        ctx,
        MESSAGE_TYPES.text,
        `Tch! nhentai isn't answering right now, baka! 🙄 Try again later... n-not that I care.`
      );
    }
  });
};
