import type { ReactNode } from "react";

// A named work area for pages whose table, queue or inspector owns the inner
// navigation. Keep one grid for the active task and no duplicate page title.
export function WorkbenchLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="workbench-page" aria-label={title}>
      <div className="workbench-grid">{children}</div>
    </section>
  );
}
