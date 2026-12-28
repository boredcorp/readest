import { readdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import ts from 'typescript';

const rootDir = process.cwd();

const collectFiles = async (relativeDirectories, extensions) => {
  const files = [];

  const visit = async (directory) => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        return;
      }
      throw error;
    }

    for (const entry of entries) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile() && extensions.has(extname(entry.name))) {
        files.push(path);
      }
    }
  };

  for (const relativeDirectory of relativeDirectories) {
    await visit(resolve(rootDir, relativeDirectory));
  }

  return files;
};

const countMatches = async (files, pattern) => {
  let count = 0;
  for (const file of files) {
    const contents = await readFile(file, 'utf8');
    count += contents.match(pattern)?.length ?? 0;
  }
  return count;
};

// A quote inside a regex can desynchronize a hand-written JavaScript lexer.
// Parse only candidate chunks, then inspect regex literals without executing them.
const countLookbehinds = (literal) => {
  const end = literal.lastIndexOf('/');
  const unicodeSets = literal.slice(end + 1).includes('v');
  let classDepth = 0;
  let count = 0;

  for (let i = 1; i < end; i += 1) {
    if (literal[i] === '\\') {
      i += 1;
    } else if (literal[i] === '[' && (!classDepth || unicodeSets)) {
      classDepth += 1;
    } else if (literal[i] === ']' && classDepth) {
      classDepth -= 1;
    } else if (!classDepth && (literal.startsWith('(?<=', i) || literal.startsWith('(?<!', i))) {
      count += 1;
    }
  }

  return count;
};

const countSyntaxMatches = async (files, candidates, countNode) => {
  let count = 0;
  for (const file of files) {
    const contents = await readFile(file, 'utf8');
    if (!candidates.some((token) => contents.includes(token))) continue;

    const source = ts.createSourceFile(
      file,
      contents,
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.JS,
    );
    if (source.parseDiagnostics.length) {
      const problem = source.parseDiagnostics[0];
      throw new Error(
        `Cannot parse ${file} at ${problem.start}: ${ts.flattenDiagnosticMessageText(problem.messageText, '\n')}`,
      );
    }

    const visit = (node) => {
      count += countNode(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return count;
};

const assertFilesFound = (files, label) => {
  if (files.length === 0) {
    throw new Error(`No ${label} files found. Run the required build or asset setup first.`);
  }
};

const checks = {
  async translations() {
    const files = await collectFiles(['public/locales'], new Set(['.json']));
    assertFilesFound(files, 'translation');
    const count = await countMatches(files, /__STRING_NOT_TRANSLATED__/g);
    return {
      count,
      passMessage: 'All strings translated.',
      failMessage: 'Untranslated strings found in public/locales.',
    };
  },
  async 'optional-chaining'() {
    const files = await collectFiles(
      ['.next/static/chunks', 'out/_next/static/chunks'],
      new Set(['.js', '.mjs']),
    );
    assertFilesFound(files, 'built JavaScript');
    const count = await countSyntaxMatches(files, ['?.'], (node) =>
      ts.isOptionalChain(node) && node.questionDotToken ? 1 : 0,
    );
    return {
      count,
      passMessage: 'No optional chaining found in web output.',
      failMessage: 'Optional chaining found in web output.',
    };
  },
  async 'lookbehind-regex'() {
    const files = await collectFiles(
      ['.next/static/chunks', 'out/_next/static/chunks'],
      new Set(['.js', '.mjs']),
    );
    assertFilesFound(files, 'built JavaScript');
    const count = await countSyntaxMatches(files, ['(?<=', '(?<!'], (node) =>
      ts.isRegularExpressionLiteral(node) ? countLookbehinds(node.text) : 0,
    );
    return {
      count,
      passMessage: 'No lookbehind regular expressions found in web output.',
      failMessage: 'Lookbehind regular expressions found in web output.',
    };
  },
};

const checkName = process.argv[2];
const check = checks[checkName];

if (!check) {
  console.error(`Unknown web-output check: ${checkName ?? '(missing)'}`);
  process.exit(2);
}

const result = await check();
if (result.count > 0) {
  console.error(`${result.failMessage} Matches: ${result.count}.`);
  process.exit(1);
}

console.log(result.passMessage);
