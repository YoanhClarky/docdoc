"use client";

import { useEffect, useRef } from "react";

/**
 * Une fenêtre modale sur l'élément natif <dialog> : le navigateur gère le focus, l'arrière-plan inerte et la touche Échap.
 * Le composant est monté quand la fenêtre est ouverte, démonté quand elle est fermée : `onClose` est appelé aussi bien par
 * Échap que par un clic à côté.
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="modal-title"
      onClose={onClose}
      onClick={(event) => {
        // Un clic sur le fond (le <dialog> lui-même, pas son contenu) ferme la fenêtre.
        if (event.target === ref.current) ref.current?.close();
      }}
      className="m-auto max-h-[92dvh] w-[min(92vw,30rem)] overflow-y-auto rounded-lg border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/40"
    >
      <div className="p-6">
        <h2 id="modal-title" className="text-lg font-medium">
          {title}
        </h2>
        <div className="mt-4">{children}</div>
      </div>
    </dialog>
  );
}
