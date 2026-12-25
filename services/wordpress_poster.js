const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { escapeHtml } = require('./news_text');
const { resolvePublicUrl } = require('./instagram_poster');

function buildWordPressContent(news, imageUrl) {
  let htmlContent = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 760px; margin: 0 auto; line-height: 1.7; color: #1f2937;">
  `;

  if (imageUrl) {
    htmlContent += `
      <div style="margin: 0 0 20px 0;">
        <img src="${imageUrl}" alt="${news.title}" style="width: 100%; height: auto; border-radius: 14px; display: block;" />
      </div>
    `;
  }

  htmlContent += `
      <h1 style="font-size: 34px; line-height: 1.2; margin: 0 0 16px 0; color: #111827;">${news.title}</h1>
      <p style="font-size: 18px; color: #374151; margin: 0 0 18px 0;">${escapeHtml(news.snippet)}</p>
      <p style="font-size: 15px; color: #6b7280; margin: 0 0 24px 0;">
        Kaynak: <strong>${escapeHtml(news.source || 'Haber merkezi')}</strong> | Tarih: ${news.date || ''}
      </p>
      <p style="font-size: 16px; color: #111827; margin: 0 0 16px 0;">
        Detaylar için orijinal haberi ziyaret edin:
        <a href="${news.link}" target="_blank" rel="noopener noreferrer">${news.link}</a>
      </p>
    </div>
  `;

  return htmlContent;
}

async function getWordPressAuth() {
  const siteUrl = (process.env.WORDPRESS_SITE_URL || 'https://mersinmanset.tr').replace(/\/$/, '');
  const username = process.env.WORDPRESS_USERNAME;
  const appPassword = process.env.WORDPRESS_APP_PASSWORD;

  if (!username || !appPassword) {
    return null;
  }

  const token = Buffer.from(`${username}:${appPassword}`).toString('base64');
  return { siteUrl, token };
}

async function uploadMediaToWordPress(imagePath, auth) {
  const { siteUrl, token } = auth;
  const apiUrl = `${siteUrl}/wp-json/wp/v2/media`;
  
  if (!fs.existsSync(imagePath)) {
    return null;
  }

  const fileContent = fs.readFileSync(imagePath);
  const fileName = path.basename(imagePath);
  
  try {
    console.log(`🖼️ WordPress medyasına görsel yükleniyor: ${fileName}`);
    const response = await axios.post(apiUrl, fileContent, {
      headers: {
        Authorization: `Basic ${token}`,
        'Content-Type': 'image/png',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'User-Agent': 'MersinHaberBot/1.0'
      },
      maxBodyLength: Infinity,
      timeout: 30000,
    });
    console.log(`✅ Görsel başarıyla yüklendi. Media ID: ${response.data.id}`);
    return { id: response.data.id, url: response.data.source_url };
  } catch (err) {
    console.warn(`⚠️ WordPress medya yükleme hatası:`, err.response?.data?.message || err.message);
    return null;
  }
}

async function postToWordPress(imagePath, news, durableImageUrl) {
  const auth = await getWordPressAuth();
  if (!auth) {
    console.log('ℹ️  WordPress kimlik bilgileri eksik. WordPress yayını atlanıyor.');
    return null;
  }

  const { siteUrl, token } = auth;
  const apiUrl = `${siteUrl}/wp-json/wp/v2/posts`;

  // Medya yükle (Öne Çıkan görsel - Featured Image için)
  let mediaId = null;
  let wpMediaUrl = null;
  const mediaObj = await uploadMediaToWordPress(imagePath, auth);
  if (mediaObj) {
    mediaId = mediaObj.id;
    wpMediaUrl = mediaObj.url;
  }

  let imageUrl = null;
  if (wpMediaUrl) {
    imageUrl = wpMediaUrl; // Öncelik her zaman WordPress'in kalıcı linkinde
  } else {
    try {
      imageUrl = durableImageUrl !== undefined ? durableImageUrl : await resolvePublicUrl(imagePath);
    } catch (err) {
      console.warn('⚠️ WordPress görsel URL üretilemedi, içerik görselsiz yayınlanacak:', err.message);
    }
  }

  const payload = {
    title: news.title,
    content: buildWordPressContent(news, imageUrl),
    status: 'publish',
    excerpt: news.snippet || '',
  };

  if (mediaId) {
    payload.featured_media = mediaId;
  }

  try {
    console.log(`🚀 WordPress API'sine gönderiliyor: ${apiUrl}`);
    const response = await axios.post(apiUrl, payload, {
      headers: {
        Authorization: `Basic ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'MersinHaberBot/1.0'
      },
      timeout: 20000,
    });

    const postUrl = response.data?.link || null;
    if (postUrl) {
      console.log('✅ WordPress paylaşımı başarıyla tamamlandı!');
    }
    return postUrl;
  } catch (err) {
    const errMsg = err.response?.data?.message || err.message;
    console.error('❌ WordPress API paylaşım hatası:', errMsg);
    throw new Error(errMsg);
  }
}

module.exports = { postToWordPress };
