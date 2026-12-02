import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/* Les éléments de base de l'interface, dans le style de la maquette : boutons à angles peu arrondis,
   pastilles grises, cartes à filet fin et sans ombre. */

// ------------------------------------------------------------------ boutons
type Variant = "primary" | "secondary" | "text" | "danger";

const BUTTON_BASE =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded px-4 text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const BUTTON_VARIANTS: Record<Variant, string> = {
  primary: "bg-brand text-white hover:bg-brand-hover",
  secondary: "border border-line bg-white text-brand hover:bg-brand-soft",
  text: "px-3 text-brand hover:bg-brand-soft",
  danger: "bg-bad text-white hover:opacity-90",
};

export function buttonClass(variant: Variant = "primary", className = ""): string {
  return `${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${className}`.trim();
}

export function Button({
  variant = "primary",
  icon,
  className,
  children,
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: Variant; icon?: ReactNode }) {
  return (
    <button type={type} className={buttonClass(variant, className)} {...props}>
      {icon}
      {children}
    </button>
  );
}

export function ButtonLink({
  variant = "primary",
  icon,
  className,
  children,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; icon?: ReactNode }) {
  return (
    <Link className={buttonClass(variant, className)} {...props}>
      {icon}
      {children}
    </Link>
  );
}

// ------------------------------------------------------------------ pastilles
type Tone = "neutral" | "info" | "ok" | "warn";
const TONES: Record<Tone, string> = {
  neutral: "bg-hover text-[#3c4043]",
  info: "bg-brand-soft text-brand-ink",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
};

/** Une pastille d'état, comme « En préparation » ou « Introuvable » dans la maquette. */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded px-2 py-1 text-xs leading-4 whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
}

// ------------------------------------------------------------------ cartes
export function Card({ className = "", children, ...props }: ComponentProps<"section">) {
  return (
    <section className={`rounded-lg border border-line bg-white ${className}`} {...props}>
      {children}
    </section>
  );
}

// ------------------------------------------------------------------ avatar
const AVATAR_SIZES = { sm: "size-8 text-sm", lg: "size-24 text-4xl" } as const;

export function Avatar({ initials, size = "sm" }: { initials: string; size?: keyof typeof AVATAR_SIZES }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-brand font-medium text-white ${AVATAR_SIZES[size]}`}>
      {initials}
    </span>
  );
}

// ------------------------------------------------------------------ champs
export const inputClass =
  "h-12 w-full rounded border border-line bg-white px-3 text-[15px] text-ink placeholder:text-ink-2 hover:border-ink-2 focus:border-brand focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand";

export function TextField({
  label,
  id,
  hint,
  className = "",
  ...props
}: Omit<ComponentProps<"input">, "id"> & { label: string; id: string; hint?: string }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink">
        {label}
      </label>
      <input id={id} className={inputClass} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Checkbox({ id, label, ...props }: Omit<ComponentProps<"input">, "id" | "type"> & { id: string; label: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <input id={id} type="checkbox" className="mt-0.5 size-[18px] shrink-0 accent-brand" {...props} />
      <label htmlFor={id} className="text-sm text-ink">
        {label}
      </label>
    </div>
  );
}
