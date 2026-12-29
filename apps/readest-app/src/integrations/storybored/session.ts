import { createSceneGenerationRequestSchema } from '../../../../../../packages/types/dist/scene-generation.js';
import type { StoryBoredPassage, StoryBoredSceneStatus } from './types';

const STORAGE_KEY = 'storybored.scene-panel-session.v3';

function discardLegacySessions(storage: Storage): void {
  storage.removeItem('storybored.scene-panel-session.v1');
  storage.removeItem('storybored.scene-panel-session.v2');
}

const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ACTIVE_STATUSES = new Set<StoryBoredSceneStatus>(['queued', 'prompting', 'generating']);
const RESTORABLE_STATUSES = new Set<StoryBoredSceneStatus>([
  'queued',
  'prompting',
  'generating',
  'completed',
]);

export interface StoryBoredSceneSession {
  version: 3;
  ownerUserId: string;
  bookId: string;
  generationId: string;
  generationStatus: StoryBoredSceneStatus;
  passage: StoryBoredPassage;
  updatedAt: number;
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseSession(value: unknown): StoryBoredSceneSession | null {
  if (!isObject(value)) return null;
  const passage = value['passage'];

  if (
    value['version'] !== 3 ||
    typeof value['ownerUserId'] !== 'string' ||
    value['ownerUserId'].length === 0 ||
    typeof value['bookId'] !== 'string' ||
    typeof value['generationId'] !== 'string' ||
    typeof value['generationStatus'] !== 'string' ||
    typeof value['updatedAt'] !== 'number' ||
    !isObject(passage) ||
    typeof passage['bookId'] !== 'string' ||
    passage['bookId'] !== value['bookId'] ||
    typeof passage['selectedText'] !== 'string' ||
    typeof passage['stylePreset'] !== 'string'
  ) {
    return null;
  }

  const parsed = createSceneGenerationRequestSchema.safeParse(passage);
  if (!parsed.success) return null;
  return {
    version: 3,
    ownerUserId: value['ownerUserId'],
    bookId: value['bookId'],
    generationId: value['generationId'],
    generationStatus: value['generationStatus'] as StoryBoredSceneStatus,
    passage: {
      ...parsed.data,
      ...(typeof passage['bookTitle'] === 'string' ? { bookTitle: passage['bookTitle'] } : {}),
    },
    updatedAt: value['updatedAt'],
  };
}

export function isStoryBoredSceneActive(status: StoryBoredSceneStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function writeStoryBoredSceneSession(
  session: Omit<StoryBoredSceneSession, 'version'>,
): void {
  const storage = getStorage();
  if (!storage) return;

  try {
    discardLegacySessions(storage);
    const safeSession = parseSession({ ...session, version: 3 });
    if (safeSession) storage.setItem(STORAGE_KEY, JSON.stringify(safeSession));
    else storage.removeItem(STORAGE_KEY);
  } catch {}
}

export function readStoryBoredSceneSession(input: {
  ownerUserId: string;
  bookId?: string;
}): StoryBoredSceneSession | null {
  const storage = getStorage();
  if (!storage) return null;

  try {
    discardLegacySessions(storage);
    if (!input.ownerUserId) return null;

    const session = parseSession(JSON.parse(storage.getItem(STORAGE_KEY) || 'null'));
    if (!session) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }

    const isExpired = Date.now() - session.updatedAt > SESSION_MAX_AGE_MS;
    const isWrongOwner = session.ownerUserId !== input.ownerUserId;
    const isWrongBook = input.bookId !== undefined && session.bookId !== input.bookId;
    if (
      isExpired ||
      isWrongOwner ||
      isWrongBook ||
      !RESTORABLE_STATUSES.has(session.generationStatus)
    ) {
      return null;
    }

    return session;
  } catch {
    return null;
  }
}

export function clearStoryBoredSceneSession(generationId?: string): void {
  const storage = getStorage();
  if (!storage) return;

  try {
    discardLegacySessions(storage);
    const session = parseSession(JSON.parse(storage.getItem(STORAGE_KEY) || 'null'));
    if (generationId && session?.generationId !== generationId) return;
    storage.removeItem(STORAGE_KEY);
  } catch {}
}
