// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('./check-web-output.mjs', import.meta.url));

function scan(source, check = 'lookbehind-regex') {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'readest-output-'));
  try {
    const chunks = join(temp.path, '.next/static/chunks');
    mkdirSync(chunks, { recursive: true });
    writeFileSync(join(chunks, 'bundle.js'), source);
    return spawnSync(process.execPath, [script, check], { cwd: temp.path, encoding: 'utf8' });
  } finally {
    temp.remove();
  }
}

it('ignores a marked-style pattern string after a regex containing a quote', () => {
  const result = scan('const quote = /["]/; const pattern = "(?<!x)www";');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('No lookbehind regular expressions');
});

it('still catches lookbehind after a quoted character class and inside interpolation', () => {
  const result = scan(
    `const quote = /["]/; const a = /(?<!x)y/; const b = \`x\${/(?<=a)b/.test(s)}\`;`,
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Matches: 2.');
});

it('ignores comment, template, escaped and character-class text', () => {
  const result = scan('// (?<=a)\nconst a = `(?<!x)`; const b = /[(?<=]/; const c = /\\(?<!y/;');
  expect(result.status).toBe(0);
});

it('rejects unparsable candidate chunks instead of reporting a clean scan', () => {
  const result = scan('const broken = ; const text = "(?<!x)";');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('bundle.js');
});

it('counts optional chains only in executable JavaScript', () => {
  const result = scan(
    'const a = "a?.b"; const b = x?.3:4; const c = y?.z?.();',
    'optional-chaining',
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Matches: 2.');
});
