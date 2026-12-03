"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api, formatDate, type NotificationItem } from "@/lib/api";

import { BellIcon } from "./icons";

const POLL_MS = 30_000;

/**
 * La cloche des notifications dans l'application : une pastille avec le nombre de non lues, et un panneau qui liste les dernières.
 * L'écran interroge l'API toutes les 30 secondes tant que l'onglet est visible, et au moment où on ouvre le panneau. Cliquer une
 * notification la marque lue et ouvre « Partagés avec moi » (ou « Partages externes », pour un partage entre organisations).
 */
export function NotificationBell() {
  const router = useRouter();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0); // incrémenté pour relire tout de suite (ouverture du panneau, action de l'utilisateur)
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    api<{ notifications: NotificationItem[] }>("/notifications?pageSize=10")
      .then(({ data, meta }) => {
        if (!alive) return;
        setItems(data.notifications);
        setUnread(Number(meta["unreadCount"] ?? 0));
        setError(null);
      })
      .catch((caught: unknown) => {
        if (alive && caught instanceof ApiError && caught.status !== 401) setError(caught.message);
      });
    return () => {
      alive = false;
    };
  }, [tick]);

  // Une lecture régulière, seulement quand l'onglet est visible (rien ne sert d'interroger en arrière-plan).
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setTick((value) => value + 1);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  // Échap et un clic à côté ferment le panneau ; Échap rend le focus à la cloche.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const refresh = useCallback(() => setTick((value) => value + 1), []);

  async function openItem(item: NotificationItem) {
    setOpen(false);
    if (!item.read) await api(`/notifications/${item.id}/read`, { method: "POST" }).catch(() => undefined);
    refresh();
    if (item.type === "DOCUMENT_SHARED" || item.type === "FOLDER_SHARED") router.push("/shared");
    else if (item.type.startsWith("EXTERNAL_SHARE_")) router.push("/external");
  }

  async function markAllRead() {
    await api("/notifications/read-all", { method: "POST" }).catch(() => undefined);
    refresh();
  }

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} non ${unread > 1 ? "lues" : "lue"}` : "Notifications"}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => {
          setOpen((value) => !value);
          refresh();
        }}
        className="relative grid size-10 place-items-center rounded-full text-ink-2 hover:bg-hover sm:size-12"
      >
        <BellIcon />
        {unread > 0 ? (
          <span data-testid="unread-count" className="absolute top-1 right-1 grid min-w-[18px] place-items-center rounded-full bg-bad px-1 text-[11px] leading-[18px] font-medium text-white sm:top-2 sm:right-2">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <section aria-label="Notifications" className="fixed top-16 right-2 z-50 w-[min(24rem,calc(100vw-1rem))] rounded-lg border border-line bg-white shadow-xl sm:absolute sm:top-full sm:right-0">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 className="text-base font-medium text-ink">Notifications</h2>
            <button type="button" onClick={() => void markAllRead()} disabled={unread === 0} className="rounded px-2 py-1 text-sm font-medium text-brand enabled:hover:bg-brand-soft disabled:text-ink-2">
              Tout marquer comme lu
            </button>
          </div>
          {error ? (
            <p role="alert" className="px-4 py-3 text-sm text-bad">
              {error}
            </p>
          ) : null}
          {items.length === 0 && !error ? <p className="px-4 py-8 text-center text-ink-2">Aucune notification.</p> : null}
          <ul className="max-h-[min(24rem,60dvh)] divide-y divide-line overflow-y-auto">
            {items.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => void openItem(item)} className={`flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover ${item.read ? "" : "bg-brand-soft/40"}`}>
                  <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${item.read ? "bg-transparent" : "bg-brand"}`} />
                  <span className="min-w-0 flex-1">
                    <span className={`line-clamp-2 break-words ${item.read ? "text-ink-2" : "font-medium text-ink"}`} title={item.text}>
                      {item.text}
                    </span>
                    {item.message ? <span className="mt-0.5 block text-sm text-ink-2 italic">« {item.message} »</span> : null}
                    <span className="mt-0.5 block text-xs text-ink-2">{formatDate(item.createdAt)}</span>
                    {item.read ? null : <span className="sr-only">Non lue</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

