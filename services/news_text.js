// Haber metni kuralları: başlık temizliği, özet, tekrar tespiti ve Instagram açıklaması.
// Bu dosyada ağ ya da dosya erişimi yok; tests/test_news_text.js ile denenir.

const lower = (s) => (s || '').toLocaleLowerCase('tr-TR').replace(/[’‘`´]/g, "'");

const DISTRICTS = {
  'tarsus': 'Tarsus', 'mezitli': 'Mezitli', 'yenişehir': 'Yenişehir', 'toroslar': 'Toroslar',
  'silifke': 'Silifke', 'erdemli': 'Erdemli', 'anamur': 'Anamur', 'mut': 'Mut',
  'bozyazı': 'Bozyazı', 'gülnar': 'Gülnar', 'aydıncık': 'Aydıncık', 'çamlıyayla': 'Çamlıyayla'
};
const OTHER_PLACES = ['mersin', 'akdeniz', 'pozcu', 'taşucu', 'akkuyu', 'kızkalesi', 'meski'];

// Kelime başından eşleşir: "Tarsus'ta" tutar. "mut" kısa olduğu için tam kelime ister ("mutfak" tutmaz).
function mentions(text, word) {
  const tail = word === 'mut' ? '(?!\\p{L})' : '';
  return new RegExp(`(?<!\\p{L})${word}${tail}`, 'u').test(lower(text));
}

function isMersinRelated(text) {
  return [...Object.keys(DISTRICTS), ...OTHER_PLACES].some((w) => mentions(text, w));
}

function cleanTitle(title) {
  return (title || '')
    .replace(/#\p{L}+/gu, ' ')
    .replace(/^\p{L}+ Haberleri\s+[-–|]\s+/u, '')
    .replace(/\s+[-–|]\s+(Yerel Haberler|\p{L}+ Haberleri)\s*$/u, '')
    .replace(/\s*\/\s*Ek fotoğraf(lar)?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP = new Set(['mersin', 'mersi', 'için', 'olan', 'olarak', 'oldu', 'son', 'dakika', 'haber',
  'haberleri', 'yeni', 'ile', 'bir', 'daha', 'gün', 'göre', 'kadar', 'sonra', 'ilçesinde', 'edildi', 'yapıldı', 'başladı', 'sezon', 'sezona', 'üretim', 'üretimde']);

// Türkçe ekleri kabaca atmak için kelimenin ilk 5 harfi alınır.
function tokens(title) {
  const words = lower(title).replace(/'\p{L}+/gu, '').match(/[\p{L}\d]+/gu) || [];
  return new Set(words
    .filter((w) => !STOP.has(w) && (w.length > 2 || /^\d+$/.test(w)))
    .map((w) => w.slice(0, 5)));
}

const RECURRING = /hava durumu|kesinti|tatil|deprem|maç|nöbetçi|namaz|fiyat|hafta/;

function isSameStory(a, b) {
  const A = tokens(cleanTitle(a));
  const B = tokens(cleanTitle(b));
  const na = a.match(/\d+/g) || [];
  const nb = b.match(/\d+/g) || [];
  // İki başlıkta da sayı var ama hiçbiri tutmuyorsa ayrı olaydır (15 tutuklama / 19 tutuklama).
  if (na.length && nb.length && !na.some((n) => nb.includes(n))) return false;
  // Her gün tekrarlanan konularda tarih ya da sayı farklıysa bu yeni bir bilgidir.
  if (RECURRING.test(lower(a)) && RECURRING.test(lower(b)) && na.sort().join() !== nb.sort().join()) return false;
  const common = [...A].filter((w) => B.has(w)).length;
  const min = Math.min(A.size, B.size);
  if (!min) return lower(a) === lower(b);
  if (min < 3) return common === min && A.size === B.size;
  return common >= 3 && common / min >= 0.6;
}

// Özet başlığın tekrarıysa boş döner. Uzunsa cümle sonunda, olmazsa kelime sonunda keser.
function cleanSummary(raw, title, max = 350) {
  let s = (raw || '')
    .replace(/\s*Devamı\s+(için|i|ı)?\s*(tıklayınız|tıklayın|tık)?[\s.!…]*$/i, '')
    .replace(/#\p{L}+/gu, ' ')
    .replace(/^[\p{L} ]{3,30} - /u, '') // "Pratik Yemek Tarifleri - ..." gibi site ekleri
    .replace(/\s+/g, ' ')
    .trim();
  const T = tokens(title);
  const extra = [...tokens(s)].filter((w) => !T.has(w)).length;
  if (s.length < 40 || extra < 4) return '';

  const cutOff = /(\.{2,}|…)$/.test(s) || !/[.!?"”']$/.test(s);
  if (s.length > max || cutOff) {
    const part = s.slice(0, max);
    // "3. Olağan" ya da "Prof. Dr." noktasında kesmemek için noktadan önce en az 4 harf aranır.
    const ends = [...part.matchAll(/\p{Ll}{4,}["”']?[.!?…]+["”']?(?=\s|$)/gu)];
    const last = ends.length ? ends[ends.length - 1] : null;
    if (last && last.index + last[0].length >= 60) s = part.slice(0, last.index + last[0].length);
    else if (s.length > max) s = part.replace(/\s+\S*$/, '') + '…';
    else s = s.replace(/[\s,;:.]+$/, '') + (s.length > 140 ? '…' : '.');
  }
  return s;
}

const SERVICE = /(elektrik|su|doğalgaz) kesinti|okul\p{L}* tatil|kar tatili|eğitime ara|(fırtına|hortum|sel|sağanak|yağış|don|kar) (uyarısı|alarmı)|(ve|ile) hortum uyarı|meteoroloji.{0,30}uyar|(sarı|turuncu|kırmızı) kod|korkutan deprem|büyüklüğünde (bir )?deprem/u;
const SAD = /(?<!\p{L})(öldü|ölü|ölüm|hayatını kaybet|cinayet|cenaze|şehit|vefat|intihar|ceset|taciz|istismar|yaralı|yaralan|katled|facia|kayıp|silah|tutukla|gözaltı|uyuşturucu|saldırı|tecavüz|yaşamını yitir)/u;

const isUrgent = (news) => SERVICE.test(lower(news.title));

function findDistrict(news) {
  const inTitle = Object.keys(DISTRICTS).filter((d) => mentions(news.title, d));
  if (inTitle.length === 1) return inTitle[0];
  if (inTitle.length > 1) return null; // birden çok ilçe: tek konum yazmak yanlış olur
  const inText = Object.keys(DISTRICTS).filter((d) => mentions(news.snippet, d));
  return inText.length === 1 ? inText[0] : null;
}

const ascii = (s) => lower(s).replace(/ş/g, 's').replace(/ı/g, 'i').replace(/ğ/g, 'g')
  .replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c');

function buildHashtags(news) {
  const t = lower(news.title);
  const tags = ['#mersin', '#mersinhaber'];
  const d = findDistrict(news);
  if (d) tags.push('#' + ascii(d));
  if (/kesinti/.test(t)) tags.push('#mersinkesinti');
  else if (/okul\p{L}* tatil|kar tatili/u.test(t)) tags.push('#okullartatilmi');
  else if (/hava durumu|fırtına|yağış|sağanak|meteoroloji/.test(t)) tags.push('#mersinhavadurumu');
  else if (/yangın/.test(t)) tags.push('#yangin');
  else if (/trafik|kaza/.test(t)) tags.push('#mersintrafik');
  else if (/idmanyurdu/.test(t)) tags.push('#mersinidmanyurdu');
  tags.push('#mersinmanset');
  return tags.slice(0, 5).join(' ');
}

function buildCaption(news) {
  const d = findDistrict(news);
  let call = 'Sen ne düşünüyorsun? Yorumlara yaz.';
  if (isUrgent(news)) call = 'Bu bilgi işine yarayacak birine gönder.';
  else if (SAD.test(lower(`${news.title} ${news.snippet || ''}`))) call = '';

  const facts = [
    d ? `📍 ${DISTRICTS[d]}, Mersin` : '',
    news.date ? `📅 ${news.date}` : '',
    news.source ? `Kaynak: ${news.source}` : ''
  ].filter(Boolean).join('\n');

  return [
    news.title,
    news.snippet || '',
    facts,
    call,
    'Mersin’den haberin olsun: @mersin.manset',
    buildHashtags(news)
  ].filter(Boolean).join('\n\n');
}

const escapeHtml = (s) => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

module.exports = { cleanTitle, cleanSummary, isSameStory, isMersinRelated, isUrgent, buildCaption, buildHashtags, escapeHtml };
