// Downloads the official manufacturer photo for every model in data/catalog.json
// that has no photo yet, using a real (headless) Chrome so the manufacturer sites
// serve the page as they would to a visitor. Records results in data/images.json.
//   line.img  -> direct official image URL (opened in the browser and saved)
//   line.page -> official model page: the largest landscape car image on it is saved
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

const force = process.argv.includes('--force');
const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const cat = JSON.parse(await fs.readFile('data/catalog.json', 'utf8'));
let man = {};
try { man = JSON.parse(await fs.readFile('data/images.json', 'utf8')); } catch {}

const BAD = /logo|icon|sprite|favicon|social|footer|badge|flag|avatar|placeholder|pixel|tracking|1x1/i;
const extOf = ct => ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : ct.includes('avif') ? 'avif' : 'jpg';

const browser = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
const ctx = await browser.newContext({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  locale: 'en-US', viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1,
});
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));

async function save(buf, ct, key) {
  const file = `images/${key}.${extOf(ct)}`;
  for (const e of ['jpg', 'png', 'webp', 'avif']) if (`images/${key}.${e}` !== file) await fs.rm(`images/${key}.${e}`, { force: true });
  await fs.writeFile(file, buf);
  return file;
}

async function direct(url, key, referer) {
  const page = await ctx.newPage();
  try {
    if (referer) await page.goto(referer, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    const r = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    const ct = r.headers()['content-type'] || '';
    if (!r.ok() || !ct.startsWith('image/')) throw new Error(`img ${r.status()} ${ct}`);
    const buf = await r.body();
    return { file: await save(buf, ct, key), src: url, bytes: buf.length };
  } finally { await page.close(); }
}

async function fromPage(url, key, line = {}) {
  const page = await ctx.newPage();
  const bodies = new Map();
  page.on('response', async r => {
    try {
      const ct = r.headers()['content-type'] || '';
      if (ct.startsWith('image/') && !ct.includes('svg') && !BAD.test(r.url())) {
        const b = await r.body();
        if (b.length > 30000) bodies.set(r.url(), { b, ct });
      }
    } catch {}
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    for (const t of ['Accept all', 'Accept All', 'Agree', 'I agree', 'Accept']) {
      const btn = page.getByRole('button', { name: t, exact: false }).first();
      if (await btn.isVisible({ timeout: 800 }).catch(() => false)) { await btn.click().catch(() => {}); break; }
    }
    await page.waitForTimeout(4000);
    await page.mouse.wheel(0, 900); await page.waitForTimeout(2500);
    const cands = await page.evaluate(() => [...document.images].map(i => {
      const r = i.getBoundingClientRect();
      return { src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight, top: r.top + scrollY, shown: r.width * r.height };
    }).filter(c => c.src && c.w >= 900 && c.h >= 300 && c.w / c.h > 1.2 && c.w / c.h < 3.8));
    cands.sort((a, b) => (b.shown - a.shown) || (a.top - b.top));
    if (line.pickTop) cands.sort((a, b) => a.top - b.top);
    if (line.skip) cands.splice(0, line.skip);
    for (const c of cands) {
      if (BAD.test(c.src)) continue;
      let hit = bodies.get(c.src);
      if (!hit) {
        const r = await page.request.get(c.src, { headers: { Referer: url }, timeout: 45000 }).catch(() => null);
        if (r && r.ok()) hit = { b: await r.body(), ct: r.headers()['content-type'] || 'image/jpeg' };
      }
      if (hit && hit.b.length > 30000) return { file: await save(hit.b, hit.ct, key), src: c.src, bytes: hit.b.length, w: c.w, h: c.h };
    }
    const title = await page.title().catch(() => '');
    throw new Error(`no car image found (${cands.length} candidates, title: ${title.slice(0, 60)})`);
  } finally { await page.close(); }
}

await fs.mkdir('images', { recursive: true });
const report = [];
for (const [b, B] of Object.entries(cat.brands)) {
  for (const l of B.lines) {
    const key = `${b}-${l.id}`;
    if (only.length && !only.some(o => key.startsWith(o))) continue;
    if (man[key] && !force) continue;
    console.log('…', key);
    try {
      let got;
      if (l.img) got = await direct(l.img, key, l.page);
      else if (l.page) got = await fromPage(l.page, key, l);
      else { report.push(`- ${key}: no source`); continue; }
      man[key] = { file: got.file, src: got.src, page: l.page || null, fetched: new Date().toISOString().slice(0, 10) };
      report.push(`+ ${key}: ${got.file} (${Math.round(got.bytes / 1024)} KB${got.w ? `, ${got.w}x${got.h}` : ''})`);
    } catch (e) {
      report.push(`! ${key}: ${String(e.message).split('\n')[0]}`);
    }
  }
}
await browser.close();
await fs.writeFile('data/images.json', JSON.stringify(man, null, 1) + '\n');
await fs.writeFile('image-report.txt', report.join('\n') + '\n');
console.log(report.join('\n') || 'nothing to fetch');
