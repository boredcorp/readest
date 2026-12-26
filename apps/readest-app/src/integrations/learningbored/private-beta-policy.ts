export const LEARNINGBORED_PRIVATE_BETA_PROFILE = 'private_beta';
export const PENDING_BOOK_REMOVAL_MESSAGE =
  'Finish removing this book in the transfer queue before importing it again.';
export const LEARNINGBORED_SUPPORT_EMAIL = 'support@learningbored.com';
export const LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE =
  'This feature is unavailable during the LearningBored private beta.';

export interface LearningBoredPrivateBetaEnvironment {
  deploymentProfile?: string;
  enabled?: string;
}

export interface LearningBoredPrivateBetaPolicy {
  active: boolean;
  allowExternalLookups: boolean;
  allowExternalSync: boolean;
  allowReadAloud: boolean;
  allowTelemetry: boolean;
  allowSignUpLinks: boolean;
  allowSocialOAuth: boolean;
  allowPayments: boolean;
  allowSelfServiceAccountDeletion: boolean;
}

function getPublicEnvironment(): LearningBoredPrivateBetaEnvironment {
  return {
    deploymentProfile: process.env['NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE'],
    enabled: process.env['NEXT_PUBLIC_LEARNINGBORED_ENABLED'],
  };
}

// The pilot offer belongs to the named deployment. The broader safety policy below
// also protects local builds where the integration alone is enabled.
export function isLearningBoredPrivateBetaProfile(): boolean {
  return getPublicEnvironment().deploymentProfile === LEARNINGBORED_PRIVATE_BETA_PROFILE;
}

/**
 * A specified LearningBored profile fails closed, including misspellings. Production validation
 * separately rejects anything except `private_beta`. The feature flag also locks inherited surfaces
 * so an accidentally enabled integration can never expose them.
 */
export function getLearningBoredPrivateBetaPolicy(
  environment: LearningBoredPrivateBetaEnvironment = getPublicEnvironment(),
): LearningBoredPrivateBetaPolicy {
  const active = environment.deploymentProfile !== undefined || environment.enabled === 'true';

  return {
    active,
    allowExternalLookups: !active,
    allowExternalSync: !active,
    // Both Edge and the browser's default speech voice can send book text off device.
    allowReadAloud: !active,
    allowTelemetry: !active,
    allowSignUpLinks: !active,
    allowSocialOAuth: !active,
    allowPayments: !active,
    allowSelfServiceAccountDeletion: !active,
  };
}

// Device settings can contain a previous account's sync credentials.
export function requireExternalSync(): void {
  if (!getLearningBoredPrivateBetaPolicy().allowExternalSync)
    throw new Error(LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE);
}

// Saved quick actions can outlive the build that offered them.
export function isLearningBoredAnnotationAllowed(action: string): boolean {
  const { allowExternalLookups, allowReadAloud } = getLearningBoredPrivateBetaPolicy();
  if (action === 'tts') return allowReadAloud;
  return allowExternalLookups || !['translate', 'dictionary', 'wikipedia'].includes(action);
}

// Neither library-wide corrections nor the inherited assistant establish an account owner.
export function requireUnrestrictedReader(): void {
  if (getLearningBoredPrivateBetaPolicy().active)
    throw new Error(LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE);
}
