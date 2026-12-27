export function decodeBookJson(data: Uint8Array | ArrayBuffer | string, config: boolean): string {
  try {
    const text =
      typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    if (
      config &&
      'progress' in value &&
      value.progress != null &&
      (!Array.isArray(value.progress) ||
        value.progress.length !== 2 ||
        !value.progress.every(Number.isFinite))
    )
      throw new Error();
    if (
      config &&
      'booknotes' in value &&
      (!Array.isArray(value.booknotes) ||
        !value.booknotes.every(
          (note: unknown) =>
            note && typeof note === 'object' && 'id' in note && typeof note.id === 'string',
        ))
    )
      throw new Error();
    return text;
  } catch {
    throw new Error(config ? 'Invalid book configuration.' : 'Invalid book navigation.');
  }
}
