// Keep DOM semantics stable for list headers, primary actions and danger menus.
// Form submission and disabled state belong to the action's caller.
const styles = {
  primary: { type: "primary", variant: "default" },
  outline: { type: "default", variant: "outline" },
  ghost: { type: "text", variant: "ghost" },
  link: { type: "link", variant: "link" },
  secondary: { type: "default", variant: "secondary" },
  destructive: { type: "primary", variant: "destructive" }
} as const;

export function actionStyle(intent: keyof typeof styles, density: "default" | "sm" = "default") {
  const style = styles[intent];
  return {
    type: style.type,
    size: density === "sm" ? "small" : "medium",
    danger: intent === "destructive",
    "data-slot": "button",
    "data-variant": style.variant,
    "data-size": density,
    "data-primary-action": intent === "primary" ? "true" : undefined,
    "data-destructive": intent === "destructive" ? "true" : undefined
  } as const;
}
