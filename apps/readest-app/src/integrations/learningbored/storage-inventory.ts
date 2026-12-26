import type { FileRecord, ListFilesParams, ListFilesResponse } from '@/libs/storage';
import { readerPermanentFileName } from './permanent-storage-key';
import { requireTransferOwner } from './transfer-account';

// Decode only entries for the active account. Keep the search term off the URL
// and order whole groups by the same name, size and date as the collapsed inventory.
export async function listInventoryByName(
  owner: string,
  params: ListFilesParams,
  readPage: (params: ListFilesParams, owner: string) => Promise<ListFilesResponse>,
): Promise<ListFilesResponse> {
  const { page = 1, pageSize = 50, sortBy = 'created_at', sortOrder = 'desc' } = params;
  const search = params.search?.trim().normalize().toLowerCase();
  const files = new Map<string, FileRecord>();
  // The endpoint expands each page with related files, so groups can overlap.
  // Read in unique key order and bound the scan to the original page count.
  let pages = 1;
  for (let index = 1; index <= pages; index++) {
    requireTransferOwner(owner);
    const response = await readPage(
      {
        page: index,
        pageSize: 100,
        sortBy: 'file_key',
        sortOrder: 'asc',
        bookHash: params.bookHash,
      },
      owner,
    );
    requireTransferOwner(owner);
    if (index === 1) pages = response.totalPages;
    for (const file of response.files) files.set(file.file_key, file);
    if (files.size >= response.total || !response.files.length) break;
  }

  const groups = new Map<string, Array<{ file: FileRecord; name: string }>>();
  for (const file of files.values()) {
    const name = readerPermanentFileName(owner, file.file_key);
    if (!name) continue;
    const hash = file.book_hash ?? file.file_key;
    const group = groups.get(hash) ?? [];
    group.push({ file, name });
    groups.set(hash, group);
  }

  const matches = [...groups.values()]
    .filter(
      (group) =>
        !search || group.some(({ name }) => name.normalize().toLowerCase().includes(search)),
    )
    .map((group) => {
      const main = group.find(({ name }) => name.toLowerCase() !== 'cover.png') ?? group[0]!;
      const size = group.reduce((sum, { file }) => sum + file.file_size, 0);
      return { group, main, size };
    });
  const direction = sortOrder === 'asc' ? 1 : -1;
  matches.sort((a, b) => {
    if (sortBy === 'file_key') return direction * a.main.name.localeCompare(b.main.name);
    if (sortBy === 'file_size') return direction * (a.size - b.size);
    return direction * (a.main.file[sortBy] ?? '').localeCompare(b.main.file[sortBy] ?? '');
  });

  const start = (page - 1) * pageSize;
  return {
    files: matches
      .slice(start, start + pageSize)
      .flatMap(({ group }) => group.map(({ file }) => file)),
    total: matches.length,
    page,
    pageSize,
    totalPages: Math.ceil(matches.length / pageSize),
  };
}
