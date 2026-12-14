import { createContext, type ReactNode } from "react";

export type SettingsFormActionsProps = {
  saving: boolean;
  saveDisabled: boolean;
  saveLabel: string;
  onDiscard: () => void;
};

// A lazy route can supply its controls without making every leave guard load them.
export const SettingsFormActionsContext = createContext<((props: SettingsFormActionsProps) => ReactNode) | null>(null);
