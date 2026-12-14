import type { ReactNode } from "react";
import { WiseEffIcon } from "@/components/WiseEffIcon";

/** Public account screens share the same scroll container, brand and heading. */
export function AccountAccessPage({ title, titleId, children }: {
  title: string;
  titleId: string;
  children: ReactNode;
}) {
  return <main className="auth-screen" aria-labelledby={titleId}>
    <section className="auth-panel">
      <div className="auth-brand">
        <WiseEffIcon className="auth-brand-icon" title="雷泽" />
        <div>
          <span className="eyebrow">WiseEff</span>
          <h1 id={titleId}>{title}</h1>
        </div>
      </div>
      {children}
    </section>
  </main>;
}
