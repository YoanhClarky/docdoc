"use client";

import { useState } from "react";

import { VisibilityIcon, VisibilityOffIcon } from "./icons";
import { inputClass } from "./ui";

/** Un champ de mot de passe avec le bouton « afficher / masquer », comme sur les écrans Google. */
export function PasswordField({
  id,
  label,
  hint,
  className = "",
  ...props
}: { id: string; label: string; hint?: string; className?: string } & Omit<React.ComponentProps<"input">, "id" | "type">) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink">
        {label}
      </label>
      <div className="relative">
        <input id={id} type={visible ? "text" : "password"} className={`${inputClass} pr-12`} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
        <button
          type="button"
          onClick={() => setVisible((value) => !value)}
          aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 grid w-12 place-items-center rounded-r text-ink-2 hover:text-ink"
        >
          {visible ? <VisibilityOffIcon width={20} height={20} /> : <VisibilityIcon width={20} height={20} />}
        </button>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
