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
export function withContent(input: SharedDtsiDraftInput, index: number, content: string): SharedDtsiDraftInput {
  if (input.content === content && (!input.members || input.members[index]?.content === content)) return input;
  return { ...input, content,
    ...(input.members ? { members: input.members.map((member, at) => at === index ? { ...member, content } : member) } : {}) };
}

// Do not serialize the entire source tree on every keystroke. Identities and
// order matter, including for a replacement with identical source text.
export function sameMembers(left: readonly Member[], right: readonly Member[]) {
  return left === right || (left.length === right.length && left.every((member, index) => {
    const other = right[index]!;
    return member === other || (member.id === other.id && member.sourceName === other.sourceName && member.content === other.content);
  }));
}

export const hasMemberPath = (members: readonly Member[], path: string, exceptIndex = -1) =>
  members.some((member, index) => index !== exceptIndex && member.sourceName.normalize("NFC") === path.normalize("NFC"));

export const hasDuplicateMemberPaths = (members: readonly Member[]) =>
  new Set(members.map(member => member.sourceName.normalize("NFC"))).size !== members.length;

export function conflictingMembers(existing: readonly Member[], incoming: readonly Member[]) {
  const paths = new Set(existing.map(member => member.sourceName.normalize("NFC")));
  return incoming.filter(member => paths.has(member.sourceName.normalize("NFC")));
}

export function mergeSourceMembers(existing: readonly Member[], incoming: readonly Member[]): Member[] {
  const positions = new Map(existing.map((member, index) => [member.sourceName.normalize("NFC"), index]));
  const merged = existing.slice();
  for (const next of incoming) {
    const index = positions.get(next.sourceName.normalize("NFC"));
    if (index === undefined) merged.push(next);
    else if (next.content !== existing[index]!.content) merged[index] = { ...existing[index]!, content: next.content };
  }
  return merged;
}
