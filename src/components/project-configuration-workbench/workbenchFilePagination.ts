// The dialog owns vertical scrolling. Keep navigation at the start of the
// table so changing pages never leaves the user at the bottom of a long list.
export function workbenchFilePagination(count: number) {
  if (count <= 50) return false;
  return { pageSize: 50, placement: ["topEnd" as const], size: "small" as const, showSizeChanger: false, showLessItems: true };
}
