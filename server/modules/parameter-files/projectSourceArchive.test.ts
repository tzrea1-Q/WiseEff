import JSZip from "jszip";
import { expect, it } from "vitest";
import { inspectProjectSourceArchive } from "./projectSourceDraftRoutes";

async function preview(contents: Array<[string, string | Buffer]>) {
  const zip = new JSZip();
  for (const [name, content] of contents) zip.file(name, content, { createFolders: false });
  return inspectProjectSourceArchive({ name: "board.zip", contentBase64: await zip.generateAsync({ type: "base64" }) });
}

it("preserves complete source paths, CRLF and UTF-8 BOM, and reports ignored entries", async () => {
  const dts = "\uFEFF/dts-v1/;\r\n/plugin/;\r\n";
  const result = await preview([["overlay.dtso", dts], ["lcdkit/default/devkit.dtsi", "/* VA */"],
    ["lcdkit/cmm/devkit.dtsi", "/* CMM */"], ["headers/board.h", "#define BOARD 1"], ["notes.txt", "note"]]);
  expect(result.members).toEqual([
    { sourceName: "overlay.dtso", content: dts }, { sourceName: "lcdkit/default/devkit.dtsi", content: "/* VA */" },
    { sourceName: "lcdkit/cmm/devkit.dtsi", content: "/* CMM */" }, { sourceName: "headers/board.h", content: "#define BOARD 1" }
  ]);
  expect(result.ignored).toEqual(["notes.txt"]);
});

it.each([
  [["../private/board.dtsi", ""]],
  [["a.dtsi", ""], ["a.dtsi/board.h", ""]],
  [[".wiseeff/project/unsafe.dtsi", ""]],
  [["headers/bad.h", Buffer.from([0xff])]],
  [["nested.zip", ""]],
] satisfies Array<Array<[string, string | Buffer]>>)("rejects ambiguous, unsafe and binary ZIP sources %#", async (...files) => {
  await expect(preview(files)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
});
