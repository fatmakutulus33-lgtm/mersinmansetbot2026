require('dotenv').config();
const path = require('path');
const fs = require('fs');
const { fetchMersinNews } = require('./services/news_fetcher');
const { fetchArticleMeta, downloadImage } = require('./services/image_fetcher');
const { generateNewsCard, cleanupImage, OUTPUT_DIR } = require('./services/image_generator');
const { postToInstagram } = require('./services/instagram_poster');
const { cleanSummary, isMersinRelated, escapeHtml } = require('./services/news_text');
const igQueue = require('./services/ig_queue');
const { isAlreadyPosted, findSameStory, markAsPosted } = require('./services/dedup');
const { requestApproval, sendNotification } = require('./services/telegram_approver');

function now() {
  return new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' });
}

async function getNextNewsItem() {
  const allNews = await fetchMersinNews();
  if (allNews.length === 0) return null;

  const candidates = allNews.filter(n => !isAlreadyPosted(n));
  if (candidates.length === 0) return null;

  for (const candidate of candidates) {
    const same = findSameStory(candidate);
    if (same) {
      console.log(`♻️  Aynı haber zaten işlendi, atlandı: "${candidate.title}" ≈ "${same.title}"`);
      markAsPosted(candidate, 'SKIP_DUPLICATE');
      continue;
    }

    let resolvedImageUrl = candidate.imageUrl || null;
    const local = isMersinRelated(`${candidate.title} ${candidate.snippet} ${candidate.link}`);
    if (!resolvedImageUrl || !candidate.snippet || !local) {
      const meta = await fetchArticleMeta(candidate.link);
      resolvedImageUrl = resolvedImageUrl || meta.image;
      if (!local && !isMersinRelated(meta.description)) {
        console.log(`🚫 Mersin ile ilgisi yok, atlandı: "${candidate.title}"`);
        markAsPosted(candidate, 'SKIP_NOT_MERSIN');
        continue;
      }
      candidate.snippet = candidate.snippet || cleanSummary(meta.description, candidate.title);
    }
    if (resolvedImageUrl) {
      candidate.webImageUrl = resolvedImageUrl;
      return candidate;
    }
    markAsPosted(candidate, 'SKIP_NO_IMAGE');
  }

  return null;
}

async function runPipeline(newsItem = null) {
  console.log('\n' + '═'.repeat(55));
  console.log(`🗞️  MERSIN MANSET BOT PIPELINE — ${now()}`);
  console.log('═'.repeat(55));

  let news = newsItem;
  if (!news) news = await getNextNewsItem();
  if (!news) {
    console.log('ℹ️  Paylaşılmamış yeni bir haber bulunamadı.');
    return false;
  }

  const resolvedImageUrl = news.webImageUrl || news.imageUrl || null;
  if (!resolvedImageUrl) {
    markAsPosted(news, 'SKIP_NO_IMAGE');
    return false;
  }

  const tempImgPath = path.join(OUTPUT_DIR, `bg_${Date.now()}.jpg`);
  const downloaded = await downloadImage(resolvedImageUrl, tempImgPath);
  if (!downloaded) {
    markAsPosted(news, 'SKIP_DOWNLOAD_FAILED');
    return false;
  }
  news.imageUrl = tempImgPath;

  const imageFile = path.join(OUTPUT_DIR, `haber_${Date.now()}.png`);
  await generateNewsCard(news, imageFile);
  try { fs.unlinkSync(news.imageUrl); } catch (_) {}

  markAsPosted(news, 'PENDING_APPROVAL');
  
  const approved = await requestApproval(news, imageFile);
  if (!approved) {
    cleanupImage(imageFile);
    markAsPosted(news, 'REJECTED');
    return true; // Pipeline worked, user just rejected it.
  }

  await publishNewsItem(imageFile, news);
  return true;
}

// Sunucu yeniden başlayınca onay bekleyen haberin görseli silinir; kartı yeniden üretir.
async function restoreCard(imageFile, news) {
  if (fs.existsSync(imageFile) || !news.webImageUrl) return;
  const bg = path.join(OUTPUT_DIR, `bg_${Date.now()}.jpg`);
  try {
    news.snippet = cleanSummary(news.snippet, news.title);
    await downloadImage(news.webImageUrl, bg);
    await generateNewsCard({ ...news, imageUrl: bg }, imageFile);
    console.log('♻️  Silinen haber görseli yeniden üretildi.');
  } catch (err) {
    console.error('❌ Haber görseli yeniden üretilemedi:', err.message);
  } finally {
    try { fs.unlinkSync(bg); } catch (_) {}
  }
}

async function publishNewsItem(imageFile, news) {
  await restoreCard(imageFile, news);
  let durableImage = null;
  try {
    const { resolveDurablePublicUrl } = require('./services/instagram_poster');
    durableImage = await resolveDurablePublicUrl(imageFile);
  } catch (err) {
    console.error("❌ Kalıcı görsel URL'si oluşturulamadı:", err.message);
  }

  // 1. WordPress (WordPress First!)
  let wordpressLink = null;
  let wpError = null;
  const wordpressEnabled = String(process.env.WORDPRESS_ENABLED || 'true').toLowerCase() !== 'false';
  if (wordpressEnabled) {
    try {
      const { postToWordPress } = require('./services/wordpress_poster');
      wordpressLink = await postToWordPress(imageFile, news, durableImage && durableImage.url);
      if (wordpressLink) console.log(`🎉 WORDPRESS YAYINDA! Link: ${wordpressLink}`);
    } catch (err) {
      wpError = err.message;
      console.error('❌ WordPress paylaşımı sırasında hata oluştu:', err.message);
    }
  }

  // 2. Instagram
  let queued = null;
  try {
    queued = igQueue.enqueue(imageFile, news);
  } catch (err) {
    console.error('❌ Instagram sırasına eklenemedi:', err.message);
  }

  // 3. TikTok (Zernio)
  let tiktokPublishId = null;
  try {
    const { postToTikTok } = require('./services/zernio_poster');
    tiktokPublishId = await postToTikTok(imageFile, news);
  } catch (err) {
    console.error('❌ TikTok paylaşımı sırasında hata oluştu:', err.message);
  }

  const completedPublishId = wordpressLink || tiktokPublishId || 'POSTED';
  markAsPosted(news, completedPublishId);

  if (!(durableImage && durableImage.keepLocalFile)) {
    setTimeout(function() { cleanupImage(imageFile); }, 60000);
  }

  let message = `🚀 <b>Yeni Haber Yayında!</b>\n\n📌 <i>${news.title}</i>\n\n`;
  if (wordpressLink) message += `📝 <b>WordPress:</b> <a href="${wordpressLink}">Yazıyı Oku / Sitede Gör</a>\n`;
  else if (!wordpressEnabled) message += `⏸️ <b>WordPress:</b> Bilerek kapalı\n`;
  else message += `⚠️ <b>WordPress:</b> Atlandı veya paylaşılamadı\n   ❌ Hata: <code>${wpError || 'Bilinmeyen hata (auth kimlik bilgileri eksik olabilir)'}</code>\n`;

  if (!queued) message += `⚠️ <b>Instagram:</b> Sıraya eklenemedi\n`;
  else if (queued.urgent) message += `📸 <b>Instagram:</b> Acil bilgi, hemen paylaşılıyor\n`;
  else message += `📸 <b>Instagram:</b> Sırada (${queued.position}.). Paylaşılınca haber vereceğim\n`;

  if (tiktokPublishId) message += `🎵 <b>TikTok:</b> Paylaşıldı (ID: ${tiktokPublishId})\n`;
  else message += `⚠️ <b>TikTok:</b> Paylaşılamadı.`;

  await sendNotification(message);
  await runInstagramQueue();
}

async function runInstagramQueue() {
  return igQueue.tick({
    post: postToInstagram,
    notify: (news, state, detail) => {
      const title = `<i>${escapeHtml(news.title)}</i>`;
      if (state === 'posted') return sendNotification(`📸 <b>Instagram'da yayında</b>\n\n${title}\n\n<a href="https://www.instagram.com/mersin.manset/">Görüntüle</a>`);
      if (state === 'stale') return sendNotification(`⌛ <b>Instagram'da paylaşılmadı</b>, sırada 18 saatten uzun bekledi.\n\n${title}`);
      return sendNotification(`⚠️ <b>Instagram'da paylaşılamadı</b>\n\n${title}\n\n<code>${escapeHtml(detail)}</code>`);
    }
  });
}

module.exports = { runPipeline, getNextNewsItem, publishNewsItem, runInstagramQueue };
