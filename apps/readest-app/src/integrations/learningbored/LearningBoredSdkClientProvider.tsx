'use client';

import React, { useMemo, useRef, type ReactNode } from 'react';
import type { AccessTokenProvider, LearningBoredFetch } from '@learningbored/sdk';

import { useTranslation } from '@/hooks/useTranslation';
import { LearningBoredClientProvider } from './LearningBoredClientContext';
import { getLearningBoredReaderConfig } from './config';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';
import { StudyAccountContext, type StudyAuth, useStudyAccount } from './study-storage';
import { createLearningBoredSdkClient, type LearningBoredSdkPort } from './sdk-client';
import {
  getReaderLearningBoredBoardThemeId,
  useReaderLearningBoredPresentationTheme,
} from './presentation/theme';
import {
  LearningBoredPresentationThemeProvider,
  LearningBoredTranslationProvider,
} from './presentation/context';

export interface LearningBoredSdkClientProviderProps {
  children: ReactNode;
  auth?: StudyAuth;
  /** Optional application-shell override; production normally uses browser fetch. */
  transport?: LearningBoredFetch;
  /** Optional application-session bearer token provider. Cookie sessions need no explicit provider. */
  getAccessToken?: AccessTokenProvider;
  /** SDK-shaped seam used by focused tests and native application shells. */
  sdkClient?: LearningBoredSdkPort;
}

const LearningBoredSdkClientProvider: React.FC<LearningBoredSdkClientProviderProps> = ({
  children,
  auth,
  transport,
  getAccessToken,
  sdkClient,
}) => {
  const config = getLearningBoredReaderConfig();
  const account = useStudyAccount(auth);
  const translate = useTranslation();
  const presentationTheme = useReaderLearningBoredPresentationTheme();
  const localRenderThemeRef = useRef(getReaderLearningBoredBoardThemeId(presentationTheme));
  localRenderThemeRef.current = getReaderLearningBoredBoardThemeId(presentationTheme);
  const client = useMemo(() => {
    const getLocalRenderThemeId = () => localRenderThemeRef.current;
    if (sdkClient) return createLearningBoredSdkClient({ sdkClient, getLocalRenderThemeId });
    if (!config.enabled || (isLearningBoredPrivateBetaProfile() && !account)) return null;

    const resolvedTransport = transport ?? globalThis.fetch?.bind(globalThis);
    if (!resolvedTransport) return null;

    return createLearningBoredSdkClient({
      apiBaseUrl: config.apiBaseUrl,
      transport: async (input, init) => {
        // Token acquisition is asynchronous. Check the actual SDK request at dispatch.
        if (account && !account.authorizes(new Headers(init?.headers).get('authorization'))) {
          throw new Error('The active study account changed.');
        }
        const response = await resolvedTransport(input, init);
        if (account && !account.isCurrent()) throw new Error('The active study account changed.');
        return response;
      },
      ...(getAccessToken ? { getAccessToken } : {}),
      getLocalRenderThemeId,
    });
  }, [account, config.apiBaseUrl, config.enabled, getAccessToken, sdkClient, transport]);

  return (
    <LearningBoredTranslationProvider value={translate}>
      <LearningBoredPresentationThemeProvider value={presentationTheme}>
        <StudyAccountContext.Provider value={account}>
          <LearningBoredClientProvider value={client}>{children}</LearningBoredClientProvider>
        </StudyAccountContext.Provider>
      </LearningBoredPresentationThemeProvider>
    </LearningBoredTranslationProvider>
  );
};

export default LearningBoredSdkClientProvider;
