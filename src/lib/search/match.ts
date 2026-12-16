import { compactNormalizedText, compactSearchText, isIdentifierToken, normalizeSearchText, tokenizeFieldText } from "./normalize";
import type { MatchKind } from "./types";

export const KIND_SCORE: Record<MatchKind, number> = {
  exact: 100,
  "field-prefix": 80,
  "token-prefix": 70,
  substring: 50,
  "compact-substring": 40,
  subsequence: 20
};

export type PreparedValue = {
  normalized: string;
  compact: string;
  tokens: string[];
  compactTokens: string[];
};

export function prepareValue(raw: string): PreparedValue {
  const normalized = normalizeSearchText(raw);
  const tokens = tokenizeFieldText(raw);
  return {
    normalized,
    compact: compactSearchText(raw),
    tokens,
    compactTokens: tokens.map(compactSearchText)
  };
}

export function prepareToken(token: string): { normalized: string; compact: string } {
  const normalized = normalizeSearchText(token);
  return { normalized, compact: compactNormalizedText(normalized) };
}

// Unranked filtering only needs membership. Substrings cover exact and prefix
// hits too, except short compact prefixes and tokens recomposed after casing.
export function compileTokenFilter(text: string) {
  const token = prepareToken(text);
  const { normalized, compact } = token;
  const shortPrefix = compact.length > 0 && compact.length < 3 && compact !== normalized;
  const subsequence = compact.length >= 4 && isIdentifierToken(normalized);
  return (value: ReturnType<typeof prepareToken> | PreparedValue) => {
    if ("tokens" in value) return matchPreparedToken(token, value) !== null;
    if (!normalized) return false;
    if (value.normalized.includes(normalized)) return true;
    if (compact.length >= 3 && value.compact.includes(compact)) return true;
    if (compact && value.compact.startsWith(compact)) return true;
    if (shortPrefix) return tokenizeFieldText(value.normalized).some(part => part.startsWith(compact));
    return subsequence && !value.normalized.includes(" ") && isOrderedSubsequence(compact, value.compact);
  };
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (haystack[j] === needle[i]) {
      i += 1;
    }
  }
  return i === needle.length;
}

export function matchPreparedToken(
  token: { normalized: string; compact: string },
  value: PreparedValue
): MatchKind | null {
  const { normalized: nToken, compact: cToken } = token;
  if (!nToken) {
    return null;
  }

  if (value.normalized === nToken || (cToken.length > 0 && value.compact === cToken)) {
    return "exact";
  }
  if (value.normalized.startsWith(nToken) || (cToken.length > 0 && value.compact.startsWith(cToken))) {
    return "field-prefix";
  }

  const tokenExact = value.tokens.some((fieldToken, index) => {
    if (fieldToken === nToken) {
      return true;
    }
    const compactToken = value.compactTokens[index];
    return Boolean(cToken) && compactToken === cToken;
  });
  if (tokenExact) {
    return "token-prefix";
  }

  const tokenPrefix = value.tokens.some((fieldToken, index) => {
    if (fieldToken.startsWith(nToken)) {
      return true;
    }
    const compactToken = value.compactTokens[index];
    return Boolean(cToken) && compactToken.startsWith(cToken);
  });
  if (tokenPrefix) {
    return "token-prefix";
  }

  if (value.normalized.includes(nToken)) {
    return "substring";
  }

  if (cToken.length >= 3 && value.compact.includes(cToken)) {
    return "compact-substring";
  }

  if (
    isIdentifierToken(nToken) &&
    cToken.length >= 4 &&
    !value.normalized.includes(" ") &&
    isOrderedSubsequence(cToken, value.compact)
  ) {
    return "subsequence";
  }

  return null;
}
