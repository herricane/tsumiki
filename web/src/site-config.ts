// Single source of truth for brand/site config: ../../site.config.json
// (repo root). Forks edit that one file; worker vars are checked against
// it by scripts/check-site-config.mjs.
import raw from "../../site.config.json";

export interface SiteFeatures {
  kana: boolean;
  strokeWriting: boolean;
  pitchAccent: boolean;
  falseFriendWarnings: boolean;
  kanaKeyboard: boolean;
  preGeneratedAudio: boolean;
}

export const SITE = raw as typeof raw & { features: SiteFeatures };
export const FEATURES: SiteFeatures = SITE.features;

// Exercise kinds gated by features (foundation plan 3.3). Kinds not
// listed are language-generic and always available.
export const FEATURE_GATED_KINDS: Record<string, keyof SiteFeatures> = {
  kana_read: "kana",
  kana_write: "kana",
  writing: "strokeWriting",
  listen_type: "kanaKeyboard",
};

export function kindEnabled(kind: string): boolean {
  const f = FEATURE_GATED_KINDS[kind];
  return !f || FEATURES[f];
}
