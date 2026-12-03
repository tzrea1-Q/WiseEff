import { stripDtsComments } from "./preprocess";
import { dtsReferencePath,DtsPathReferenceError } from "../../../src/domain/dts/reference";

export type DtsTokenKind =
  | "invalid"
  | "ident"
  | "number"
  | "string"
  | "bytes"
  | "at"
  | "amp"
  | "path-ref"
  | "colon"
  | "lt"
  | "gt"
  | "lparen"
  | "rparen"
  | "lbrace"
  | "rbrace"
  | "semi"
  | "comma"
  | "eq"
  | "operator"
  | "directive"
  | "slash"
  | "eof";

export interface DtsSpan {
  start: number;
  end: number;
}

export interface DtsToken {
  kind: DtsTokenKind;
  value: string;
  span: DtsSpan;
}

export type DtsDiagnosticReporter = (offset: number, message: string) => void;

const DIRECTIVES = new Set(["/dts-v1/", "/plugin/", "/include/", "/bits/", "/delete-node/", "/delete-property/", "/omit-if-no-ref/"]);

function isNameStart(ch: string): boolean {
  return /[A-Za-z_#]/.test(ch);
}

function isNameContinue(ch: string): boolean {
  return /[A-Za-z0-9_,.+#-]/.test(ch);
}

function isDigit(ch: string): boolean {
  return /[0-9]/.test(ch);
}

function isHexDigit(ch: string): boolean {
  return /[0-9A-Fa-f]/.test(ch);
}

function canStartDeclarationName(tokens: DtsToken[]): boolean {
  const previous = tokens.at(-1);
  return !previous || previous.kind === "lbrace" || previous.kind === "rbrace" || previous.kind === "semi"
    || previous.kind === "colon" || previous.value === "/delete-property/" || previous.value === "/delete-node/"
    || (previous.kind === "string" && tokens.at(-2)?.value === "/include/");
}

/** Lex DTS source into a token stream. Comments are stripped first (length-preserving). */
export function lexDts(source: string, report?: DtsDiagnosticReporter): DtsToken[] {
  const text = stripDtsComments(source);
  const tokens: DtsToken[] = [];
  // The delimiter distinguishes digit-leading declaration names from numbers and labels.
  const digitDeclarationName = /[0-9][A-Za-z0-9_,.+#?-]*(?=@|[ \t\r\n]*[=;{])/y;
  const compoundUnitAddress = /[0-9][A-Za-z0-9_.+#-]*,[A-Za-z0-9_,.+#-]+/y;
  let i = 0;
  let parentheses = 0;

  const push = (kind: DtsTokenKind, start: number, end: number, value = text.slice(start, end)) => {
    tokens.push({ kind, value, span: { start, end } });
  };
  const invalid = (error: Error, end: number) => {
    if (!report) throw error;
    report(i, error.message);
    push("invalid", i, end);
    i = end;
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || i === 0 && ch === "\uFEFF") {
      i += 1;
      continue;
    }

    if(ch==="&") {
      let brace=i+1;while(/\s/u.test(text[brace]??"") && brace<text.length)brace++;
      if(text[brace]==="{") {
        let end = brace + 1;
        while (end < text.length && text[end] !== "}" && !(report && text[end] === ";")) end++;
        if(text[end] !== "}") {
          invalid(new DtsPathReferenceError(`Unterminated DTS node-path reference at offset ${i}`,i),end);
          continue;
        }
        const reference=`{${text.slice(brace+1,end).trim()}}`;
        try {dtsReferencePath(reference);}catch {
          invalid(new DtsPathReferenceError(`Invalid DTS node-path reference at offset ${i}`,i),end+1);
          continue;
        }
        push("path-ref",i,end+1,reference);i=end+1;continue;
      }
    }

    if (ch === "/") {
      // Try directive: /name/
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_-]/.test(text[j])) {
        j += 1;
      }
      if (j > i + 1 && text[j] === "/") {
        const value = text.slice(i, j + 1);
        if (DIRECTIVES.has(value) || /^\/[A-Za-z0-9_-]+\//.test(value)) {
          push("directive", i, j + 1, value);
          i = j + 1;
          continue;
        }
      }
      // Bare root slash
      push("slash", i, i + 1, "/");
      i += 1;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      push("string", i, j);
      i = j;
      continue;
    }

    // dtc decompiles `/bits/ 8 <…>` to square-bracket byte arrays (`[11]`, `[05 05 05]`).
    if (ch === "[") {
      let j = i + 1;
      while (j < text.length && text[j] !== "]" && !(report && (text[j] === ";" || text[j] === "}"))) {
        j += 1;
      }
      if (text[j] !== "]") {
        invalid(new Error(`Unterminated byte array at offset ${i}`), j);
        continue;
      }
      push("bytes", i, j + 1);
      i = j + 1;
      continue;
    }

    if (isDigit(ch) && tokens.at(-1)?.kind === "at") {
      compoundUnitAddress.lastIndex = i;
      if (compoundUnitAddress.test(text)) {
        push("ident", i, compoundUnitAddress.lastIndex);
        i = compoundUnitAddress.lastIndex;
        continue;
      }
    }

    if (isDigit(ch) && canStartDeclarationName(tokens)) {
      digitDeclarationName.lastIndex = i;
      if (digitDeclarationName.test(text)) {
        push("ident", i, digitDeclarationName.lastIndex);
        i = digitDeclarationName.lastIndex;
        continue;
      }
    }

    if (ch === "0" && (text[i + 1] === "x" || text[i + 1] === "X")) {
      let j = i + 2;
      while (j < text.length && isHexDigit(text[j])) {
        j += 1;
      }
      push("number", i, j);
      i = j;
      continue;
    }

    // Negative integers (e.g. <(-1)> / legacy <-1>) and digits / bare hex unit addresses (6E, 77).
    if (ch === "-" && i + 1 < text.length && isDigit(text[i + 1])) {
      let j = i + 1;
      while (j < text.length && isDigit(text[j])) {
        j += 1;
      }
      push("number", i, j);
      i = j;
      continue;
    }

    if (isDigit(ch)) {
      let j = i + 1;
      while (j < text.length && isHexDigit(text[j])) {
        j += 1;
      }
      push("number", i, j);
      i = j;
      continue;
    }

    if (isNameStart(ch)) {
      let j = i + 1;
      const label = tokens.at(-1)?.kind === "amp";
      while (j < text.length && (label ? /[a-zA-Z0-9_]/u.test(text[j]) : isNameContinue(text[j]))) {
        j += 1;
      }
      push("ident", i, j);
      i = j;
      continue;
    }

    const single: Record<string, DtsTokenKind> = {
      "@": "at",
      "&": "amp",
      ":": "colon",
      "<": "lt",
      ">": "gt",
      "(": "lparen",
      ")": "rparen",
      "{": "lbrace",
      "}": "rbrace",
      ";": "semi",
      ",": "comma",
      "=": "eq",
      "+": "operator",
      "-": "operator",
      "*": "operator",
      "%": "operator",
      "|": "operator",
      "^": "operator",
      "~": "operator",
      "!": "operator",
      "?": "operator",
    };

    if (ch in single) {
      if (single[ch] === "operator" && parentheses === 0) {
        invalid(new Error(`Unexpected character '${ch}' at offset ${i}`), i + 1);
        continue;
      }
      if (ch === "(") parentheses += 1;
      if (ch === ")") parentheses -= 1;
      push(single[ch], i, i + 1, ch);
      i += 1;
      continue;
    }

    invalid(new Error(`Unexpected character '${ch}' at offset ${i}`), i + 1);
  }

  tokens.push({ kind: "eof", value: "", span: { start: text.length, end: text.length } });
  return tokens;
}
