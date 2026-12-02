"use client";

import { useEffect, useState } from "react";

import { formatDate, type AdminUserRow } from "@/lib/api";

import { Pagination } from "../pagination";
import { TABLE, TD, TH, TR } from "../table-styles";
import { Badge, Card } from "../ui";
import { useAdminBlock } from "./admin-frame";
import { useAdminList } from "./use-admin-list";

/** Les comptes de la plateforme : nom, e-mail, rôle, vérification, double authentification, dernière connexion. Jamais un secret. */
export function AdminUsers() {
  const blocked = useAdminBlock();
  return blocked ?? <UsersScreen />;
}

function UsersScreen() {
  const [params, setParams] = useState({ q: "", page: 1, pageSize: 25 });
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setParams((current) => (current.q === search.trim() ? current : { ...current, q: search.trim(), page: 1 })), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const query = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
  if (params.q) query.set("q", params.q);
  const { items, meta, loading, error } = useAdminList<AdminUserRow>(`/admin/users?${query}`, "users");

  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Comptes</h2>
        <p className="mt-1 text-ink-2">Tous les comptes de la plateforme. Les mots de passe, secrets et jetons ne sont jamais montrés.</p>
      </div>

      <Card aria-labelledby="users-title">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <h2 id="users-title" className="mr-auto text-base font-medium text-ink">
            Tous les comptes
          </h2>
          <div>
            <label htmlFor="user-search" className="mb-1.5 block text-sm font-medium text-ink">
              Rechercher
            </label>
            <input
              id="user-search"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Nom ou e-mail"
              className="h-12 w-64 max-w-full rounded border border-line bg-white px-3 text-[15px] placeholder:text-ink-2"
            />
          </div>
        </div>
        {error ? (
          <p role="alert" className="mx-4 mb-4 rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
            {error}
          </p>
        ) : null}
        <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
          <table className={TABLE}>
            <caption className="sr-only">Les comptes de la plateforme</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={`${TH} w-full`}>
                  Nom
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Organisations
                </th>
                <th scope="col" className={TH}>
                  Sécurité
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Inscrit le
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Dernière connexion
                </th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && !loading ? (
                <tr className={TR}>
                  <td colSpan={5} className={`${TD} py-8 text-center text-ink-2`}>
                    Aucun compte ne correspond.
                  </td>
                </tr>
              ) : null}
              {items.map((user) => (
                <tr key={user.id} className={TR}>
                  <td className={`${TD} max-w-0`}>
                    <p className="break-words text-ink">
                      {user.name} {user.platformRole === "SUPER_ADMIN" ? <Badge tone="warn">Super admin</Badge> : null}
                    </p>
                    <p className="text-xs break-all text-ink-2">{user.email}</p>
                  </td>
                  <td className={`${TD} hidden md:table-cell`}>{user.organizations}</td>
                  <td className={TD}>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={user.emailVerified ? "ok" : "warn"}>{user.emailVerified ? "E-mail vérifié" : "E-mail non vérifié"}</Badge>
                      <Badge tone={user.twoFactorEnabled ? "ok" : "neutral"}>{user.twoFactorEnabled ? "2FA active" : "Sans 2FA"}</Badge>
                    </div>
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{formatDate(user.createdAt)}</td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{user.lastLoginAt ? formatDate(user.lastLoginAt) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination meta={meta} idPrefix="users" onPage={(page) => setParams({ ...params, page })} onPageSize={(pageSize) => setParams({ ...params, pageSize, page: 1 })} />
      </Card>
    </div>
  );
}
