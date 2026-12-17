import type { SearchableScalar } from "./types";

const IDENTIFIER_SEPARATORS = /[\s_\-/:@.]+/g;

export function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

export function compactSearchText(value: string): string {
  return compactNormalizedText(normalizeSearchText(value));
}

export function compactNormalizedText(normalized: string): string {
  return normalized.replace(IDENTIFIER_SEPARATORS, "");
}

export function tokenizeFieldText(value: string): string[] {
  const normalized = normalizeSearchText(value);
  if (!normalized) {
    return [];
  }
  return normalized.split(IDENTIFIER_SEPARATORS).filter(Boolean);
}

export function tokenizeQuery(query: string): string[] {
  return normalizeSearchText(query).split(/\s+/).filter(Boolean);
}

export function isIdentifierToken(token: string): boolean {
  return /^[a-z0-9]+$/.test(compactSearchText(token));
}

type SearchValues = ReadonlyArray<SearchableScalar | readonly SearchableScalar[]>;

export function visitSearchValues(values: SearchValues, visit: (text: string) => void) {
  const push = (value: SearchableScalar) => {
    if (value == null) {
      return;
    }
    const text = typeof value === "number" ? String(value) : value;
    const trimmed = text.trim();
    if (trimmed) visit(trimmed);
  };
  for (const value of values) {
    if (value !== null && typeof value === "object") {
      for (const item of value) push(item);
    } else {
      push(value);
    }
  }
}

export function flattenSearchValues(values: SearchValues): string[] {
  const seen = new Set<string>();
  visitSearchValues(values, text => seen.add(text));
  return Array.from(seen);
}
