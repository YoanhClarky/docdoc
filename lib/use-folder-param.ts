"use client";

import { useCallback, useSyncExternalStore } from "react";

const EVENT = "docdoc:folder";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const subscribe = (callback: () => void) => {
  window.addEventListener("popstate", callback);
  window.addEventListener(EVENT, callback);
  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener(EVENT, callback);
  };
};

const read = (): string | null => {
  const value = new URLSearchParams(window.location.search).get("folder");
  return value && UUID.test(value) ? value.toLowerCase() : null; // une valeur qui n'est pas un identifiant est ignorée
};

/**
 * Le dossier ouvert, tenu dans l'adresse (`?folder=<identifiant>`) : le bouton « précédent » du navigateur remonte d'un dossier, une adresse copiée
 * ouvre directement ce dossier, et la page reste statique (rien n'est lu côté serveur). `open(null)` revient à la racine.
 */
export function useFolderParam(): [string | null, (folderId: string | null) => void] {
  const folderId = useSyncExternalStore(subscribe, read, () => null);
  const open = useCallback((next: string | null) => {
    window.history.pushState(null, "", next ? `${window.location.pathname}?folder=${next}` : window.location.pathname);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [folderId, open];
}
