import { describe, expect, it } from "vitest";
import { lexDts, type DtsToken } from "./lexer";

function kinds(tokens: DtsToken[]): string[] {
  return tokens.filter((t) => t.kind !== "eof").map((t) => t.kind);
}

function values(tokens: DtsToken[]): string[] {
  return tokens.filter((t) => t.kind !== "eof").map((t) => t.value);
}

describe("lexDts", () => {
  it("accepts a leading UTF-8 BOM without shifting original CRLF source spans", () => {
    const original='\uFEFF/dts-v1/;\r\n/ { limit = <31>; };\r\n';
    const tokens=lexDts(original);
    expect(tokens[0]).toEqual({kind:"directive",value:"/dts-v1/",span:{start:1,end:9}});
    const limit=tokens.find(token=>token.value==="limit")!;
    expect(original.slice(limit.span.start,limit.span.end)).toBe("limit");
    expect(()=>lexDts('/ { \uFEFFlimit = <31>; };')).toThrow();
  });
  it("tokenizes identifiers including hyphen and vendor comma names", () => {
    const tokens = lexDts("vendor,led-type = <1>;");
    expect(values(tokens)).toEqual(["vendor,led-type", "=", "<", "1", ">", ";"]);
    expect(kinds(tokens)).toEqual(["ident", "eq", "lt", "number", "gt", "semi"]);
  });

  it("tokenizes @ & : and braces/semicolons/commas", () => {
    const tokens = lexDts("lab:chip@6E { prop = <&ref 1>; };");
    expect(values(tokens)).toContain("lab");
    expect(values(tokens)).toContain(":");
    expect(values(tokens)).toContain("chip");
    expect(values(tokens)).toContain("@");
    expect(values(tokens)).toContain("6E");
    expect(values(tokens)).toContain("{");
    expect(values(tokens)).toContain("&");
    expect(values(tokens)).toContain("ref");
    expect(values(tokens)).toContain("}");
    expect(kinds(tokens)).toEqual([
      "ident",
      "colon",
      "ident",
      "at",
      "number",
      "lbrace",
      "ident",
      "eq",
      "lt",
      "amp",
      "ident",
      "number",
      "gt",
      "semi",
      "rbrace",
      "semi",
    ]);
  });

  it("tokenizes decimal and hexadecimal numbers", () => {
    const tokens = lexDts("<42 0x220022 0xB>");
    expect(values(tokens)).toEqual(["<", "42", "0x220022", "0xB", ">"]);
    expect(kinds(tokens).filter((k) => k === "number")).toHaveLength(3);
  });

  it("keeps comma-separated unit addresses together for nodes and deletions", () => {
    const tokens = lexDts('/ { chip@1,fe,2 { names = "a","b"; }; /delete-node/ chip@1,fe,2; };');
    expect(tokens.filter(token => token.kind === "ident" && token.value === "1,fe,2")).toHaveLength(2);
    expect(tokens.filter(token => token.kind === "comma")).toHaveLength(1);
  });

  it("distinguishes digit-leading property names from numbers in other positions", () => {
    const source = '7-port = <(1+2) 0x10>; chip@6E { 42; /delete-property/ 42; };';
    const tokens = lexDts(source).filter(token => /^[0-9]/u.test(token.value));
    expect(tokens.map(token => [token.kind, token.value])).toEqual([
      ["ident", "7-port"], ["number", "1"], ["number", "2"], ["number", "0x10"],
      ["number", "6E"], ["ident", "42"], ["ident", "42"],
    ]);
    for (const token of tokens) {
      expect(source.slice(token.span.start, token.span.end)).toBe(token.value);
    }
    expect(lexDts("1bad: chip {};")[0]?.kind).toBe("number");
  });

  it("tokenizes negative integers", () => {
    const tokens = lexDts("<-1>");
    expect(values(tokens)).toEqual(["<", "-1", ">"]);
  });

  it("tokenizes parenthesized negative integers (dtc 1.8+ cell form)", () => {
    const tokens = lexDts("<(-1) 42>");
    expect(values(tokens)).toEqual(["<", "(", "-1", ")", "42", ">"]);
  });

  it("tokenizes strings with escapes and internal comment-like text", () => {
    const tokens = lexDts(`path = "a/*not*/b\\n";`);
    const str = tokens.find((t) => t.kind === "string");
    expect(str?.value).toBe(`"a/*not*/b\\n"`);
  });

  it("tokenizes /bits/ /dts-v1/ /plugin/ /include/ directives", () => {
    const tokens = lexDts(`/dts-v1/; /plugin/; /include/ "pin.dtsi" /bits/ 8 <0x19>;`);
    expect(values(tokens).filter((v) => v.startsWith("/"))).toEqual([
      "/dts-v1/",
      "/plugin/",
      "/include/",
      "/bits/",
    ]);
    expect(kinds(tokens).filter((k) => k === "directive")).toHaveLength(4);
  });

  it("tokenizes dtc square-bracket byte arrays as a single bytes token", () => {
    const tokens = lexDts("prevfod1_product_list = [11]; rx = [05 05 05];");
    expect(tokens.filter((token) => token.kind === "bytes").map((token) => token.value)).toEqual([
      "[11]",
      "[05 05 05]"
    ]);
  });

  it("tokenizes bare root slash as slash token", () => {
    const tokens = lexDts("/ { board_id = <0>; };");
    expect(tokens[0]).toMatchObject({ kind: "slash", value: "/" });
  });

  it("strips comments before tokenizing and keeps spans aligned to source length", () => {
    const source = "a = <1>; /* skip */ b = <2>; // trail\n";
    const tokens = lexDts(source);
    expect(values(tokens)).toEqual(["a", "=", "<", "1", ">", ";", "b", "=", "<", "2", ">", ";"]);
    for (const token of tokens) {
      if (token.kind === "eof") continue;
      expect(token.span.start).toBeGreaterThanOrEqual(0);
      expect(token.span.end).toBeGreaterThan(token.span.start);
      expect(token.span.end).toBeLessThanOrEqual(source.length);
    }
  });

  it("tokenizes #address-cells style names", () => {
    const tokens = lexDts("#address-cells = <1>;");
    expect(tokens[0]).toMatchObject({ kind: "ident", value: "#address-cells" });
  });
});
