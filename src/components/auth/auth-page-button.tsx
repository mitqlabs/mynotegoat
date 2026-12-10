import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * The ONE big button for the signed-out pages (sign in, What Is NoteGoat?).
 * "primary" is the solid blue Sign In look; "outline" is the white outlined
 * Try the Demo look. Pass `href` to render a link with the same look.
 */
export type AuthPageButtonVariant = "primary" | "outline";

const BASE =
  "inline-flex h-full w-full items-center justify-center rounded-[14px] px-3 py-3 text-center text-base font-semibold leading-tight disabled:opacity-50 sm:px-5";

const VARIANTS: Record<AuthPageButtonVariant, string> = {
  primary: "bg-[var(--brand-primary)] text-white",
  outline: "border border-[var(--line-strong)] bg-white text-[var(--text-main)] hover:bg-[var(--bg-soft)]",
};

export function authPageButtonClass(variant: AuthPageButtonVariant = "outline", extra = "") {
  return [BASE, VARIANTS[variant], extra].filter(Boolean).join(" ");
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: AuthPageButtonVariant;
  href?: string;
  children: ReactNode;
};

export function AuthPageButton({ variant = "outline", href, className = "", children, type = "button", ...rest }: Props) {
  const cls = authPageButtonClass(variant, className);
  if (href) {
    return (
      <Link href={href} className={cls}>
        {children}
      </Link>
    );
  }
  return (
    <button type={type} className={cls} {...rest}>
      {children}
    </button>
  );
}
