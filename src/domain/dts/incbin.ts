import { stripDtsComments } from "./comments";
import { decodeDtsString } from "./dtsString";

export class DtsIncbinError extends SyntaxError {
  constructor(message = '/incbin/ 需要双引号中的文件路径，可在路径后同时指定偏移量和长度。') { super(message); }
}

/** Parse an external binary reference without resolving the path or materializing any data. */
export function parseDtsIncbin(raw: string, parseInteger: (text: string) => bigint) {
  // A source-preserving item must leave its following comma or semicolon visible.
  const terminated = stripDtsComments(raw + ";", true);
  if (!terminated.endsWith(";")) throw new DtsIncbinError();
  const source = terminated.slice(0, -1).trim();
  const file = /^\/incbin\/\s*\(\s*"((?:[^"\\]|\\[\s\S])*)"/u.exec(source);
  if (!file || !source.endsWith(")")) throw new DtsIncbinError();
  const path = file[1]!.replace(/\\(?:x[\da-fA-F]{1,2}|[0-7]{1,3}|[\s\S])/gu, escape => {
    if (escape === "\\x") throw new DtsIncbinError("/incbin/ 的十六进制文件名转义需要数字。");
    const decoded = decodeDtsString(escape);
    // dtc consumes the backslash before an otherwise unrecognized filename escape.
    return decoded === escape ? escape.slice(1) : decoded;
  });
  if (!path || path.includes("\0")) throw new DtsIncbinError("/incbin/ 的文件路径不能为空或含有空字符。");
  const reference = { kind: "incbin" as const, path, raw };
  const argumentsText = source.slice(file[0].length, -1).trim();
  if (!argumentsText) return reference;
  const [separator, offset, length, extra] = argumentsText.split(",", 4);
  if (separator !== "" || !offset?.trim() || !length?.trim() || extra !== undefined) throw new DtsIncbinError();
  const integer = (text: string) => {
    const token = text.trim();
    if (!(token.startsWith("(") && token.endsWith(")")) && !/^(?:0[xX][0-9a-fA-F]+|\d+)(?:[uU](?:[lL]{1,2})?|[lL]{1,2}[uU]?)?$/u.test(token)) {
      throw new DtsIncbinError("/incbin/ 的偏移量和长度需要使用整数或带括号的整数表达式。");
    }
    try { return parseInteger(token).toString(); }
    catch { throw new DtsIncbinError("/incbin/ 的偏移量和长度需要使用有效的 64 位整数或表达式。"); }
  };
  return { ...reference, offset: integer(offset), length: integer(length) };
}
