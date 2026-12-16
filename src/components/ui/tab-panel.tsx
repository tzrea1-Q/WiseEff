import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";

const controls = "a[href], area[href], button, input, select, textarea, summary, audio[controls], video[controls], [tabindex], [contenteditable]";

function canEnter(element: HTMLElement) {
  if (element.tabIndex < 0 || element.matches(":disabled") || element.closest("[hidden], [inert]")) return false;
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

// Only the existence of an entry matters. Don't collect every control in a
// long table, and skip entire inactive subtrees instead of testing each leaf.
function findEntry(panel: HTMLElement) {
  const walker = panel.ownerDocument.createTreeWalker(panel, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const element = node as HTMLElement;
      if (element.hasAttribute("hidden") || element.hasAttribute("inert")) return NodeFilter.FILTER_REJECT;
      return element.matches(controls) && canEnter(element) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
  });
  return walker.nextNode() as HTMLElement | null;
}

export function TabPanel(props: Omit<ComponentPropsWithoutRef<"div">, "tabIndex">) {
  const ref = useRef<HTMLDivElement>(null);
  const flush = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    // A panel only needs one reachable control. Typing into a sibling field
    // or updating an unrelated row must not force a full style/layout scan.
    let entry: HTMLElement | undefined;
    const update = (changes: MutationRecord[]) => {
      if (panel.hidden || !["tabpanel", "region"].includes(panel.getAttribute("role") ?? "")) {
        entry = undefined;
        panel.removeAttribute("tabindex");
        return;
      }
      const current = entry;
      if (current && panel.contains(current) && !changes.some(change =>
        change.type === "attributes" ? change.target.contains(current)
          : Array.from(change.addedNodes).some(node => node.contains(current))
      )) return;
      if (!current || !panel.contains(current) || !current.matches(controls) || !canEnter(current)) {
        entry = findEntry(panel) ?? undefined;
      }
      if (entry) panel.removeAttribute("tabindex");
      else if (panel.tabIndex !== 0) panel.tabIndex = 0;
    };
    update([]);
    const observer = new MutationObserver(update);
    observer.observe(panel, { subtree: true, childList: true, attributes: true });
    for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { attributes: true, attributeFilter: ["class", "style", "hidden", "inert", "disabled"] });
    }
    flush.current = () => {
      const changes = observer.takeRecords();
      if (changes.length) update(changes);
    };
    return () => {
      flush.current = null;
      observer.disconnect();
    };
  }, []);
  // Synchronize direct React updates before paint. The observer also handles
  // independent subtree updates where the panel itself does not render.
  useLayoutEffect(() => { flush.current?.(); });
  return <div role="tabpanel" {...props} ref={ref} />;
}
