/** Recheck project eligibility on return to the page and after a local configuration request. */
export function watchReloadCandidateChanges(projectId: string, refresh: () => void): () => void {
  let timer: number | undefined;
  const schedule = () => {
    if (document.visibilityState === "hidden" || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      refresh();
    }, 0);
  };
  const onProjectChange = (event: Event) => {
    if ((event as CustomEvent<{ projectId: string }>).detail?.projectId === projectId) schedule();
  };
  window.addEventListener("focus", schedule);
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("wiseeff:canonical-requests-changed", onProjectChange);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", schedule);
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("wiseeff:canonical-requests-changed", onProjectChange);
  };
}
