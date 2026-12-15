import type { ReactNode } from "react";

type AdminWorkspaceProps = {
  navigation: ReactNode;
  className?: string;
  configurationWorkbench?: boolean;
  children: ReactNode;
};

// Configuration owns its own navigation and scroll surface. Switch both
// together so the outer shell never competes for height or keyboard focus.
export function AdminWorkspace({ navigation, configurationWorkbench, className, children }: AdminWorkspaceProps) {
  const classes = [
    "param-admin-shell",
    configurationWorkbench && "param-admin-shell--configuration-workbench",
    className
  ].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      {configurationWorkbench ? null : navigation}
      {children}
    </div>
  );
}
