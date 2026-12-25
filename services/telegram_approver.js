process.env["NTBA_FIX_350"] = 1;
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const { buildCaption, escapeHtml, isUrgent } = require('./news_text');
const path = require('path');

const PENDING_FILE = fs.existsSync('/data') 
  ? '/data/pending_approval.json' 
  : path.join(__dirname, '..', 'pending_approval.json');
let _bot = null;

function initBot() {
  if (_bot) return _bot;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN tanımlı değil!');

  if (process.env.DISABLE_TELEGRAM === 'true') {
    console.log('⚠️  DISABLE_TELEGRAM=true — Telegram bot devre dışı.');
    return null;
  }

  _bot = new TelegramBot(token, { polling: true });
  console.log('🤖 Telegram Bot polling başlatıldı.');

  _bot.on('polling_error', (error) => {
    console.error('❌ Telegram Polling Hatası:', error.message);
  });

  _bot.on('message', async (msg) => {
    const text = (msg.text || '').trim().toLowerCase();
    if (text.includes('id') || text.includes('start')) {
      try {
        await _bot.sendMessage(msg.chat.id, `🆔 <b>Chat Bilgisi</b>\n\n📌 <b>Adı:</b> ${msg.chat.title || msg.from.first_name}\n🏷️ <b>Tür:</b> ${msg.chat.type}\n🔢 <b>Chat ID:</b> <code>${msg.chat.id}</code>`, { parse_mode: 'HTML' });
      } catch (err) {
        console.error('❌ Telegram ID yanıtı gönderilemedi:', err.message);
      }
    }
  });

  _bot.on('callback_query', (query) => {
    // Yanıtlanmamış butonların Telegram'da sonsuza kadar dönmesini engellemek için
    // küçük bir gecikme ile yanıt veriyoruz (eğer kendi handler'ımız işlemezse).
    setTimeout(() => {
      _bot.answerCallbackQuery(query.id).catch(() => {});
    }, 1500);
  });

  _bot.onText(/\/tetikle/, async (msg) => {
    const chatId = msg.chat.id;
    if (chatId.toString() !== process.env.TELEGRAM_CHAT_ID.toString()) {
      _bot.sendMessage(chatId, "⚠️ Yetkiniz bulunmamaktadır.");
      return;
    }
    _bot.sendMessage(chatId, "📡 Haberler taranıyor ve yeni bir haber hazırlanıyor...");
    try {
      const { runPipeline } = require('../pipeline');
      const success = await runPipeline();
      if (!success) {
        _bot.sendMessage(chatId, "ℹ️ Paylaşılmamış yeni bir haber bulunamadı veya şu an uygun görsel yok.");
      }
    } catch (err) {
      _bot.sendMessage(chatId, `❌ Hata oluştu: ${err.message}`);
    }
  });

  try {
    restorePendingApprovals();
  } catch (err) {
    console.error('❌ Bekleyen onaylar kurtarılırken hata:', err.message);
  }

  return _bot;
}

function restorePendingApprovals() {
  if (!fs.existsSync(PENDING_FILE)) return;
  try {
    let pendingDict = {};
    const rawData = fs.readFileSync(PENDING_FILE, 'utf8');
    try {
      pendingDict = JSON.parse(rawData);
      // Legacy support: if it's an object with approvalId at the root, wrap it
      if (pendingDict.approvalId) {
        pendingDict = { [pendingDict.approvalId]: pendingDict };
      }
    } catch (e) {
      return;
    }

    const bot = _bot;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!bot || !chatId) return;

    for (const key in pendingDict) {
      const pendingData = pendingDict[key];
      console.log(`♻️  Bekleyen onay kurtarılıyor (msg_id: ${pendingData.messageId})...`);

      function handler(query) {
        if (query.data !== pendingData.approvalId && query.data !== pendingData.rejectId) return;
        bot.removeListener('callback_query', handler);

        const approved = query.data === pendingData.approvalId;
        const statusText = approved
          ? `✅ <b>Onaylandı!</b> Paylaşımlar yapılıyor...\n\n📌 <i>${pendingData.news.title}</i>`
          : `❌ <b>Reddedildi.</b> Bu haber yayınlanmayacak.\n\n📌 <i>${pendingData.news.title}</i>`;

        const editOpts = {
          chat_id: chatId,
          message_id: pendingData.messageId,
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [] }
        };
        
        bot.editMessageCaption(statusText, editOpts).catch(() => {
          bot.editMessageText(statusText, editOpts).catch(() => {});
        });

        bot.answerCallbackQuery(query.id, {
          text: approved ? '🚀 Haber onaylandı!' : '🗑️ Haber reddedildi.'
        }).catch(() => {});

        removePendingData(pendingData.approvalId);

        if (approved) {
          const { publishNewsItem } = require('../pipeline');
          publishNewsItem(pendingData.imageFile, pendingData.news).catch(err => {
            console.error('❌ Kurtarılan haber paylaşımı başarısız:', err.message);
          });
        } else {
          const { cleanupImage } = require('./image_generator');
          const { markAsPosted } = require('./dedup');
          cleanupImage(pendingData.imageFile);
          markAsPosted(pendingData.news, 'REJECTED');
        }
      }
      bot.on('callback_query', handler);
    }
  } catch (err) {
    console.error('❌ Bekleyen onay verisi okunamadı:', err.message);
  }
}

function removePendingData(approvalId) {
  try {
    if (!fs.existsSync(PENDING_FILE)) return;
    let pendingDict = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8'));
    if (pendingDict.approvalId) pendingDict = { [pendingDict.approvalId]: pendingDict };
    delete pendingDict[approvalId];
    if (Object.keys(pendingDict).length === 0) {
      fs.unlinkSync(PENDING_FILE);
    } else {
      fs.writeFileSync(PENDING_FILE, JSON.stringify(pendingDict, null, 2), 'utf8');
    }
  } catch (_) {}
}

function addPendingData(pendingData) {
  try {
    let pendingDict = {};
    if (fs.existsSync(PENDING_FILE)) {
      try {
        pendingDict = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8'));
        if (pendingDict.approvalId) pendingDict = { [pendingDict.approvalId]: pendingDict };
      } catch (e) {}
    }
    pendingDict[pendingData.approvalId] = pendingData;
    fs.writeFileSync(PENDING_FILE, JSON.stringify(pendingDict, null, 2), 'utf8');
  } catch (err) {
    console.error('❌ PENDING_FILE yazılamadı:', err.message);
  }
}

function getBot() {
  return _bot;
}

async function requestApproval(news, localImagePath) {
  const bot = _bot;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  
  if (process.env.DISABLE_TELEGRAM === 'true') {
    console.log('🚫 Telegram devre dışı, haber otomatik onaylandı (AUTO_PUBLISH).');
    return true;
  }

  if (!bot || !chatId) {
    console.warn('🚫 Telegram botu başlatılamadı veya Chat ID eksik! Onay alınamadığı için yayın atlanıyor.');
    return false;
  }

  const approvalId = `approve_${Date.now()}`;
  const rejectId   = `reject_${Date.now()}`;

  const caption =
    `📰 <b>Yayınlanacak Haber (Mersin Manşet)</b>\n\n` +
    (isUrgent(news) ? '⚡ Acil bilgi: onaylanınca hemen paylaşılır.\n\n' : '') +
    `<b>Instagram metni:</b>\n${escapeHtml(buildCaption(news))}\n\n` +
    `🔗 <a href="${escapeHtml(news.link)}">Orijinal Habere Git</a>`;

  const keyboard = {
    inline_keyboard: [[
      { text: '✅ Yayınla',  callback_data: approvalId },
      { text: '❌ Reddet',   callback_data: rejectId   }
    ]]
  };

  let sentMessage;
  try {
    if (localImagePath && fs.existsSync(localImagePath)) {
      const imageBuffer = fs.readFileSync(localImagePath);
      sentMessage = await bot.sendPhoto(chatId, imageBuffer, {
        caption,
        parse_mode: 'HTML',
        reply_markup: keyboard
      }, { filename: 'news.png', contentType: 'image/png' });
    } else {
      console.warn('⚠️ Resim bulunamadı, Telegrama sadece metin gönderiliyor:', localImagePath);
      sentMessage = await bot.sendMessage(chatId, caption, {
        parse_mode: 'HTML',
        reply_markup: keyboard
      });
    }

    const pendingObj = {
      approvalId,
      rejectId,
      news,
      imageFile: localImagePath,
      messageId: sentMessage.message_id
    };
    addPendingData(pendingObj);
  } catch (err) {
    // Onay sorulamadıysa yayınlama.
    console.error('❌ Telegram onay mesajı gönderilemedi:', err.message);
    return false;
  }

  return new Promise((resolve) => {
    let resolved = false;
    function handler(query) {
      if (query.data !== approvalId && query.data !== rejectId) return;
      if (resolved) return;
      resolved = true;
      bot.removeListener('callback_query', handler);

      const approved = query.data === approvalId;
      
      const statusText = approved
        ? `✅ <b>Onaylandı!</b> Paylaşımlar yapılıyor...\n\n📌 <i>${news.title}</i>`
        : `❌ <b>Reddedildi.</b> Bu haber yayınlanmayacak.\n\n📌 <i>${news.title}</i>`;

      const editOpts = {
        chat_id: chatId,
        message_id: sentMessage.message_id,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [] }
      };

      bot.editMessageCaption(statusText, editOpts).catch(() => {
        bot.editMessageText(statusText, editOpts).catch(() => {});
      });

      bot.answerCallbackQuery(query.id, {
        text: approved ? '🚀 Haber onaylandı!' : '🗑️ Haber reddedildi.'
      }).catch(() => {});

      removePendingData(approvalId);
      resolve(approved);
    }
    bot.on('callback_query', handler);
  });
}

async function sendNotification(message) {
  const bot = _bot;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!bot || !chatId) return;
  try {
    await bot.sendMessage(chatId, message, { parse_mode: 'HTML', disable_web_page_preview: true });
  } catch (error) {
    console.error('❌ Telegram bildirimi gönderilemedi:', error.message);
  }
}

module.exports = { initBot, getBot, requestApproval, sendNotification };
