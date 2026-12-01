// Downloads the official manufacturer photo for every model in data/catalog.json
// that does not have one yet, and records it in data/images.json.
// Source per model: "img" (direct image URL) or the og:image / twitter:image of "page".
import fs from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const H = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'Accept': '*/*' };
const force = process.argv.includes('--force');

const cat = JSON.parse(await fs.readFile('data/catalog.json', 'utf8'));
let man = {};
try { man = JSON.parse(await fs.readFile('data/images.json', 'utf8')); } catch {}

const extOf = ct => ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : ct.includes('avif') ? 'avif' : 'jpg';

async function ogImage(page) {
  const r = await fetch(page, { headers: { ...H, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`page ${r.status}`);
  const html = await r.text();
  const pick = re => { const m = html.match(re); return m && m[1].replace(/&amp;/g, '&'); };
  const u = pick(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i)
        || pick(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
        || pick(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
  if (!u) throw new Error('no og:image');
  return new URL(u, page).href;
}

async function download(url, base) {
  const tries = url.includes('filters:format(avif)') ? [url.replace('filters:format(avif)', 'filters:format(webp)'), url] : [url];
  let last;
  for (const u of tries) {
    try {
      const r = await fetch(u, { headers: H, redirect: 'follow', signal: AbortSignal.timeout(45000) });
      const ct = r.headers.get('content-type') || '';
      if (!r.ok || !ct.startsWith('image/')) { last = new Error(`img ${r.status} ${ct}`); continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 5000) { last = new Error('image too small'); continue; }
      const file = `images/${base}.${extOf(ct)}`;
      await fs.writeFile(file, buf);
      return { file, src: u, bytes: buf.length };
    } catch (e) { last = e; }
  }
  throw last;
}

await fs.mkdir('images', { recursive: true });
const report = [];
for (const [b, B] of Object.entries(cat.brands)) {
  for (const l of B.lines) {
    const key = `${b}-${l.id}`;
    console.log('…', key);
    if (man[key] && !force) continue;
    try {
      const src = l.img || (l.page ? await ogImage(l.page) : null);
      if (!src) { report.push(`- ${key}: no source`); continue; }
      const got = await download(src, key);
      man[key] = { file: got.file, src: got.src, page: l.page || null, fetched: new Date().toISOString().slice(0, 10) };
      report.push(`+ ${key}: ${got.file} (${Math.round(got.bytes / 1024)} KB)`);
    } catch (e) {
      report.push(`! ${key}: ${e.message}`);
    }
  }
}
await fs.writeFile('data/images.json', JSON.stringify(man, null, 1) + '\n');
console.log(report.join('\n') || 'nothing to fetch');
await fs.writeFile('image-report.txt', report.join('\n') + '\n');
