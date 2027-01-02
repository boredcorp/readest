import { PostHog, type CaptureResult } from 'posthog-js';
import { getAppVersion } from './version';

export const TELEMETRY_OPT_OUT_KEY = 'readest-telemetry-opt-out';
const CONSENT_KEY = 'readest-telemetry-consent.v1';
const CONSENT_CHANGED = 'readest-telemetry-change';
export const REDACTED_TELEMETRY_VALUE = '[REDACTED]';
export const REDACTED_SIGNED_URL = '[REDACTED_SIGNED_URL]';

export interface PostHogEnvironment {
  readonly host?: string;
  readonly key?: string;
  readonly defaultHostBase64?: string;
  readonly defaultKeyBase64?: string;
}

export interface PostHogConfig {
  readonly host: string;
  readonly key: string;
}

export interface SentryEnvironment {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
}

export interface SentryConfig {
  readonly dsn: string;
  readonly envelopeUrl: string;
  readonly environment: string;
  readonly release: string;
}

const SAFE_ERROR_MESSAGE = 'Reader error details redacted at the telemetry boundary.';
const SENTRY_SERVICE_NAME = 'storybored-reader';
const SENTRY_TAG_PATTERN = /^[a-z0-9][a-z0-9._:@/+~-]{0,199}$/iu;
const SAFE_ERROR_DIGEST_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/iu;
const CIRCULAR_VALUE = '[CIRCULAR]';
const MAX_DEPTH_VALUE = '[MAX_DEPTH]';
const TRUNCATED_VALUE = '[TRUNCATED]';
const UNSUPPORTED_VALUE = '[UNSUPPORTED]';
const MAX_DEPTH = 8;
const MAX_COLLECTION_SIZE = 100;
const MAX_STRING_LENGTH = 2_048;

const SENSITIVE_KEYS = new Set([
  'authorization',
  'bearer',
  'bearertoken',
  'body',
  'clientsecret',
  'content',
  'cookie',
  'credentials',
  'editedprompt',
  'error',
  'errormessage',
  'exception',
  'excerpt',
  'failurereason',
  'headers',
  'input',
  'instructions',
  'message',
  'output',
  'passage',
  'password',
  'passwd',
  'payload',
  'privatekey',
  'prompt',
  'promptbody',
  'promptcomposition',
  'prompttext',
  'provideroutput',
  'providerdata',
  'providerpayload',
  'providerrequest',
  'providerresponse',
  'proxyauthorization',
  'quote',
  'rawbody',
  'rawdata',
  'rawpayload',
  'rawrequest',
  'rawresponse',
  'requestbody',
  'request',
  'requestheaders',
  'responsebody',
  'response',
  'responseheaders',
  'secret',
  'selectedexcerpt',
  'selectedpassage',
  'selectedtext',
  'selection',
  'selectiontext',
  'setcookie',
  'stack',
  'stacktrace',
  'surroundingcontext',
  'systemprompt',
  'text',
  'userdirection',
  'userprompt',
]);

const SAFE_TOKEN_KEYS = new Set([
  'completiontokens',
  'inputtokens',
  'maxtokens',
  'outputtokens',
  'prompttokens',
  'tokencount',
  'totaltokens',
]);

const SAFE_PROMPT_KEYS = new Set([
  'promptchars',
  'promptcomposer',
  'prompthash',
  'promptid',
  'promptlength',
  'promptprovider',
  'prompttemplateid',
  'prompttokens',
  'promptversion',
]);

const PROVIDER_KEY_PARTS = [
  'anthropic',
  'aws',
  'fal',
  'openai',
  'provider',
  'replicate',
  's3',
  'stability',
  'stripe',
  'upstream',
];
const PAYLOAD_KEY_PARTS = ['body', 'data', 'input', 'output', 'payload', 'request', 'response'];
const SAFE_PROVIDER_METADATA_SUFFIXES = [
  'code',
  'duration',
  'durationms',
  'latency',
  'latencyms',
  'model',
  'requestid',
  'responseid',
  'status',
  'statuscode',
  'tokencount',
  'tokens',
];

const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/giu;
const SIGNED_URL_PARAMETERS = new Set([
  'access_token',
  'googleaccessid',
  'key-pair-id',
  'policy',
  'sig',
  'signature',
  'token',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-signature',
  'x-goog-credential',
  'x-goog-signature',
]);

const SAFE_ERROR_NAMES = new Set([
  'AbortError',
  'AggregateError',
  'BookFileNotFoundError',
  'ChunkLoadError',
  'DataCloneError',
  'EncodingError',
  'Error',
  'EvalError',
  'ImportError',
  'InvalidCharacterError',
  'InvalidModificationError',
  'InvalidStateError',
  'NetworkError',
  'NotAllowedError',
  'NotFoundError',
  'NotReadableError',
  'NotSupportedError',
  'OperationError',
  'QuotaExceededError',
  'RangeError',
  'ReferenceError',
  'SecurityError',
  'StoryBoredApiError',
  'SyntaxError',
  'TimeoutError',
  'TransactionInactiveError',
  'TypeError',
  'URIError',
  'UnknownError',
]);

interface SanitizeState {
  readonly seen: WeakSet<object>;
  readonly depth: number;
}

export const POSTHOG_PRIVACY_CONFIG = {
  autocapture: false,
  capture_exceptions: false,
  capture_pageleave: false,
  capture_pageview: false,
  disable_session_recording: true,
  mask_all_element_attributes: true,
  mask_all_text: true,
  before_send: sanitizePostHogCapture,
} as const;

export function resolvePostHogConfig(
  environment: PostHogEnvironment = readPostHogEnvironment(),
): PostHogConfig | null {
  const host = resolvePostHogValue(
    environment.host,
    environment.defaultHostBase64,
    isValidPostHogHost,
  );
  const key = resolvePostHogValue(environment.key, environment.defaultKeyBase64, isValidPostHogKey);

  return host && key ? { host, key } : null;
}

export function resolveSentryConfig(
  environment: SentryEnvironment = readSentryEnvironment(),
): SentryConfig | null {
  const dsn = configuredTelemetryValue(environment.dsn);
  const environmentTag = configuredTelemetryValue(environment.environment);
  const release = configuredTelemetryValue(environment.release);
  if (
    !dsn ||
    !environmentTag ||
    !release ||
    !SENTRY_TAG_PATTERN.test(environmentTag) ||
    !SENTRY_TAG_PATTERN.test(release)
  ) {
    return null;
  }

  try {
    const url = new URL(dsn);
    if (url.protocol !== 'https:' || !url.username || url.password || url.search || url.hash) {
      return null;
    }

    const pathSegments = url.pathname.split('/').filter(Boolean);
    const projectId = pathSegments.pop();
    if (!projectId || !/^[a-z0-9_-]+$/iu.test(projectId)) return null;

    const pathPrefix = pathSegments.length > 0 ? `/${pathSegments.join('/')}` : '';
    const publicKey = decodeURIComponent(url.username);
    if (!publicKey || !/^[a-z0-9_-]+$/iu.test(publicKey)) return null;

    return {
      dsn,
      envelopeUrl:
        `${url.origin}${pathPrefix}/api/${encodeURIComponent(projectId)}/envelope/` +
        `?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`,
      environment: environmentTag,
      release,
    };
  } catch {
    return null;
  }
}

export const isTelemetryConfigured = () => resolvePostHogConfig() !== null;

let owner: string | null | undefined;
let consent: { requests: AbortController; client?: PostHog } | undefined;
let blocked = false;
let sdkFailed = false;

// Neither the old default nor an old opt-out value of "false" grants consent.
export function hasTelemetryConsent(): boolean {
  if (!owner || blocked || sdkFailed || typeof window === 'undefined') return false;
  try {
    return (
      localStorage.getItem(CONSENT_KEY) === owner &&
      localStorage.getItem(TELEMETRY_OPT_OUT_KEY) !== 'true'
    );
  } catch {
    return false;
  }
}

export const hasOptedOutTelemetry = () => !hasTelemetryConsent();

export function subscribeTelemetry(listener: () => void) {
  window.addEventListener(CONSENT_CHANGED, listener);
  return () => window.removeEventListener(CONSENT_CHANGED, listener);
}

// Older builds used PostHog's default persistent storage. Expire only this project's
// identity, without loading the SDK or touching another project's preferences.
export function clearLegacyAnalytics() {
  const key = resolvePostHogConfig()?.key;
  if (!key || !/^[a-zA-Z0-9_+/-]+=*$/.test(key)) return;
  const prefix = 'ph_' + key.replace(/\+/g, 'PL').replace(/\//g, 'SL').replace(/=/g, 'EQ');
  const name = prefix + '_posthog';
  try {
    for (const suffix of ['', '__flags', '__surveys']) localStorage.removeItem(name + suffix);
    for (const suffix of [
      '_posthog',
      '_window_id',
      '_primary_window_exists',
      '_session_registered_properties',
    ]) {
      sessionStorage.removeItem(prefix + suffix);
    }
    for (const cookie of [name, name + '_cpm']) {
      const expired = cookie + '=; Path=/; Max-Age=0';
      document.cookie = expired;
      if (location.hostname === 'reader.storybored.ai')
        document.cookie = expired + '; Domain=storybored.ai';
    }
  } catch {
    // Denied storage must not prevent reading.
  }
}

function stopAnalytics() {
  const previous = consent;
  consent = undefined;
  // The SDK retries failed requests even after opt-out. Revoke their transport
  // before shutdown and never share it with a new account or a later grant.
  previous?.requests.abort();
  const client = previous?.client;
  if (!client) return;
  // reset also clears the SDK preference, so opt out last. Never interrupt sign-out.
  try {
    client.reset(true);
  } catch {
    sdkFailed = true;
  }
  try {
    client.opt_out_capturing();
  } catch {
    sdkFailed = true;
  }
  try {
    void client.shutdown().catch(() => {
      sdkFailed = true;
    });
  } catch {
    sdkFailed = true;
  }
}

export function refreshTelemetry() {
  if (typeof window === 'undefined') return;
  const config = resolvePostHogConfig();
  if (
    !owner ||
    !hasTelemetryConsent() ||
    (!config && !resolveSentryConfig()) ||
    process.env.NODE_ENV !== 'production' ||
    typeof fetch !== 'function' ||
    typeof AbortController === 'undefined'
  ) {
    stopAnalytics();
  } else if (!consent) {
    try {
      const requests = new AbortController();
      consent = { requests };
      if (config) {
        const client = new PostHog();
        consent.client = client;
        const fetchOptions: RequestInit = {
          cache: 'no-store',
          signal: requests.signal,
          keepalive: false,
        };
        client.init(config.key, {
          api_host: config.host,
          api_transport: 'fetch',
          disable_beacon: true,
          fetch_options: fetchOptions,
          persistence: 'memory',
          reuseAnonymousId: true,
          disable_persistence: true,
          opt_out_capturing_by_default: true,
          advanced_disable_flags: true,
          disable_external_dependency_loading: true,
          request_batching: false,
          ...POSTHOG_PRIVACY_CONFIG,
          before_send: (event) =>
            !requests.signal.aborted && hasTelemetryConsent()
              ? sanitizePostHogCapture(event)
              : null,
        });
        client.opt_in_capturing({ captureEventName: false });
        client.register_for_session({ $app_version: getAppVersion() });
        client.identify(owner);
      }
    } catch {
      sdkFailed = true;
      stopAnalytics();
    }
  }
  window.dispatchEvent(new Event(CONSENT_CHANGED));
}

export function setTelemetryUser(userId: string | null) {
  if (owner !== userId) {
    stopAnalytics();
    try {
      const previous = localStorage.getItem(CONSENT_KEY);
      if (previous && previous !== userId && (owner === undefined || previous === owner)) {
        localStorage.removeItem(CONSENT_KEY);
      }
    } catch {
      blocked = true;
    }
    owner = userId;
  }
  refreshTelemetry();
}

export function handleTelemetryStorage(event: StorageEvent) {
  if (!event.key || event.key === CONSENT_KEY || event.key === TELEMETRY_OPT_OUT_KEY) {
    refreshTelemetry();
  }
}

export const captureEvent = (event: string, properties?: Record<string, unknown>) => {
  if (consent?.client && hasTelemetryConsent()) {
    try {
      consent.client.capture(sanitizeTelemetryString(event), sanitizeTelemetryValue(properties));
    } catch {
      stopAnalytics();
    }
  }
};

export const captureException = (error: unknown, properties?: Record<string, unknown>) => {
  if (hasOptedOutTelemetry()) return;

  if (consent?.client) {
    const safeError = new Error(SAFE_ERROR_MESSAGE);
    safeError.name = sanitizeErrorName(error);
    try {
      consent.client.captureException(safeError, sanitizeTelemetryValue(properties));
    } catch {
      stopAnalytics();
    }
  }

  void captureSentryException(error, properties);
};

export async function captureSentryException(
  error: unknown,
  properties?: Record<string, unknown>,
  options: {
    readonly fetchImplementation?: typeof fetch;
    readonly sentryEnvironment?: SentryEnvironment;
  } = {},
): Promise<void> {
  if (!consent || !hasTelemetryConsent()) return;
  const config = resolveSentryConfig(options.sentryEnvironment);
  if (!config) return;

  try {
    const eventId = createSentryEventId();
    if (!eventId) return;

    const sentAt = new Date().toISOString();
    const event = {
      event_id: eventId,
      environment: config.environment,
      exception: {
        values: [
          {
            type: sanitizeErrorName(error),
            value: SAFE_ERROR_MESSAGE,
          },
        ],
      },
      extra: safeSentryExtra(properties),
      level: 'error',
      platform: 'javascript',
      release: config.release,
      tags: { service: SENTRY_SERVICE_NAME },
      timestamp: sentAt,
    };
    const envelope = [
      JSON.stringify({ event_id: eventId, sent_at: sentAt }),
      JSON.stringify({ content_type: 'application/json', type: 'event' }),
      JSON.stringify(event),
    ].join('\n');

    await (options.fetchImplementation ?? globalThis.fetch)(config.envelopeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body: envelope,
      keepalive: true,
      signal: consent.requests.signal,
    });
  } catch {
    // Telemetry must never surface or log the original application failure.
  }
}

export function sanitizePostHogCapture(capture: CaptureResult | null): CaptureResult | null {
  if (!capture) return null;

  const properties = sanitizeTelemetryValue(capture.properties);
  // PostHog requires its browser project token in the event properties at this stage.
  if (Object.hasOwn(capture.properties, 'token')) {
    properties['token'] = capture.properties['token'];
  }

  return {
    ...capture,
    properties,
    ...(capture.$set ? { $set: sanitizeTelemetryValue(capture.$set) } : {}),
    ...(capture.$set_once ? { $set_once: sanitizeTelemetryValue(capture.$set_once) } : {}),
  };
}

export function sanitizeTelemetryValue<T>(value: T): T {
  return sanitizeValue(value, undefined, {
    seen: new WeakSet<object>(),
    depth: 0,
  }) as T;
}

export function sanitizeTelemetryString(value: string): string {
  let sanitized = value.replace(URL_PATTERN, sanitizeUrlMatch);

  sanitized = sanitized
    .replace(
      /["']?(?:authorization|proxy-authorization)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|(?:(?:bearer|basic)\s+)?[^\s,;]+)/giu,
      'authorization=[REDACTED]',
    )
    .replace(/\b(?:bearer|basic)\s+[a-z0-9._~+/=-]+/giu, 'credential [REDACTED]')
    .replace(
      /["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|passwd|cookie)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      'credential=[REDACTED]',
    )
    .replace(
      /\b(?:(?:sk|rk)_(?:live|test)_|sk-(?:proj-)?|whsec_)[a-z0-9_-]{8,}/giu,
      REDACTED_TELEMETRY_VALUE,
    )
    .replace(/\bphc_[a-z0-9_-]{8,}/giu, REDACTED_TELEMETRY_VALUE)
    .replace(/\b(?:gh[pousr]_|github_pat_)[a-z0-9_]{20,}/giu, REDACTED_TELEMETRY_VALUE)
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu, REDACTED_TELEMETRY_VALUE)
    .replace(/\beyJ[a-z0-9_-]{5,}\.[a-z0-9_-]{5,}\.[a-z0-9_-]{5,}\b/giu, REDACTED_TELEMETRY_VALUE);

  if (sanitized.length > MAX_STRING_LENGTH) {
    return `${sanitized.slice(0, MAX_STRING_LENGTH)}${TRUNCATED_VALUE}`;
  }

  return sanitized;
}

function sanitizeValue(value: unknown, key: string | undefined, state: SanitizeState): unknown {
  if (key && shouldRedactKey(key)) return REDACTED_TELEMETRY_VALUE;
  if (value === null || value === undefined) return value;

  switch (typeof value) {
    case 'string':
      return sanitizeTelemetryString(value);
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return UNSUPPORTED_VALUE;
  }

  if (state.depth >= MAX_DEPTH) return MAX_DEPTH_VALUE;
  if (value instanceof Date) {
    try {
      return value.toISOString();
    } catch {
      return UNSUPPORTED_VALUE;
    }
  }
  if (value instanceof URL) return sanitizeTelemetryString(value.toString());
  if (value instanceof Error) {
    return {
      name: sanitizeErrorName(value),
      message: REDACTED_TELEMETRY_VALUE,
    };
  }

  if (state.seen.has(value)) return CIRCULAR_VALUE;
  state.seen.add(value);

  const nextState = { seen: state.seen, depth: state.depth + 1 };
  if (Array.isArray(value)) {
    const sanitized = value
      .slice(0, MAX_COLLECTION_SIZE)
      .map((item) => sanitizeValue(item, undefined, nextState));
    if (value.length > MAX_COLLECTION_SIZE) sanitized.push(TRUNCATED_VALUE);
    return sanitized;
  }

  const sanitized: Record<string, unknown> = {};
  let entries: [string, unknown][];
  let wasTruncated = false;
  try {
    const allEntries = Object.entries(value);
    entries = allEntries.slice(0, MAX_COLLECTION_SIZE);
    wasTruncated = allEntries.length > MAX_COLLECTION_SIZE;
  } catch {
    return UNSUPPORTED_VALUE;
  }

  for (const [entryKey, entryValue] of entries) {
    if (entryKey === '__proto__' || entryKey === 'constructor' || entryKey === 'prototype') {
      continue;
    }
    sanitized[entryKey] = sanitizeValue(entryValue, entryKey, nextState);
  }

  if (wasTruncated) sanitized['_truncated'] = TRUNCATED_VALUE;
  return sanitized;
}

function sanitizeErrorName(error: unknown): string {
  try {
    const candidate = error instanceof Error ? error.name : 'Error';
    return SAFE_ERROR_NAMES.has(candidate) ? candidate : 'Error';
  } catch {
    return 'Error';
  }
}

function shouldRedactKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (SENSITIVE_KEYS.has(normalized)) return true;

  if (
    normalized.includes('selected') &&
    ['content', 'excerpt', 'passage', 'quote', 'selection', 'text'].some((part) =>
      normalized.includes(part),
    )
  ) {
    return true;
  }

  if (normalized.includes('prompt') && !SAFE_PROMPT_KEYS.has(normalized)) return true;

  if (normalized.startsWith('raw') && PAYLOAD_KEY_PARTS.some((part) => normalized.includes(part))) {
    return true;
  }

  if (
    PROVIDER_KEY_PARTS.some((part) => normalized.includes(part)) &&
    !SAFE_PROVIDER_METADATA_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) &&
    PAYLOAD_KEY_PARTS.some((part) => normalized.includes(part))
  ) {
    return true;
  }

  if (
    normalized.includes('token') &&
    !SAFE_TOKEN_KEYS.has(normalized) &&
    !normalized.endsWith('tokencount') &&
    !normalized.endsWith('tokens')
  ) {
    return true;
  }

  return (
    normalized.includes('authorization') ||
    normalized.endsWith('apikey') ||
    normalized.endsWith('credential') ||
    normalized.endsWith('credentials') ||
    normalized.endsWith('password') ||
    normalized.endsWith('privatekey') ||
    normalized.endsWith('secret')
  );
}

function sanitizeUrlMatch(rawMatch: string): string {
  const trailingPunctuation = rawMatch.match(/[),.;!?]+$/u)?.[0] ?? '';
  const rawUrl = trailingPunctuation ? rawMatch.slice(0, -trailingPunctuation.length) : rawMatch;

  try {
    const url = new URL(rawUrl);
    if (url.username || url.password || hasSignedUrlParameter(url)) {
      return `${REDACTED_SIGNED_URL}${trailingPunctuation}`;
    }

    url.search = '';
    url.hash = '';
    return `${url.toString()}${trailingPunctuation}`;
  } catch {
    return REDACTED_TELEMETRY_VALUE;
  }
}

function hasSignedUrlParameter(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (SIGNED_URL_PARAMETERS.has(key.toLowerCase())) return true;
  }
  return false;
}

export function optInTelemetry(): boolean {
  if (!owner || sdkFailed || (!isTelemetryConfigured() && !resolveSentryConfig())) return false;
  try {
    localStorage.removeItem(TELEMETRY_OPT_OUT_KEY);
    localStorage.setItem(CONSENT_KEY, owner);
    blocked = false;
  } catch {
    blocked = true;
  }
  refreshTelemetry();
  return hasTelemetryConsent();
}

export function optOutTelemetry(): boolean {
  blocked = true;
  stopAnalytics();
  let saved = false;
  try {
    localStorage.removeItem(CONSENT_KEY);
  } catch {
    // Try the independent deny marker even if deleting the old grant failed.
  }
  try {
    localStorage.setItem(TELEMETRY_OPT_OUT_KEY, 'true');
    saved = true;
  } catch {
    // Keep this tab off even if the preference cannot be saved.
  }
  refreshTelemetry();
  return saved;
}

function readPostHogEnvironment(): PostHogEnvironment {
  return {
    host: process.env['NEXT_PUBLIC_POSTHOG_HOST'],
    key: process.env['NEXT_PUBLIC_POSTHOG_KEY'],
    defaultHostBase64: process.env['NEXT_PUBLIC_DEFAULT_POSTHOG_URL_BASE64'],
    defaultKeyBase64: process.env['NEXT_PUBLIC_DEFAULT_POSTHOG_KEY_BASE64'],
  };
}

function readSentryEnvironment(): SentryEnvironment {
  return {
    dsn: process.env['NEXT_PUBLIC_SENTRY_DSN'],
    environment: process.env['NEXT_PUBLIC_SENTRY_ENVIRONMENT'],
    release: process.env['NEXT_PUBLIC_SENTRY_RELEASE'],
  };
}

function configuredTelemetryValue(value: string | undefined): string | null {
  const configured = value?.trim();
  return configured || null;
}

function safeSentryExtra(properties: Record<string, unknown> | undefined): Record<string, string> {
  try {
    const errorDigest = properties?.['errorDigest'];
    if (typeof errorDigest !== 'string' || !SAFE_ERROR_DIGEST_PATTERN.test(errorDigest)) return {};
    return { errorDigest };
  } catch {
    return {};
  }
}

function createSentryEventId(): string | null {
  try {
    const randomUuid = globalThis.crypto?.randomUUID?.();
    if (randomUuid) return randomUuid.replaceAll('-', '');

    if (!globalThis.crypto?.getRandomValues) return null;
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function resolvePostHogValue(
  configuredValue: string | undefined,
  fallbackBase64: string | undefined,
  validate: (value: string) => boolean,
): string | null {
  if (configuredValue?.trim()) {
    const value = configuredValue.trim();
    return validate(value) ? value : null;
  }

  const fallback = decodeBase64(fallbackBase64);
  return fallback && validate(fallback) ? fallback : null;
}

function decodeBase64(value: string | undefined): string | null {
  const encoded = value?.trim();
  if (!encoded || !/^[a-z\d+/]*={0,2}$/iu.test(encoded) || encoded.length % 4 === 1) {
    return null;
  }

  try {
    const decoded = globalThis.atob?.(encoded).trim();
    return decoded || null;
  } catch {
    return null;
  }
}

function isValidPostHogHost(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      url.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function isValidPostHogKey(value: string): boolean {
  return value.trim().length > 0;
}
