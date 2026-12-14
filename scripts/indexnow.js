'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { SITE, loadQuotes, catalog, losAngelesParts, isDryRun } = require('./lib/quotes');
const { pick } = require('./lib/select');

const HOST = 'www.axitome.com';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const SITEMAP_URL = `${SITE}/sitemap.xml`;
const BATCH = 10000;
const root = path.join(__dirname, '..');

function loadKey() {
  const publicDir = path.join(root, 'public');
  const names = fs.readdirSync(publicDir).filter((name) => /^[0-9a-f]{32}\.txt$/.test(name));
  if (names.length !== 1) {
    throw new Error(`expected one public/<32-hex>.txt IndexNow key, found ${names.length}`);
  }
  const key = names[0].slice(0, -4);
  const body = fs.readFileSync(path.join(publicDir, names[0]), 'utf8');
  if (body !== key) throw new Error('IndexNow key file must contain exactly the key');
  return key;
}

function readHistory() {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'state', 'history.json'), 'utf8'));
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.posts)) return data.posts;
  } catch (_) { /* first run */ }
  return [];
}

// Same clock the daily tweet uses, including a dry-run POST_DATE override.
function resolveNow() {
  const override = String(process.env.POST_DATE || '').trim();
  if (isDryRun() && /^\d{4}-\d{2}-\d{2}$/.test(override)) {
    return new Date(`${override}T12:00:00Z`);
  }
  return new Date();
}

function decodeXml(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseLocs(xml) {
  const locs = [];
  const seen = new Set();
  const re = /<loc>\s*([^<]+?)\s*<\/loc>/g;
  let match;
  while ((match = re.exec(String(xml)))) {
    const loc = decodeXml(match[1].trim());
    if (!loc || seen.has(loc)) continue;
    seen.add(loc);
    locs.push(loc);
  }
  return locs;
}

function urlsFromSitemap(xml) {
  const urls = [];
  let skipped = 0;
  for (const loc of parseLocs(xml)) {
    let host = '';
    try { host = new URL(loc).host; } catch (_) { host = ''; }
    if (host === HOST) urls.push(loc);
    else skipped += 1;
  }
  return { urls, skipped };
}

// daily-tweet.js calls pick() before it records the post. This step runs
// after that write, and a same-day history entry would block the quote the
// tweet just chose. Select from the history the tweet saw.
function dailySelection(now = resolveNow()) {
  const items = catalog(loadQuotes());
  const la = losAngelesParts(now);
  const prior = readHistory().filter((post) => post.date !== la.date);
  const quote = pick(items, la.date, prior);
  return {
    date: la.date,
    slug: quote.slug,
    urls: [`${SITE}/`, `${SITE}/q/${quote.slug}`],
  };
}

function getText(url, hops = 0) {
  if (hops > 3) return Promise.reject(new Error(`GET ${url} too many redirects`));
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        Accept: 'application/xml, text/xml, */*',
        'User-Agent': 'axitome-indexnow',
      },
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        resolve(getText(new URL(res.headers.location, url).href, hops + 1));
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (status !== 200) {
          reject(new Error(`GET ${url} HTTP ${status}`));
          return;
        }
        resolve(body);
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error(`GET ${url} timed out`)));
    req.on('error', reject);
  });
}

function postJson(url, payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const target = new URL(url);
  const transport = target.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'axitome-indexnow',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8').trim().slice(0, 300),
        });
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error(`POST ${url} timed out`)));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function chunk(list, size) {
  const batches = [];
  const step = size > 0 ? size : list.length || 1;
  for (let i = 0; i < list.length; i += step) batches.push(list.slice(i, i + step));
  return batches;
}

async function fullUrls() {
  const xml = await getText(SITEMAP_URL);
  const parsed = urlsFromSitemap(xml);
  if (parsed.skipped) {
    console.warn(`IndexNow: skipped ${parsed.skipped} sitemap URL(s) not on ${HOST}`);
  }
  return parsed.urls;
}

async function submit(urls, post = postJson) {
  const key = loadKey();
  const batches = chunk(urls, BATCH);
  const payloadBase = {
    host: HOST,
    key,
    keyLocation: `${SITE}/${key}.txt`,
  };
  const results = [];
  for (let i = 0; i < batches.length; i += 1) {
    const urlList = batches[i];
    if (urlList.length > BATCH) {
      console.warn(`IndexNow: refusing a batch of ${urlList.length}; limit is ${BATCH}`);
      continue;
    }
    const label = `batch ${i + 1}/${batches.length} (${urlList.length} URL${urlList.length === 1 ? '' : 's'})`;
    try {
      const result = await post(ENDPOINT, { ...payloadBase, urlList });
      const ok = result.status === 200 || result.status === 202;
      const line = `IndexNow ${label}: HTTP ${result.status}`;
      if (ok) console.log(line);
      else console.warn(`${line}${result.body ? ` ${result.body}` : ''}`);
      results.push(result);
    } catch (err) {
      console.warn(`IndexNow ${label}: ${err.message}`);
      results.push({ status: 0, body: err.message });
    }
  }
  return results;
}

async function main() {
  const mode = String(process.argv[2] || '').trim().toLowerCase();
  if (mode !== 'full' && mode !== 'daily') {
    console.warn('IndexNow: pass "full" or "daily". Nothing submitted.');
    return;
  }
  try {
    let urls;
    if (mode === 'daily') {
      const selected = dailySelection();
      urls = selected.urls;
      console.log(`IndexNow daily ${selected.date} ${urls.join(' ')}`);
    } else {
      urls = await fullUrls();
      console.log(`IndexNow full: ${urls.length} URL(s) from ${SITEMAP_URL}`);
    }
    if (!urls.length) {
      console.warn('IndexNow: no URLs to submit.');
      return;
    }
    await submit(urls);
  } catch (err) {
    console.warn(`IndexNow: ${err.message}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.warn(`IndexNow: ${err && err.message ? err.message : err}`);
  });
}

module.exports = {
  HOST,
  ENDPOINT,
  BATCH,
  loadKey,
  parseLocs,
  urlsFromSitemap,
  dailySelection,
  chunk,
  postJson,
  submit,
};
