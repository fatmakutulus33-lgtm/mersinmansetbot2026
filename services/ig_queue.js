// Instagram paylaşım sırası: arka arkaya onaylanan haberler aralıklı çıkar.
// Acil bilgiler (kesinti, tatil, fırtına uyarısı) beklemez.
const fs = require('fs');
const path = require('path');
const { isUrgent } = require('./news_text');

const BASE = process.env.IG_QUEUE_DIR || (fs.existsSync('/data') ? '/data/ig_queue' : path.join(__dirname, '..', 'ig_queue'));
const FILE = path.join(BASE, 'queue.json');
const IMAGE_DIR = path.join(BASE, 'img'); // /output altında dışarıya açılır, sıra dosyası açılmaz
const GAP_MS = (Number(process.env.IG_MIN_GAP_MINUTES) || 60) * 60000;
const MAX_AGE_MS = 18 * 3600000; // bundan eski haber artık haber değildir
const FIRST_HOUR = 7;
const LAST_HOUR = 23;

let busy = false;

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { lastPostedAt: s.lastPostedAt || 0, items: Array.isArray(s.items) ? s.items : [] };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('⚠️ Instagram sırası okunamadı:', e.message);
    return { lastPostedAt: 0, items: [] };
  }
}

function save(state) {
  fs.mkdirSync(BASE, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(FILE + '.tmp', FILE);
}

const hourIn = (ms) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Istanbul' }).format(ms));

function remove(item) {
  for (const f of [item.image, item.image.replace(/\.png$/, '.jpg')]) {
    try { fs.unlinkSync(f); } catch (_) {}
  }
}

// Görseli sıraya kopyalar; asıl dosya silinse de paylaşım çalışır.
function enqueue(imageFile, news, now = Date.now()) {
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  const image = path.join(IMAGE_DIR, `ig_${now}_${Math.random().toString(36).slice(2, 7)}.png`);
  fs.copyFileSync(imageFile, image);
  const urgent = isUrgent(news);
  const state = load();
  const item = { image, news, urgent, addedAt: now };
  if (urgent) state.items.unshift(item); else state.items.push(item);
  save(state);
  return { urgent, position: urgent ? 1 : state.items.length };
}

// Sıradaki haberi, zamanı geldiyse paylaşır. post(image, news) Instagram kimliğini döndürür.
async function tick({ post, notify, now = Date.now() }) {
  if (busy) return null;
  busy = true;
  try {
    let state = load();
    const stale = state.items.filter((i) => now - i.addedAt > MAX_AGE_MS);
    if (stale.length) {
      state.items = state.items.filter((i) => !stale.includes(i));
      save(state);
      for (const i of stale) {
        remove(i);
        await notify(i.news, 'stale');
      }
      state = load(); // bildirim sürerken eklenenleri koru
    }
    const item = state.items[0];
    if (!item) return null;
    if (!item.urgent) {
      const h = hourIn(now);
      if (h < FIRST_HOUR || h >= LAST_HOUR || now - state.lastPostedAt < GAP_MS) return null;
    }
    // Önce sıradan çıkar: yarıda kesilirse aynı haber iki kez paylaşılmasın.
    state.items.shift();
    save(state);
    try {
      const id = await post(item.image, item.news);
      const fresh = load(); // paylaşım sürerken eklenenleri koru
      fresh.lastPostedAt = now;
      save(fresh);
      await notify(item.news, 'posted');
      return id;
    } catch (err) {
      console.error('❌ Instagram paylaşımı başarısız:', err.message);
      await notify(item.news, 'failed', err.message);
      return null;
    } finally {
      remove(item);
    }
  } finally {
    busy = false;
  }
}

module.exports = { enqueue, tick, load, IMAGE_DIR };
