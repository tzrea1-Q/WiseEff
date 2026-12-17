import { flattenSearchValues, tokenizeQuery, visitSearchValues } from "./normalize";
import { compileTokenFilter, KIND_SCORE, matchPreparedToken, prepareToken, prepareValue, type PreparedValue } from "./match";
import type { FieldMatch, SearchHit, SearchOptions, SearchProfile } from "./types";

type PreparedField = {
  name: string;
  weight: number;
  values: PreparedValue[];
};

type PreparedDocument<T> = {
  item: T;
  index: number;
  fields: PreparedField[];
};

function prepareDocument<T>(item: T, index: number, profile: SearchProfile<T>): PreparedDocument<T> {
  return {
    item,
    index,
    fields: profile.fields.map((field) => ({
      name: field.name,
      weight: field.weight,
      values: flattenSearchValues(field.getValues(item)).map(prepareValue)
    }))
  };
}

function scoreDocument<T>(document: PreparedDocument<T>, tokens: readonly { normalized: string; compact: string }[]): SearchHit<T> | null {
  const matchedByField = new Map<string, FieldMatch>();
  let total = 0;

  for (const token of tokens) {
    let best: FieldMatch | null = null;
    for (const field of document.fields) {
      let bestKindScore = -1;
      let bestKind: FieldMatch["kind"] | null = null;
      for (const value of field.values) {
        const kind = matchPreparedToken(token, value);
        if (!kind) {
          continue;
        }
        const kindScore = KIND_SCORE[kind];
        if (kindScore > bestKindScore) {
          bestKindScore = kindScore;
          bestKind = kind;
        }
      }
      if (!bestKind) {
        continue;
      }
      const score = bestKindScore * field.weight;
      if (!best || score > best.score) {
        best = { field: field.name, kind: bestKind, score };
      }
    }
    if (!best) {
      return null;
    }
    total += best.score;
    const existing = matchedByField.get(best.field);
    if (!existing || best.score > existing.score) {
      matchedByField.set(best.field, best);
    }
  }

  return {
    item: document.item,
    index: document.index,
    score: total,
    matchedFields: [...matchedByField.values()]
  };
}

export type SearchIndex<T> = {
  search: (query: string, options?: SearchOptions) => SearchHit<T>[];
};

export function createSearchIndex<T>(items: readonly T[], profile: SearchProfile<T>): SearchIndex<T> {
  const documents = items.map((item, index) => prepareDocument(item, index, profile));

  return {
    search(query: string, options?: SearchOptions): SearchHit<T>[] {
      const tokens = tokenizeQuery(query).map(prepareToken);
      if (tokens.length === 0) {
        return documents.map((document) => ({
          item: document.item,
          index: document.index,
          score: 0,
          matchedFields: []
        }));
      }

      const hits: SearchHit<T>[] = [];
      for (const document of documents) {
        const hit = scoreDocument(document, tokens);
        if (hit) {
          hits.push(hit);
        }
      }

      if (options?.rank) {
        hits.sort((left, right) => right.score - left.score || left.index - right.index);
      }

      return hits;
    }
  };
}

// Filter only, in input order. A large queue repeats project names, people
// and statuses. Intern prepared values within this snapshot only.
export function createOrderedFilter<T>(items: readonly T[], profile: SearchProfile<T>) {
  const ids = new Map<string, number>();
  const values: (string | ReturnType<typeof prepareToken>)[] = [];
  const documents = items.map(item => {
    const document: number[] = [];
    // Membership ignores field weights and duplicates. Intern directly without
    // allocating a set and a flattened string array for each field of each row.
    const add = (text: string) => {
      let id = ids.get(text);
      if (id === undefined) {
        id = values.length;
        ids.set(text, id);
        values.push(text);
      }
      document.push(id);
    };
    for (const field of profile.fields) visitSearchValues(field.getValues(item), add);
    return document;
  });
  function prepared(id: number) {
    const text = values[id];
    if (typeof text !== "string") return text;
    const value = prepareToken(text);
    // A combining mark can recompose on the field-token normalization pass.
    values[id] = /\p{M}/u.test(value.normalized) ? prepareValue(text) : value;
    return values[id];
  }
  const indexes = documents.map((_, i) => i);
  return (query: string) => {
    let result = indexes;
    for (const token of tokenizeQuery(query)) {
      const test = compileTokenFilter(token);
      // Memoize only for this token. Later terms visit the surviving rows only.
      const hits = new Uint8Array(values.length);
      const matches = (id: number) => {
        if (!hits[id]) hits[id] = test(prepared(id)) ? 1 : 2;
        return hits[id] === 1;
      };
      result = result.filter(i => documents[i].some(matches));
      if (!result.length) break;
    }
    return result.map(i => items[i]);
  };
}

export function searchItems<T>(
  items: readonly T[],
  query: string,
  profile: SearchProfile<T>,
  options?: SearchOptions
): SearchHit<T>[] {
  return createSearchIndex(items, profile).search(query, options);
}

export function filterItems<T>(
  items: readonly T[],
  query: string,
  profile: SearchProfile<T>,
  options?: SearchOptions
): T[] {
  return searchItems(items, query, profile, options).map((hit) => hit.item);
}

export function matchesProfile<T>(item: T, query: string, profile: SearchProfile<T>): boolean {
  return searchItems([item], query, profile).length > 0;
}

export const SEARCH_FIELD_LABELS: Record<string, string> = {
  name: "名称",
  displayName: "显示名",
  propertyKey: "属性键",
  key: "Key",
  description: "描述",
  explanation: "说明",
  documentation: "文档",
  notes: "备注",
  module: "模块",
  modulePath: "模块路径",
  moduleName: "模块",
  source: "来源",
  sourceFileName: "源文件",
  sourceNodePath: "源节点路径",
  nodePath: "节点路径",
  compatible: "compatible",
  configFormat: "配置格式",
  title: "标题",
  email: "邮箱",
  username: "用户名"
};

export function formatMatchHint(matchedFields: readonly FieldMatch[], visibleFieldNames: readonly string[]): string | null {
  const hidden = matchedFields.filter((match) => !visibleFieldNames.includes(match.field));
  if (hidden.length === 0) {
    return null;
  }
  const best = [...hidden].sort((left, right) => right.score - left.score)[0];
  if (!best) {
    return null;
  }
  return `命中：${SEARCH_FIELD_LABELS[best.field] ?? best.field}`;
}
