'use client';

import clsx from 'clsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  History as HistoryIcon,
  ImageOff,
  ImagePlus,
  RefreshCcw,
  Send,
  Sparkle,
  BookOpen,
  Check,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';

import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { MarketplaceScenePackSummary } from '@/types/book';
import { createStoryBoredReaderClient, isStoryBoredReaderEnabled } from './client';
import StoryBoredSceneComposer from './StoryBoredSceneComposer';
import atlas from './StoryBoredScene.module.css';
import { StoryBoredLogoMarkIcon } from './StoryBoredLogo';
import {
  buildStoryBoredFeedbackPayload,
  isStoryBoredFeedbackDraftReady,
  type StoryBoredFeedbackDraft,
} from './feedback';
import {
  getStoryBoredSceneHistory,
  isStoryBoredSceneImageExpired,
  isStoryBoredSceneImageUrlExpired,
  type StoryBoredSceneHistory,
} from './history';
import {
  clearStoryBoredSceneSession,
  isStoryBoredSceneActive,
  writeStoryBoredSceneSession,
} from './session';
import type {
  StoryBoredFeedbackCategory,
  StoryBoredPassage,
  StoryBoredOwnedLibraryScenePack,
  StoryBoredSceneGeneration,
  StoryBoredSceneStatus,
  StoryBoredStylePreset,
} from './types';

const ACTIVE_STATUSES = new Set<StoryBoredSceneStatus>(['queued', 'prompting', 'generating']);
const RETRYABLE_STATUSES = new Set<StoryBoredSceneStatus>(['failed', 'cancelled']);
const MAX_CONSECUTIVE_IMAGE_REFRESHES = 2;

const FEEDBACK_CATEGORY_OPTIONS: Array<{ value: StoryBoredFeedbackCategory; label: string }> = [
  { value: 'matched-scene', label: 'Matched scene' },
  { value: 'wrong-scene', label: 'Wrong scene' },
  { value: 'style-mismatch', label: 'Style mismatch' },
  { value: 'low-quality', label: 'Low quality' },
  { value: 'unsafe-or-inappropriate', label: 'Unsafe' },
  { value: 'other', label: 'Other' },
];

const DEFAULT_FEEDBACK_DRAFT: StoryBoredFeedbackDraft = {
  rating: 4,
  matchedScene: null,
  category: '',
  comment: '',
};

interface StoryBoredScenePanelProps {
  isOpen: boolean;
  bookId?: string;
  marketplaceLibraryItemId?: string;
  marketplaceScenePack?: MarketplaceScenePackSummary;
  passage: StoryBoredPassage | null;
  generationId?: string | null;
  onGenerationChange?: (generation: StoryBoredSceneGeneration | null) => void;
  onHistoryChange?: (hasScenes: boolean, discoveryFailed?: boolean) => void;
  onClose: () => void;
}

type StoryBoredIncludedScenePack = NonNullable<StoryBoredOwnedLibraryScenePack['scenePack']>;

const EMPTY_SCENE_HISTORY: StoryBoredSceneHistory = {
  latestActive: null,
  completed: [],
  items: [],
};

function getStatusLabel(status?: StoryBoredSceneStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'prompting':
      return 'Building prompt';
    case 'generating':
      return 'Generating';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return 'Ready';
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'StoryBored request failed.';
}

function clearGenerationAttemptKeys(attempts: Set<string>, generationId: string): void {
  const prefix = `${generationId}:`;
  for (const attempt of attempts) {
    if (attempt.startsWith(prefix)) attempts.delete(attempt);
  }
}

function isIncludedSceneImageExpired(expiresAt?: string): boolean {
  if (!expiresAt) return false;
  const expiration = Date.parse(expiresAt);
  return Number.isFinite(expiration) && expiration <= Date.now();
}

type PanelClient = Pick<
  ReturnType<typeof createStoryBoredReaderClient>,
  | 'createSceneGeneration'
  | 'getSceneGeneration'
  | 'listBookSceneGenerations'
  | 'cancelSceneGeneration'
  | 'retrySceneGeneration'
  | 'submitFeedback'
  | 'getOwnedLibraryScenePack'
>;
type PanelConnection =
  | { mode: 'demo'; client: PanelClient }
  | {
      mode: 'account';
      client: PanelClient;
      isReady: boolean;
      userId: string | null;
      sessionKey: string | null;
    };

const LOCAL_SAMPLE = Symbol('local sample');

function StoryBoredScenePanel(props: StoryBoredScenePanelProps) {
  const { isReady, token, user } = useAuth();
  const client = useMemo(
    () => createStoryBoredReaderClient(token ? { accessToken: token } : {}),
    [token],
  );
  return (
    <ScenePanelContent
      {...props}
      connection={{
        mode: 'account',
        client,
        isReady,
        userId: user?.id ?? null,
        sessionKey: token ?? null,
      }}
    />
  );
}

export const ScenePanelContent: React.FC<
  StoryBoredScenePanelProps & {
    connection: PanelConnection;
    onNewPreview?: () => void;
  }
> = ({
  connection,
  onNewPreview,
  isOpen,
  bookId,
  marketplaceLibraryItemId,
  marketplaceScenePack,
  passage,
  generationId,
  onGenerationChange,
  onHistoryChange,
  onClose,
}) => {
  const _ = useTranslation();
  const feedbackId = React.useId();
  const costId = React.useId();
  const disclosureId = React.useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const historyRef = useRef<HTMLHeadingElement>(null);
  const { client } = connection;
  const demo = connection.mode === 'demo';
  const isReady = demo || connection.isReady;
  // A symbol distinguishes local work from account changes without creating a credential.
  const sessionKey = demo ? LOCAL_SAMPLE : connection.sessionKey;
  const userId = demo ? 'local-demo' : connection.userId;
  const [prompt, setPrompt] = useState('');
  const [stylePreset, setStylePreset] = useState<StoryBoredStylePreset>('cinematic-literary');
  const [generation, setGeneration] = useState<StoryBoredSceneGeneration | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFeedbackSubmitting, setIsFeedbackSubmitting] = useState(false);
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);
  const [feedbackDraft, setFeedbackDraft] =
    useState<StoryBoredFeedbackDraft>(DEFAULT_FEEDBACK_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const [sceneHistory, setSceneHistory] = useState<StoryBoredSceneHistory>(EMPTY_SCENE_HISTORY);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [selectingHistoryId, setSelectingHistoryId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [unavailableImageIds, setUnavailableImageIds] = useState<Set<string>>(() => new Set());
  const [unavailableThumbnailIds, setUnavailableThumbnailIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [includedScenePack, setIncludedScenePack] = useState<StoryBoredIncludedScenePack>();
  const [isIncludedScenesLoading, setIsIncludedScenesLoading] = useState(false);
  const [includedScenesError, setIncludedScenesError] = useState<string | null>(null);
  const [unavailableIncludedSceneImageIds, setUnavailableIncludedSceneImageIds] = useState<
    Set<string>
  >(() => new Set());
  const [includedSceneImageEpoch, setIncludedSceneImageEpoch] = useState(0);
  const authEpochRef = useRef({ isReady, sessionKey, userId, version: 0 });
  const authSessionEpochRef = useRef({
    hasSession: Boolean(isReady && sessionKey && userId),
    userId,
    version: 0,
  });
  const resolvedAuthRef = useRef<{ isReady: boolean; userId: string | null }>({
    isReady: false,
    userId: null,
  });
  const generationOwnerRef = useRef<string | null>(userId);
  const generationPassageKeyRef = useRef<string | null>(null);
  const currentGenerationIdRef = useRef<string | null>(generation?.id ?? null);
  currentGenerationIdRef.current = generation?.id ?? null;
  const rejectedGenerationIdRef = useRef<string | null>(null);
  const historyRequestVersionRef = useRef(0);
  const historySelectionVersionRef = useRef(0);
  const imageRefreshAttemptedRef = useRef<Set<string>>(new Set());
  const thumbnailRefreshAttemptedRef = useRef<Set<string>>(new Set());
  const imageRefreshCountRef = useRef<Map<string, number>>(new Map());
  const thumbnailRefreshCountRef = useRef<Map<string, number>>(new Map());
  const includedScenesRequestVersionRef = useRef(0);
  const includedScenesRefreshAttemptedRef = useRef<Set<string>>(new Set());

  if (
    authEpochRef.current.isReady !== isReady ||
    authEpochRef.current.sessionKey !== sessionKey ||
    authEpochRef.current.userId !== userId
  ) {
    authEpochRef.current = {
      isReady,
      sessionKey,
      userId,
      version: authEpochRef.current.version + 1,
    };
  }
  const authEpoch = authEpochRef.current.version;
  const hasAuthSession = Boolean(isReady && sessionKey && userId);
  const previousAuthSession = authSessionEpochRef.current;
  if (
    previousAuthSession.userId !== userId ||
    (previousAuthSession.hasSession && !hasAuthSession)
  ) {
    authSessionEpochRef.current = {
      hasSession: hasAuthSession,
      userId,
      version: previousAuthSession.version + 1,
    };
  } else if (previousAuthSession.hasSession !== hasAuthSession) {
    authSessionEpochRef.current = {
      ...previousAuthSession,
      hasSession: hasAuthSession,
    };
  }
  const authSessionEpoch = authSessionEpochRef.current.version;
  const isCurrentAuthEpoch = useCallback((epoch: number) => {
    const current = authEpochRef.current;
    return (
      current.version === epoch &&
      current.isReady &&
      Boolean(current.sessionKey) &&
      Boolean(current.userId)
    );
  }, []);
  const isCurrentAuthSessionEpoch = useCallback((epoch: number, ownerUserId: string) => {
    const current = authSessionEpochRef.current;
    return current.version === epoch && current.hasSession && current.userId === ownerUserId;
  }, []);

  const passageKey = useMemo(
    () =>
      passage
        ? JSON.stringify([
            passage.bookId,
            passage.selectedText,
            passage.surroundingContext,
            passage.chapter,
            passage.location,
          ])
        : '',
    [passage],
  );
  const readerIntentEpochRef = useRef({
    passageKey,
    generationId: generationId ?? null,
    version: 0,
  });
  if (
    readerIntentEpochRef.current.passageKey !== passageKey ||
    readerIntentEpochRef.current.generationId !== (generationId ?? null)
  ) {
    readerIntentEpochRef.current = {
      passageKey,
      generationId: generationId ?? null,
      version: readerIntentEpochRef.current.version + 1,
    };
  }
  const readerIntentEpoch = readerIntentEpochRef.current.version;
  const currentPassageKeyRef = useRef(passageKey);
  currentPassageKeyRef.current = passageKey;
  const resolvedBookId = bookId ?? passage?.bookId ?? null;
  const currentBookIdRef = useRef(resolvedBookId);
  currentBookIdRef.current = resolvedBookId;
  const marketplaceScenePackId = marketplaceScenePack?.id;
  const includedScenesScopeKey = JSON.stringify([
    userId,
    resolvedBookId,
    marketplaceLibraryItemId ?? null,
    marketplaceScenePack?.id ?? null,
    marketplaceScenePack?.version ?? null,
    marketplaceScenePack?.sceneCount ?? null,
  ]);
  const currentIncludedScenesScopeRef = useRef(includedScenesScopeKey);
  currentIncludedScenesScopeRef.current = includedScenesScopeKey;
  const generationMatchesPassage =
    generationPassageKeyRef.current === null ||
    (Boolean(passage) && generationPassageKeyRef.current === passageKey);
  const visibleGeneration =
    isReady &&
    sessionKey &&
    userId &&
    resolvedBookId &&
    generation &&
    generationOwnerRef.current === userId &&
    generationMatchesPassage &&
    generation.bookId === resolvedBookId &&
    (!generationId || generation.id === generationId)
      ? generation
      : null;
  const isActive = visibleGeneration ? ACTIVE_STATUSES.has(visibleGeneration.status) : false;
  const needsSelection = Boolean(
    visibleGeneration?.requiresReselection || visibleGeneration?.contentPurgedAt,
  );
  const canRetry = visibleGeneration
    ? !needsSelection && RETRYABLE_STATUSES.has(visibleGeneration.status)
    : false;
  const imageUrl = visibleGeneration?.image?.url;
  const isVisibleImageExpired = Boolean(
    visibleGeneration && isStoryBoredSceneImageExpired(visibleGeneration),
  );
  const isVisibleImageUnavailable = Boolean(
    visibleGeneration && unavailableImageIds.has(visibleGeneration.id),
  );
  const shouldShowVisibleImagePlaceholder = isVisibleImageExpired || isVisibleImageUnavailable;
  const sceneHistoryRef = useRef(sceneHistory);
  sceneHistoryRef.current = sceneHistory;

  const loadIncludedScenes = useCallback(async () => {
    const requestVersion = includedScenesRequestVersionRef.current + 1;
    includedScenesRequestVersionRef.current = requestVersion;

    if (
      !isOpen ||
      !isReady ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      !marketplaceLibraryItemId ||
      !marketplaceScenePackId
    ) {
      setIsIncludedScenesLoading(false);
      return;
    }

    const requestAuthEpoch = authEpoch;
    const requestScopeKey = includedScenesScopeKey;
    const requestLibraryItemId = marketplaceLibraryItemId;
    const requestScenePackId = marketplaceScenePackId;
    setIsIncludedScenesLoading(true);
    setIncludedScenesError(null);

    try {
      const response = await client.getOwnedLibraryScenePack(requestLibraryItemId);
      if (
        includedScenesRequestVersionRef.current !== requestVersion ||
        !isCurrentAuthEpoch(requestAuthEpoch) ||
        currentIncludedScenesScopeRef.current !== requestScopeKey
      ) {
        return;
      }

      if (response.libraryItemId !== requestLibraryItemId) {
        throw new Error('StoryBored returned scenes for a different library item.');
      }
      if (response.scenePack && response.scenePack.id !== requestScenePackId) {
        throw new Error('StoryBored returned an unexpected included scene pack.');
      }

      setIncludedScenePack(response.scenePack);
      setUnavailableIncludedSceneImageIds(new Set());
      setIncludedSceneImageEpoch((current) => current + 1);
    } catch (includedScenesLoadError) {
      if (
        includedScenesRequestVersionRef.current === requestVersion &&
        isCurrentAuthEpoch(requestAuthEpoch) &&
        currentIncludedScenesScopeRef.current === requestScopeKey
      ) {
        setIncludedScenesError(getErrorMessage(includedScenesLoadError));
      }
    } finally {
      if (
        includedScenesRequestVersionRef.current === requestVersion &&
        currentIncludedScenesScopeRef.current === requestScopeKey
      ) {
        setIsIncludedScenesLoading(false);
      }
    }
  }, [
    authEpoch,
    client,
    includedScenesScopeKey,
    isCurrentAuthEpoch,
    isOpen,
    isReady,
    marketplaceLibraryItemId,
    marketplaceScenePackId,
    resolvedBookId,
    sessionKey,
    userId,
  ]);

  const refreshIncludedScenes = useCallback(
    (refreshKey: string) => {
      if (includedScenesRefreshAttemptedRef.current.has(refreshKey)) return false;
      includedScenesRefreshAttemptedRef.current.add(refreshKey);
      void loadIncludedScenes();
      return true;
    },
    [loadIncludedScenes],
  );

  const applyScopedGeneration = useCallback(
    (nextGeneration: StoryBoredSceneGeneration, generationPassageKey: string | null) => {
      if (!userId || !resolvedBookId || nextGeneration.bookId !== resolvedBookId) return false;

      rejectedGenerationIdRef.current = null;
      generationOwnerRef.current = userId;
      generationPassageKeyRef.current = generationPassageKey;
      setGeneration(nextGeneration);
      onGenerationChange?.(nextGeneration);
      return true;
    },
    [onGenerationChange, resolvedBookId, userId],
  );

  const mergeHistoryGeneration = useCallback(
    (nextGeneration: StoryBoredSceneGeneration) => {
      if (!resolvedBookId || nextGeneration.bookId !== resolvedBookId) return;

      const nextHistory = getStoryBoredSceneHistory(
        [
          nextGeneration,
          ...sceneHistoryRef.current.items.filter(({ id }) => id !== nextGeneration.id),
        ],
        resolvedBookId,
      );
      sceneHistoryRef.current = nextHistory;
      setSceneHistory(nextHistory);
      onHistoryChange?.(nextHistory.items.length > 0, false);
    },
    [onHistoryChange, resolvedBookId],
  );

  const loadHistory = useCallback(
    async (selectLatest: boolean) => {
      const requestVersion = historyRequestVersionRef.current + 1;
      historyRequestVersionRef.current = requestVersion;
      const requestSelectionVersion = historySelectionVersionRef.current;
      const requestReaderIntentEpoch = readerIntentEpoch;

      if (!isReady || !sessionKey || !userId || !resolvedBookId) {
        sceneHistoryRef.current = EMPTY_SCENE_HISTORY;
        setSceneHistory(EMPTY_SCENE_HISTORY);
        setIsHistoryLoading(false);
        setHistoryError(null);
        onHistoryChange?.(false, false);
        return;
      }

      const requestAuthEpoch = authEpoch;
      const requestBookId = resolvedBookId;
      setIsHistoryLoading(true);
      setHistoryError(null);

      try {
        const generations = await client.listBookSceneGenerations(requestBookId);
        if (
          historyRequestVersionRef.current !== requestVersion ||
          !isCurrentAuthEpoch(requestAuthEpoch) ||
          currentBookIdRef.current !== requestBookId
        ) {
          return;
        }

        let nextHistory = getStoryBoredSceneHistory(generations, requestBookId);
        sceneHistoryRef.current = nextHistory;
        setSceneHistory(nextHistory);
        onHistoryChange?.(nextHistory.items.length > 0, false);
        imageRefreshAttemptedRef.current.clear();
        thumbnailRefreshAttemptedRef.current.clear();
        imageRefreshCountRef.current.clear();
        thumbnailRefreshCountRef.current.clear();
        setUnavailableImageIds(new Set());
        setUnavailableThumbnailIds(new Set());

        if (
          !selectLatest ||
          nextHistory.items.length === 0 ||
          (passage !== null && !generationId) ||
          historySelectionVersionRef.current !== requestSelectionVersion ||
          readerIntentEpochRef.current.version !== requestReaderIntentEpoch
        ) {
          return;
        }

        const currentGenerationId = currentGenerationIdRef.current ?? generationId ?? null;
        let selectedGeneration =
          (currentGenerationId
            ? nextHistory.items.find(({ id }) => id === currentGenerationId)
            : null) ??
          nextHistory.latestActive ??
          nextHistory.completed[0] ??
          null;
        if (!selectedGeneration) return;

        if (isStoryBoredSceneImageUrlExpired(selectedGeneration)) {
          const refreshedGeneration = await client.getSceneGeneration(selectedGeneration.id);
          if (
            historyRequestVersionRef.current !== requestVersion ||
            historySelectionVersionRef.current !== requestSelectionVersion ||
            readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
            !isCurrentAuthEpoch(requestAuthEpoch) ||
            currentBookIdRef.current !== requestBookId ||
            refreshedGeneration.id !== selectedGeneration.id ||
            refreshedGeneration.bookId !== requestBookId
          ) {
            return;
          }

          selectedGeneration = refreshedGeneration;
          nextHistory = getStoryBoredSceneHistory(
            [
              refreshedGeneration,
              ...nextHistory.items.filter(({ id }) => id !== refreshedGeneration.id),
            ],
            requestBookId,
          );
          sceneHistoryRef.current = nextHistory;
          setSceneHistory(nextHistory);
        }

        const preserveHistoryBinding =
          currentGenerationIdRef.current === selectedGeneration.id &&
          generationPassageKeyRef.current === null;
        const generationPassageKey =
          passage && selectedGeneration.id === generationId && !preserveHistoryBinding
            ? passageKey
            : null;
        applyScopedGeneration(selectedGeneration, generationPassageKey);
      } catch (historyLoadError) {
        if (
          historyRequestVersionRef.current === requestVersion &&
          isCurrentAuthEpoch(requestAuthEpoch) &&
          currentBookIdRef.current === requestBookId
        ) {
          setHistoryError(getErrorMessage(historyLoadError));
          onHistoryChange?.(sceneHistoryRef.current.items.length > 0, true);
        }
      } finally {
        if (historyRequestVersionRef.current === requestVersion) {
          setIsHistoryLoading(false);
        }
      }
    },
    [
      applyScopedGeneration,
      authEpoch,
      client,
      generationId,
      isCurrentAuthEpoch,
      isReady,
      onHistoryChange,
      passage,
      passageKey,
      readerIntentEpoch,
      resolvedBookId,
      sessionKey,
      userId,
    ],
  );

  useEffect(() => {
    void loadHistory(isOpen);
  }, [isOpen, loadHistory]);

  useEffect(() => {
    includedScenesRequestVersionRef.current += 1;
    includedScenesRefreshAttemptedRef.current.clear();
    setIncludedScenePack(undefined);
    setIncludedScenesError(null);
    setUnavailableIncludedSceneImageIds(new Set());
    setIncludedSceneImageEpoch(0);

    if (
      !isOpen ||
      !isReady ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      !marketplaceLibraryItemId ||
      !marketplaceScenePackId
    ) {
      setIsIncludedScenesLoading(false);
      return;
    }

    void loadIncludedScenes();
    return () => {
      includedScenesRequestVersionRef.current += 1;
    };
  }, [
    includedScenesScopeKey,
    isOpen,
    isReady,
    loadIncludedScenes,
    marketplaceLibraryItemId,
    marketplaceScenePackId,
    resolvedBookId,
    sessionKey,
    userId,
  ]);

  useEffect(() => {
    if (!isOpen || !includedScenePack) return;

    let earliestExpiration = Number.POSITIVE_INFINITY;
    let expirationRefreshKey = '';
    for (const scene of includedScenePack.scenes) {
      if (!scene.imageUrl || !scene.imageUrlExpiresAt) continue;
      const expiration = Date.parse(scene.imageUrlExpiresAt);
      if (!Number.isFinite(expiration) || expiration >= earliestExpiration) continue;
      earliestExpiration = expiration;
      expirationRefreshKey = `expired:${scene.id}:${scene.imageUrl}:${scene.imageUrlExpiresAt}`;
    }

    if (!Number.isFinite(earliestExpiration) || !expirationRefreshKey) return;
    const refresh = () => {
      refreshIncludedScenes(expirationRefreshKey);
    };
    const delay = earliestExpiration - Date.now();
    if (delay <= 0) {
      refresh();
      return;
    }

    const timeoutId = window.setTimeout(refresh, Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timeoutId);
  }, [includedScenePack, isOpen, refreshIncludedScenes]);

  useEffect(() => {
    if (!isReady) return;

    const previousAuth = resolvedAuthRef.current;
    resolvedAuthRef.current = { isReady: true, userId };
    if (!previousAuth.isReady) return;

    const accountChanged = previousAuth.userId !== userId;
    if (!accountChanged && sessionKey) return;

    rejectedGenerationIdRef.current = generationId ?? null;
    generationOwnerRef.current = null;
    generationPassageKeyRef.current = null;
    setGeneration(null);
    setIsSubmitting(false);
    setIsFeedbackSubmitting(false);
    setFeedbackSubmitted(false);
    setFeedbackDraft(DEFAULT_FEEDBACK_DRAFT);
    setError(null);
    if (sessionKey !== LOCAL_SAMPLE) clearStoryBoredSceneSession();
    onGenerationChange?.(null);
  }, [generationId, isReady, onGenerationChange, sessionKey, userId]);

  useEffect(() => {
    setIsSubmitting(false);
    setIsFeedbackSubmitting(false);
    setFeedbackSubmitted(false);
    setFeedbackDraft(DEFAULT_FEEDBACK_DRAFT);
    setError(null);
  }, [generationId, passageKey]);

  useEffect(() => {
    setPrompt('');
  }, [generationId, isOpen, passageKey, userId]);

  useEffect(() => {
    if (generationId) return;
    rejectedGenerationIdRef.current = null;
    generationOwnerRef.current = null;
    generationPassageKeyRef.current = null;
    setGeneration(null);
    onGenerationChange?.(null);
    setStylePreset(passage?.stylePreset ?? 'cinematic-literary');
  }, [generationId, onGenerationChange, passageKey, passage?.stylePreset]);

  useEffect(() => {
    if (
      !isOpen ||
      !isReady ||
      !generationId ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      (generation?.id === generationId &&
        generation.bookId === resolvedBookId &&
        generationOwnerRef.current === userId) ||
      rejectedGenerationIdRef.current === generationId
    ) {
      return;
    }

    let cancelled = false;
    const requestAuthEpoch = authEpoch;
    const requestPassageKey = passage ? currentPassageKeyRef.current : null;
    const requestBookId = resolvedBookId;

    const loadGeneration = async () => {
      try {
        const restoredGeneration = await client.getSceneGeneration(generationId);
        if (
          cancelled ||
          !isCurrentAuthEpoch(requestAuthEpoch) ||
          (requestPassageKey !== null && currentPassageKeyRef.current !== requestPassageKey)
        ) {
          return;
        }
        if (restoredGeneration.id !== generationId || restoredGeneration.bookId !== requestBookId) {
          rejectedGenerationIdRef.current = generationId;
          generationOwnerRef.current = null;
          generationPassageKeyRef.current = null;
          setGeneration(null);
          if (sessionKey !== LOCAL_SAMPLE) clearStoryBoredSceneSession(generationId);
          onGenerationChange?.(null);
          return;
        }
        rejectedGenerationIdRef.current = null;
        generationOwnerRef.current = userId;
        generationPassageKeyRef.current = requestPassageKey;
        setGeneration(restoredGeneration);
        onGenerationChange?.(restoredGeneration);
        setError(null);
      } catch (err) {
        if (
          !cancelled &&
          isCurrentAuthEpoch(requestAuthEpoch) &&
          (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
        ) {
          setError(getErrorMessage(err));
        }
      }
    };

    loadGeneration();

    return () => {
      cancelled = true;
    };
  }, [
    authEpoch,
    client,
    generation,
    generationId,
    isCurrentAuthEpoch,
    isReady,
    isOpen,
    onGenerationChange,
    passage,
    resolvedBookId,
    sessionKey,
    userId,
  ]);

  useEffect(() => {
    if (
      !isReady ||
      sessionKey === LOCAL_SAMPLE ||
      !passage ||
      !generation ||
      !sessionKey ||
      !userId ||
      generationOwnerRef.current !== userId
    ) {
      return;
    }

    if (
      !generationId ||
      generation.id !== generationId ||
      generation.bookId !== passage.bookId ||
      generationPassageKeyRef.current !== passageKey
    ) {
      return;
    }

    if (isStoryBoredSceneActive(generation.status) || generation.status === 'completed') {
      writeStoryBoredSceneSession({
        ownerUserId: userId,
        bookId: passage.bookId,
        generationId: generation.id,
        generationStatus: generation.status,
        passage,
        updatedAt: Date.now(),
      });
    } else {
      clearStoryBoredSceneSession(generation.id);
    }
  }, [generation, generationId, isReady, passage, passageKey, sessionKey, userId]);

  useEffect(() => {
    if (
      !generation ||
      !isReady ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      generationOwnerRef.current !== userId ||
      generation.bookId !== resolvedBookId ||
      (generationId !== null && generationId !== undefined && generation.id !== generationId) ||
      !ACTIVE_STATUSES.has(generation.status)
    ) {
      return;
    }

    const requestAuthEpoch = authEpoch;
    const requestPassageKey = generationPassageKeyRef.current;
    const requestBookId = resolvedBookId;
    let cancelled = false;
    let timeoutId: number | undefined;

    const pollGeneration = async () => {
      let shouldContinue = true;
      try {
        const nextGeneration = await client.getSceneGeneration(generation.id);
        if (
          cancelled ||
          !isCurrentAuthEpoch(requestAuthEpoch) ||
          (requestPassageKey !== null && currentPassageKeyRef.current !== requestPassageKey)
        ) {
          shouldContinue = false;
          return;
        }
        if (nextGeneration.id !== generation.id || nextGeneration.bookId !== requestBookId) {
          shouldContinue = false;
          rejectedGenerationIdRef.current = generation.id;
          generationOwnerRef.current = null;
          generationPassageKeyRef.current = null;
          setGeneration(null);
          if (sessionKey !== LOCAL_SAMPLE) clearStoryBoredSceneSession(generation.id);
          onGenerationChange?.(null);
          return;
        }
        generationOwnerRef.current = userId;
        generationPassageKeyRef.current = requestPassageKey;
        setGeneration(nextGeneration);
        onGenerationChange?.(nextGeneration);
        mergeHistoryGeneration(nextGeneration);
        setError(null);
        shouldContinue = ACTIVE_STATUSES.has(nextGeneration.status);
      } catch (err) {
        if (
          !cancelled &&
          isCurrentAuthEpoch(requestAuthEpoch) &&
          (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
        ) {
          setError(getErrorMessage(err));
        } else {
          shouldContinue = false;
        }
      } finally {
        if (
          shouldContinue &&
          !cancelled &&
          isCurrentAuthEpoch(requestAuthEpoch) &&
          (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
        ) {
          timeoutId = window.setTimeout(pollGeneration, 2000);
        }
      }
    };

    timeoutId = window.setTimeout(pollGeneration, 2000);

    return () => {
      cancelled = true;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [
    authEpoch,
    client,
    generation,
    generationId,
    isCurrentAuthEpoch,
    isReady,
    mergeHistoryGeneration,
    onGenerationChange,
    resolvedBookId,
    sessionKey,
    userId,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement;
    // The selection and history buttons unmount when the panel opens.
    const toolbar = headingRef.current?.closest<HTMLElement>('[role="toolbar"]');
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement !== document.body) return;
      const target =
        opener instanceof HTMLElement && opener !== document.body && opener.isConnected
          ? opener
          : toolbar;
      target?.focus({ preventScroll: true });
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleGenerate = async () => {
    if (!isReady || !passage || !sessionKey || !userId) return;
    const requestAuthSessionEpoch = authSessionEpoch;
    const requestUserId = userId;
    const requestPassageKey = passageKey;
    const requestBookId = passage.bookId;
    const requestReaderIntentEpoch = readerIntentEpochRef.current.version;
    const requestSelectionVersion = historySelectionVersionRef.current;
    const requestGenerationId = currentGenerationIdRef.current;
    setIsSubmitting(true);
    setError(null);
    setFeedbackSubmitted(false);
    setFeedbackDraft(DEFAULT_FEEDBACK_DRAFT);

    try {
      const request = { ...passage, stylePreset };
      if (!demo && prompt.trim()) request.userPromptOverride = prompt.trim();
      else delete request.userPromptOverride;
      const nextGeneration = await client.createSceneGeneration(request);
      if (
        !isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) ||
        readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
        historySelectionVersionRef.current !== requestSelectionVersion ||
        currentGenerationIdRef.current !== requestGenerationId ||
        currentPassageKeyRef.current !== requestPassageKey ||
        nextGeneration.bookId !== requestBookId
      ) {
        return;
      }
      rejectedGenerationIdRef.current = null;
      generationOwnerRef.current = requestUserId;
      generationPassageKeyRef.current = requestPassageKey;
      setGeneration(nextGeneration);
      onGenerationChange?.(nextGeneration);
      mergeHistoryGeneration(nextGeneration);
    } catch (err) {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        currentPassageKeyRef.current === requestPassageKey
      ) {
        setError(getErrorMessage(err));
      }
    } finally {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        currentPassageKeyRef.current === requestPassageKey
      ) {
        setIsSubmitting(false);
      }
    }
  };

  const handleCancel = async () => {
    if (
      !isReady ||
      !generation ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      generationOwnerRef.current !== userId ||
      generation.bookId !== resolvedBookId
    ) {
      return;
    }
    const requestAuthSessionEpoch = authSessionEpoch;
    const requestUserId = userId;
    const requestPassageKey = generationPassageKeyRef.current;
    const requestBookId = resolvedBookId;
    const requestReaderIntentEpoch = readerIntentEpochRef.current.version;
    const requestSelectionVersion = historySelectionVersionRef.current;
    const requestGenerationId = generation.id;
    setIsSubmitting(true);
    setError(null);

    try {
      const nextGeneration = await client.cancelSceneGeneration(generation.id);
      if (
        !isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) ||
        readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
        historySelectionVersionRef.current !== requestSelectionVersion ||
        currentGenerationIdRef.current !== requestGenerationId ||
        (requestPassageKey !== null && currentPassageKeyRef.current !== requestPassageKey) ||
        nextGeneration.id !== generation.id ||
        nextGeneration.bookId !== requestBookId
      ) {
        return;
      }
      generationOwnerRef.current = requestUserId;
      generationPassageKeyRef.current = requestPassageKey;
      setGeneration(nextGeneration);
      onGenerationChange?.(nextGeneration);
      mergeHistoryGeneration(nextGeneration);
    } catch (err) {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
      ) {
        setError(getErrorMessage(err));
      }
    } finally {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
      ) {
        setIsSubmitting(false);
      }
    }
  };

  const handleRetry = async () => {
    if (
      !canRetry ||
      !isReady ||
      !generation ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      generationOwnerRef.current !== userId ||
      generation.bookId !== resolvedBookId
    ) {
      return;
    }
    const requestAuthSessionEpoch = authSessionEpoch;
    const requestUserId = userId;
    const requestPassageKey = generationPassageKeyRef.current;
    const requestBookId = resolvedBookId;
    const requestReaderIntentEpoch = readerIntentEpochRef.current.version;
    const requestSelectionVersion = historySelectionVersionRef.current;
    const requestGenerationId = generation.id;
    setIsSubmitting(true);
    setError(null);
    setFeedbackSubmitted(false);
    setFeedbackDraft(DEFAULT_FEEDBACK_DRAFT);

    try {
      const nextGeneration = await client.retrySceneGeneration(generation.id);
      if (
        !isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) ||
        readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
        historySelectionVersionRef.current !== requestSelectionVersion ||
        currentGenerationIdRef.current !== requestGenerationId ||
        (requestPassageKey !== null && currentPassageKeyRef.current !== requestPassageKey) ||
        nextGeneration.id !== generation.id ||
        nextGeneration.bookId !== requestBookId
      ) {
        return;
      }
      generationOwnerRef.current = requestUserId;
      generationPassageKeyRef.current = requestPassageKey;
      setGeneration(nextGeneration);
      onGenerationChange?.(nextGeneration);
      mergeHistoryGeneration(nextGeneration);
    } catch (err) {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
      ) {
        setError(getErrorMessage(err));
      }
    } finally {
      if (
        isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey)
      ) {
        setIsSubmitting(false);
      }
    }
  };

  const handleFeedbackMatch = (matchedScene: boolean) => {
    setFeedbackDraft((draft) => ({
      ...draft,
      matchedScene,
      rating: matchedScene ? Math.max(draft.rating, 4) : Math.min(draft.rating, 2),
      category:
        matchedScene && !draft.category
          ? 'matched-scene'
          : !matchedScene && (!draft.category || draft.category === 'matched-scene')
            ? 'wrong-scene'
            : draft.category,
    }));
  };

  const handleFeedback = async () => {
    if (
      !generation ||
      !isReady ||
      !sessionKey ||
      !userId ||
      !resolvedBookId ||
      generationOwnerRef.current !== userId ||
      generation.bookId !== resolvedBookId ||
      generation.status !== 'completed'
    ) {
      return;
    }
    const feedback = buildStoryBoredFeedbackPayload(feedbackDraft);
    if (!feedback || !isStoryBoredFeedbackDraftReady(feedbackDraft)) return;
    const requestAuthSessionEpoch = authSessionEpoch;
    const requestUserId = userId;
    const requestPassageKey = generationPassageKeyRef.current;
    const requestGenerationId = generation.id;
    const isCurrentFeedbackScope = () =>
      isCurrentAuthSessionEpoch(requestAuthSessionEpoch, requestUserId) &&
      (requestPassageKey === null || currentPassageKeyRef.current === requestPassageKey) &&
      currentGenerationIdRef.current === requestGenerationId &&
      generationOwnerRef.current === requestUserId;

    setIsFeedbackSubmitting(true);
    setError(null);

    try {
      await client.submitFeedback(generation.id, feedback);
      if (!isCurrentFeedbackScope()) return;
      setFeedbackSubmitted(true);
    } catch (err) {
      if (isCurrentFeedbackScope()) {
        setError(getErrorMessage(err));
      }
    } finally {
      if (isCurrentFeedbackScope()) {
        setIsFeedbackSubmitting(false);
      }
    }
  };

  const handleSelectHistoryGeneration = async (historyGeneration: StoryBoredSceneGeneration) => {
    if (!isReady || !sessionKey || !userId || !resolvedBookId) return;
    const requestVersion = historySelectionVersionRef.current + 1;
    historySelectionVersionRef.current = requestVersion;
    const requestAuthEpoch = authEpoch;
    const requestReaderIntentEpoch = readerIntentEpochRef.current.version;
    const requestBookId = resolvedBookId;
    let selectedGeneration = historyGeneration;

    setFeedbackSubmitted(false);
    setFeedbackDraft(DEFAULT_FEEDBACK_DRAFT);
    setError(null);
    setSelectingHistoryId(historyGeneration.id);

    try {
      if (
        unavailableImageIds.has(selectedGeneration.id) ||
        isStoryBoredSceneImageUrlExpired(selectedGeneration)
      ) {
        selectedGeneration = await client.getSceneGeneration(selectedGeneration.id);
      }

      if (
        historySelectionVersionRef.current !== requestVersion ||
        readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
        !isCurrentAuthEpoch(requestAuthEpoch) ||
        currentBookIdRef.current !== requestBookId ||
        selectedGeneration.id !== historyGeneration.id ||
        selectedGeneration.bookId !== requestBookId
      ) {
        return;
      }

      if (selectedGeneration.image) {
        setUnavailableImageIds((current) => {
          if (!current.has(selectedGeneration.id)) return current;
          const next = new Set(current);
          next.delete(selectedGeneration.id);
          return next;
        });
      }
      applyScopedGeneration(selectedGeneration, null);
      mergeHistoryGeneration(selectedGeneration);
      resultRef.current?.focus();
    } catch (historySelectionError) {
      if (
        historySelectionVersionRef.current === requestVersion &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        isCurrentAuthEpoch(requestAuthEpoch) &&
        currentBookIdRef.current === requestBookId
      ) {
        setError(getErrorMessage(historySelectionError));
      }
    } finally {
      if (historySelectionVersionRef.current === requestVersion) {
        setSelectingHistoryId(null);
      }
    }
  };

  const handleVisibleImageError = async () => {
    if (!visibleGeneration || !isReady || !sessionKey || !userId || !resolvedBookId) return;
    const failedImageUrl = visibleGeneration.image?.url;
    if (!failedImageUrl) return;
    const refreshAttemptKey = `${visibleGeneration.id}:${failedImageUrl}`;
    const refreshCount = imageRefreshCountRef.current.get(visibleGeneration.id) ?? 0;

    if (
      refreshCount >= MAX_CONSECUTIVE_IMAGE_REFRESHES ||
      imageRefreshAttemptedRef.current.has(refreshAttemptKey)
    ) {
      setUnavailableImageIds((current) => new Set(current).add(visibleGeneration.id));
      return;
    }

    imageRefreshAttemptedRef.current.add(refreshAttemptKey);
    imageRefreshCountRef.current.set(visibleGeneration.id, refreshCount + 1);
    const requestAuthEpoch = authEpoch;
    const requestGenerationId = visibleGeneration.id;
    const requestBookId = resolvedBookId;
    const requestPassageKey = generationPassageKeyRef.current;
    const requestReaderIntentEpoch = readerIntentEpochRef.current.version;
    const requestSelectionVersion = historySelectionVersionRef.current;

    try {
      const refreshedGeneration = await client.getSceneGeneration(requestGenerationId);
      if (
        !isCurrentAuthEpoch(requestAuthEpoch) ||
        readerIntentEpochRef.current.version !== requestReaderIntentEpoch ||
        historySelectionVersionRef.current !== requestSelectionVersion ||
        currentGenerationIdRef.current !== requestGenerationId ||
        currentBookIdRef.current !== requestBookId ||
        refreshedGeneration.id !== requestGenerationId ||
        refreshedGeneration.bookId !== requestBookId
      ) {
        return;
      }

      if (!refreshedGeneration.image) {
        setUnavailableImageIds((current) => {
          if (!current.has(requestGenerationId)) return current;
          const next = new Set(current);
          next.delete(requestGenerationId);
          return next;
        });
      } else if (refreshedGeneration.image.url === failedImageUrl) {
        setUnavailableImageIds((current) => new Set(current).add(requestGenerationId));
      } else {
        setUnavailableImageIds((current) => {
          if (!current.has(requestGenerationId)) return current;
          const next = new Set(current);
          next.delete(requestGenerationId);
          return next;
        });
      }
      applyScopedGeneration(refreshedGeneration, requestPassageKey);
      mergeHistoryGeneration(refreshedGeneration);
    } catch (imageRefreshError) {
      if (
        isCurrentAuthEpoch(requestAuthEpoch) &&
        readerIntentEpochRef.current.version === requestReaderIntentEpoch &&
        historySelectionVersionRef.current === requestSelectionVersion &&
        currentGenerationIdRef.current === requestGenerationId &&
        currentBookIdRef.current === requestBookId
      ) {
        setUnavailableImageIds((current) => new Set(current).add(requestGenerationId));
        setError(getErrorMessage(imageRefreshError));
      }
    }
  };

  const handleVisibleImageLoad = (generationIdToReset: string) => {
    imageRefreshCountRef.current.delete(generationIdToReset);
    clearGenerationAttemptKeys(imageRefreshAttemptedRef.current, generationIdToReset);
    setUnavailableImageIds((current) => {
      if (!current.has(generationIdToReset)) return current;
      const next = new Set(current);
      next.delete(generationIdToReset);
      return next;
    });
  };

  const handleHistoryThumbnailError = async (
    historyGeneration: StoryBoredSceneGeneration,
    failedThumbnailUrl: string,
  ) => {
    if (!isReady || !sessionKey || !userId || !resolvedBookId) return;
    const refreshAttemptKey = `${historyGeneration.id}:${failedThumbnailUrl}`;
    const refreshCount = thumbnailRefreshCountRef.current.get(historyGeneration.id) ?? 0;

    if (
      refreshCount >= MAX_CONSECUTIVE_IMAGE_REFRESHES ||
      thumbnailRefreshAttemptedRef.current.has(refreshAttemptKey)
    ) {
      setUnavailableThumbnailIds((current) => new Set(current).add(historyGeneration.id));
      return;
    }

    thumbnailRefreshAttemptedRef.current.add(refreshAttemptKey);
    thumbnailRefreshCountRef.current.set(historyGeneration.id, refreshCount + 1);
    const requestAuthEpoch = authEpoch;
    const requestBookId = resolvedBookId;

    try {
      const refreshedGeneration = await client.getSceneGeneration(historyGeneration.id);
      if (
        !isCurrentAuthEpoch(requestAuthEpoch) ||
        currentBookIdRef.current !== requestBookId ||
        refreshedGeneration.id !== historyGeneration.id ||
        refreshedGeneration.bookId !== requestBookId
      ) {
        return;
      }

      const refreshedThumbnailUrl =
        refreshedGeneration.image?.thumbnailUrl ?? refreshedGeneration.image?.url;
      if (refreshedGeneration.image && refreshedThumbnailUrl !== failedThumbnailUrl) {
        setUnavailableThumbnailIds((current) => {
          if (!current.has(historyGeneration.id)) return current;
          const next = new Set(current);
          next.delete(historyGeneration.id);
          return next;
        });
      } else if (refreshedGeneration.image) {
        setUnavailableThumbnailIds((current) => new Set(current).add(historyGeneration.id));
      }
      mergeHistoryGeneration(refreshedGeneration);
    } catch (thumbnailRefreshError) {
      if (isCurrentAuthEpoch(requestAuthEpoch) && currentBookIdRef.current === requestBookId) {
        setUnavailableThumbnailIds((current) => new Set(current).add(historyGeneration.id));
        setHistoryError(getErrorMessage(thumbnailRefreshError));
      }
    }
  };

  const handleHistoryThumbnailLoad = (generationIdToReset: string) => {
    thumbnailRefreshCountRef.current.delete(generationIdToReset);
    clearGenerationAttemptKeys(thumbnailRefreshAttemptedRef.current, generationIdToReset);
    setUnavailableThumbnailIds((current) => {
      if (!current.has(generationIdToReset)) return current;
      const next = new Set(current);
      next.delete(generationIdToReset);
      return next;
    });
  };

  const handleIncludedSceneImageError = (
    sceneId: string,
    failedImageUrl: string,
    imageUrlExpiresAt?: string,
  ) => {
    setUnavailableIncludedSceneImageIds((current) => new Set(current).add(sceneId));
    refreshIncludedScenes(
      `image-error:${sceneId}:${failedImageUrl}:${imageUrlExpiresAt ?? 'no-expiry'}`,
    );
  };

  const composing = Boolean(passage && !visibleGeneration);
  // A saved scene can belong to a different passage in this book.
  const sourcePassage =
    visibleGeneration && generationPassageKeyRef.current === null ? null : passage;

  return (
    <aside
      aria-label={_('StoryBored scene panel')}
      onKeyDown={(event) => {
        // Preserve native control behavior without firing the book's window shortcuts.
        event.stopPropagation();
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          onClose();
        }
      }}
      className={clsx(
        atlas['panel'],
        'bg-base-100 text-base-content border-base-300 fixed z-30 flex flex-col shadow-xl',
        'inset-x-0 bottom-0 max-h-[86dvh] rounded-t-2xl border-t',
        'sm:inset-y-0 sm:left-auto sm:right-0 sm:h-full sm:max-h-none sm:w-[min(420px,calc(100vw-2rem))] sm:rounded-none sm:border-l sm:border-t-0 sm:pt-[env(safe-area-inset-top)]',
      )}
    >
      <header className='border-base-300 flex min-h-16 items-center justify-between gap-3 border-b px-4'>
        <div className='flex min-w-0 items-center gap-3'>
          <StoryBoredLogoMarkIcon size={28} className='shrink-0' />
          <div className='min-w-0'>
            <h2 ref={headingRef} tabIndex={-1} className='truncate font-serif text-xl font-medium'>
              {demo ? _('StoryBored demo') : _('StoryBored')}
            </h2>
            <p className='text-base-content/75 truncate text-xs' role='status'>
              {demo
                ? isActive
                  ? _('Preparing sample…')
                  : visibleGeneration?.status === 'completed'
                    ? _('Sample illustration')
                    : visibleGeneration
                      ? _(getStatusLabel(visibleGeneration.status))
                      : _('Choose a style to preview.')
                : visibleGeneration
                  ? _(getStatusLabel(visibleGeneration.status))
                  : composing
                    ? _('Choose a style and generate a scene.')
                    : _('Scene history')}
            </p>
          </div>
        </div>
        <button
          type='button'
          className='btn btn-ghost btn-circle min-h-11 min-w-11'
          aria-label={_('Close')}
          onClick={onClose}
        >
          <X className='size-5' />
        </button>
      </header>

      <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
        <StoryBoredSceneComposer
          passage={sourcePassage}
          generation={visibleGeneration}
          stylePreset={stylePreset}
          onStyleChange={setStylePreset}
          prompt={prompt}
          onPromptChange={setPrompt}
          submitting={isSubmitting}
          demo={demo}
          disclosureId={disclosureId}
        />
        <section
          ref={resultRef}
          tabIndex={-1}
          aria-label={_('Scene')}
          className={clsx('px-5', (visibleGeneration || error) && 'py-4')}
        >
          {needsSelection && (
            <p className='mb-3 text-sm' role='status'>
              {_('To make another illustration, select this passage again in the book.')}
            </p>
          )}
          {visibleGeneration && (
            <figure className={atlas['illustration']} aria-label={_('Illustration')}>
              <figcaption className='hidden'>
                <Sparkle className='size-4' aria-hidden='true' />
                {_('Illustration')}
              </figcaption>
              {!imageUrl || shouldShowVisibleImagePlaceholder ? (
                <div
                  aria-busy={isActive}
                  className={clsx(
                    'bg-base-200 flex flex-col items-center justify-center gap-3 rounded-xl p-6 text-center',
                    isActive ? (demo ? 'aspect-[3/2]' : 'aspect-square') : 'min-h-32',
                  )}
                >
                  {isActive ? (
                    <span
                      className='loading loading-spinner loading-md motion-reduce:animate-none'
                      aria-hidden='true'
                    />
                  ) : shouldShowVisibleImagePlaceholder ? (
                    <ImageOff className='text-base-content/60 size-8' />
                  ) : (
                    <ImagePlus className='text-base-content/60 size-8' />
                  )}
                  <p className='text-base-content/80 text-sm' aria-live='polite'>
                    {isVisibleImageExpired
                      ? _('Scene image expired')
                      : isVisibleImageUnavailable
                        ? _('Scene image unavailable')
                        : (!needsSelection && visibleGeneration.failureReason) ||
                          (isActive
                            ? _('Keep reading. You can reopen this scene from the book.')
                            : _(getStatusLabel(visibleGeneration.status)))}
                  </p>
                </div>
              ) : (
                <img
                  crossOrigin='anonymous'
                  src={imageUrl}
                  alt={demo ? _('Sample illustration') : _('Generated scene')}
                  className={clsx(
                    'bg-base-200 w-full rounded-xl object-contain',
                    demo ? 'aspect-[3/2]' : 'aspect-square',
                  )}
                  onLoad={() => handleVisibleImageLoad(visibleGeneration.id)}
                  onError={() => void handleVisibleImageError()}
                />
              )}
            </figure>
          )}

          {error && (
            <p role='alert' className='text-error mt-3 text-sm'>
              {error}
            </p>
          )}
        </section>

        <section
          aria-label={_('Scene history')}
          aria-busy={isHistoryLoading}
          className={clsx(atlas['history'], 'border-base-300 mt-4 border-t px-5 py-3')}
        >
          <div className='mb-2 flex items-center gap-3'>
            <h3
              ref={historyRef}
              tabIndex={-1}
              className='flex items-center gap-2 font-serif text-lg font-medium'
            >
              <HistoryIcon className='size-3.5' />
              {_('History')}
            </h3>
            <button
              type='button'
              className='btn btn-ghost btn-circle ms-auto min-h-11 min-w-11'
              aria-label={_('Refresh scene history')}
              disabled={isHistoryLoading || !resolvedBookId || !sessionKey}
              onClick={() => void loadHistory(true)}
            >
              <RefreshCcw
                className={clsx('size-4', isHistoryLoading && 'motion-safe:animate-spin')}
              />
            </button>
            {sceneHistory.completed.length > 0 && (
              <span className='text-base-content/75 text-xs'>
                {sceneHistory.completed.length}/20
              </span>
            )}
          </div>

          {isHistoryLoading && sceneHistory.items.length === 0 && (
            <div role='status' className='text-base-content/75 flex items-center gap-2 text-sm'>
              <span className='loading loading-spinner loading-xs' aria-hidden='true' />
              {_('Loading saved scenes')}
            </div>
          )}

          {!isHistoryLoading && sceneHistory.items.length === 0 && !historyError && (
            <p className='text-base-content/75 text-sm'>
              {demo ? _('Previews stay here while this book is open.') : _('No saved scenes yet')}
            </p>
          )}

          {historyError && (
            <p role='alert' className='text-error text-sm'>
              {historyError}
            </p>
          )}

          {sceneHistory.items.length > 0 && (
            <div className='flex snap-x gap-3 overflow-x-auto px-1 pb-2 pt-1'>
              {sceneHistory.items.map((historyGeneration) => {
                const historyImageUrl =
                  historyGeneration.image?.thumbnailUrl ?? historyGeneration.image?.url;
                const historyImageExpired = isStoryBoredSceneImageExpired(historyGeneration);
                const historyImageUnavailable = unavailableThumbnailIds.has(historyGeneration.id);
                const isSelected = visibleGeneration?.id === historyGeneration.id;

                return (
                  <button
                    key={historyGeneration.id}
                    type='button'
                    className={clsx(
                      'border-base-300 hover:bg-base-200/70 flex w-40 shrink-0 snap-start flex-col gap-2 rounded-xl border p-2 text-start transition-colors',
                      isSelected && 'border-primary bg-primary/10',
                    )}
                    aria-pressed={isSelected}
                    aria-busy={selectingHistoryId === historyGeneration.id}
                    disabled={selectingHistoryId !== null || isSubmitting}
                    aria-label={`${_('Open saved scene')}: ${historyGeneration.selectedTextPreview ?? _(getStatusLabel(historyGeneration.status))}`}
                    onClick={() => void handleSelectHistoryGeneration(historyGeneration)}
                  >
                    <span className='bg-base-200 flex aspect-video w-full shrink-0 items-center justify-center overflow-hidden rounded-md'>
                      {historyImageUrl && !historyImageExpired && !historyImageUnavailable ? (
                        <img
                          crossOrigin='anonymous'
                          src={historyImageUrl}
                          alt=''
                          className='size-full object-cover'
                          loading='lazy'
                          onLoad={() => handleHistoryThumbnailLoad(historyGeneration.id)}
                          onError={() =>
                            void handleHistoryThumbnailError(historyGeneration, historyImageUrl)
                          }
                        />
                      ) : historyImageExpired || historyImageUnavailable ? (
                        <ImageOff className='text-base-content/40 size-5' />
                      ) : (
                        <span className='loading loading-spinner loading-sm' aria-hidden='true' />
                      )}
                    </span>
                    <span className='w-full min-w-0 flex-1'>
                      <span className='line-clamp-2 text-sm font-medium'>
                        {historyGeneration.selectedTextPreview ?? _('Saved scene')}
                      </span>
                      <span className='text-base-content/75 mt-0.5 block text-xs'>
                        {historyImageExpired
                          ? _('Expired')
                          : historyImageUnavailable
                            ? _('Preview unavailable')
                            : _(getStatusLabel(historyGeneration.status))}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {marketplaceLibraryItemId && marketplaceScenePack && (
          <section
            aria-label={_('Included scenes')}
            aria-busy={isIncludedScenesLoading}
            className='border-base-300 mt-4 border-t px-5 py-3'
          >
            <div className='mb-3 flex items-center justify-between gap-3'>
              <div className='min-w-0'>
                <h3 className='font-serif text-lg font-medium'>{_('Included scenes')}</h3>
                {(includedScenePack?.label ?? marketplaceScenePack.label) && (
                  <p className='text-base-content/75 mt-1 truncate text-xs'>
                    {includedScenePack?.label ?? marketplaceScenePack.label}
                  </p>
                )}
              </div>
              <button
                type='button'
                className='btn btn-ghost btn-sm h-11 min-h-11 w-11 shrink-0 p-0'
                aria-label={_('Refresh included scenes')}
                disabled={isIncludedScenesLoading || !sessionKey}
                onClick={() => {
                  includedScenesRefreshAttemptedRef.current.clear();
                  setUnavailableIncludedSceneImageIds(new Set());
                  void loadIncludedScenes();
                }}
              >
                <RefreshCcw
                  className={clsx('size-4', isIncludedScenesLoading && 'motion-safe:animate-spin')}
                />
              </button>
            </div>

            {isIncludedScenesLoading && !includedScenePack && (
              <div role='status' className='text-base-content/75 flex items-center gap-2 text-sm'>
                <span className='loading loading-spinner loading-xs' aria-hidden='true' />
                {_('Loading included scenes')}
              </div>
            )}

            {includedScenesError && (
              <p role='alert' className='text-error text-sm'>
                {includedScenesError}
              </p>
            )}

            {!isIncludedScenesLoading && !includedScenesError && !includedScenePack && (
              <p className='text-base-content/75 text-sm'>
                {_('Included scenes are no longer available')}
              </p>
            )}

            {includedScenePack && includedScenePack.scenes.length === 0 && (
              <p className='text-base-content/75 text-sm'>{_('No included scenes')}</p>
            )}

            {includedScenePack && includedScenePack.scenes.length > 0 && (
              <ul className='space-y-3'>
                {includedScenePack.scenes.map((scene, index) => {
                  const imageExpired = isIncludedSceneImageExpired(scene.imageUrlExpiresAt);
                  const imageUnavailable = unavailableIncludedSceneImageIds.has(scene.id);
                  const sceneTitle = scene.title ?? `${_('Included scene')} ${index + 1}`;

                  return (
                    <li
                      key={scene.id}
                      className='border-base-300 overflow-hidden rounded-lg border'
                    >
                      <div className='bg-base-200 flex min-h-40 items-center justify-center'>
                        {scene.imageUrl && !imageExpired && !imageUnavailable ? (
                          <img
                            key={`${scene.id}:${scene.imageUrl}:${includedSceneImageEpoch}`}
                            crossOrigin='anonymous'
                            src={scene.imageUrl}
                            alt={sceneTitle}
                            className='aspect-video w-full object-cover'
                            loading='lazy'
                            onError={() =>
                              handleIncludedSceneImageError(
                                scene.id,
                                scene.imageUrl!,
                                scene.imageUrlExpiresAt,
                              )
                            }
                          />
                        ) : (
                          <div className='text-base-content/75 flex flex-col items-center gap-2 p-6 text-center text-sm'>
                            <ImageOff className='text-base-content/40 size-6' />
                            {imageExpired ? _('Scene image expired') : _('Scene image unavailable')}
                          </div>
                        )}
                      </div>
                      <div className='p-3'>
                        <h4 className='text-sm font-semibold'>{sceneTitle}</h4>
                        {(scene.chapter || scene.location) && (
                          <p className='text-base-content/75 mt-1 text-xs'>
                            {[scene.chapter, scene.location].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        {scene.selectedText && (
                          <p className='text-base-content/70 mt-2 line-clamp-3 text-sm leading-5'>
                            {scene.selectedText}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {visibleGeneration?.status === 'completed' && (
          <section aria-labelledby={feedbackId} className={clsx(atlas['feedback'], 'px-5 pb-4')}>
            <h3 id={feedbackId} className='mb-3 block font-serif text-lg font-medium'>
              {demo ? _('Do you like this style?') : _('Did this match your passage?')}
            </h3>
            {feedbackSubmitted ? (
              <p className='text-base-content/70 text-sm'>
                {demo ? _('Demo feedback stays in this tab.') : _('Feedback saved')}
              </p>
            ) : (
              <div className='space-y-3'>
                <div className='grid grid-cols-2 gap-2'>
                  <button
                    type='button'
                    className={clsx(
                      'btn h-11 min-h-11',
                      feedbackDraft.matchedScene === true ? 'btn-primary' : 'btn-outline',
                    )}
                    disabled={isFeedbackSubmitting}
                    aria-pressed={feedbackDraft.matchedScene === true}
                    onClick={() => handleFeedbackMatch(true)}
                  >
                    <ThumbsUp className='size-4' />
                    {demo ? _('Yes') : _('Matched')}
                  </button>
                  <button
                    type='button'
                    className={clsx(
                      'btn h-11 min-h-11',
                      feedbackDraft.matchedScene === false ? 'btn-primary' : 'btn-outline',
                    )}
                    disabled={isFeedbackSubmitting}
                    aria-pressed={feedbackDraft.matchedScene === false}
                    onClick={() => handleFeedbackMatch(false)}
                  >
                    <ThumbsDown className='size-4' />
                    {demo ? _('No') : _('Missed')}
                  </button>
                </div>
                <label className='block'>
                  <span className='text-base-content/80 mb-1 block text-sm font-medium'>
                    {_('Rating')} {feedbackDraft.rating}/5
                  </span>
                  <input
                    type='range'
                    min='1'
                    max='5'
                    step='1'
                    className='range range-primary range-sm'
                    value={feedbackDraft.rating}
                    disabled={isFeedbackSubmitting}
                    onChange={(event) =>
                      setFeedbackDraft((draft) => ({
                        ...draft,
                        rating: Number(event.target.value),
                      }))
                    }
                  />
                </label>
                <details className='space-y-3'>
                  <summary className='cursor-pointer text-sm font-medium'>
                    {_('Add a reason or notes')}
                  </summary>
                  <label className='block'>
                    <span className='text-base-content/80 mb-1 block text-sm font-medium'>
                      {_('Reason')}
                    </span>
                    <select
                      className='select select-bordered h-11 min-h-11 w-full text-sm'
                      value={feedbackDraft.category}
                      disabled={isFeedbackSubmitting}
                      onChange={(event) =>
                        setFeedbackDraft((draft) => ({
                          ...draft,
                          category: event.target.value as StoryBoredFeedbackDraft['category'],
                        }))
                      }
                    >
                      <option value=''>{_('Choose reason')}</option>
                      {FEEDBACK_CATEGORY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {_(option.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className='block'>
                    <span className='text-base-content/80 mb-1 block text-sm font-medium'>
                      {_('Notes')}
                    </span>
                    <textarea
                      className='textarea textarea-bordered min-h-20 w-full resize-none text-sm'
                      maxLength={2000}
                      value={feedbackDraft.comment}
                      disabled={isFeedbackSubmitting}
                      onChange={(event) =>
                        setFeedbackDraft((draft) => ({ ...draft, comment: event.target.value }))
                      }
                    />
                  </label>
                </details>
                <button
                  type='button'
                  className='btn btn-primary h-11 min-h-11 w-full'
                  disabled={isFeedbackSubmitting || !isStoryBoredFeedbackDraftReady(feedbackDraft)}
                  onClick={handleFeedback}
                >
                  <Send className='size-4' />
                  {isFeedbackSubmitting ? _('Saving') : _('Save feedback')}
                </button>
              </div>
            )}
          </section>
        )}
      </div>

      <footer className='border-base-300 flex flex-wrap items-center gap-2 border-t px-4 pb-[calc(.75rem+env(safe-area-inset-bottom))] pt-3'>
        {(composing || canRetry) && (
          <span
            id={costId}
            className='text-base-content/80 flex items-center gap-1.5 px-2 text-sm font-medium'
          >
            <Sparkle className='text-warning size-4 fill-current' aria-hidden='true' />
            {demo ? _('0 Ink') : _('1 Ink')}
          </span>
        )}
        {composing && (
          <button
            type='button'
            className='btn btn-primary min-h-11 flex-1 rounded-xl'
            disabled={!sessionKey || isSubmitting || !isStoryBoredReaderEnabled()}
            aria-describedby={`${costId} ${disclosureId}`}
            onClick={handleGenerate}
          >
            <ImagePlus className='size-4' />
            {demo ? _('Preview scene') : isSubmitting ? _('Generating') : _('Generate')}
          </button>
        )}
        {isActive && (
          <button
            type='button'
            className='btn btn-ghost min-h-11 rounded-xl'
            disabled={isSubmitting || !sessionKey || generationOwnerRef.current !== userId}
            onClick={handleCancel}
          >
            <Ban className='size-4' />
            {_('Cancel')}
          </button>
        )}
        {canRetry && (
          <button
            type='button'
            className='btn btn-primary min-h-11 flex-1 rounded-xl'
            aria-describedby={costId}
            disabled={isSubmitting || !sessionKey || generationOwnerRef.current !== userId}
            onClick={handleRetry}
          >
            <RefreshCcw className='size-4' />
            {_('Retry')}
          </button>
        )}
        {demo && visibleGeneration?.status === 'completed' && onNewPreview && (
          <button
            type='button'
            className='btn btn-ghost min-h-11 rounded-xl'
            onClick={onNewPreview}
          >
            <RefreshCcw className='size-4' /> {_('Try another style')}
          </button>
        )}
        {!demo && visibleGeneration?.status === 'completed' && (
          <button
            type='button'
            className='btn btn-ghost min-h-11 rounded-xl'
            title={_('Show in scene history')}
            onClick={() => historyRef.current?.focus()}
          >
            <Check className='size-4' />
            {_('Saved')}
          </button>
        )}
        {!composing && !canRetry && (
          <button
            type='button'
            className='btn btn-primary min-h-11 flex-1 rounded-xl'
            onClick={onClose}
          >
            <BookOpen className='size-4' />
            {_('Back to book')}
          </button>
        )}
      </footer>
    </aside>
  );
};

export default StoryBoredScenePanel;
