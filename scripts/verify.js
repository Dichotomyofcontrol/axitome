const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadQuotes, catalog, buildTweetText, isDryRun, shouldPostToday, losAngelesHour } = require('./lib/quotes');
const { decideRun, evaluateGuard, syncBranchTip } = require('./la-hour');
const { linesOf } = require('../public/breaks');
const { citationLine, statusWord } = require('../public/cite');
const { pick, themeForDate, daysBetween, isUnknown, isDisputed } = require('./lib/select');
const { loadKey, parseLocs, dailySelection } = require('./indexnow');
const { roman, renderLedgerCard } = require('./lib/card');
const { quoteCardMarks, shareDates } = require('./lib/ledger-card');

const root = path.join(__dirname, '..');
let failed = 0;
function check(name, ok, detail) {
  if (ok) console.log(`ok  ${name}`);
  else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

const quotes = loadQuotes();
check('quote count', quotes.length === 740, String(quotes.length));
check('status on every quote', quotes.every((quote) => ['verified', 'paraphrase', 'disputed', 'unverified'].includes(quote.status)));
const senecaPower = quotes.find((quote) => quote.q === 'He is most powerful who has power over himself.');
check('seneca citation', senecaPower && citationLine(senecaPower) === 'Letters to Lucilius 90.34 · tr. R. M. Gummere' && senecaPower.status === 'verified' && statusWord(senecaPower) === '' && senecaPower.work === 'Letters to Lucilius' && senecaPower.passage === '90.34' && senecaPower.translator === 'R. M. Gummere');
check('seneca lines', senecaPower && linesOf(senecaPower.q).join('\n') === 'He is most\npowerful who\nhas power\nover himself.');
const disputedQuotes = quotes.filter((quote) => quote.attribution === 'disputed' || quote.status === 'disputed');
check('no disputed left', disputedQuotes.length === 0, String(disputedQuotes.length));
const szasz = quotes.find((quote) => quote.a === 'Thomas Szasz');
check('szasz recredit', szasz && /one creates/.test(szasz.q) && szasz.s === 'The Second Sin, 1973' && szasz.status === 'verified');
const cummings = quotes.find((quote) => quote.a === 'E. E. Cummings');
check('cummings recredit', cummings && /nobody-but-yourself/.test(cummings.q) && /A Poet's Advice/.test(cummings.s || '') && cummings.status === 'verified');
const twain1906 = quotes.find((quote) => /31 May 1906/.test(quote.s || ''));
check('twain 1906', twain1906 && /Annihilation has no terrors/.test(twain1906.q) && twain1906.a === 'Mark Twain' && twain1906.status === 'verified');
const imagination = quotes.find((quote) => quote.q.startsWith('Imagination is more important than knowledge'));
check('einstein imagination', imagination && imagination.a === 'Albert Einstein' && /Viereck/.test(imagination.s || '') && imagination.status === 'verified');
check('goldwyn gone', !quotes.some((quote) => /goldwyn/i.test(quote.a) || /the luckier I get/i.test(quote.q)));
const anonLines = quotes.filter((quote) => /^anonymous\b/i.test(quote.a));
check('anonymous unverified', anonLines.length > 30 && anonLines.every((quote) => quote.status === 'unverified' && statusWord(quote) === 'Unverified'));
const epi = quotes.find((quote) => quote.a === 'Epictetus (paraphrase)');
check('epictetus paraphrase', epi && epi.status === 'paraphrase' && statusWord(epi) === 'Paraphrase' && epi.s === 'Enchiridion 1');
check('lines rejoin', quotes.every((quote) => linesOf(quote.q).join(' ') === quote.q.trim().replace(/\s+/g, ' ')));
const grateful = quotes.find((quote) => quote.q.startsWith('Be grateful for what you have'));
check('unknown stays unverified', grateful && grateful.a === 'Unknown' && grateful.status === 'unverified' && statusWord(grateful) === 'Unverified');

const expected = [
  ['look in the hearts and minds of others for your happiness', 'Hunter S. Thompson', 'The Proud Highway'],
  ['Do you want to be good, or just seem good?', 'Charles Yu', 'Sorry Please Thank You'],
  ['hard times can be softened, tight squeezes widened', 'Seneca', 'On Tranquility of Mind, 10.4b'],
  ['Learn to love solitude, to be more alone with yourselves', 'Andrei Tarkovsky', 'A Poet in the Cinema (1984)'],
  ['Stoicism is not a matter of gritting your teeth', 'Richard Sorabji', 'Emotion and Peace of Mind'],
  ['Consider why an idea might work, before you consider why it might not', 'Anthony Tjan', 'What the Best Mentors Do'],
  ['Know thyself; nothing in excess.', 'Delphic maxim', 'Temple of Apollo at Delphi (Pausanias 10.24.1)'],
  ['we all stumble, everyone of us', 'Emily Kimbrough', null],
  ['Let a man not be corrupted by external things', 'Seneca', 'On the Happy Life 8.3, trans. J. W. Basore (1932)'],
  ['stop the waves, but you can learn to surf', 'Swami Satchidananda', 'poster caption, quoted in Wherever You Go, There You Are (1994)'],
];
for (const [snippet, author, source] of expected) {
  const hits = quotes.filter((quote) => quote.q.includes(snippet));
  check(`attribution ${author}`, hits.length === 1 && hits[0].a === author && (source == null || hits[0].s === source), hits.map((hit) => hit.a).join(','));
}

const stillUnknown = [
  'Be grateful for what you have.',
  'exceeding trifling witling',
  'Interviews: all about spinning',
  'fight through some bad days',
  'emotional reaction to everything',
  'There are 3 types of people',
];
for (const snippet of stillUnknown) {
  const hits = quotes.filter((quote) => quote.q.includes(snippet));
  check(`left unknown: ${snippet.slice(0, 32)}`, hits.length === 1 && hits[0].a === 'Unknown');
}

const items = catalog(quotes);
const slugs = new Set(items.map((item) => item.slug));
const authorSlugs = new Set(items.map((item) => item.authorSlug));
check('unique quote slugs', slugs.size === items.length, String(slugs.size));

let badText = 0;
for (const item of items) {
  const text = buildTweetText(item);
  if (text.length > 280 || /axitome\.com|https?:\/\//i.test(text)) badText += 1;
  if (!text.includes(`\u2014 ${item.a}`)) badText += 1;
  if (item.angle) {
    const kept = text.startsWith(`${item.angle}\n\n\u201C`);
    const dropped = text.startsWith('\u201C');
    if (!kept && !dropped) badText += 1;
  } else if (!text.startsWith('\u201C')) badText += 1;
}
check('tweet text', badText === 0, String(badText));
const dailyTweetSrc = fs.readFileSync(path.join(root, 'scripts', 'daily-tweet.js'), 'utf8');
const quotesSrc = fs.readFileSync(path.join(root, 'scripts', 'lib', 'quotes.js'), 'utf8');
check('no link reply',
  !/buildReplyText|One line a day|\.v2\.reply\(/.test(dailyTweetSrc)
  && !/buildReplyText|One line a day/.test(quotesSrc));
const angled = items.filter((item) => item.angle);
check('seeded angles', angled.length === 3 && angled.every((item) => ['Seneca', 'Epictetus', 'Marcus Aurelius'].includes(item.a)));
check('dry run parser', isDryRun({ DRY_RUN: '1' }) && !isDryRun({ DRY_RUN: '' }));
check('roman', roman(484) === 'CDLXXXIV' && roman(2026) === 'MMXXVI' && roman(26) === 'XXVI' && roman(11) === 'XI');

const shortPick = pick([
  { q: 'x'.repeat(180), a: 'A', t: ['discipline'], idx: 1, slug: 'long' },
  { q: 'short quote here', a: 'B', t: ['discipline'], idx: 2, slug: 'short' },
], '2026-10-26', []);
check('prefers short', shortPick.slug === 'short' && shortPick.theme === 'discipline');
const unknownPick = pick([
  { q: 'no', a: 'Unknown', t: ['discipline'], idx: 1, slug: 'u' },
  { q: 'yes', a: 'Seneca', t: ['discipline'], idx: 2, slug: 's' },
], '2026-10-26', []);
check('skips unknown', unknownPick.a === 'Seneca');
check('skips unclear', isUnknown('Unknown, The Moviegoer') && isUnknown('Williamson (context unclear)') && !isUnknown('Seneca'));
const disputedPick = pick([
  { q: 'no', a: 'Seneca', t: ['discipline'], idx: 1, slug: 'd', attribution: 'disputed' },
  { q: 'yes', a: 'Epictetus', t: ['discipline'], idx: 2, slug: 'e' },
], '2026-10-26', []);
check('skips disputed', disputedPick.a === 'Epictetus' && !isDisputed(disputedPick));
for (const snippet of [
  'Engage, inspire and empower.',
  'Learning and helping.',
  'unfair to themself',
  'self-sufficiency which rattles your humility',
]) {
  check(`removed ${snippet.slice(0, 28)}`, !quotes.some((quote) => quote.q.includes(snippet)));
}
const posted = JSON.parse(fs.readFileSync(path.join(root, 'state', 'history.json'), 'utf8'));
const sundayPost = posted.posts.find((post) => post.date === '2026-10-25');
check('sunday recorded', sundayPost && sundayPost.author === 'Dale Carnegie' && sundayPost.idx === 407);
const mondayPost = posted.posts.find((post) => post.date === '2026-10-26');
check('monday recorded', mondayPost && mondayPost.author === 'Desiderius Erasmus' && mondayPost.idx === 528);
check('history copy', fs.readFileSync(path.join(root, 'public', 'history.json'), 'utf8') === fs.readFileSync(path.join(root, 'state', 'history.json'), 'utf8'));
const sunday = pick(items, '2026-10-25', posted.posts);
check('sunday eligible', sunday.theme === 'mortality' && !isDisputed(sunday) && !isUnknown(sunday.a) && !/discipline is choosing/i.test(sunday.q));
const authorPick = pick([
  { q: 'seneca line', a: 'Seneca', t: ['discipline'], idx: 2, slug: 's' },
  { q: 'other line', a: 'Epictetus', t: ['discipline'], idx: 3, slug: 'e' },
], '2026-10-26', [{ date: '2026-10-25', idx: 2, author: 'Seneca', slug: 's' }]);
check('author gap', authorPick.a === 'Epictetus');
const quotePick = pick([
  { q: 'seneca line', a: 'Seneca', t: ['discipline'], idx: 2, slug: 's' },
  { q: 'other line', a: 'Epictetus', t: ['discipline'], idx: 3, slug: 'e' },
], '2026-10-26', [{ date: '2026-01-01', idx: 3, author: 'Epictetus', slug: 'e' }]);
check('quote gap', quotePick.a === 'Seneca');

const sim = [];
let selectionFails = 0;
for (let i = 0; i < 40; i += 1) {
  const date = new Date(Date.UTC(2026, 9, 26 + i)).toISOString().slice(0, 10);
  const again = pick(items, date, sim);
  const once = pick(items, date, sim);
  const theme = themeForDate(date);
  if (again.idx !== once.idx) selectionFails += 1;
  if (isUnknown(again.a) || isDisputed(again)) selectionFails += 1;
  if (!again.t.some((tag) => theme.tags.includes(tag))) selectionFails += 1;
  for (const post of sim) {
    const days = daysBetween(post.date, date);
    if (days >= 0 && days < 365 && post.idx === again.idx) selectionFails += 1;
    if (days > 0 && days < 7 && post.author === again.a) selectionFails += 1;
  }
  sim.push({ date, idx: again.idx, author: again.a, slug: again.slug });
}
check('selection rules', selectionFails === 0, String(selectionFails));

function atUtc(iso) {
  return new Date(iso);
}
check('posting window',
  shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-10-26T13:00:00Z'))
  && losAngelesHour(atUtc('2026-10-26T13:00:00Z')) === 6
  && shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-10-26T16:30:00Z'))
  && !shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-10-26T17:00:00Z'))
  && !shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-10-26T12:30:00Z'))
  && !shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-10-26T18:30:00Z'))
  && shouldPostToday({ GITHUB_EVENT_NAME: 'workflow_dispatch' }, atUtc('2026-10-26T17:00:00Z'))
  && shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-11-03T14:00:00Z'))
  && shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-11-03T17:30:00Z'))
  && !shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-11-03T13:30:00Z'))
  && !shouldPostToday({ GITHUB_EVENT_NAME: 'schedule' }, atUtc('2026-11-03T18:00:00Z')));

check('schedule window once',
  decideRun({ event: 'schedule', hour: 6, date: '2026-12-17', last: '2026-12-16' }).run
  && decideRun({ event: 'schedule', hour: 9, date: '2026-12-17', last: '2026-12-16' }).run
  && !decideRun({ event: 'schedule', hour: 5, date: '2026-12-17', last: '2026-12-16' }).run
  && !decideRun({ event: 'schedule', hour: 10, date: '2026-12-17', last: '2026-12-16' }).run
  && !decideRun({ event: 'schedule', hour: 6, date: '2026-12-17', last: '2026-12-17' }).run
  && !decideRun({ event: 'schedule', hour: 9, date: '2026-12-17', last: '2026-12-17' }).run);
check('dispatch posts a miss once',
  decideRun({ event: 'workflow_dispatch', hour: 15, date: '2026-12-17', last: '2026-12-16' }).run
  && decideRun({ event: 'workflow_dispatch', hour: 6, date: '2026-12-17', last: '2026-12-16' }).run
  && !decideRun({ event: 'workflow_dispatch', hour: 15, date: '2026-12-17', last: '2026-12-17' }).run
  && !decideRun({ event: 'workflow_dispatch', hour: 6, date: '2026-12-17', last: '2026-12-17' }).run);
let refused = false;
try {
  evaluateGuard({
    env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule' },
    now: new Date('2026-12-17T14:31:34Z'),
    root,
  });
} catch (err) {
  refused = err.message === 'Refusing to post without GITHUB_REF_NAME';
}
check('missing branch refuses', refused);
let unsafe = false;
try {
  syncBranchTip({ cwd: root, branch: 'main;rm' });
} catch (err) {
  unsafe = /untrusted branch/.test(err.message);
}
check('refuses unsafe branch', unsafe);

function gitQuiet(cwd, args) {
  return execFileSync('git', [
    '-c', 'user.name=axitome-test',
    '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function checkQueuedSecondRun() {
  // Recreates the Dec 17 duplicate: checkout force-updates origin/main to the
  // SHA from when the run was created, while the real branch tip already
  // contains today's last-posted.txt.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axitome-queue-'));
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  const work = path.join(dir, 'work');
  try {
    fs.mkdirSync(remote);
    gitQuiet(remote, ['init', '--bare', '-b', 'main']);
    fs.mkdirSync(seed, { recursive: true });
    gitQuiet(seed, ['init', '-b', 'main']);
    gitQuiet(seed, ['remote', 'add', 'origin', remote]);
    const writeLedger = (date, posts) => {
      fs.mkdirSync(path.join(seed, 'state'), { recursive: true });
      fs.mkdirSync(path.join(seed, 'public'), { recursive: true });
      const body = `${JSON.stringify({ posts })}\n`;
      fs.writeFileSync(path.join(seed, 'state', 'last-posted.txt'), `${date}\n`);
      fs.writeFileSync(path.join(seed, 'state', 'history.json'), body);
      fs.writeFileSync(path.join(seed, 'public', 'history.json'), body);
    };
    writeLedger('2026-12-16', [{ date: '2026-12-16', idx: 1 }]);
    gitQuiet(seed, ['add', 'state', 'public']);
    gitQuiet(seed, ['commit', '-m', 'state: posted 2026-12-16']);
    gitQuiet(seed, ['push', 'origin', 'main']);
    const stale = gitQuiet(seed, ['rev-parse', 'HEAD']).trim();
    writeLedger('2026-12-17', [
      { date: '2026-12-16', idx: 1 },
      { date: '2026-12-17', idx: 2 },
    ]);
    gitQuiet(seed, ['commit', '-am', 'state: posted 2026-12-17']);
    gitQuiet(seed, ['push', 'origin', 'main']);
    const tip = gitQuiet(seed, ['rev-parse', 'HEAD']).trim();

    gitQuiet(dir, ['clone', remote, work]);
    gitQuiet(work, ['checkout', '--force', '-B', 'main', stale]);
    gitQuiet(work, ['update-ref', 'refs/remotes/origin/main', stale]);
    const now = new Date('2026-12-17T14:31:34Z');
    const pinned = evaluateGuard({
      env: { GITHUB_EVENT_NAME: 'workflow_dispatch' },
      now,
      root: work,
    });
    check('pinned checkout would post again',
      pinned.run === true
      && pinned.already === false
      && pinned.last === '2026-12-16'
      && pinned.hour === 6
      && pinned.date === '2026-12-17'
      && gitQuiet(work, ['rev-parse', 'HEAD']).trim() === stale,
      JSON.stringify({ last: pinned.last, hour: pinned.hour, date: pinned.date, run: pinned.run }));

    const queued = evaluateGuard({
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF_NAME: 'main',
      },
      now,
      root: work,
    });
    check('queued second run skips',
      queued.run === false
      && queued.already === true
      && queued.last === '2026-12-17'
      && queued.previous === stale
      && queued.tip === tip
      && queued.hour === 6
      && queued.date === '2026-12-17',
      `last=${queued.last} previous=${queued.previous} tip=${queued.tip} stale=${stale} expected=${tip} hour=${queued.hour}`);
    const ledger = fs.readFileSync(path.join(work, 'state', 'history.json'), 'utf8');
    const publicLedger = fs.readFileSync(path.join(work, 'public', 'history.json'), 'utf8');
    check('queued run reads tip ledger',
      fs.readFileSync(path.join(work, 'state', 'last-posted.txt'), 'utf8').trim() === '2026-12-17'
      && ledger.includes('2026-12-17')
      && publicLedger === ledger
      && gitQuiet(work, ['rev-parse', 'HEAD']).trim() === tip);

    const scheduled = decideRun({
      event: 'schedule',
      hour: queued.hour,
      date: queued.date,
      last: queued.last,
    });
    check('scheduled second run skips', scheduled.run === false && scheduled.already === true);

    // The same pinned checkout, but the branch tip is still yesterday: a
    // manual dispatch may post the missed card, and a 6am schedule may too.
    gitQuiet(remote, ['update-ref', 'refs/heads/main', stale]);
    gitQuiet(work, ['checkout', '--force', '-B', 'main', stale]);
    gitQuiet(work, ['update-ref', 'refs/remotes/origin/main', stale]);
    const missed = evaluateGuard({
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF_NAME: 'main',
      },
      now,
      root: work,
    });
    check('dispatch posts when the tip is yesterday',
      missed.run === true && missed.already === false && missed.last === '2026-12-16' && missed.tip === stale,
      `last=${missed.last} tip=${missed.tip} run=${missed.run}`);
    check('schedule still uses the window',
      decideRun({ event: 'schedule', hour: 6, date: '2026-12-17', last: missed.last }).run
      && !decideRun({ event: 'schedule', hour: 10, date: '2026-12-17', last: missed.last }).run
      && !decideRun({ event: 'schedule', hour: 5, date: '2026-12-17', last: missed.last }).run);

    let fetchRefused = false;
    try {
      syncBranchTip({ cwd: work, branch: 'main', remote: 'no-such-remote' });
    } catch (err) {
      fetchRefused = /failed/.test(err.message) && !queued.run;
    }
    check('unreadable tip refuses', fetchRefused);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

checkQueuedSecondRun();

const sitemap = fs.readFileSync(path.join(root, 'public', 'sitemap.xml'), 'utf8');
const locs = sitemap.match(/<loc>/g) || [];
check('sitemap count', locs.length === 2 + items.length + authorSlugs.size, `${locs.length} vs ${2 + items.length + authorSlugs.size}`);

const robots = fs.readFileSync(path.join(root, 'public', 'robots.txt'), 'utf8');
check('robots sitemap', robots.includes('Sitemap: https://www.axitome.com/sitemap.xml') && robots.includes('Allow: /'));

const indexnowKey = loadKey();
check('indexnow key', /^[0-9a-f]{32}$/.test(indexnowKey) && fs.readFileSync(path.join(root, 'public', `${indexnowKey}.txt`), 'utf8') === indexnowKey);
const parsedLocs = parseLocs(sitemap);
check('indexnow locs', parsedLocs.length === locs.length && parsedLocs[0] === 'https://www.axitome.com/');
const dailyWhen = new Date('2026-11-16T20:00:00Z');
const daily = dailySelection(dailyWhen);
const priorPosts = posted.posts.filter((post) => post.date !== '2026-11-16');
const expectedDaily = pick(items, '2026-11-16', priorPosts);
const blockedDaily = pick(items, '2026-11-16', posted.posts);
check('indexnow daily', daily.date === '2026-11-16' && daily.slug === expectedDaily.slug && expectedDaily.slug !== blockedDaily.slug && daily.urls[0] === 'https://www.axitome.com/' && daily.urls[1] === `https://www.axitome.com/q/${expectedDaily.slug}`);
const vercelPath = path.join(root, 'vercel.json');
let keyRewritten = false;
if (fs.existsSync(vercelPath)) {
  const config = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
  const rules = [].concat(config.rewrites || [], config.redirects || [], config.routes || []);
  keyRewritten = rules.some((rule) => {
    const source = String((rule && (rule.source || rule.src)) || '');
    return source === '/(.*)' || source === '/:path*' || source === '/:path(.*)' || source === '/*' || source === '/:file.txt';
  });
}
check('indexnow path not rewritten', !keyRewritten);

const sample = items.find((item) => item.s === 'On Tranquility of Mind, 10.4b');
const sampleHtml = fs.readFileSync(path.join(root, 'public', 'q', sample.slug, 'index.html'), 'utf8');
check('sample title', sampleHtml.includes('<title>') && sampleHtml.includes('Seneca'));
check('sample canonical', sampleHtml.includes(`<link rel="canonical" href="https://www.axitome.com/q/${sample.slug}">`));
check('sample schema', sampleHtml.includes('"@type":"Quotation"') && sampleHtml.includes('On Tranquility of Mind, 10.4b'));
check('sample og', sampleHtml.includes(`https://www.axitome.com/og/q/${sample.slug}.png`));
const sampleCard = fs.readFileSync(path.join(root, 'public', 'og', 'q', `${sample.slug}.png`));
check('sample og file', sampleCard.subarray(0, 4).toString('hex') === '89504e47' && sampleCard.readUInt32BE(16) === 1200 && sampleCard.readUInt32BE(20) === 630, `${sampleCard.readUInt32BE(16)}x${sampleCard.readUInt32BE(20)}`);
const authorCard = fs.readFileSync(path.join(root, 'public', 'og', 'a', `${sample.authorSlug}.png`));
check('author og file', authorCard.subarray(0, 4).toString('hex') === '89504e47');
check('sample twitter', sampleHtml.includes('summary_large_image'));
check('no reflection filler', !/reflection|what this means/i.test(sampleHtml));
check('unverified sample labeled', sampleHtml.includes('class="mark">Unverified</span>') && sampleHtml.includes('On Tranquility of Mind 10.4b') && sampleHtml.includes('creditText'));
const power = items.find((item) => item.q === 'He is most powerful who has power over himself.');
const powerHtml = fs.readFileSync(path.join(root, 'public', 'q', power.slug, 'index.html'), 'utf8');
check('verified page', powerHtml.includes('class="line">He is most</span>') && powerHtml.includes('powerful who') && powerHtml.includes('Letters to Lucilius 90.34 · tr. R. M. Gummere') && powerHtml.includes('"creator"') && !powerHtml.includes('class="mark">'));
const pig = items.find((item) => item.q.includes('Never wrestle with pigs'));
const pigHtml = fs.readFileSync(path.join(root, 'public', 'q', pig.slug, 'index.html'), 'utf8');
check('anonymous page', pigHtml.includes('Anonymous') && pigHtml.includes('class="mark">Unverified</span>') && !pigHtml.includes('Attributed') && !pigHtml.includes('"creator"'));

const authorHtml = fs.readFileSync(path.join(root, 'public', 'a', sample.authorSlug, 'index.html'), 'utf8');
check('author page', authorHtml.includes('Quotes by Seneca') && authorHtml.includes(`/q/${sample.slug}`) && authorHtml.includes(`https://www.axitome.com/og/a/${sample.authorSlug}.png`));

const home = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
check('home signup', home.includes('Get one quote a day by email') && home.includes('/api/subscribe'));
check('home quote link', home.includes('id="quoteLink"') && home.includes('slugs.json'));
check('home shared selection', home.includes('/select.js') && home.includes('history.json') && home.includes('AxitomeSelect.pick'));
const born = fs.readFileSync(path.join(root, 'public', 'born', 'index.html'), 'utf8');
check('born shared selection', born.includes('/select.js') && born.includes('history.json') && born.includes('AxitomeSelect.pick'));
const oct30 = quoteCardMarks('2026-10-30');
const oct29 = quoteCardMarks('2026-10-29');
check('oct 30 card marks', oct30 && oct30.day === '30 OCT 2026' && oct30.date === 'XXX \u00b7 X \u00b7 MMXXVI', JSON.stringify(oct30));
check('oct 29 card marks', oct29 && oct29.day === '29 OCT 2026' && oct29.date === 'XXIX \u00b7 X \u00b7 MMXXVI', JSON.stringify(oct29));
check('unposted card marks', quoteCardMarks(null) === null && quoteCardMarks('nope') === null);
const goethe = items.find((item) => item.slug === 'johann-wolfgang-von-goethe-instruction-does-much-but-encouragement-everythi');
const senecaDay = items.find((item) => item.slug === 'seneca-lack-of-confidence-is-not-the-result-of-difficul');
const dated = shareDates(items, posted.posts, []);
check('posted card dates', dated.get(goethe.idx) === '2026-10-29' && dated.get(senecaDay.idx) === '2026-10-27');
const ghost = { idx: 99999, slug: 'never-posted', a: 'Nobody' };
const shifted = shareDates(
  [{ idx: 3, slug: 'other', a: 'Epictetus' }, ghost],
  [{ date: '2026-10-01', idx: 3, author: 'Seneca' }],
);
check('unposted stays undated', shifted.size === 0);

(async () => {
  const sampleCard = await renderLedgerCard(sample, { date: '2026-10-26', dark: false });
  const sunday = items.find((item) => item.t.includes('death') && item.q.length < 120);
  const sundayCard = await renderLedgerCard(sunday, { date: '2026-11-01', dark: true });
  const width = sampleCard.readUInt32BE(16);
  const height = sampleCard.readUInt32BE(20);
  const sundayWidth = sundayCard.readUInt32BE(16);
  const sundayHeight = sundayCard.readUInt32BE(20);
  check('ledger png', sampleCard.subarray(0, 4).toString('hex') === '89504e47' && width === 1080 && height === 1350, `${width}x${height}`);
  check('sunday ledger', sundayCard.subarray(0, 4).toString('hex') === '89504e47' && sundayWidth === 1080 && sundayHeight === 1350);
  console.log(failed ? `\n${failed} failed` : '\nAll checks passed');
  console.log(`SAMPLE_SLUG ${sample.slug}`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
