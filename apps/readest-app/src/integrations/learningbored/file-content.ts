import { Sha256 } from '@aws-crypto/sha256-js';
import { UPLOAD_CHUNK_BYTES } from '@learningbored/sdk';

// Use the same bounded slices for import and upload, including the final partial chunk.
export async function fileSha256(file: File): Promise<string> {
  const hash = new Sha256();
  for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
    hash.update(
      new Uint8Array(await file.slice(offset, offset + UPLOAD_CHUNK_BYTES).arrayBuffer()),
    );
  }
  return Array.from(hash.digestSync(), (value) => value.toString(16).padStart(2, '0')).join('');
}
