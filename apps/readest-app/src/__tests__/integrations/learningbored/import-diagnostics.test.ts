import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { parseOpenWithFiles } from '@/helpers/openWith';
import {
  getPrivateImportFailure,
  logImportDetails,
} from '@/integrations/learningbored/presentation/import-privacy';

vi.mock('@/services/environment', () => ({ isWebAppPlatform: () => false, hasCli: () => false }));
vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: async () => ['file:///private-title.pdf', 'https://example.invalid/private-source'],
}));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('opens a private file without logging the intent, path or skipped URLs', async () => {
  expect(await parseOpenWithFiles(null)).toEqual(['/private-title.pdf']);
  expect(console.log).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});

it('keeps detailed import diagnostics only in the ordinary Reader profile', () => {
  const error = new Error('private parser details');
  const fail = () =>
    logImportDetails('error', 'Failed to import book:', 'private-title.pdf', error);
  fail();
  expect(console.error).not.toHaveBeenCalled();
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
  fail();
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    'Failed to import book:',
    'private-title.pdf',
    error,
  );
});

it('keeps actionable removal guidance without echoing private file or parser data', () => {
  const pending = 'Finish removing this book in the transfer queue before importing it again.';
  const raw = new Error('Failed to parse /private-title.pdf, private parser details');
  const storage = getPrivateImportFailure(new Error('Could not save the Reader library.'));
  expect(storage).toMatch(/device storage.*reopen/i);
  expect(getPrivateImportFailure(raw, storage)).toBe(storage);
  expect(getPrivateImportFailure(new Error(pending), storage)).toBe(pending);
  expect(getPrivateImportFailure(raw)).toBe(
    'The book could not be imported. Check the file and try again.',
  );
  const notice = getPrivateImportFailure(new Error(pending), getPrivateImportFailure(raw));
  expect(notice).toBe(pending);
  expect(getPrivateImportFailure(raw, notice)).toBe(pending);
  expect(getPrivateImportFailure(raw, raw.message)).not.toContain('private-title.pdf');
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
  expect(getPrivateImportFailure(raw)).toBeNull();
});

it('clears loading on every batch exit and waits for durable private imports before upload', () => {
  const page = readFileSync(resolve(import.meta.dirname, '../../../app/library/page.tsx'), 'utf8');
  const batch = page.slice(
    page.indexOf('const importBooks ='),
    page.indexOf('const updateBookTransferProgress ='),
  );
  expect(batch).toMatch(
    /try \{\s+await importConfirmedFiles\([^]*?finally \{\s+setLoading\(false\)/u,
  );
  expect(batch).toMatch(
    /const book = await appService\?\.importBook\([^]*?if \(!book\) return null;[^]*?transferManager\.queueAutoUpload/u,
  );
  expect(batch).toMatch(/if \(!atomicImport && successfulImports\.length > 0\)/u);
  expect(batch).toMatch(
    /await publishImportBatch\([^]*?batch\.map\(processFile\)[^]*?transferManager\.queueAutoUpload/u,
  );
  const open = page.slice(
    page.indexOf('const processOpenWithFiles ='),
    page.indexOf('const handleOpenLastBooks ='),
  );
  expect(open).toMatch(
    /setLibrary\(libraryBooks\)[^]*?queueIndexedImports\([^]*?transferManager\.queueAutoUpload/u,
  );
});

it.each([
  ['page.tsx', 'const processOpenWithFiles =', 'const handleShowOPDSDialog ='],
  ['page.tsx', 'const importBooks =', 'const updateBookTransferProgress ='],
  ['components/Bookshelf.tsx', 'if (importBookUrl && appService)', '[importBookUrl, appService]'],
])('guards all detailed diagnostics for %s %s', (file, start, end) => {
  const source = readFileSync(resolve(import.meta.dirname, '../../../app/library', file), 'utf8');
  const importPath = source.slice(source.indexOf(start), source.indexOf(end));
  expect(importPath).toContain('importBook(');
  expect(importPath).not.toContain('console.');
  expect(importPath).toContain('getPrivateImportFailure(');
});
