const READER_CLOUD_BOOK_PREFIX = 'Readest/Books/';
const READER_BOOK_HASH = /^[0-9a-f]{32}$/u;
const CANONICAL_SUPABASE_SUBJECT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;
const MAX_READER_FILE_KEY_BYTES = 1024;

function bytesToBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function assertSafeLeafEncoding(leaf: string): void {
  let decoded = leaf;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      // A literal, malformed percent sequence is harmless after base64url encoding.
      return;
    }
    if (next === decoded) return;
    if (
      next === '.' ||
      next === '..' ||
      next.includes('/') ||
      next.includes('\\') ||
      CONTROL_CHARACTER.test(next)
    ) {
      throw new Error('Invalid permanent Reader upload path.');
    }
    decoded = next;
  }
}

export function encodeReaderPermanentStorageName(relativePath: string): string {
  if (
    !relativePath.startsWith(READER_CLOUD_BOOK_PREFIX) ||
    relativePath.includes('\\') ||
    CONTROL_CHARACTER.test(relativePath)
  ) {
    throw new Error('Invalid permanent Reader upload path.');
  }

  const segments = relativePath.slice(READER_CLOUD_BOOK_PREFIX.length).split('/');
  const [first, nestedLeaf] = segments;
  const leaf = nestedLeaf ?? first;
  const hasBookDirectory = segments.length === 2 && READER_BOOK_HASH.test(first ?? '');
  if ((segments.length !== 1 && !hasBookDirectory) || !leaf || leaf === '.' || leaf === '..') {
    throw new Error('Invalid permanent Reader upload path.');
  }
  assertSafeLeafEncoding(leaf);

  return bytesToBase64Url(relativePath);
}

export function buildReaderPermanentStorageKey(userId: string, relativePath: string): string {
  if (!CANONICAL_SUPABASE_SUBJECT.test(userId)) {
    throw new Error('Invalid Reader storage owner.');
  }
  // This opaque one-segment mapping is private-beta-only. LearningBored's Reader authority was fresh
  // before invitations opened, so there are no legacy object keys to migrate; upstream Readest keeps
  // its inherited path layout in the inactive-policy branch.
  const fileKey = `${userId.toLowerCase()}/${encodeReaderPermanentStorageName(relativePath)}`;
  if (new TextEncoder().encode(fileKey).byteLength > MAX_READER_FILE_KEY_BYTES) {
    throw new Error('Invalid permanent Reader upload path.');
  }
  return fileKey;
}

// Only complete base64 digits of the ASCII directory are independent of the filename.
// Always decode and verify the actual hash before acting on a candidate.
export function readerBookFilePrefix(owner: string, hash: string): string {
  if (!CANONICAL_SUPABASE_SUBJECT.test(owner) || !READER_BOOK_HASH.test(hash)) {
    throw new Error('Invalid Reader book directory.');
  }
  const directory = `${READER_CLOUD_BOOK_PREFIX}${hash}/`;
  return `${owner.toLowerCase()}/${bytesToBase64Url(directory).slice(0, Math.floor((directory.length * 8) / 6))}`;
}

// Use the original key for storage operations. Decode only canonical keys
// belonging to this inventory, for presentation and book/cover classification.
export function readerPermanentFile(owner: string, key: string) {
  if (key.length > MAX_READER_FILE_KEY_BYTES || !key.startsWith(owner.toLowerCase() + '/')) {
    return null;
  }
  try {
    const encoded = key
      .slice(owner.length + 1)
      .replaceAll('-', '+')
      .replaceAll('_', '/');
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    const path = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (buildReaderPermanentStorageKey(owner, path) !== key) return null;
    const parts = path.slice(READER_CLOUD_BOOK_PREFIX.length).split('/');
    return { name: parts.at(-1)!, hash: parts.length === 2 ? parts[0] : undefined };
  } catch {
    return null;
  }
}

export function readerPermanentFileName(owner: string, key: string): string | null {
  return readerPermanentFile(owner, key)?.name ?? null;
}

// Separate imports of identical bytes can have different names on different devices.
// Only book downloads may follow another filename, never a cover or a deletion.
export function readerBookAlias(owner: string, key: string) {
  const file = readerPermanentFile(owner, key);
  if (!file?.hash || file.name.toLowerCase() === 'cover.png') return null;
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || dot === file.name.length - 1) return null;
  return { bookHash: file.hash, fileExtension: file.name.slice(dot + 1).toLowerCase() };
}
