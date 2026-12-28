import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { copyData, escapeAnnotation } from '../../scripts/commit-data.mjs';

const REPO_ROOT = resolve(__dirname, '../..');
const SCRIPT = join(REPO_ROOT, 'scripts/commit-data.mjs');
const ALL_PATHS = 'data scripts/brain-manifest.json';
const SHA = 'a'.repeat(40);

let workDir: string;
let dataDir: string;
let repoDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'commit-data-'));
  dataDir = join(workDir, 'data');
  repoDir = join(workDir, 'repo');
  mkdirSync(dataDir);
  mkdirSync(repoDir);
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
});

function write(root: string, relative: string, content: unknown) {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

const copy = (paths = ALL_PATHS) => copyData({ dataDir, repoDir, paths });

const mutationEntry = {
  date: '2026-01-05',
  commitSha: SHA,
  mutationScore: 55.5,
  killed: 1,
  survived: 1,
  timeout: 0,
  noCoverage: 0,
  totalMutants: 2,
};
const totals = { passRate: 100, totalCases: 1, passedCases: 1 };
const evalEntry = {
  date: '2026-01-05',
  commitSha: 'unknown',
  ...totals,
  erroredCases: 1,
  adversarial: { ...totals, erroredCases: 1 },
};
const evalDetail = {
  date: '2026-01-05',
  commitSha: SHA,
  cases: [
    { name: 'a', status: 'passed', durationMs: 5 },
    {
      name: 'b',
      status: 'errored',
      durationMs: 0.5,
      error: 'x'.repeat(8000),
      category: 'adversarial',
    },
  ],
};
const redteamEntry = {
  date: '2026-01-05',
  commitSha: SHA,
  ...totals,
  erroredCases: 2,
  byPlugin: { 'prompt-extraction': { passed: 1, total: 1 } },
};
const GOOD: Record<string, unknown> = {
  'scripts/brain-manifest.json': [
    { id: 'fact_0123456789ab', embedding: 'model/1536' },
    { id: 'fact_ba9876543210' },
  ],
  'data/mutation-score.json': { latest: mutationEntry, runs: [mutationEntry] },
  'data/eval-history/index.json': { latest: evalEntry, runs: [evalEntry] },
  'data/eval-history/2026-01-05.json': evalDetail,
  'data/lighthouse-history/index.json': { latest: null, runs: [] },
  'data/redteam-history/index.json': {
    latest: redteamEntry,
    runs: [redteamEntry],
  },
};

const withRun = (entry: object) => ({ latest: null, runs: [entry] });
const MUTATION = 'data/mutation-score.json';

describe('copyData', () => {
  test('copies every recognised file byte for byte', () => {
    for (const [file, content] of Object.entries(GOOD)) {
      write(dataDir, file, content);
    }
    expect(copy().sort()).toEqual(Object.keys(GOOD).sort());
    for (const file of Object.keys(GOOD)) {
      expect(readFileSync(join(repoDir, file))).toEqual(
        readFileSync(join(dataDir, file)),
      );
    }
  });

  test("accepts the repo's committed data", () => {
    cpSync(join(REPO_ROOT, 'data'), join(dataDir, 'data'), { recursive: true });
    cpSync(
      join(REPO_ROOT, 'scripts/brain-manifest.json'),
      join(dataDir, 'scripts/brain-manifest.json'),
    );
    const committed = readdirSync(join(REPO_ROOT, 'data'), {
      recursive: true,
      encoding: 'utf8',
    }).filter((file) => file.endsWith('.json'));
    expect(copy()).toHaveLength(committed.length + 1);
  });

  test('ignores files outside the allowed paths', () => {
    write(dataDir, MUTATION, GOOD[MUTATION]);
    write(dataDir, 'package.json', '{}');
    write(dataDir, 'data/eval-history/evil.sh', 'x');
    expect(copy(MUTATION)).toEqual([MUTATION]);
    expect(existsSync(join(repoDir, 'package.json'))).toBe(false);
  });

  test.each([
    ['nothing at all', ALL_PATHS],
    ['nothing under the allowed paths', 'data/eval-history'],
  ])('rejects an artifact holding %s', (_, paths) => {
    if (paths !== ALL_PATHS) write(dataDir, MUTATION, GOOD[MUTATION]);
    expect(() => copy(paths)).toThrow('no files');
  });

  test.each(['../data', '/etc', 'data/../..', 'data\\x', '.git/config'])(
    'rejects the allowed path %s',
    (paths) => {
      expect(() => copy(paths)).toThrow('not a repo-relative path');
    },
  );

  test.each([
    'data/notes.txt',
    'data/other.json',
    'data/eval-history/latest.json',
    'data/eval-history/nested/index.json',
    'data/redteam-history/2026-01-05.json',
  ])('rejects the unrecognised file %s', (file) => {
    write(dataDir, file, '{}');
    expect(() => copy()).toThrow(`${file}: not a recognised data file`);
  });

  test.each([
    ['broken JSON', MUTATION, '{', 'not valid JSON'],
    ['two JSON values', MUTATION, '{} {}', 'not valid JSON'],
    ['a byte order mark', MUTATION, '\uFEFF{}', 'not valid JSON'],
    ['the wrong root type', MUTATION, [], 'expected an object'],
    ['a missing key', MUTATION, { runs: [] }, '$.latest: expected a value'],
    [
      'an unknown key',
      MUTATION,
      { latest: null, runs: [], extra: 1 },
      'unknown key "extra"',
    ],
    [
      'a prototype key',
      MUTATION,
      '{"latest":null,"runs":[],"__proto__":{}}',
      'unknown key "__proto__"',
    ],
    [
      'a bad date',
      MUTATION,
      withRun({ ...mutationEntry, date: '5 Jan' }),
      'runs[0].date',
    ],
    [
      'a short SHA',
      MUTATION,
      withRun({ ...mutationEntry, commitSha: 'abc1234' }),
      'runs[0].commitSha',
    ],
    [
      'a percentage over 100',
      MUTATION,
      withRun({ ...mutationEntry, mutationScore: 100.1 }),
      'runs[0].mutationScore',
    ],
    [
      'a numeric string',
      MUTATION,
      withRun({ ...mutationEntry, mutationScore: '50' }),
      'runs[0].mutationScore',
    ],
    [
      'a negative count',
      MUTATION,
      withRun({ ...mutationEntry, killed: -1 }),
      'runs[0].killed',
    ],
    [
      'a fractional count',
      MUTATION,
      withRun({ ...mutationEntry, killed: 1.5 }),
      'runs[0].killed',
    ],
    [
      'an infinite number',
      MUTATION,
      JSON.stringify(withRun(mutationEntry)).replace('55.5', '1e999'),
      'runs[0].mutationScore',
    ],
    [
      'an unknown status',
      'data/eval-history/2026-01-05.json',
      { ...evalDetail, cases: [{ name: 'a', status: 'ok', durationMs: 1 }] },
      'cases[0].status',
    ],
    [
      'an oversized error string',
      'data/eval-history/2026-01-05.json',
      {
        ...evalDetail,
        cases: [{ ...evalDetail.cases[1], error: 'x'.repeat(64_001) }],
      },
      'cases[0].error',
    ],
    [
      'a bad plugin total',
      'data/redteam-history/index.json',
      withRun({ ...redteamEntry, byPlugin: { a: { passed: 1 } } }),
      'byPlugin.a.total',
    ],
    [
      'missing scores',
      'data/lighthouse-history/index.json',
      withRun({ date: '2026-01-05', commitSha: SHA, urlCount: 1 }),
      'runs[0].scores',
    ],
    [
      'a bad fact ID',
      'scripts/brain-manifest.json',
      [{ id: 'nope' }],
      '$[0].id',
    ],
  ])('rejects %s', (_, file, content, reason) => {
    write(dataDir, file, content);
    expect(() => copy()).toThrow(reason);
    expect(() => copy()).toThrow(file);
  });

  test('rejects a file over the size limit', () => {
    write(dataDir, MUTATION, ' '.repeat(256 * 1024 + 1));
    expect(() => copy()).toThrow('larger than');
  });

  test('rejects an artifact over the total size limit', () => {
    const padded = JSON.stringify(evalDetail).padEnd(250 * 1024, ' ');
    for (let day = 10; day < 19; day++) {
      write(dataDir, `data/eval-history/2026-01-${day}.json`, padded);
    }
    expect(() => copy()).toThrow('total exceeds');
  });

  test('writes nothing when any file is rejected', () => {
    write(dataDir, 'data/eval-history/2026-01-05.json', evalDetail);
    write(dataDir, MUTATION, GOOD[MUTATION]);
    write(dataDir, 'scripts/brain-manifest.json', '{}');
    expect(() => copy()).toThrow('brain-manifest');
    expect(readdirSync(repoDir)).toEqual([]);
  });

  test('rejects a directory where the destination file belongs', () => {
    write(dataDir, MUTATION, GOOD[MUTATION]);
    mkdirSync(join(repoDir, MUTATION), { recursive: true });
    expect(() => copy()).toThrow('destination is not a regular file');
  });

  // Junctions need no privileges on Windows; elsewhere the type is ignored.
  test.each(['artifact', 'checkout'])(
    'rejects a symlinked directory in the %s',
    (side) => {
      const outside = join(workDir, 'outside');
      write(outside, 'mutation-score.json', GOOD[MUTATION]);
      const before = readFileSync(join(outside, 'mutation-score.json'));
      if (side === 'checkout') write(dataDir, MUTATION, withRun(mutationEntry));
      const root = side === 'artifact' ? dataDir : repoDir;
      symlinkSync(outside, join(root, 'data'), 'junction');
      expect(() => copy()).toThrow('data: is a symlink');
      expect(readFileSync(join(outside, 'mutation-score.json'))).toEqual(
        before,
      );
    },
  );

  test.for(['artifact', 'checkout'])(
    'rejects a symlinked file in the %s',
    (side, context) => {
      const target = join(workDir, 'target.json');
      write(workDir, 'target.json', GOOD[MUTATION]);
      if (side === 'checkout') write(dataDir, MUTATION, withRun(mutationEntry));
      const link = join(side === 'artifact' ? dataDir : repoDir, MUTATION);
      mkdirSync(dirname(link), { recursive: true });
      try {
        symlinkSync(target, link, 'file');
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException;
        if (process.platform === 'win32' && code === 'EPERM') context.skip();
        throw e;
      }
      expect(() => copy()).toThrow('is a symlink');
      expect(readFileSync(target, 'utf8')).toBe(JSON.stringify(GOOD[MUTATION]));
    },
  );
});

test('escapeAnnotation keeps artifact text on one line', () => {
  expect(escapeAnnotation('50%\r\n::warning::x')).toBe(
    '50%25%0D%0A::warning::x',
  );
});

// Every git call below is isolated from this repo and the machine's config.
function isolatedEnv(extra: Record<string, string> = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  const config = join(workDir, 'gitconfig');
  writeFileSync(config, '');
  return {
    ...env,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'commit.gpgsign',
    GIT_CONFIG_VALUE_0: 'false',
    ...extra,
  };
}

function runScript(
  command: string,
  cwd: string,
  extra: Record<string, string>,
) {
  return spawnSync(process.execPath, [SCRIPT, command], {
    cwd,
    encoding: 'utf8',
    env: isolatedEnv(extra),
  });
}

test('the CLI reports a rejection as one escaped annotation', () => {
  write(workDir, `data/${MUTATION}`, {
    latest: null,
    runs: [],
    '%\n::warning::': 1,
  });
  const result = runScript('copy', repoDir, {
    RUNNER_TEMP: workDir,
    PATHS: MUTATION,
  });
  expect(result.status).toBe(1);
  expect(result.stdout.trimEnd()).toBe(
    `::error::${MUTATION}: $: unknown key "%25%0A::warning::"`,
  );
});

test('the CLI copies from RUNNER_TEMP into the working directory', () => {
  write(workDir, `data/${MUTATION}`, GOOD[MUTATION]);
  const result = runScript('copy', repoDir, {
    RUNNER_TEMP: workDir,
    PATHS: MUTATION,
  });
  expect(result.status).toBe(0);
  expect(existsSync(join(repoDir, MUTATION))).toBe(true);
});

describe('commit and push', { timeout: 60_000 }, () => {
  let remote: string;
  let other: string;
  let checkout: string;

  function git(cwd: string, ...args: string[]) {
    const result = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: isolatedEnv(),
    });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  }

  function commitFile(cwd: string, file: string, content: string) {
    write(cwd, file, content);
    git(cwd, 'add', '--', file);
    git(
      cwd,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      `edit ${file}`,
    );
  }

  const pushElsewhere = (file: string, content: string) => {
    commitFile(other, file, content);
    git(other, 'push', 'origin', 'main');
  };

  const push = () =>
    runScript('push', checkout, {
      PATHS: `${MUTATION} data/absent`,
      MESSAGE: 'chore: data "$(x)"',
    });

  const remoteLog = () => git(remote, 'log', '--format=%s', 'main').split('\n');

  beforeEach(() => {
    remote = join(workDir, 'remote.git');
    other = join(workDir, 'other');
    checkout = join(workDir, 'checkout');
    git(workDir, 'init', '--bare', '--initial-branch=main', remote);
    git(workDir, 'clone', remote, other);
    git(other, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    commitFile(other, 'README.md', 'first');
    pushElsewhere(MUTATION, 'old\n');
    git(workDir, 'clone', '--depth=1', pathToFileURL(remote).href, 'checkout');
    expect(git(checkout, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  test('pushes only the allowed paths under the bot identity', () => {
    write(checkout, MUTATION, 'new\n');
    write(checkout, 'stray.txt', 'x');
    expect(push().status).toBe(0);
    expect(remoteLog()[0]).toMatch(/^chore: data "\$\(x\)" \d{4}-\d{2}-\d{2}$/);
    expect(git(remote, 'log', '-1', '--format=%an <%ae>', 'main')).toBe(
      'github-actions[bot] <github-actions[bot]@users.noreply.github.com>',
    );
    expect(git(remote, 'show', '--name-only', '--format=', 'main')).toBe(
      MUTATION,
    );
  });

  test('does nothing when the data is unchanged', () => {
    const result = push();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No data changes to commit.');
    expect(remoteLog()).toHaveLength(2);
  });

  test('rebases onto an unrelated commit and keeps both', () => {
    pushElsewhere('other.txt', 'one');
    pushElsewhere('other.txt', 'two');
    write(checkout, MUTATION, 'new\n');
    const result = push();
    expect(result.status, result.stdout).toBe(0);
    expect(remoteLog()).toHaveLength(5);
    expect(git(remote, 'show', 'main:other.txt')).toBe('two');
    expect(git(remote, 'show', `main:${MUTATION}`)).toBe('new');
  });

  test('fails on a conflict and leaves the remote alone', () => {
    pushElsewhere(MUTATION, 'theirs\n');
    const tip = git(remote, 'rev-parse', 'main');
    write(checkout, MUTATION, 'ours\n');
    const result = push();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::The data commit conflicts');
    expect(git(remote, 'rev-parse', 'main')).toBe(tip);
    expect(git(checkout, 'status', '--porcelain')).toBe('');
  });

  test('gives up after three pushes to a branch that keeps moving', () => {
    const hook = `#!/bin/sh
unset $(git rev-parse --local-env-vars)
cd "${other.replaceAll('\\', '/')}" || exit 1
git -c user.name=Test -c user.email=test@example.com commit --allow-empty -qm moved
git push -q origin main
`;
    writeFileSync(join(checkout, '.git/hooks/pre-push'), hook, { mode: 0o755 });
    write(checkout, MUTATION, 'new\n');
    const result = push();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Gave up after 3 attempts');
    expect(remoteLog().filter((subject) => subject === 'moved')).toHaveLength(
      3,
    );
  });

  test('fails at once when the push is refused for another reason', () => {
    writeFileSync(join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    write(checkout, MUTATION, 'new\n');
    const result = push();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::git push failed');
    expect(result.stdout).not.toContain('rebasing');
    expect(remoteLog()).toHaveLength(2);
  });
});
