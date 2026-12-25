// Ağ kullanmaz, hiçbir yere paylaşım yapmaz: node tests/test_news_text.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igq-'));
process.env.IG_QUEUE_DIR = dir;
process.env.IG_MIN_GAP_MINUTES = '60';
const t = require('../services/news_text');
const q = require('../services/ig_queue');

const same = (a, b, want) => assert.strictEqual(t.isSameStory(a, b), want, `${a} | ${b}`);
same("Mersin'de uyuşturucu operasyonu! 42 şüpheli gözaltında, firari 10 kişi aranıyor", 'Mersin’de uyuşturucu kullanıcılarına şafak operasyonu: 42 gözaltı', true);
same("Mersin'de seyir halindeki tırda çıkan yangın söndürüldü", "Mersin Bozyazı'da Seyir Halindeki Tırda Yangın Çıktı, Ekipler Müdahale Etti", true);
same('Mersin’de uyuşturucu operasyonunda 15 tutuklama', 'Mersin’de uyuşturucu operasyonu: 19 kişi tutuklandı!', false);
same("Mersin'de domates üreticisi fide desteğiyle sezona karlı başladı", 'Tarımsal üretimde yeni sezon hazırlıkları başladı', false);
same('Mersin 25 Aralık elektrik kesintisi listesi', 'Mersin 26 Aralık elektrik kesintisi listesi', false);

assert(t.isMersinRelated("Mut'ta kaza") && !t.isMersinRelated('Mutfakta yangın'));
assert.strictEqual(t.cleanSummary('Mersin’de tır yangını - Haber', 'Mersin’de tır yangını'), '');
assert(t.isUrgent({ title: "Mersin'de elektrik kesintisi yaşanacak ilçeler" }));
assert(!t.isUrgent({ title: "Mersin'de elektrik kablosu çalan 2 kişi tutuklandı" }));
const sad = t.buildCaption({ title: "Tarsus'ta kaza: 1 ölü", snippet: '', date: '', source: 'X' });
assert(!/düşünüyorsun/.test(sad) && /📍 Tarsus/.test(sad));

(async () => {
  const img = path.join(dir, 'kaynak.png');
  fs.writeFileSync(img, 'x');
  const T0 = Date.parse('2026-12-25T09:00:00Z'); // İstanbul 12.00
  const posted = [];
  const notes = [];
  const run = (now, post) => q.tick({ now, post: post || (async (f, n) => { assert(fs.existsSync(f)); posted.push(n.title); return 'id'; }), notify: async (n, s) => notes.push(s) });
  const min = 60000;
  q.enqueue(img, { title: 'Birinci haber' }, T0);
  q.enqueue(img, { title: 'İkinci haber' }, T0);
  await run(T0); await run(T0 + 5 * min);
  assert.deepStrictEqual(posted, ['Birinci haber']);
  q.enqueue(img, { title: 'Mersin okullar tatil mi, okullara tatil' }, T0 + 6 * min);
  await run(T0 + 6 * min);
  assert.strictEqual(posted.length, 2, 'acil haber beklemez');
  await run(T0 + 30 * min); assert.strictEqual(posted.length, 2);
  await run(T0 + 67 * min); assert.strictEqual(posted[2], 'İkinci haber');
  // gece bekler, sabah çıkar
  const night = Date.parse('2026-12-25T21:30:00Z');
  q.enqueue(img, { title: 'Gece haberi' }, night);
  await run(night); assert.strictEqual(posted.length, 3);
  await run(Date.parse('2026-12-26T04:01:00Z')); assert.strictEqual(posted.length, 4);
  // bayat haber düşer; o sırada eklenen kaybolmaz
  const later = night + 48 * 60 * min;
  q.enqueue(img, { title: 'Bayat' }, night);
  await q.tick({ now: later, post: async () => 'id', notify: async (n, s) => { if (s === 'stale') q.enqueue(img, { title: 'Araya giren' }, later); notes.push(s); } });
  assert(notes.includes('stale'));
  assert(q.load().items.some((i) => i.news.title === 'Araya giren') || notes[notes.length - 1] === 'posted');
  // başarısızlıkta tekrar denenmez, haber verilir
  q.enqueue(img, { title: 'Hatalı' }, T0 + 99 * 3600000);
  while (q.load().items.length) await run(T0 + 99 * 3600000 + min * 61 * (notes.length + 1), async () => { throw new Error('deneme'); });
  assert(notes.includes('failed'));
  assert.strictEqual(fs.readdirSync(q.IMAGE_DIR).length, 0, 'görseller temizlenir');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('✅ Metin, tekrar ve sıra denemeleri geçti');
})().catch((e) => { console.error(e); process.exit(1); });
