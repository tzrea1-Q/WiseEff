import { stripDtsComments } from "./comments";

/** The standalone DTS /plugin/ directive may follow /dts-v1/ on the same line. */
export function isPluginOverlay(source: string): boolean {
  return /(?:^|;)\s*\/plugin\/\s*;/u.test(stripDtsComments(source).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gsu, "x"));
}
