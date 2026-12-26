import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';
import type { ProofreadRule } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { autoUploadEnabled } from './auto-upload';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

// Device settings have no verified owner. Never copy a previous reader's selected text
// or provider configuration into a new account's session or its next settings save.
export function readerPreferences(settings: SystemSettings): SystemSettings {
  if (!getLearningBoredPrivateBetaPolicy().active) return settings;
  return {
    ...settings,
    autoUpload: autoUploadEnabled(settings.autoUpload),
    aiSettings: { ...DEFAULT_AI_SETTINGS },
    globalViewSettings: { ...settings.globalViewSettings, proofreadRules: [] },
  };
}

export function readerAssistantEnabled(settings?: AISettings): boolean {
  return !getLearningBoredPrivateBetaPolicy().active && settings?.enabled === true;
}

export function libraryRules(rules?: ProofreadRule[]): ProofreadRule[] {
  return getLearningBoredPrivateBetaPolicy().active || !Array.isArray(rules) ? [] : rules;
}

// Older merged view settings can also carry a copy of the library's rules.
export function bookRules(rules?: ProofreadRule[]): ProofreadRule[] {
  if (!Array.isArray(rules)) return [];
  return getLearningBoredPrivateBetaPolicy().active
    ? rules.filter((rule) => rule?.scope === 'selection' || rule?.scope === 'book')
    : rules;
}
