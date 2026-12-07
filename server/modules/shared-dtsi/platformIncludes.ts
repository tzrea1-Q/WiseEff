import { sharedDtsiPlatformIncludeKey, sharedDtsiPlatformIncludeSchema, type SharedDtsiDraft, type SharedDtsiPlatformInclude } from "../contracts/dtoSchemas/sharedDtsi";
import type { DtsLiteralInclude } from "../dts/cppSources";
import type { SharedDtsiDiagnostics } from "./diagnostics";

/** Acknowledgements are tied to the original source occurrence, never to a basename or a diagnostic message. */
export function trackPlatformIncludes(draft: SharedDtsiDraft, diagnostics: SharedDtsiDiagnostics,
    ownedMemberIds: ReadonlySet<string>, inherited: SharedDtsiPlatformInclude[]) {
  const members = new Map(draft.members.map(member => [member.sourceName, member.id]));
  const own = new Map((draft.platformIncludes ?? []).map(include => [sharedDtsiPlatformIncludeKey(include), include]));
  const accepted = new Set([...own.keys(), ...inherited.map(sharedDtsiPlatformIncludeKey)]);
  const matched = new Map<string, SharedDtsiPlatformInclude>();
  const incompleteMembers = new Set<string>();
  if (own.size !== (draft.platformIncludes?.length ?? 0))
    diagnostics.add(undefined, undefined, "由平台提供的同一处引用只能确认一次。");
  return {
    incompleteMembers,
    missing(name: string, literal: DtsLiteralInclude, message: string, code?: string) {
      const id = members.get(name)!;
      const supported = (literal.directive === "/include/" ? /\.dtsi?$/u : /\.(?:dts|dtsi|h|hpp)$/u).test(literal.target);
      const parsed = supported && sharedDtsiPlatformIncludeSchema.safeParse({
        memberId: id, sourceName: name, ...literal, ...diagnostics.location(name, literal.offset),
      });
      if (parsed && parsed.success) {
        const key = sharedDtsiPlatformIncludeKey(parsed.data);
        if (accepted.has(key)) {
          incompleteMembers.add(name);
          if (own.has(key) && ownedMemberIds.has(id)) matched.set(key, parsed.data);
          return true;
        }
        if (ownedMemberIds.has(id)) {
          diagnostics.add(name, literal.offset, message, code, parsed.data);
          return false;
        }
      }
      diagnostics.add(name, literal.offset, message, code);
      return false;
    },
    finish() {
      for (const [key, include] of own) {
        if (!matched.has(key)) diagnostics.add(include.sourceName, include.offset,
          `此前确认由平台提供的引用 ${include.target} 已变更或已能解析，请移除该声明后重新检查。`);
      }
      return [...matched.values()].sort((a, b) => a.sourceName < b.sourceName ? -1 : a.sourceName > b.sourceName ? 1 : a.offset - b.offset);
    },
  };
}
