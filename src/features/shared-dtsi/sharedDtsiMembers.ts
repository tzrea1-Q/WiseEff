import type { SharedDtsiDraftInput } from "@wiseeff/dto-schemas";

type Member = NonNullable<SharedDtsiDraftInput["members"]>[number];

/** webkitRelativePath includes the directory selected in the picker, outside the resource. */
export function selectedMemberPath(file: Pick<File, "name" | "webkitRelativePath">, directoryName?: string) {
  const path = file.webkitRelativePath || file.name;
  const parts = path.split("/");
  if (parts.some(part => !part || part === "." || part === "..") || /[:\\\u0000-\u001f\u007f]/u.test(path)) return null;
  if (directoryName === undefined) return path;
  if (!file.webkitRelativePath) return !directoryName && parts.length === 1 ? file.name : null;
  if (parts.length < 2 || parts[0] !== directoryName || parts.at(-1) !== file.name) return null;
  return parts.slice(1).join("/");
}

export const sourceMembers = (input: SharedDtsiDraftInput): Member[] => input.members ?? [{ sourceName: input.sourceName, content: input.content }];
export const withContent = (input: SharedDtsiDraftInput, index: number, content: string): SharedDtsiDraftInput => ({ ...input, content,
  ...(input.members ? { members: input.members.map((member, at) => at === index ? { ...member, content } : member) } : {}) });

export const hasMemberPath = (members: readonly Member[], path: string, exceptIndex = -1) =>
  members.some((member, index) => index !== exceptIndex && member.sourceName.normalize("NFC") === path.normalize("NFC"));

export const hasDuplicateMemberPaths = (members: readonly Member[]) =>
  new Set(members.map(member => member.sourceName.normalize("NFC"))).size !== members.length;

export const conflictingMembers = (existing: readonly Member[], incoming: readonly Member[]) =>
  incoming.filter(member => hasMemberPath(existing, member.sourceName));

export function mergeSourceMembers(existing: readonly Member[], incoming: readonly Member[]): Member[] {
  const merged = existing.map(old => {
    const next = incoming.find(member => member.sourceName.normalize("NFC") === old.sourceName.normalize("NFC"));
    return next ? { ...old, content: next.content } : old;
  });
  merged.push(...incoming.filter(member => !hasMemberPath(existing, member.sourceName)));
  return merged;
}
