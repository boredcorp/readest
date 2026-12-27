import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackupWindow, setBackupDialogVisible } from '@/app/library/components/BackupWindow';
import { restoreFromBackupZip, saveBackupFile } from '@/services/backupService';

vi.mock('@/services/backupService', () => ({
  restoreFromBackupZip: vi.fn(),
  saveBackupFile: vi.fn(),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ id, children }: { id: string; children: ReactNode }) => <div id={id}>{children}</div>,
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation:
    () =>
    (message: string, values: Record<string, number> = {}) =>
      message.replace(/\{\{(\w+)\}\}/gu, (_, key) => String(values[key])),
}));
const setLibrary = vi.fn();
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: () => ({ setLibrary }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { ask: async () => true, loadLibraryBooks: async () => [{ hash: 'completed' }] },
  }),
}));
vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: async () => ({ files: [{ file: new Blob() }] }) }),
}));

beforeEach(() => {
  setLibrary.mockClear();
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  render(<BackupWindow onPullLibrary={vi.fn()} />);
  act(() => setBackupDialogVisible(true));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('explains skipped books without claiming a complete restore', async () => {
  vi.mocked(restoreFromBackupZip).mockResolvedValueOnce({
    booksAdded: 0,
    booksUpdated: 0,
    booksSkipped: 2,
  });
  fireEvent.click(screen.getByText('Restore Library'));
  expect(await screen.findByText(/2 books skipped/iu)).toBeTruthy();
  expect(screen.getByText(/missing or empty files/iu)).toBeTruthy();
  expect(screen.getByText(/different local copy/iu)).toBeTruthy();
  expect(screen.queryByText('Restore completed successfully!')).toBeNull();
});

it('refreshes locally committed books even when the next book cannot be restored', async () => {
  vi.mocked(restoreFromBackupZip).mockRejectedValueOnce(new Error('Invalid book configuration.'));
  fireEvent.click(screen.getByText('Restore Library'));
  expect(await screen.findByText('Operation failed')).toBeTruthy();
  expect(setLibrary).toHaveBeenCalledExactlyOnceWith([{ hash: 'completed' }]);
});

it('explains which private copies can be restored before export', () => {
  expect(screen.getByText(/download cloud-only books/iu)).toBeTruthy();
});

it.each(['Restore Library', 'Backup Library'])('redacts private errors in %s', async (action) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const operation = action === 'Backup Library' ? saveBackupFile : restoreFromBackupZip;
  vi.mocked(operation).mockRejectedValueOnce(new Error('Hidden.epub'));
  fireEvent.click(screen.getByText(action));
  expect(await screen.findByText('Operation failed')).toBeTruthy();
  expect(screen.queryByText(/Hidden.epub/u)).toBeNull();
  expect(log.mock.calls.flat().map(String).join()).not.toContain('Hidden.epub');
});
