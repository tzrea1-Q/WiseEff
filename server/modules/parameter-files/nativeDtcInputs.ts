import { posix } from "node:path";
import { mountsForEntry, resolveIncludeTarget, type PlatformIncludeMounts } from "../dts/includeTarget";

// Match the pinned dtc lexer's quoted literals, path references and complete slash directives.
// An unterminated block comment has no provable token boundary for the host compiler.
const sourceTokens = /\/\*[\s\S]*?(?:\*\/|(?<unterminated>$))|\/\/[^\n]*\n|"(?:\\[^\n]|[^"\\])*"|'(?:\\'|[^'])*'|&\{[A-Za-z0-9,._+*#?@/\-]*\}|\/(?:incbin|include|dts-v1|plugin|memreserve|bits|delete-property|delete-node|omit-if-no-ref)\//gu;
const includeArgument = /\s*"([^"\\]*)"/y;
const binaryArgument = /\s*\(\s*("(?:\\[\s\S]|[^"\\])*")/y;
type InputIssue = {file:string; line?:number; code:string; message:string};
type SourceFile = {content:string};

/** Stage the compiler's reachable frozen text closure. Native dtc opens both file directives itself. */
export function nativeDtcInputs(files: ReadonlyMap<string,SourceFile>, entries: readonly string[], searchPaths: readonly string[] = [],
  platformPackageMounts?: PlatformIncludeMounts) {
  if (!platformPackageMounts || !("projectLayers" in platformPackageMounts))
    return { ...stageUnit(files, entries, searchPaths, platformPackageMounts), entries, sourceNames: undefined };
  // Keep the virtual tree of each translation unit separate, including shared source
  // reached by both entries. The relative paths rewritten inside each unit stay valid.
  const staged = new Map<string, SourceFile>(), sourceNames = new Map<string, string>();
  const stagedEntries: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const unit = stageUnit(files, [entry], searchPaths, mountsForEntry(platformPackageMounts, index > 0));
    const root = `unit-${index}`;
    for (const [name, file] of unit.files) {
      const stagedName = posix.join(root, name);
      staged.set(stagedName, file);
      sourceNames.set(stagedName, name);
    }
    stagedEntries.push(posix.join(root, entry));
    if (unit.issue) return { files: staged, entries: stagedEntries, sourceNames, issue: unit.issue };
  }
  return { files: staged, entries: stagedEntries, sourceNames, issue: undefined };
}

function stageUnit(files: ReadonlyMap<string, SourceFile>, entries: readonly string[], searchPaths: readonly string[],
  platformPackageMounts?: PlatformIncludeMounts) {
  const staged = new Map<string,SourceFile>();
  const pending = [...entries].reverse();
  let issue: InputIssue | undefined;
  while (!issue && pending.length) {
    const name = pending.pop()!;
    if (staged.has(name)) continue;
    const file = files.get(name);
    if (!file || !name || posix.isAbsolute(name) || /[:\\\u0000-\u001f\u007f]/u.test(name) || name !== posix.normalize(name) || name === ".." || name.startsWith("../")) {
      issue = {file:name,code:"path-escape",message:"编译成员必须位于冻结输入的相对路径中。"};
      break;
    }
    staged.set(name, file);
    const {content} = file;
    if (!content.includes("/include/") && !content.includes("/incbin/")) continue;
    const edits: string[] = [];
    let cursor = 0;
    for (const token of content.matchAll(sourceTokens)) {
      const start = token.index!, end = start + token[0].length;
      if (token.groups?.unterminated !== undefined) {
        issue = {file:name,line:content.slice(0,start).split("\n").length,code:"compile-failed",message:"块注释缺少结束标记 */。"};
        break;
      }
      if (token[0] === "/incbin/") {
        binaryArgument.lastIndex = end;
        const path = binaryArgument.exec(content)?.[1];
        issue = {file:name, line:content.slice(0,start).split("\n").length, code:"external-binary-input",
          message:`/incbin/ 引用的二进制文件${path ? ` ${path}` : ""} 未纳入本次编译输入，无法生成 DTB。`};
        break;
      }
      if (token[0] !== "/include/") continue;
      includeArgument.lastIndex = end;
      const requested = includeArgument.exec(content)?.[1] ?? "";
      const target = requested ? resolveIncludeTarget(name, requested, searchPaths, files, platformPackageMounts) : {ok:false, code:"include-missing"} as const;
      if (!target.ok) {
        issue = {file:name, line:content.slice(0,start).split("\n").length, code:target.code,
          message:`/include/ 的路径${requested ? ` "${requested}"` : ""} 必须指向本次编译输入中的源码文件。`};
        break;
      }
      pending.push(target.fileName);
      const relative = posix.relative(posix.dirname(name), target.fileName);
      if (relative !== requested) {
        // Use the resolved search-path match directly in the ephemeral staging tree.
        const quote = includeArgument.lastIndex - requested.length - 2;
        edits.push(content.slice(cursor,quote), JSON.stringify(relative));
        cursor = includeArgument.lastIndex;
      }
    }
    if (edits.length) staged.set(name,{content:edits.join("") + content.slice(cursor)});
  }
  return {files:staged, issue};
}
