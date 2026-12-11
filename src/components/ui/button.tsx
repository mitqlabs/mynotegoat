import Link from "next/link";
import { forwardRef, type ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
export type ButtonSize = "sm" | "md" | "lg";

/** Class string for the shared button look — use on <a>/<Link> too. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", extra = "") {
  return ["btn", `btn-${variant}`, size === "md" ? "" : `btn-${size}`, extra].filter(Boolean).join(" ");
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize };

/** The ONE button style for the site (see `.btn` in globals.css). */
export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = "secondary", size = "md", className = "", type = "button", ...rest },
  ref,
) {
  return <button ref={ref} className={buttonClass(variant, size, className)} type={type} {...rest} />;
});

type LinkProps = React.ComponentProps<typeof Link> & { variant?: ButtonVariant; size?: ButtonSize };

/**
 * The same shared button look, rendered as a link (for buttons that open a
 * page). It is a real link (can open in a new tab) but looks exactly like Button.
 */
export const ButtonLink = forwardRef<HTMLAnchorElement, LinkProps>(function ButtonLink(
  { variant = "secondary", size = "md", className = "", ...rest },
  ref,
) {
  return <Link ref={ref} className={buttonClass(variant, size, `${className} btn-link`.trim())} {...rest} />;
});
