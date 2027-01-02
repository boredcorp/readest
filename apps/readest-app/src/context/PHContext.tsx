'use client';

import { ReactNode, useEffect } from 'react';
import { clearLegacyAnalytics, handleTelemetryStorage, refreshTelemetry } from '@/utils/telemetry';

export const CSPostHogProvider = ({ children }: { children: ReactNode }) => {
  useEffect(() => {
    clearLegacyAnalytics();
    window.addEventListener('storage', handleTelemetryStorage);
    window.addEventListener('pageshow', refreshTelemetry);
    return () => {
      window.removeEventListener('storage', handleTelemetryStorage);
      window.removeEventListener('pageshow', refreshTelemetry);
    };
  }, []);

  return <>{children}</>;
};
