export const projectSourceExtension = /\.(?:dts|dtso|dtsi|h|hpp)$/iu;
export const projectOverlayExtension = /\.(?:dts|dtso)$/iu;

/** A canonical file path inside the project-owned source directory. */
export function isProjectSourcePath(path: string) {
  return path.length > 0 && path.length <= 240 && path.trim() === path && path.normalize("NFC") === path
    && !/[\\:"<>?#\u0000-\u001f\u007f]/u.test(path) && projectSourceExtension.test(path)
    && path.split("/").every(part => part && part !== "." && part !== ".." && part !== ".wiseeff");
}
