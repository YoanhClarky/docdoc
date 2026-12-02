"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, api, formatBytes, formatDate, subscriptionStatusLabel, type AdminDashboard, type AdminOrganizationRow, type SubscriptionStatus } from "@/lib/api";

import { Pagination } from "../pagination";
import { TABLE, TD, TH, TR } from "../table-styles";
import { Badge, Card } from "../ui";
import { useAdminBlock } from "./admin-frame";
import { useAdminList } from "./use-admin-list";

const SELECT = "h-12 rounded border border-line bg-white px-3 text-[15px]";
const statusTone = (status: SubscriptionStatus | null) => (status === "ACTIVE" ? "ok" : status === null ? "neutral" : "warn");

const number = (value: number) => new Intl.NumberFormat("fr-FR").format(value);

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-sm text-ink-2">{label}</p>
      <p className="mt-1 text-2xl font-normal text-ink">{value}</p>
      {hint ? <p className="mt-1 text-xs text-ink-2">{hint}</p> : null}
    </Card>
  );
}

/** Les chiffres de la plateforme. Que des compteurs : jamais un nom de document. */
function Dashboard() {
  const [state, setState] = useState<{ dashboard: AdminDashboard } | { error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ dashboard: AdminDashboard }>("/admin/dashboard")
      .then(({ data }) => alive && setState({ dashboard: data.dashboard }))
      .catch((caught: unknown) => alive && setState({ error: caught instanceof ApiError ? caught.message : "Impossible de charger les chiffres." }));
    return () => {
      alive = false;
    };
  }, []);

  if (state === null) return <p className="text-ink-2">Chargement des chiffres…</p>;
  if ("error" in state) return <p role="alert" className="rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">{state.error}</p>;
  const d = state.dashboard;
  return (
    <section aria-label="Chiffres de la plateforme" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Organisations" value={number(d.organizations.total)} hint={`${number(d.organizations.active)} actives, ${number(d.organizations.suspended)} suspendues`} />
      <Stat label="Comptes" value={number(d.users.total)} hint={`${number(d.users.verified)} avec e-mail vérifié`} />
      <Stat label="Documents" value={number(d.documents.available + d.documents.archived)} hint={`dont ${number(d.documents.archived)} archivés`} />
      <Stat label="Stockage utilisé" value={formatBytes(d.storage.usedBytes)} hint={`Archive : ${formatBytes(d.storage.archiveUsedBytes)}`} />
      <Card className="col-span-2 p-4 lg:col-span-3">
        <p className="text-sm text-ink-2">Répartition des offres</p>
        <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1">
          {d.plans.map((plan) => (
            <li key={plan.code} className="text-ink">
              <span className="text-2xl">{number(plan.organizations)}</span> <span className="text-sm text-ink-2">{plan.name}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Stat label="À renouveler sous 30 jours" value={number(d.expiringSoon)} hint={`${number(d.archives)} abonnements d'archive actifs`} />
    </section>
  );
}

interface Params {
  q: string;
  plan: string;
  status: string;
  page: number;
  pageSize: number;
}

/** La liste des organisations : recherche (nom, identifiant, e-mail de contact), filtres par offre et par statut, pagination. */
export function AdminOrganizations() {
  const blocked = useAdminBlock();
  return blocked ?? <OrganizationsScreen />;
}

function OrganizationsScreen() {
  const [params, setParams] = useState<Params>({ q: "", plan: "", status: "", page: 1, pageSize: 25 });
  const [search, setSearch] = useState("");

  // La recherche part 300 ms après la dernière frappe, et ramène à la première page.
  useEffect(() => {
    const timer = setTimeout(() => setParams((current) => (current.q === search.trim() ? current : { ...current, q: search.trim(), page: 1 })), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const query = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
  if (params.q) query.set("q", params.q);
  if (params.plan) query.set("plan", params.plan);
  if (params.status) query.set("status", params.status);
  const { items, meta, loading, error } = useAdminList<AdminOrganizationRow>(`/admin/organizations?${query}`, "organizations");

  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Organisations et abonnements</h2>
        <p className="mt-1 max-w-3xl text-ink-2">
          Attribuez une offre après avoir constaté le paiement, ajoutez des lots d&apos;utilisateurs ou une archive, suspendez ou réactivez. Vous voyez des compteurs, jamais le nom ni le contenu des documents.
        </p>
      </div>

      <Dashboard />

      <Card aria-labelledby="orgs-title">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <h2 id="orgs-title" className="mr-auto text-base font-medium text-ink">
            Toutes les organisations
          </h2>
          <div>
            <label htmlFor="org-search" className="mb-1.5 block text-sm font-medium text-ink">
              Rechercher
            </label>
            <input
              id="org-search"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Nom, identifiant ou e-mail"
              className="h-12 w-64 max-w-full rounded border border-line bg-white px-3 text-[15px] placeholder:text-ink-2"
            />
          </div>
          <div>
            <label htmlFor="org-plan" className="mb-1.5 block text-sm font-medium text-ink">
              Offre
            </label>
            <select id="org-plan" value={params.plan} onChange={(event) => setParams({ ...params, plan: event.target.value, page: 1 })} className={SELECT}>
              <option value="">Toutes</option>
              <option value="STARTER">Starter</option>
              <option value="BUSINESS">Business</option>
              <option value="PROFESSIONAL">Professional</option>
              <option value="ENTERPRISE">Enterprise</option>
            </select>
          </div>
          <div>
            <label htmlFor="org-status" className="mb-1.5 block text-sm font-medium text-ink">
              Statut
            </label>
            <select id="org-status" value={params.status} onChange={(event) => setParams({ ...params, status: event.target.value, page: 1 })} className={SELECT}>
              <option value="">Tous</option>
              <option value="ACTIVE">Actives</option>
              <option value="SUSPENDED">Suspendues</option>
            </select>
          </div>
        </div>

        {error ? (
          <p role="alert" className="mx-4 mb-4 rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
            {error}
          </p>
        ) : null}

        <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
          <table className={TABLE}>
            <caption className="sr-only">Les organisations de la plateforme</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={`${TH} w-full`}>
                  Organisation
                </th>
                <th scope="col" className={`${TH} hidden xl:table-cell`}>
                  Propriétaire
                </th>
                <th scope="col" className={TH}>
                  Offre
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Places
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Stockage
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Archive
                </th>
                <th scope="col" className={TH}>
                  Statut
                </th>
                <th scope="col" className={TH}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && !loading ? (
                <tr className={TR}>
                  <td colSpan={8} className={`${TD} py-8 text-center text-ink-2`}>
                    Aucune organisation ne correspond.
                  </td>
                </tr>
              ) : null}
              {items.map((row) => (
                <tr key={row.id} className={TR}>
                  <td className={`${TD} max-w-0`}>
                    <p className="break-words text-ink">{row.name}</p>
                    <p className="text-xs break-all text-ink-2">{row.contactEmail}</p>
                  </td>
                  <td className={`${TD} hidden max-w-0 break-words xl:table-cell`}>
                    {row.owner ? (
                      <>
                        <p>{row.owner.name}</p>
                        <p className="text-xs break-all text-ink-2">{row.owner.email}</p>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <p className="text-ink">{row.plan?.name ?? "—"}</p>
                    <Badge tone={statusTone(row.subscriptionStatus)}>{subscriptionStatusLabel(row.subscriptionStatus)}</Badge>
                    {row.endsAt ? <p className="mt-1 text-xs text-ink-2">jusqu&apos;au {formatDate(row.endsAt)}</p> : null}
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>
                    {row.members} / {row.maxUsers ?? "—"}
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>
                    {formatBytes(row.storageUsedBytes)}
                    {row.storageLimitBytes !== null ? <span className="text-ink-2"> sur {formatBytes(row.storageLimitBytes)}</span> : null}
                  </td>
                  <td className={`${TD} hidden lg:table-cell`}>{row.hasArchive ? <Badge tone="info">Active</Badge> : <span className="text-ink-2">—</span>}</td>
                  <td className={`${TD} whitespace-nowrap`}>{row.status === "ACTIVE" ? <Badge tone="ok">Active</Badge> : <Badge tone="warn">Suspendue</Badge>}</td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    <Link href={`/admin/organization?id=${row.id}`} aria-label={`Gérer ${row.name}`} className="rounded px-3 py-2 text-sm font-medium text-brand hover:bg-brand-soft">
                      Gérer
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination meta={meta} idPrefix="orgs" onPage={(page) => setParams({ ...params, page })} onPageSize={(pageSize) => setParams({ ...params, pageSize, page: 1 })} />
      </Card>
    </div>
  );
}
