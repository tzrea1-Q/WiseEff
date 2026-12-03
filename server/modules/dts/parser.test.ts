import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lexDts } from "./lexer";
import { parseDts, parseDtsForDiagnostics } from "./parser";

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../parameter-files/__fixtures__/dts-teaching-sample.dts",
);

describe("parseDts", () => {
  it("reports independent lexical and syntax errors while preserving other statements and offsets", () => {
    const source = '\uFEFF// 🔎\r\n/ { a { good = "{};"; wire = %; missing = ; bytes = [fe; enabled; }; b { = <1>; }; };';
    const errors: { offset: number; message: string }[] = [];
    const report = (offset: number, message: string) => errors.push({ offset, message });
    const tokens = lexDts(source, report);
    const doc = parseDtsForDiagnostics(source, report, tokens);
    expect(errors.sort((a, b) => a.offset - b.offset)).toEqual([
      {offset:source.indexOf("%"), message:expect.stringMatching(/Unexpected character/u)},
      {offset:source.indexOf(";", source.indexOf("missing")), message:"属性赋值缺少值。"},
      {offset:source.indexOf("["), message:expect.stringMatching(/Unterminated byte array/u)},
      {offset:source.indexOf("= <1>"), message:"此处需要属性名。"},
    ]);
    expect(doc.topLevel[0]?.children).toMatchObject([
      {name:"a", children:[{name:"good", rawText:'"{};"'}, {name:"enabled"}]},
      {name:"b", children:[]},
    ]);
    expect(() => parseDts(source)).toThrow(/Unexpected character/u);
  });

  it("recovers at enclosing braces and later declarations even if a cell list or semicolon is missing", () => {
    const source = '/ { bad = <1; good = <2>; inner { missingSemi }; later { = ; }; };';
    const offsets: number[] = [];
    const doc = parseDtsForDiagnostics(source, offset => offsets.push(offset));
    expect(offsets).toEqual([source.indexOf(";"), source.indexOf("}"), source.lastIndexOf("=")]);
    expect(doc.topLevel[0]?.children).toMatchObject([{name:"good"}, {name:"inner"}, {name:"later"}]);
  });

  it("checks the assignment following a missing semicolon and resynchronizes after an invalid path reference", () => {
    const source = '/ { previous = <1>\nsecond = ; broken = <&{/../bad}>; good; };';
    const offsets: number[] = [];
    const doc = parseDtsForDiagnostics(source, offset => offsets.push(offset));
    expect(offsets.sort((a, b) => a - b)).toEqual([source.indexOf("second"), source.indexOf(";"), source.indexOf("&")]);
    expect(doc.topLevel[0]?.children).toMatchObject([{name:"good"}]);
  });

  it("keeps strict and diagnostic parsing identical for valid nested statements", () => {
    const source = readFileSync(fixturePath, "utf8");
    expect(parseDtsForDiagnostics(source, (_offset, message) => {throw new Error(message);})).toEqual(parseDts(source));
  });

  it("rejects an assignment without a value while accepting a boolean property", () => {
    expect(() => parseDts('/ { node { status = ; }; };')).toThrow(/at \d+/);
    expect(() => parseDts('/ { node { enabled; }; };')).not.toThrow();
  });
  it("parses node forms: name@addr, label:name, &label, and root /", () => {
    const doc = parseDts(`
/dts-v1/;
/ {
	board_id = <0>;
};
lab:chip@6E {
	reg = <0x6e>;
};
&demo_integer {
	single_value = <42>;
};
`);
    expect(doc.directives.map((d) => d.name)).toContain("/dts-v1/");
    const root = doc.topLevel.find((n) => n.isOverlayRoot);
    expect(root).toMatchObject({ kind: "node", name: "/", isOverlayRoot: true });
    const chip = doc.topLevel.find((n) => n.name === "chip");
    expect(chip).toMatchObject({
      kind: "node",
      name: "chip",
      unitAddress: "6E",
      labels: ["lab"],
    });
    const overlay = doc.topLevel.find((n) => n.refTarget === "demo_integer");
    expect(overlay).toMatchObject({
      kind: "node",
      refTarget: "demo_integer",
      name: "",
    });
  });

  it("parses integer, multi-line matrix, string-list, /bits/, phandle, multi-group, bool, empty", () => {
    const doc = parseDts(`
&demo {
	single = <42>;
	matrix = <
		16 100
		6 15>;
	strings = "a", "b";
	bytes = /bits/ 8 <0x19 0x01>;
	ph = <&gpio 29 0>;
	groups = <1 2>,<3 4>;
	okay;
	ranges;
};
`);
    const node = doc.topLevel[0];
    expect(node.kind).toBe("node");
    const props = Object.fromEntries(
      node.children.filter((c) => c.kind === "property").map((p) => [p.name, p]),
    );
    expect(props.single.rawText).toContain("<42>");
    expect(props.matrix.rawText).toContain("16");
    expect(props.strings.rawText).toContain('"a"');
    expect(props.bytes.rawText).toContain("/bits/");
    expect(props.ph.rawText).toContain("&gpio");
    expect(props.groups.rawText).toContain(",");
    expect(props.okay).toMatchObject({ name: "okay", rawText: "" });
    expect(props.ranges).toMatchObject({ name: "ranges", rawText: "" });
    for (const p of Object.values(props)) {
      expect(p.span.end).toBeGreaterThan(p.span.start);
    }
  });

  it("parses dtc square-bracket byte array property values", () => {
    const doc = parseDts(`/dts-v1/;

/ {
	amba {
		prevfod1_product_list = [11];
		rx_mod_cm_cfg = [05 05 05];
	};
};
`);
    const root = doc.topLevel[0];
    expect(root.kind).toBe("node");
    const amba = root.children.find((child) => child.kind === "node" && child.name === "amba");
    expect(amba?.kind).toBe("node");
    if (amba?.kind !== "node") throw new Error("expected amba node");
    const props = Object.fromEntries(
      amba.children.filter((child) => child.kind === "property").map((prop) => [prop.name, prop])
    );
    expect(props.prevfod1_product_list).toMatchObject({
      rawText: "[11]",
      value: { kind: "bytes", values: [0x11] }
    });
    expect(props.rx_mod_cm_cfg).toMatchObject({
      rawText: "[05 05 05]",
      value: { kind: "bytes", values: [5, 5, 5] }
    });
  });

  it("accepts the optional include terminator without treating it as a property", () => {
    const doc = parseDts('/include/ "pin.dtsi";\n/ { enabled; };');
    expect(doc.directives[0]).toMatchObject({ name: "/include/",arg: "pin.dtsi",unsupported: true });
    expect(doc.topLevel[0]?.children[0]).toMatchObject({ kind: "property",name: "enabled" });
  });

  it("parses /dts-v1/ /plugin/ and marks /include/ unsupported without expanding", () => {
    const doc = parseDts(`/dts-v1/;
/plugin/;
/include/ "pin.dtsi"
/ { a = <1>; };
`);
    expect(doc.directives).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "/dts-v1/", unsupported: false }),
        expect.objectContaining({ name: "/plugin/", unsupported: false }),
        expect.objectContaining({
          name: "/include/",
          arg: "pin.dtsi",
          unsupported: true,
        }),
      ]),
    );
    expect(doc.topLevel).toHaveLength(1);
    expect(doc.source).toContain('/include/ "pin.dtsi"');
  });

  it("parses the teaching fixture into a document with spans and top-level nodes", () => {
    const sample = readFileSync(fixturePath, "utf8");
    const doc = parseDts(sample);
    expect(doc.source).toBe(sample);
    expect(doc.directives.some((d) => d.name === "/include/" && d.unsupported)).toBe(true);
    expect(doc.topLevel.length).toBeGreaterThan(5);
    const addressed = doc.topLevel.flatMap(function collect(n): typeof doc.topLevel {
      const nested = n.children.filter((c) => c.kind === "node");
      return [n, ...nested.flatMap(collect)];
    });
    expect(addressed.some((n) => n.name === "chip" && n.unitAddress === "6E")).toBe(true);
    expect(addressed.some((n) => n.refTarget === "demo_multi_ref")).toBe(true);
  });
});
