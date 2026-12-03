import { lexDts, type DtsDiagnosticReporter, type DtsToken } from "./lexer";
import type {
  DtsDeleteNodeCst,
  DtsDeletePropertyCst,
  DtsDirective,
  DtsDocument,
  DtsNodeCst,
  DtsPropertyCst,
  DtsValue,
  DtsValueType,
} from "./types";
import { classifyDtsValue } from "./valueTyping";
import { parseDtsValue } from "./valueAst";

export class DtsParseError extends Error {
  constructor(message: string, readonly offset: number, readonly diagnostic = message) {
    super(message);
  }
}

/**
 * `parseDtsValue` covers the DTS forms exercised by our fixtures; fall back to a value shaped
 * like the legacy `valueType` classification for any unrecognized RHS so an unusual real-world
 * property never aborts the whole document parse.
 */
function safeParseDtsValue(name: string, rawText: string, valueType: DtsValueType): DtsValue {
  try {
    return parseDtsValue(name, rawText).value;
  } catch {
    switch (valueType) {
      case "bool":
        return { kind: "boolean", present: true };
      case "empty":
        return { kind: "empty" };
      case "string-list":
        return { kind: "strings", values: [] };
      case "bytes":
        return { kind: "bytes", values: [] };
      default:
        return { kind: "mixed", segments: [] };
    }
  }
}

class Parser {
  private i = 0;
  private lastErrorOffset = -1;

  constructor(private readonly source: string, private readonly tokens: DtsToken[],
    private readonly report?: DtsDiagnosticReporter) {}

  parse(): DtsDocument {
    const directives: DtsDirective[] = [];
    const topLevel: DtsNodeCst[] = [];
    const orphanProperties: import("./types").DtsPropertyCst[] = [];

    while (!this.check("eof")) {
      const start = this.i;
      try {
        if (this.check("directive")) directives.push(this.parseDirective());
        else if (this.looksLikeNode()) topLevel.push(this.parseNode());
        // Top-level properties (fragment-style) attach to a synthetic root for indexing.
        else orphanProperties.push(this.parseProperty());
      } catch (error) {
        this.recover(error, start, false);
      }
    }

    if (orphanProperties.length > 0) {
      topLevel.unshift({
        kind: "node",
        name: "/",
        labels: [],
        isOverlayRoot: true,
        children: orphanProperties,
        span: {
          start: orphanProperties[0].span.start,
          end: orphanProperties[orphanProperties.length - 1].span.end,
        },
      });
    }

    return { directives, topLevel, source: this.source };
  }

  private peek(offset = 0): DtsToken {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)];
  }

  private check(kind: DtsToken["kind"], offset = 0): boolean {
    return this.peek(offset).kind === kind;
  }

  private advance(): DtsToken {
    const token = this.peek();
    if (token.kind !== "eof") {
      this.i += 1;
    }
    return token;
  }

  private expect(kind: DtsToken["kind"], message?: string, diagnostic?: string): DtsToken {
    const token = this.peek();
    if (token.kind !== kind) {
      throw new DtsParseError(message ?? `Expected ${kind} but found ${token.kind} (${token.value}) at ${token.span.start}`,
        token.span.start, diagnostic);
    }
    return this.advance();
  }

  /** Skip one malformed statement, respecting nested bodies and the enclosing node's closing brace. */
  private recover(error: unknown, start: number, insideNode: boolean): void {
    if (!this.report || !(error instanceof DtsParseError)) throw error;
    // The lexer has already reported invalid tokens. A single EOF can close several open scopes.
    if (!this.check("invalid") && this.lastErrorOffset !== error.offset) {
      this.report(error.offset, error.diagnostic);
      this.lastErrorOffset = error.offset;
    }
    if (this.i > start && (this.looksLikeNode() ||
      (this.check("ident") && (this.check("eq", 1) || this.check("semi", 1))))) return;
    let braces = 0;
    while (!this.check("eof")) {
      if (this.check("rbrace")) {
        if (braces === 0 && insideNode) return;
        this.advance();
        if (--braces <= 0) {
          if (this.check("semi")) this.advance();
          return;
        }
      } else {
        const token = this.advance();
        if (token.kind === "lbrace") braces++;
        if (token.kind === "semi" && braces === 0) return;
      }
    }
  }

  private parseDirective(): DtsDirective {
    const tok = this.expect("directive");
    if (tok.value === "/incbin/") throw new DtsParseError("/incbin/ 只能用于属性赋值。", tok.span.start);
    if (tok.value === "/include/") {
      const argTok = this.expect("string", "/include/ requires a string argument");
      const arg = argTok.value.slice(1, -1);
      const end = this.check("semi") ? this.advance().span.end : argTok.span.end;
      return {
        kind: "directive",
        name: tok.value,
        arg,
        unsupported: true,
        span: { start: tok.span.start, end },
      };
    }
    // /dts-v1/; /plugin/; trailing semi is typical
    if (this.check("semi")) {
      const semi = this.advance();
      return {
        kind: "directive",
        name: tok.value,
        unsupported: false,
        span: { start: tok.span.start, end: semi.span.end },
      };
    }
    return {
      kind: "directive",
      name: tok.value,
      unsupported: false,
      span: { ...tok.span },
    };
  }

  private parseNode(): DtsNodeCst {
    const start = this.peek().span.start;
    const labels: string[] = [];

    // Collect leading labels: label:label:name
    while (this.check("ident") && this.check("colon", 1)) {
      labels.push(this.advance().value);
      this.expect("colon");
    }

    let name = "";
    let unitAddress: string | undefined;
    let refTarget: string | undefined;
    let isOverlayRoot = false;

    if (this.check("path-ref")) {
      refTarget=this.advance().value;
    } else if (this.check("amp")) {
      this.advance();
      const label = this.expect("ident", "Expected label after &");
      refTarget = label.value;
      name = "";
    } else if (this.check("slash")) {
      this.advance();
      name = "/";
      isOverlayRoot = true;
    } else {
      ({ name, unitAddress } = this.parseNodeName("lbrace"));
    }

    this.expect("lbrace");
    const children: Array<DtsNodeCst | DtsPropertyCst | DtsDeletePropertyCst | DtsDeleteNodeCst> = [];

    while (!this.check("rbrace") && !this.check("eof")) {
      const statementStart = this.i;
      try {
        if (this.isDeleteDirective()) children.push(this.parseDeleteDirective());
        else if (this.looksLikeNode()) children.push(this.parseNode());
        else children.push(this.parseProperty());
      } catch (error) {
        this.recover(error, statementStart, true);
      }
    }

    const rbrace = this.expect("rbrace");
    let end = rbrace.span.end;
    if (this.check("semi")) {
      end = this.advance().span.end;
    }

    return {
      kind: "node",
      name,
      unitAddress,
      labels,
      refTarget,
      isOverlayRoot,
      children,
      span: { start, end },
    };
  }

  /**
   * Node forms: `&label {`, `/ {`, `name {`, `name@addr {`, `label:name {`, …
   * Property forms: `name = …;`, `name;`, `#address-cells = …;`
   */
  private looksLikeNode(): boolean {
    let offset = 0;
    // Skip labels label:
    while (this.check("ident", offset) && this.check("colon", offset + 1)) {
      offset += 2;
    }
    if (this.check("amp", offset) || this.check("path-ref",offset)) return true;
    if (this.check("slash", offset)) return true;
    if (!this.check("ident", offset)) return false;
    offset += 1;
    if (this.check("at", offset)) {
      offset += 1;
      if (this.check("number", offset) || this.check("ident", offset)) {
        offset += 1;
      }
    }
    return this.check("lbrace", offset);
  }

  /** `/delete-node/` and `/delete-property/` are node-body statements, not property values. */
  private isDeleteDirective(): boolean {
    return (
      this.check("directive") &&
      (this.peek().value === "/delete-node/" || this.peek().value === "/delete-property/")
    );
  }

  private parseNodeName(delimiter: "lbrace" | "semi"): { name: string; unitAddress?: string } {
    const token = this.expect("ident", "Expected node name");
    const name = token.value;
    if (!this.check("at")) return { name };
    const at = this.advance();
    // dtc preserves a trailing '@' in the node name. There is no address to index.
    if (at.span.start === token.span.end && this.check(delimiter)) return { name: `${name}@` };
    const address = this.peek();
    if (address.kind === "number" || address.kind === "ident") return { name, unitAddress: this.advance().value };
    throw new DtsParseError(`Expected unit address after @ at ${address.span.start}`, address.span.start);
  }

  private parseDeleteDirective(): DtsDeletePropertyCst | DtsDeleteNodeCst {
    const tok = this.advance();
    const { name, unitAddress } = tok.value === "/delete-node/" ? this.parseNodeName("semi")
      : { name: this.expect("ident", `Expected identifier after ${tok.value}`).value };
    const semi = this.expect("semi", `Expected ';' after ${tok.value} ${name}`);
    const span = { start: tok.span.start, end: semi.span.end };
    if (tok.value === "/delete-property/") {
      return { kind: "delete-property", name, span };
    }
    return { kind: "delete-node", name, unitAddress, span };
  }

  private parseProperty(): DtsPropertyCst {
    const nameTok = this.expect("ident", "Expected property name", "此处需要属性名。");
    const name = nameTok.value;

    if (this.check("eq")) {
      this.advance();
      const { rawText, span } = this.parsePropertyValue();
      this.expect("semi");
      const classified = classifyDtsValue(rawText, name);
      return {
        kind: "property",
        name,
        valueType: classified.valueType,
        value: safeParseDtsValue(name, rawText, classified.valueType),
        rawText,
        normalizedValue: classified.normalizedValue,
        span,
      };
    }

    const semi = this.expect("semi", `Expected ';' after property ${name}`);
    const classified = classifyDtsValue("", name);
    return {
      kind: "property",
      name,
      valueType: classified.valueType,
      value: safeParseDtsValue(name, "", classified.valueType),
      rawText: "",
      normalizedValue: classified.normalizedValue,
      // Span covers the name (presence/empty marker); value body is empty.
      span: { start: nameTok.span.start, end: semi.span.start },
    };
  }

  private parsePropertyValue(): { rawText: string; span: { start: number; end: number } } {
    if (this.check("semi")) {
      const pos = this.peek().span.start;
      throw new DtsParseError(`Expected property value at ${pos}`, pos, "属性赋值缺少值。");
    }

    const startTok = this.peek();
    let depth = 0;
    let parentheses = 0;
    let end = startTok.span.end;

    while (!this.check("eof")) {
      const tok = this.peek();
      if (tok.kind === "semi" && depth === 0) break;
      if (this.report) {
        if (tok.kind === "invalid" || tok.kind === "rbrace" || tok.kind === "semi") {
          throw new DtsParseError(`Incomplete DTS property value at ${tok.span.start}`, tok.span.start,
            "属性值未完整结束。");
        }
        if (depth === 0 && tok.kind === "ident" && this.check("eq", 1)) {
          throw new DtsParseError("Expected ';' before the next assignment", tok.span.start,
            "上一条属性赋值未在此声明前结束。");
        }
      }
      this.advance();
      if (tok.kind === "lparen") parentheses += 1;
      if (tok.kind === "rparen") parentheses -= 1;
      if (tok.kind === "lt" && parentheses === 0) depth += 1;
      if (tok.kind === "gt" && parentheses === 0) depth -= 1;
      end = tok.span.end;
    }

    const rawText = this.source.slice(startTok.span.start, end);
    return { rawText, span: { start: startTok.span.start, end } };
  }
}

export function parseDts(source: string): DtsDocument {
  return new Parser(source, lexDts(source)).parse();
}

/** Inspect unaffected statements after errors. A caller that receives any diagnostic must reject publication. */
export function parseDtsForDiagnostics(source: string, report: DtsDiagnosticReporter,
  tokens = lexDts(source, report)): DtsDocument {
  return new Parser(source, tokens, report).parse();
}
