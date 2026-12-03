"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

const EVENT = "docdoc:external-view";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const subscribe = (callback: () => void) => {
  window.addEventListener("popstate", callback);
  window.addEventListener(EVENT, callback);
  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener(EVENT, callback);
  };
};

/** Le texte de la recherche de l'adresse : un instantané stable (une chaîne), pour que React ne relise pas à chaque rendu. */
const readSearch = () => window.location.search;

const pick = (search: string, name: string): string | null => {
  const value = new URLSearchParams(search).get(name);
  return value && UUID.test(value) ? value.toLowerCase() : null; // une valeur qui n'est pas un identifiant est ignorée
};

/**
 * Le partage reçu qu'on parcourt, et le dossier ouvert dedans, tenus dans l'adresse (`?share=<id>&folder=<id>`) : « précédent » remonte d'un dossier,
 * une adresse copiée rouvre au même endroit, et la page reste statique. `open(shareId, null)` revient à la racine du partage.
 */
export function useExternalViewParam(): { shareId: string | null; folderId: string | null; open: (shareId: string, folderId: string | null) => void } {
  const search = useSyncExternalStore(subscribe, readSearch, () => "");
  const { shareId, folderId } = useMemo(() => ({ shareId: pick(search, "share"), folderId: pick(search, "folder") }), [search]);
  const open = useCallback((nextShare: string, nextFolder: string | null) => {
    const query = new URLSearchParams({ share: nextShare, ...(nextFolder ? { folder: nextFolder } : {}) });
    window.history.pushState(null, "", `${window.location.pathname}?${query}`);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { shareId, folderId, open };
}
