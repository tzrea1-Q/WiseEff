import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SharedDtsiClosureResource } from "./dependencies";
import { checkDtsPlatformSources } from "./platformCheck";

async function check(configSource: string, headers: Record<string, string>, projectProvidedPaths: string[] = []) {
  const pin = {resourceId:randomUUID(), versionId:randomUUID(), mountPath:""};
  const members = Object.entries(headers).map(([sourceName, content]) => ({id:randomUUID(), sourceName, content,
    sizeBytes:Buffer.byteLength(content), checksum:"sha256:" + createHash("sha256").update(content).digest("hex")}));
  const resource: SharedDtsiClosureResource = {...pin, name:"common", version:1, digest:"test-digest", direct:true,
    item:{id:pin.versionId, resourceId:pin.resourceId, name:"common", version:1, digest:"test-digest", changeDescription:"",
      createdAt:"2026-01-01T00:00:00Z", createdByUserId:"tester", members,
      manifest:{schemaVersion:"shared-dtsi/v1", members:members.map(({id, sourceName, sizeBytes, checksum}) =>
        ({id, sourceName, sizeBytes, checksum, role:"header"})), externalReferences:[], includeGraph:[], buildInputs:{includeSearchPaths:[]}}}};
  return checkDtsPlatformSources({name:"platform", configSource, pins:members.length ? [pin] : [], projectProvidedPaths}, members.length ? [resource] : []);
}

describe("native pinned CPP standalone platform check", () => {
  it("retains selected providers and all provable missing occurrences around a board header", async () => {
    const result = await check([
      '#include "before.h"', '#if ENABLED', '#include "board.h"', '#include "typo.h"',
      '#else', '#include "inactive.h"', '#endif', '#include "after.h"', '#include "board-2.h"',
      '#if BOARD_ONLY', '#include "maybe-true.h"', '#else', '#include "maybe-false.h"', '#endif',
      '/include/ "tail-typo.dtsi"', '/ {};',
    ].join("\r\n"), {
      "before.h":"#define ENABLED 1\n",
      "after.h":'#ifdef BOARD_ONLY\n#include "uncertain.h"\n#else\n#include "also-uncertain.h"\n#endif\n#include "nested-typo.h"\n',
    }, ["board.h", "board-2.h"]);
    expect(result.complete).toBe(false);
    expect(result.sources.map(edge => [edge.sourceName, edge.line, edge.requestedPath, edge.provider?.sourceName, edge.byProject])).toEqual([
      ["config.dts",1,"before.h","before.h",false], ["config.dts",3,"board.h",undefined,true],
      ["config.dts",4,"typo.h",undefined,false], ["config.dts",8,"after.h","after.h",false],
      ["after.h",6,"nested-typo.h",undefined,false], ["config.dts",9,"board-2.h",undefined,true],
      ["config.dts",15,"tail-typo.dtsi",undefined,false],
    ]);
    expect(result.diagnostics.map(issue => [issue.sourceName,issue.line])).toEqual([["config.dts",4],["after.h",6],["config.dts",15]]);
  });

  it("retains include evidence on GCC failure and keeps its original diagnostic line",async () => {
    const result = await check('#include "ok.h"\n#include "board.h"\n#if UNKNOWN_MACRO(1)\n#error unproven\n#endif\n#error standalone-failure\n',
      {"ok.h":"#define OK 1\n"}, ["board.h"]);
    expect(result.sources.map(edge => edge.requestedPath)).toEqual(["ok.h","board.h"]);
    expect(result.diagnostics).toEqual([{sourceName:"config.dts",line:6,message:expect.stringContaining("standalone-failure")}]);
  });

  it("keeps the rest of the compilation fully known when a missing header was inactive",async () => {
    const result = await check('#if 0\n#include "unreachable.h"\n#endif\n#include "ok.h"\n#if ENABLED\n#include "selected.h"\n#endif\n',
      {"ok.h":"#define ENABLED 1\n","selected.h":"#define SELECTED 1\n"});
    expect(result.complete).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.sources.map(edge => [edge.line, edge.provider?.sourceName])).toEqual([[4,"ok.h"],[6,"selected.h"]]);
  });

  it("preserves physical lines across spliced include arguments and multiline comments",async () => {
    const config = [
      "/* before", "*/ #if 1 /* after", "*/",
      '// a spliced comment hides the next directive \\', '#include "hidden.h"',
      '#include \\', '  "board.h"', '#endif /* trailing', '*/', '#include "typo.h"',
    ].join("\r\n");
    const result = await check(config,{},["board.h"]);
    expect(result.sources.map(edge => [edge.line,edge.requestedPath,edge.byProject])).toEqual([[6,"board.h",true],[10,"typo.h",false]]);
    expect(result.diagnostics).toEqual([{sourceName:"config.dts",line:10,message:expect.stringContaining("typo.h")}]);
  });
});
