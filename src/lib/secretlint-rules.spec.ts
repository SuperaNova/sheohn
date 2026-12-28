import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { PHONE_LOOKALIKES, PHONE_SAMPLES } from '../../tests/phone-samples';
import { PH_MOBILE_PATTERN } from './phone-pattern';

// Runs the repo's real .secretlintrc.json. Fake keys are assembled at runtime so this
// file itself never matches a pattern.
const REPO_ROOT = resolve(__dirname, '../..');
const SECRETLINT = join(REPO_ROOT, 'node_modules/secretlint/bin/secretlint.js');
const workDir = mkdtempSync(join(tmpdir(), 'secretlint-rules-'));

const filler = (length: number) => 'Ab3x'.repeat(length).slice(0, length);

const LEAKS: Record<string, string> = {
  'a Gemini key': `const key = "${'AI' + 'za'}${filler(35)}";`,
  'a Resend key': `RESEND_API_KEY=${'re' + '_'}${filler(24)}`,
  'an Upstash token assignment': `${'UPSTASH_REDIS_REST' + '_TOKEN'}="${filler(40)}"`,
  'a Vercel bypass secret assignment': `${'VERCEL_AUTOMATION_BYPASS' + '_SECRET'}: ${filler(32)}`,
  ...PHONE_SAMPLES,
};
const CLEAN: Record<string, string> = {
  'an empty env template':
    'UPSTASH_REDIS_REST_TOKEN=\nUPSTASH_VECTOR_REST_URL=\nRESEND_API_KEY=\n',
  'ordinary code that names the variables':
    'const token = process.env.UPSTASH_REDIS_REST_TOKEN;\n',
  ...PHONE_LOOKALIKES,
};

interface SecretlintResult {
  filePath: string;
  messages: unknown[];
}

const fileFor = new Map<string, string>();
let flaggedFiles = new Set<string>();

// One secretlint process for every fixture: a spawn per case outran the test timeout under coverage.
beforeAll(() => {
  Object.entries({ ...LEAKS, ...CLEAN }).forEach(([label, content], i) => {
    const file = join(workDir, `fixture-${i}.txt`);
    writeFileSync(file, content);
    fileFor.set(label, file);
  });

  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [
        SECRETLINT,
        ...fileFor.values(),
        '--secretlintrc',
        join(REPO_ROOT, '.secretlintrc.json'),
        '--format',
        'json',
        '--maskSecrets',
      ],
      { stdio: 'pipe', encoding: 'utf8' },
    );
  } catch (e) {
    // Exit 1 means findings; anything else (e.g. a rule that failed to load) is a broken setup.
    const failure = e as { status?: number; stdout?: string };
    if (failure.status !== 1 || !failure.stdout) throw e;
    output = failure.stdout;
  }

  const results = JSON.parse(output) as SecretlintResult[];
  flaggedFiles = new Set(
    results
      .filter((result) => result.messages.length > 0)
      .map((result) => resolve(result.filePath)),
  );
}, 60_000);

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

const isFlagged = (label: string) =>
  flaggedFiles.has(resolve(fileFor.get(label) ?? ''));

describe('.secretlintrc.json', () => {
  test('carries the same phone pattern as the output guard', () => {
    const config = readFileSync(join(REPO_ROOT, '.secretlintrc.json'), 'utf8');
    expect(config).toContain(JSON.stringify(`/${PH_MOBILE_PATTERN.source}/`));
  });

  test.each(Object.keys(LEAKS))('flags %s', (label) => {
    expect(isFlagged(label)).toBe(true);
  });

  test.each(Object.keys(CLEAN))('passes %s', (label) => {
    expect(isFlagged(label)).toBe(false);
  });
});
