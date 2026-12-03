import { expect, it } from "vitest";
import { inspectDtsCppIncludes, prepareDtsSources, type DtsPreprocessingError } from "./cppSources";

function inputs(sources: Record<string, string>, overlayOrder: string[] = []) {
  const files = new Map(Object.entries(sources).map(([name, content]) => [name, { fileVersionId: name, content }]));
  return { entryFile: "board.dts", files, includeSearchPaths: [], overlayOrder };
}

it("collects CPP preflight diagnostics across lines and files without preparing invalid input", async () => {
  const board = '#include "defs.h"\r\n#include BAD\r\n#include "missing.dtsi"\r\n/ {};';
  const header = '#define OK 1\n#line 33 "spoof.h"\n#pragma unsupported\n';
  const input = inputs({ "board.dts": board, "defs.h": header });
  const diagnostics: DtsPreprocessingError[] = [];
  expect(inspectDtsCppIncludes(input, error => diagnostics.push(error))).toEqual([
    { sourceName: "board.dts", target: "defs.h", line: 1, column: 1 },
  ]);
  expect(diagnostics.map(error => [error.fileName, error.offset])).toEqual([
    ["board.dts", board.indexOf("#include BAD")], ["board.dts", board.indexOf('#include "missing')],
    ["defs.h", header.indexOf("#line")], ["defs.h", header.indexOf("#pragma")],
  ]);
  expect(() => inspectDtsCppIncludes(input)).toThrow(/字面路径/u);
  const prepareErrors: DtsPreprocessingError[] = [];
  const prepared = await prepareDtsSources(input, error => prepareErrors.push(error));
  expect(prepared).toBeNull();
  expect(prepareErrors.map(error => error.message)).toEqual(diagnostics.map(error => error.message));
});

it("reports each invalid statement at its original location and still checks independent CPP entries", async () => {
  const first = '/ { node {\n a = ;\n b = ;\n}; };';
  const second = '#define EMPTY\n/ { other {\n  EMPTY = <1>;\n}; };';
  const input = inputs({
    "board.dts": '#include "broken.dtsi"\n',
    "broken.dtsi": first,
    "second.dts": second,
    "valid.dts": '/ { ready {}; };',
  }, ["second.dts", "valid.dts"]);
  const diagnostics: DtsPreprocessingError[] = [], inspected: string[] = [];
  const result = await prepareDtsSources(input, error => diagnostics.push(error), name => inspected.push(name));
  expect(result).toBeNull();
  expect(inspected).toEqual(["valid.dts"]);
  expect(diagnostics.map(error => [error.fileName, error.offset])).toEqual([
    ["broken.dtsi", first.indexOf(";")], ["broken.dtsi", first.indexOf(";", first.indexOf(" b ="))],
    ["second.dts", second.indexOf("  EMPTY")],
  ]);
});

it("reports independent proof failures and each compiler error at its original member", async () => {
  const board = "#define MAKE1 one\n#define MAKE2 two\n/ { node {\n MAKE1;\n MAKE2;\n}; };";
  const header = "#error first failure\n#error second failure\n";
  const input = inputs({ "board.dts": board, "defs.h": header, "overlay.dts": '#include "defs.h"\n/ {};' }, ["overlay.dts"]);
  const diagnostics: DtsPreprocessingError[] = [];
  expect(await prepareDtsSources(input, error => diagnostics.push(error))).toBeNull();
  expect(diagnostics.map(error => [error.code, error.fileName, error.offset])).toEqual([
    ["preprocess-origin", "board.dts", board.indexOf("MAKE1;")], ["preprocess-origin", "board.dts", board.indexOf("MAKE2;")],
    ["preprocess-failed", "defs.h", 0], ["preprocess-failed", "defs.h", header.indexOf("#error second")],
  ]);
});
