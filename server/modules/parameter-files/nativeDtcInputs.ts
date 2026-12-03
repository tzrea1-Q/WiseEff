import { posix } from "node:path";
import { resolveIncludeTarget } from "../dts/configSetResolver";

// Read literal file directives outside comments, strings and character literals.
const sourceTokens = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/(?:incbin|include)\//gu;
const includeArgument = /\s*"([^"\\]*)"/y;
const binaryArgument = /\s*\(\s*("(?:\\[\s\S]|[^"\\])*")/y;
type InputIssue = {file:string; line?:number; code:string; message:string};
type SourceFile = {content:string};

/** Stage the compiler's reachable frozen text closure. Native dtc opens both file directives itself. */
export function nativeDtcInputs(files: ReadonlyMap<string,SourceFile>, entries: readonly string[], searchPaths: readonly string[] = []) {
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
      if (token[0] === "/incbin/") {
        binaryArgument.lastIndex = end;
        const path = binaryArgument.exec(content)?.[1];
        issue = {file:name, line:content.slice(0,start).split("\n").length, code:"external-binary-input",
          message:`/incbin/ 引用的二进制文件${path ? ` ${path}` : ""} 未纳入本次编译输入，无法生成 DTB。`};
        break;
      }
      if (token[0] !== "/include/") continue;
      includeArgument.lastIndex = end;
      const argument = includeArgument.exec(content);
      const target = argument && resolveIncludeTarget(name, argument[1]!, searchPaths, files);
      if (!argument || !target?.ok) {
        issue = {file:name, line:content.slice(0,start).split("\n").length, code:target?.code ?? "include-missing",
          message:`/include/ 的路径${argument ? ` "${argument[1]}"` : ""} 必须指向本次编译输入中的源码文件。`};
        break;
      }
      pending.push(target.fileName);
      const relative = posix.relative(posix.dirname(name), target.fileName);
      if (relative !== argument[1]) {
        // Use the resolved search-path match directly in the ephemeral staging tree.
        const quote = includeArgument.lastIndex - argument[1]!.length - 2;
        edits.push(content.slice(cursor,quote), JSON.stringify(relative));
        cursor = includeArgument.lastIndex;
      }
    }
    if (edits.length) staged.set(name,{content:edits.join("") + content.slice(cursor)});
  }
  return {files:staged, issue};
}
