import { useSyncExternalStore } from 'react';

// Only the design preview runs both services on this loopback fixture.
// A session is an opt-in UI preference. It never authenticates the Reader.
const fixture = 'http://127.0.0.1:3201';
const preference = 'storybored.local-scene-demo';
const change = 'storybored:scene-demo-change';

export function canPreviewScenes(env: {
  mode: string;
  platform?: string;
  origin: string;
  api?: string;
  auth?: string;
  enabled: boolean;
}) {
  return (
    env.mode === 'development' &&
    env.platform === 'web' &&
    env.enabled &&
    env.origin === 'http://reader.storybored.localhost:3214' &&
    env.api === fixture &&
    env.auth === fixture
  );
}

function available() {
  return (
    process.env.NODE_ENV === 'development' &&
    typeof window !== 'undefined' &&
    canPreviewScenes({
      mode: process.env.NODE_ENV,
      platform: process.env['NEXT_PUBLIC_APP_PLATFORM'],
      enabled: process.env['NEXT_PUBLIC_STORYBORED_ENABLED'] !== 'false',
      origin: window.location.origin,
      api: process.env['NEXT_PUBLIC_STORYBORED_API_BASE_URL'],
      auth: process.env['NEXT_PUBLIC_SUPABASE_URL'],
    })
  );
}

type Mode = 'unavailable' | 'off' | 'active';
const inactive = (): Mode => 'unavailable';
function snapshot(): Mode {
  if (!available()) return 'unavailable';
  try {
    return window.sessionStorage.getItem(preference) === '1' ? 'active' : 'off';
  } catch {
    return 'unavailable';
  }
}

function subscribe(update: () => void) {
  if (!available()) return () => {};
  window.addEventListener(change, update);
  return () => window.removeEventListener(change, update);
}

export function useSceneDemo() {
  return useSyncExternalStore(subscribe, snapshot, inactive);
}

export function setSceneDemo(active: boolean) {
  if (!available()) return;
  if (active) window.sessionStorage.setItem(preference, '1');
  else window.sessionStorage.removeItem(preference);
  window.dispatchEvent(new Event(change));
}
