"use client";

import { useEffect, useState } from "react";

import { ApiError, api, pageMeta, type PageMeta } from "@/lib/api";

const EMPTY: PageMeta = { page: 1, pageSize: 25, total: 0, totalPages: 1 };

/**
 * Une liste paginée de l'administration. `path` contient déjà la recherche, les filtres et la page : quand il change, la liste est relue.
 * Seule la réponse de la dernière requête compte (une frappe rapide en lance plusieurs, la plus ancienne peut arriver après). L'état
 * « chargement » se déduit de la réponse reçue (celle d'un autre chemin n'est pas la bonne) : rien n'est écrit de façon synchrone dans l'effet.
 */
export function useAdminList<T>(path: string, key: string, reloadKey = 0): { items: T[]; meta: PageMeta; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ path: string; reloadKey: number; items: T[]; meta: PageMeta; error: string | null } | null>(null);

  useEffect(() => {
    let alive = true;
    api<Record<string, T[]>>(path)
      .then(({ data, meta }) => alive && setState({ path, reloadKey, items: data[key] ?? [], meta: pageMeta(meta), error: null }))
      .catch((caught: unknown) => alive && setState({ path, reloadKey, items: [], meta: EMPTY, error: caught instanceof ApiError ? caught.message : "Impossible de charger la liste." }));
    return () => {
      alive = false;
    };
  }, [path, key, reloadKey]);

  const fresh = state !== null && state.path === path && state.reloadKey === reloadKey;
  return { items: state?.items ?? [], meta: state?.meta ?? EMPTY, loading: !fresh, error: fresh ? state.error : null };
}
