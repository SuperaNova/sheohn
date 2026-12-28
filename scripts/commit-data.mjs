// Validates an artifact of history JSON, copies it into the checkout, then commits and pushes it.
// The artifact comes from jobs that run package code, so nothing in it is trusted.
// Only node: built-ins: the commit job installs nothing.
// Usage: node scripts/commit-data.mjs <copy|push>
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_PUSH_ATTEMPTS = 3;

function check(condition, at, expected) {
  if (!condition) throw new Error(`${at}: expected ${expected}`);
}

const text = (maxLength) => (value, at) =>
  check(
    typeof value === 'string' && value.length <= maxLength,
    at,
    `a string of at most ${maxLength} characters`,
  );
const matching = (pattern, expected) => (value, at) =>
  check(typeof value === 'string' && pattern.test(value), at, expected);
const numberBetween = (max, expected) => (value, at) =>
  check(Number.isFinite(value) && value >= 0 && value <= max, at, expected);
const oneOf =
  (...allowed) =>
  (value, at) =>
    check(allowed.includes(value), at, `one of ${allowed.join(', ')}`);
const nullable = (validate) => (value, at) => {
  if (value !== null) validate(value, at);
};
const list = (validate) => (value, at) => {
  check(Array.isArray(value), at, 'an array');
  value.forEach((item, i) => validate(item, `${at}[${i}]`));
};
const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const record = (maxKeyLength, validate) => (value, at) => {
  check(isObject(value), at, 'an object');
  for (const [key, item] of Object.entries(value)) {
    text(maxKeyLength)(key, `${at} key`);
    validate(item, `${at}.${key}`);
  }
};
const shape =
  (required, optional = {}) =>
  (value, at) => {
    check(isObject(value), at, 'an object');
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) {
        throw new Error(`${at}: unknown key "${key}"`);
      }
    }
    for (const [key, validate] of Object.entries(required)) {
      check(Object.hasOwn(value, key), `${at}.${key}`, 'a value');
      validate(value[key], `${at}.${key}`);
    }
    for (const [key, validate] of Object.entries(optional)) {
      if (Object.hasOwn(value, key)) validate(value[key], `${at}.${key}`);
    }
  };
const history = (entry) =>
  shape({ latest: nullable(entry), runs: list(entry) });

const date = matching(/^\d{4}-\d{2}-\d{2}$/, 'a YYYY-MM-DD date');
const commitSha = matching(
  /^(?:[0-9a-f]{40}|unknown)$/,
  'a commit SHA or "unknown"',
);
const percent = numberBetween(100, 'a number from 0 to 100');
const duration = numberBetween(Number.MAX_VALUE, 'a non-negative number');
const count = (value, at) =>
  check(
    Number.isSafeInteger(value) && value >= 0,
    at,
    'a non-negative integer',
  );
const run = { date, commitSha };

const evalTotals = { passRate: percent, totalCases: count, passedCases: count };
const evalEntry = shape(
  { ...run, ...evalTotals },
  {
    erroredCases: count,
    adversarial: shape(evalTotals, { erroredCases: count }),
  },
);
const evalDetail = shape({
  ...run,
  cases: list(
    shape(
      {
        name: text(500),
        status: oneOf('passed', 'failed', 'skipped', 'errored'),
        durationMs: duration,
      },
      { error: text(64_000), category: oneOf('adversarial') },
    ),
  ),
});
const lighthouseEntry = shape({
  ...run,
  scores: shape({
    performance: percent,
    accessibility: percent,
    bestPractices: percent,
    seo: percent,
  }),
  urlCount: count,
});
const redteamEntry = shape(
  {
    ...run,
    ...evalTotals,
    byPlugin: record(200, shape({ passed: count, total: count })),
  },
  { erroredCases: count },
);
const mutationEntry = shape({
  ...run,
  mutationScore: percent,
  killed: count,
  survived: count,
  timeout: count,
  noCoverage: count,
  totalMutants: count,
});
const brainManifest = list(
  shape(
    { id: matching(/^fact_[0-9a-f]{12}$/, 'a fact ID') },
    { embedding: text(200) },
  ),
);

const SHAPES = [
  [/^scripts\/brain-manifest\.json$/, brainManifest],
  [/^data\/mutation-score\.json$/, history(mutationEntry)],
  [/^data\/eval-history\/index\.json$/, history(evalEntry)],
  [/^data\/eval-history\/\d{4}-\d{2}-\d{2}\.json$/, evalDetail],
  [/^data\/lighthouse-history\/index\.json$/, history(lighthouseEntry)],
  [/^data\/redteam-history\/index\.json$/, history(redteamEntry)],
];

/** Stops artifact text from starting a new workflow command. */
export function escapeAnnotation(message) {
  return message
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

function parsePaths(paths) {
  return paths
    .split(/\s+/)
    .filter(Boolean)
    .map((entry) => {
      const allowed = entry.replace(/\/$/, '');
      const unsafe = allowed
        .split('/')
        .some((part) => ['', '.', '..', '.git'].includes(part));
      if (unsafe || allowed.includes('\\') || path.isAbsolute(allowed)) {
        throw new Error(`${entry}: not a repo-relative path`);
      }
      return allowed;
    });
}

// Stats `relative` one segment at a time so no symlink along the way is followed.
function statWithoutSymlinks(root, relative) {
  const parts = relative.split('/');
  let current = root;
  let stats;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    stats = lstatSync(current, { throwIfNoEntry: false });
    if (!stats) return undefined;
    const partial = parts.slice(0, i + 1).join('/');
    if (stats.isSymbolicLink()) throw new Error(`${partial}: is a symlink`);
    if (i < parts.length - 1 && !stats.isDirectory()) {
      throw new Error(`${partial}: is not a directory`);
    }
  }
  return stats;
}

function collectFiles(dataDir, relative, files) {
  const stats = statWithoutSymlinks(dataDir, relative);
  if (!stats) return;
  if (stats.isDirectory()) {
    for (const name of readdirSync(path.join(dataDir, relative)).sort()) {
      collectFiles(dataDir, `${relative}/${name}`, files);
    }
    return;
  }
  if (!stats.isFile()) throw new Error(`${relative}: is not a regular file`);
  files.set(relative, stats.size);
}

function readValidated(dataDir, relative, validate) {
  const content = readFileSync(path.join(dataDir, relative));
  let parsed;
  try {
    // A BOM is kept so that it fails here rather than in the site's JSON.parse.
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    parsed = JSON.parse(decoder.decode(content));
  } catch (e) {
    throw new Error(`${relative}: not valid JSON (${e.message})`, { cause: e });
  }
  validate(parsed, `${relative}: $`);
  return content;
}

/** Writes nothing unless every file under the allowed paths is acceptable. */
export function copyData({ dataDir, repoDir, paths }) {
  const sizes = new Map();
  for (const allowed of parsePaths(paths)) {
    collectFiles(dataDir, allowed, sizes);
  }
  if (sizes.size === 0) {
    throw new Error('The artifact holds no files under the allowed paths.');
  }

  let totalBytes = 0;
  const accepted = [];
  for (const [relative, size] of sizes) {
    const validate = SHAPES.find(([pattern]) => pattern.test(relative))?.[1];
    if (!validate) throw new Error(`${relative}: not a recognised data file`);
    if (size > MAX_FILE_BYTES) {
      throw new Error(`${relative}: larger than ${MAX_FILE_BYTES} bytes`);
    }
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(`${relative}: total exceeds ${MAX_TOTAL_BYTES} bytes`);
    }
    const destination = statWithoutSymlinks(repoDir, relative);
    if (destination && !destination.isFile()) {
      throw new Error(`${relative}: destination is not a regular file`);
    }
    accepted.push([relative, readValidated(dataDir, relative, validate)]);
  }

  for (const [relative, content] of accepted) {
    const destination = path.join(repoDir, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
  return accepted.map(([relative]) => relative);
}

function runGit(repoDir, args) {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=github-actions[bot]',
      '-c',
      'user.email=github-actions[bot]@users.noreply.github.com',
      ...args,
    ],
    {
      cwd: repoDir,
      encoding: 'utf8',
      env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' },
    },
  );
  if (result.error) throw result.error;
  return result;
}

function git(repoDir, ...args) {
  const result = runGit(repoDir, args);
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function pushWithRebase(repoDir) {
  const branch = git(repoDir, 'symbolic-ref', '--short', 'HEAD');
  for (let attempt = 1; ; attempt++) {
    const push = runGit(repoDir, [
      'push',
      'origin',
      `HEAD:refs/heads/${branch}`,
    ]);
    if (push.status === 0) return;
    const failure = `git push failed: ${push.stderr.trim()}`;
    if (attempt === MAX_PUSH_ATTEMPTS) {
      throw new Error(`Gave up after ${attempt} attempts. ${failure}`);
    }
    git(repoDir, 'fetch', 'origin', `refs/heads/${branch}`);
    const remoteTip = git(repoDir, 'rev-parse', 'FETCH_HEAD');
    if (remoteTip === git(repoDir, 'rev-parse', 'HEAD~1')) {
      throw new Error(failure);
    }
    console.log(`${branch} moved; rebasing the data commit onto it.`);
    // --onto replays just the data commit, which is all a shallow clone can safely do.
    const rebase = runGit(repoDir, ['rebase', '--onto', remoteTip, 'HEAD~1']);
    if (rebase.status !== 0) {
      runGit(repoDir, ['rebase', '--abort']);
      throw new Error(
        `The data commit conflicts with new commits on ${branch}; nothing was pushed.`,
      );
    }
  }
}

export function commitAndPush({ repoDir, paths, message }) {
  if (!message) throw new Error('MESSAGE is empty.');
  // git add rejects a path that doesn't exist.
  const present = parsePaths(paths).filter((allowed) =>
    existsSync(path.join(repoDir, allowed)),
  );
  if (present.length > 0) git(repoDir, 'add', '--', ...present);

  const staged = runGit(repoDir, ['diff', '--cached', '--quiet']);
  if (staged.status === 0) {
    console.log('No data changes to commit.');
    return;
  }
  if (staged.status !== 1) {
    throw new Error(`git diff failed: ${staged.stderr.trim()}`);
  }
  const today = new Date().toISOString().slice(0, 10);
  console.log(git(repoDir, 'commit', '-m', `${message} ${today}`));
  pushWithRebase(repoDir);
}

function main(command) {
  const repoDir = process.cwd();
  const paths = process.env.PATHS ?? '';
  if (command === 'copy') {
    if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is not set.');
    const dataDir = path.join(process.env.RUNNER_TEMP, 'data');
    const copied = copyData({ dataDir, repoDir, paths });
    console.log(`Copied ${copied.length} file(s).`);
  } else if (command === 'push') {
    commitAndPush({ repoDir, paths, message: process.env.MESSAGE });
  } else {
    throw new Error('Usage: node scripts/commit-data.mjs <copy|push>');
  }
}

// Real paths, so a symlinked checkout can't turn the script into a silent no-op.
const entryPoint = process.argv[1] && realpathSync(process.argv[1]);
if (entryPoint === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (e) {
    console.log(`::error::${escapeAnnotation(e.message)}`);
    process.exitCode = 1;
  }
}
