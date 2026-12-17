const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { losAngelesParts } = require('./lib/quotes');

// Scheduled runs may post from 6:00 through 9:59 AM Pacific, once per Pacific
// day. state/last-posted.txt (committed by the workflow after a real post)
// holds the YYYY-MM-DD of the last successful post. A manual dispatch ignores
// the clock, so a missed morning can still go out, and still will not post
// again once that date is recorded.
//
// actions/checkout pins the worktree to github.sha from when the run was
// created. With fetch-depth 0 it first fetches the real branch tip, then
// force-updates origin/<branch> back to that SHA and checks it out. A run
// that waited on the daily-quote concurrency group therefore still has
// yesterday's last-posted.txt after the earlier run pushed today's date.
// On GitHub Actions, fetch the branch and move this checkout onto that tip
// before deciding. If that fetch fails, refuse to post.
const WINDOW_START = 6;
const WINDOW_END = 9;
const repoRoot = path.join(__dirname, '..');

function assertRefName(name, label) {
  if (!name || typeof name !== 'string' || name.startsWith('-') || name.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(name)) {
    throw new Error(`Refusing to fetch untrusted ${label}: ${name || '(missing)'}`);
  }
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const detail = `${err.stderr || ''}${err.stdout || ''}`.trim() || err.message;
    throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  }
}

function loadLastPosted(root) {
  try {
    return fs.readFileSync(path.join(root, 'state', 'last-posted.txt'), 'utf8').trim();
  } catch (_) {
    return '';
  }
}

function decideRun({ event, hour, date, last }) {
  const inWindow = hour >= WINDOW_START && hour <= WINDOW_END;
  const already = last === date;
  const bypassWindow = event !== 'schedule';
  const run = !already && (bypassWindow || inWindow);
  return { run, already, inWindow };
}

// Fetch the branch tip and check it out. The returned last-posted date is
// the one on that tip, not the SHA this run was created with.
function syncBranchTip({ cwd, branch, remote = 'origin' }) {
  assertRefName(branch, 'branch name');
  assertRefName(remote, 'remote');
  const previous = git(['rev-parse', 'HEAD'], cwd).trim();
  git(['fetch', remote, branch], cwd);
  const remoteRef = `${remote}/${branch}`;
  const tip = git(['rev-parse', remoteRef], cwd).trim();
  git(['checkout', '--force', '-B', branch, remoteRef], cwd);
  const last = loadLastPosted(cwd);
  if (previous !== tip) {
    console.log(`Pinned checkout ${previous} is behind ${remoteRef} ${tip}; using the branch tip before deciding.`);
  }
  return { previous, tip, last, remote, branch };
}

function evaluateGuard({
  env = process.env,
  now = new Date(),
  root = repoRoot,
  sync = syncBranchTip,
} = {}) {
  const event = env.GITHUB_EVENT_NAME || 'local';
  const { hour, date } = losAngelesParts(now);
  let last = '';
  let tip = '';
  let previous = '';
  if (env.GITHUB_ACTIONS) {
    if (!env.GITHUB_REF_NAME) throw new Error('Refusing to post without GITHUB_REF_NAME');
    const synced = sync({ cwd: root, branch: env.GITHUB_REF_NAME });
    last = synced.last;
    tip = synced.tip;
    previous = synced.previous;
  } else {
    last = loadLastPosted(root);
  }
  return {
    event,
    hour,
    date,
    last,
    tip,
    previous,
    ...decideRun({ event, hour, date, last }),
  };
}

function main() {
  try {
    const result = evaluateGuard();
    const line = `run=${result.run ? 'true' : 'false'}\nhour=${result.hour}\ndate=${result.date}\nalready=${result.already}\n`;
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, line);
    const tip = result.tip ? `; branch tip ${result.tip}` : '';
    console.log(`America/Los_Angeles ${result.date} hour ${result.hour}; event ${result.event}; last posted ${result.last || '(none)'}${tip}; continue ${result.run}`);
  } catch (err) {
    console.error(`Refusing to post: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = {
  WINDOW_START,
  WINDOW_END,
  decideRun,
  loadLastPosted,
  syncBranchTip,
  evaluateGuard,
};
