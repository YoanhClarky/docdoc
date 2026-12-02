"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { ApiError, api, initialsOf, type MeResponse, type OrganizationSummary, type PlanInfo, type SubscriptionSummary, type Usage, type UserView } from "@/lib/api";

/**
 * La session de l'utilisateur connecté, lue une fois auprès de l'API (`/auth/me`) quand un écran connecté s'ouvre : qui est
 * connecté, dans quelle organisation il travaille et combien de place il lui reste. Sans session valide (cookie absent ou
 * expiré), on le renvoie à la connexion. Les pages restent statiques : tout ce qui est personnel arrive après l'affichage.
 */
type Session =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      user: UserView & { initials: string; firstName: string };
      organization: OrganizationSummary | null;
      usage: Usage | null;
      /** Le forfait : seulement pour ceux qui ont le droit de consulter l'abonnement (propriétaire et administrateurs). */
      plan: PlanInfo | null;
      /** L'état et la date de fin de l'abonnement : pour tous les membres, pour les avertir à temps. */
      subscription: SubscriptionSummary | null;
    };

interface SessionApi {
  session: Session;
  /** Relit l'usage du stockage (après un envoi, une suppression...). */
  refreshUsage: () => Promise<void>;
  /** Relit toute la session (après un changement de nom, l'activation de la double authentification...). */
  reload: () => void;
  /** Crée l'organisation de l'utilisateur quand il n'en a pas encore. */
  createOrganization: (name: string) => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionApi | null>(null);

export function useSession(): SessionApi {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession doit être utilisé sous <SessionProvider>");
  return value;
}

async function readUsage(organizationId: string): Promise<Usage | null> {
  try {
    return (await api<{ usage: Usage }>(`/organizations/${organizationId}/usage`)).data.usage;
  } catch {
    return null; // un membre simple n'a pas le droit de voir l'usage : on n'affiche simplement pas les chiffres
  }
}

/** L'état de l'abonnement et sa date de fin : lisibles par tous les membres (c'est ce qui permet d'avertir à temps). */
async function readSummary(organizationId: string): Promise<SubscriptionSummary | null> {
  try {
    return (await api<{ summary: SubscriptionSummary }>(`/organizations/${organizationId}/subscription/summary`)).data.summary;
  } catch {
    return null;
  }
}

/** Le forfait n'est lisible que par ceux qui ont le droit de consulter l'abonnement (propriétaire et administrateurs) : pour les autres, rien n'est affiché. */
async function readPlan(organizationId: string): Promise<PlanInfo | null> {
  try {
    const { subscription } = (await api<{ subscription: { plan: { code: string; name: string }; status: PlanInfo["status"] } }>(`/organizations/${organizationId}/subscription`)).data;
    return { code: subscription.plan.code, name: subscription.plan.name, status: subscription.status };
  } catch {
    return null;
  }
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<Session>({ status: "loading" });
  const organizationIdRef = useRef<string | null>(null); // l'organisation de travail, pour relire l'usage sans dépendre de l'état

  const [reloadKey, setReloadKey] = useState(0); // incrémenté pour relire la session (après la création d'une organisation)

  useEffect(() => {
    let alive = true;
    api<MeResponse>("/auth/me")
      .then(async ({ data }) => {
        const organization = data.organizations.find((candidate) => candidate.id === data.activeOrganizationId) ?? data.organizations[0] ?? null;
        organizationIdRef.current = organization?.id ?? null;
        // Trois lectures indépendantes : en parallèle, l'écran n'attend que la plus lente au lieu de leur somme.
        const [usage, plan, subscription] = organization ? await Promise.all([readUsage(organization.id), readPlan(organization.id), readSummary(organization.id)]) : [null, null, null];
        if (!alive) return;
        setSession({
          status: "ready",
          user: { ...data.user, initials: initialsOf(data.user.name), firstName: data.user.name.split(/\s+/)[0] ?? data.user.name },
          organization,
          usage,
          plan,
          subscription,
        });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        if (error instanceof ApiError && error.status === 401) {
          router.replace("/login");
          return;
        }
        setSession({ status: "error", message: error instanceof ApiError ? error.message : "Impossible de charger votre session." });
      });
    return () => {
      alive = false;
    };
  }, [router, reloadKey]);

  const refreshUsage = useCallback(async () => {
    const organizationId = organizationIdRef.current;
    if (!organizationId) return;
    const usage = await readUsage(organizationId);
    setSession((current) => (current.status === "ready" ? { ...current, usage } : current));
  }, []);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const createOrganization = useCallback(async (name: string) => {
    await api("/organizations", { method: "POST", body: { name } });
    setReloadKey((key) => key + 1);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined); // même si l'appel échoue, on quitte l'écran connecté
    router.replace("/login");
  }, [router]);

  const value = useMemo(() => ({ session, refreshUsage, reload, createOrganization, logout }), [session, refreshUsage, reload, createOrganization, logout]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
