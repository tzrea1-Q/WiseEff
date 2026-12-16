import path from "node:path";
import { ESLint } from "eslint";
import { expect, it } from "vitest";
import { hookRegressions } from "./check-hooks-gate";

const ceilings = { "src/a.tsx": { "react-hooks/refs": 2 } };
const refs = { severity: 1, ruleId: "react-hooks/refs" };
const filePath = path.resolve("src/a.tsx");

it("blocks the former warning rules in both product and test files", async () => {
  const lint = new ESLint();
  for (const file of ["src/App.tsx", "src/App.test.tsx"]) {
    const config = await lint.calculateConfigForFile(file);
    for (const rule of ["set-state-in-effect", "refs", "preserve-manual-memoization", "exhaustive-deps", "immutability", "purity"]) {
      expect(config.rules[`react-hooks/${rule}`][0], `${file} ${rule}`).toBe(2);
    }
  }
  expect(hookRegressions([{ filePath, messages: [refs] }])).toHaveLength(1);
});

it("allows reductions and ignores unrelated warnings", () => {
  expect(hookRegressions([{ filePath, messages: [refs, { severity: 1, ruleId: "other" }] }], ceilings)).toEqual([]);
});

it("does not transfer headroom across rules or files", () => {
  expect(hookRegressions([
    { filePath, messages: [{ severity: 1, ruleId: "react-hooks/purity" }] },
    { filePath: path.resolve("src/b.tsx"), messages: [refs] }
  ], ceilings)).toEqual([
    "src/a.tsx: react-hooks/purity warnings 1 exceed baseline 0",
    "src/b.tsx: react-hooks/refs warnings 1 exceed baseline 0"
  ]);
});

it("rejects increases within a file", () => {
  expect(hookRegressions([{ filePath, messages: [refs, refs] }], ceilings)).toEqual([]);
  expect(hookRegressions([{ filePath, messages: [refs, refs, refs] }], ceilings)).toHaveLength(1);
});
