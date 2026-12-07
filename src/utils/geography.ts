/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface GeoPresetOption {
  label: string;
  shortLabel: string;
  regionKind: 'india' | 'global' | 'international';
}

/**
 * Ordered India-first target geography presets shared across Idea Validation steps.
 */
export const INDIA_FIRST_GEO_PRESETS: GeoPresetOption[] = [
  { label: 'India (Pan-India)', shortLabel: 'India (Pan-India)', regionKind: 'india' },
  { label: 'India (Tier-1 Metros)', shortLabel: 'Tier-1 India', regionKind: 'india' },
  { label: 'India (Tier-2 & Tier-3 Cities)', shortLabel: 'Tier-2/3 India', regionKind: 'india' },
  { label: 'Global', shortLabel: 'Global', regionKind: 'global' },
  { label: 'United States', shortLabel: 'United States', regionKind: 'international' },
  { label: 'United Kingdom & Europe', shortLabel: 'UK & Europe', regionKind: 'international' },
  { label: 'Middle East (UAE)', shortLabel: 'Middle East', regionKind: 'international' },
];

export interface ResolvedGeographyContext {
  assumedLocation: string;
  isUserSpecified: boolean;
  assumptionReason: string;
}

const INDIAN_CITY_RULES: Array<{ pattern: RegExp; location: string; reason: string }> = [
  {
    pattern: /\bhyderabad\b/i,
    location: 'Hyderabad, Telangana, India',
    reason: 'Identified Hyderabad metro focus from your idea prompt.',
  },
  {
    pattern: /\b(bengaluru|bangalore)\b/i,
    location: 'Bengaluru, Karnataka, India',
    reason: 'Identified Bengaluru tech & startup hub from your idea prompt.',
  },
  {
    pattern: /\bmumbai\b/i,
    location: 'Mumbai, Maharashtra, India',
    reason: 'Identified Mumbai metro market from your idea prompt.',
  },
  {
    pattern: /\b(delhi|new delhi|ncr|gurgaon|gurugram|noida)\b/i,
    location: 'Delhi NCR, India',
    reason: 'Identified Delhi NCR market from your idea prompt.',
  },
  {
    pattern: /\bchennai\b/i,
    location: 'Chennai, Tamil Nadu, India',
    reason: 'Identified Chennai metro market from your idea prompt.',
  },
  {
    pattern: /\bpune\b/i,
    location: 'Pune, Maharashtra, India',
    reason: 'Identified Pune metro market from your idea prompt.',
  },
  {
    pattern: /\bkolkata\b/i,
    location: 'Kolkata, West Bengal, India',
    reason: 'Identified Kolkata metro market from your idea prompt.',
  },
  {
    pattern: /\bahmedabad\b/i,
    location: 'Ahmedabad, Gujarat, India',
    reason: 'Identified Ahmedabad commercial hub from your idea prompt.',
  },
  {
    pattern: /\b(jaipur|kochi|indore|chandigarh|surat|lucknow)\b/i,
    location: 'India (Tier-2 Growth Hub)',
    reason: 'Identified Indian regional growth city from your idea prompt.',
  },
];

const EXPLICIT_INDIA_PATTERN =
  /\b(india|indian|pan[- ]?india|bharat|tier[- ]?[123]|upi|gst|fssai|lakh|lakhs|crore|crores|inr)\b|₹/i;

const EXPLICIT_GLOBAL_PATTERN =
  /\b(global|worldwide|international|multi[- ]?country|cross[- ]?border)\b/i;

const EXPLICIT_US_PATTERN =
  /\b(usa|u\.s\.a\.?|u\.s\.|united states|america|north america|silicon valley|new york|san francisco|austin|texas|california|chicago|seattle|boston)\b|\bin the us\b|\bus market\b|\bus[- ]based\b|\bus customers\b/i;

const EXPLICIT_UK_EU_PATTERN =
  /\b(uk|u\.k\.|united kingdom|britain|london|europe|european union|eu market|germany|berlin|france|paris|amsterdam)\b/i;

const EXPLICIT_MIDDLE_EAST_PATTERN =
  /\b(dubai|uae|abu dhabi|saudi arabia|riyadh|middle east|gcc)\b/i;

const EXPLICIT_APAC_PATTERN =
  /\b(singapore|southeast asia|apac|australia|sydney|melbourne|japan|tokyo)\b/i;

/**
 * Resolves the primary target geography using strict word-bounded territory detection
 * with India as the default baseline whenever no location is explicitly specified.
 */
export function resolveIdeaGeography(
  rawPrompt: string,
  explicitGeography?: string
): ResolvedGeographyContext {
  const override = explicitGeography?.trim();
  if (override) {
    return {
      assumedLocation: override,
      isUserSpecified: true,
      assumptionReason: 'Target geography selected or confirmed by you. Switch anytime below.',
    };
  }

  const text = rawPrompt.trim();

  for (const cityRule of INDIAN_CITY_RULES) {
    if (cityRule.pattern.test(text)) {
      return {
        assumedLocation: cityRule.location,
        isUserSpecified: true,
        assumptionReason: cityRule.reason,
      };
    }
  }

  if (EXPLICIT_INDIA_PATTERN.test(text)) {
    return {
      assumedLocation: 'India (Tier-1 & Tier-2 Metros)',
      isUserSpecified: true,
      assumptionReason: 'Explicit India market context detected from your idea prompt.',
    };
  }

  if (EXPLICIT_GLOBAL_PATTERN.test(text)) {
    return {
      assumedLocation: 'Global',
      isUserSpecified: true,
      assumptionReason: 'Explicit global / cross-border scope detected from your idea prompt.',
    };
  }

  if (EXPLICIT_US_PATTERN.test(text)) {
    return {
      assumedLocation: 'United States',
      isUserSpecified: true,
      assumptionReason: 'Explicit US / North America territory detected from your idea prompt.',
    };
  }

  if (EXPLICIT_UK_EU_PATTERN.test(text)) {
    return {
      assumedLocation: 'United Kingdom & Europe',
      isUserSpecified: true,
      assumptionReason: 'Explicit UK / European market detected from your idea prompt.',
    };
  }

  if (EXPLICIT_MIDDLE_EAST_PATTERN.test(text)) {
    return {
      assumedLocation: 'Middle East (UAE)',
      isUserSpecified: true,
      assumptionReason: 'Explicit Gulf / Middle East territory detected from your idea prompt.',
    };
  }

  if (EXPLICIT_APAC_PATTERN.test(text)) {
    return {
      assumedLocation: 'Singapore & APAC',
      isUserSpecified: true,
      assumptionReason: 'Explicit APAC market detected from your idea prompt.',
    };
  }

  return {
    assumedLocation: 'India (Pan-India)',
    isUserSpecified: false,
    assumptionReason:
      'India-first default applied (no region mentioned in your idea). Switch to Global or any city/country below.',
  };
}

/**
 * Returns true when a selected or resolved geography targets India.
 */
export function isIndiaGeography(geography?: string): boolean {
  if (!geography || !geography.trim()) return true;
  const g = geography.trim();
  if (EXPLICIT_INDIA_PATTERN.test(g)) return true;
  return INDIAN_CITY_RULES.some((r) => r.pattern.test(g));
}

/**
 * Returns true when the user explicitly chose a non-India geography (e.g. Global, United States).
 */
export function isExplicitNonIndiaGeography(geography?: string): boolean {
  if (!geography || !geography.trim()) return false;
  if (isIndiaGeography(geography)) return false;
  return (
    EXPLICIT_GLOBAL_PATTERN.test(geography) ||
    EXPLICIT_US_PATTERN.test(geography) ||
    EXPLICIT_UK_EU_PATTERN.test(geography) ||
    EXPLICIT_MIDDLE_EAST_PATTERN.test(geography) ||
    EXPLICIT_APAC_PATTERN.test(geography) ||
    !/\bindia\b/i.test(geography)
  );
}
