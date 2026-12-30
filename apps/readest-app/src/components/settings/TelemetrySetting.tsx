import { useId, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  hasTelemetryConsent,
  isTelemetryConfigured,
  optInTelemetry,
  optOutTelemetry,
  resolveSentryConfig,
  subscribeTelemetry,
} from '@/utils/telemetry';

export default function TelemetrySetting() {
  const _ = useTranslation();
  const { user } = useAuth();
  const help = useId();
  const [failed, setFailed] = useState(false);
  const enabled = useSyncExternalStore(subscribeTelemetry, hasTelemetryConsent, () => false);
  const analytics = isTelemetryConfigured();
  const diagnostics = !!resolveSentryConfig();
  if (!user || (!analytics && !diagnostics)) return null;

  return (
    <div className='w-full'>
      <h2 className='mb-2 font-medium'>{_('Privacy')}</h2>
      <div className='card border-base-200 bg-base-100 border p-4 shadow'>
        <label className='flex cursor-pointer items-center justify-between gap-4'>
          <span>{_('Share Reader analytics and errors')}</span>
          <input
            type='checkbox'
            className='toggle shrink-0'
            aria-describedby={help}
            checked={enabled}
            onChange={(event) => {
              const saved = event.target.checked ? optInTelemetry() : optOutTelemetry();
              setFailed(!saved);
            }}
          />
        </label>
        <p id={help} className='mt-2 text-sm'>
          {analytics && _('Allow PostHog to link Reader activity and errors to your account.')}{' '}
          {diagnostics && _('Allow Sentry to receive Reader error reports.')}{' '}
          {_('Optional on this browser until you sign out or turn it off.')}
        </p>
        {failed && (
          <p role='status'>
            {_(
              'Sharing is off here. Your choice could not be saved. Check browser storage settings.',
            )}
          </p>
        )}
      </div>
    </div>
  );
}
