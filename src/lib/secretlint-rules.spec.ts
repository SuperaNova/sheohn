import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

// Runs the repo's real .secretlintrc.json. Fake keys are assembled at runtime so this
// file itself never matches a pattern.
const REPO_ROOT = resolve(__dirname, '../..');
const SECRETLINT = join(REPO_ROOT, 'node_modules/secretlint/bin/secretlint.js');
const workDir = mkdtempSync(join(tmpdir(), 'secretlint-rules-'));

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

function isFlagged(name: string, content: string): boolean {
  const file = join(workDir, name);
  writeFileSync(file, content);
  try {
    execFileSync(
      process.execPath,
      [
        SECRETLINT,
        file,
        '--secretlintrc',
        join(REPO_ROOT, '.secretlintrc.json'),
      ],
      { stdio: 'pipe' },
    );
    return false;
  } catch (e) {
    // Exit 1 means findings; anything else (e.g. a rule that failed to load) is a broken setup.
    if ((e as { status?: number }).status === 1) return true;
    throw e;
  }
}

const filler = (length: number) => 'Ab3x'.repeat(length).slice(0, length);

describe('.secretlintrc.json', () => {
  test.each([
    ['a Gemini key', `const key = "${'AI' + 'za'}${filler(35)}";`],
    ['a Resend key', `RESEND_API_KEY=${'re' + '_'}${filler(24)}`],
    [
      'an Upstash token assignment',
      `${'UPSTASH_REDIS_REST' + '_TOKEN'}="${filler(40)}"`,
    ],
    [
      'a Vercel bypass secret assignment',
      `${'VERCEL_AUTOMATION_BYPASS' + '_SECRET'}: ${filler(32)}`,
    ],
  ])('flags %s', (_label, content) => {
    expect(isFlagged('leak.txt', content)).toBe(true);
  });

  test('passes an empty env template', () => {
    expect(
      isFlagged(
        'template.env',
        'UPSTASH_REDIS_REST_TOKEN=\nUPSTASH_VECTOR_REST_URL=\nRESEND_API_KEY=\n',
      ),
    ).toBe(false);
  });

  test('passes ordinary code that names the variables', () => {
    expect(
      isFlagged(
        'clean.ts',
        'const token = process.env.UPSTASH_REDIS_REST_TOKEN;\n',
      ),
    ).toBe(false);
  });
});
