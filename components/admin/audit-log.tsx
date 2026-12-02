"use client";

import Link from "next/link";
import { useState } from "react";

import { AUDIT_ACTION_LABELS, formatDate, type AdminAuditItem } from "@/lib/api";

import { Pagination } from "../pagination";
import { TABLE, TD, TH, TR } from "../table-styles";
import { Badge, Card } from "../ui";
import { useAdminBlock } from "./admin-frame";
import { useAdminList } from "./use-admin-list";

/** Le détail d'une action en une ligne : « STARTER → BUSINESS · 5 utilisateurs · motif : virement reçu ». */
function describe(item: AdminAuditItem): string {
  const m = item.metadata ?? {};
  const parts: string[] = [];
  if (m["from"] !== undefined || m["to"] !== undefined) parts.push(`${String(m["from"] ?? "—")} → ${String(m["to"] ?? "—")}`);
  if (m["status"]) parts.push(`statut : ${String(m["status"])}`);
  if (m["pack"]) parts.push(`lot : ${String(m["pack"])}${m["seats"] ? ` (${String(m["seats"])} utilisateurs)` : ""}`);
  if (m["tier"]) parts.push(`palier : ${String(m["tier"])}`);
  if (m["maxUsers"] !== undefined && m["maxUsers"] !== null) parts.push(`${String(m["maxUsers"])} utilisateurs`);
  if (m["storageLimitBytes"] !== undefined && m["storageLimitBytes"] !== null) parts.push(`${new Intl.NumberFormat("fr-FR").format(Number(m["storageLimitBytes"]))} octets`);
  if (m["endsAt"]) parts.push(`fin : ${String(m["endsAt"])}`);
  if (m["reason"]) parts.push(`motif : ${String(m["reason"])}`);
  return parts.join(" · ") || "—";
}

/** Le journal d'audit : qui a fait quoi, sur quelle organisation, et quand. La base refuse de le modifier ou de le vider. */
export function AdminAuditLog() {
  const blocked = useAdminBlock();
  return blocked ?? <AuditScreen />;
}

function AuditScreen() {
  const [params, setParams] = useState({ action: "", page: 1, pageSize: 25 });
  const query = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
  if (params.action) query.set("action", params.action);
  const { items, meta, loading, error } = useAdminList<AdminAuditItem>(`/admin/audit-logs?${query}`, "logs");

  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Journal d&apos;audit</h2>
        <p className="mt-1 max-w-3xl text-ink-2">Chaque modification faite depuis l&apos;administration y est inscrite, avec l&apos;administrateur, l&apos;adresse IP et la date. Il ne peut ni être modifié ni être vidé.</p>
      </div>

      <Card aria-labelledby="audit-title">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <h2 id="audit-title" className="mr-auto text-base font-medium text-ink">
            Actions d&apos;administration
          </h2>
          <div>
            <label htmlFor="audit-action" className="mb-1.5 block text-sm font-medium text-ink">
              Type d&apos;action
            </label>
            <select id="audit-action" value={params.action} onChange={(event) => setParams({ ...params, action: event.target.value, page: 1 })} className="h-12 rounded border border-line bg-white px-3 text-[15px]">
              <option value="">Toutes</option>
              {Object.entries(AUDIT_ACTION_LABELS).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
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
            <caption className="sr-only">Le journal d&apos;audit de la plateforme</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={TH}>
                  Date
                </th>
                <th scope="col" className={TH}>
                  Action
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Organisation
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Administrateur
                </th>
                <th scope="col" className={`${TH} w-full`}>
                  Détail
                </th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && !loading ? (
                <tr className={TR}>
                  <td colSpan={5} className={`${TD} py-8 text-center text-ink-2`}>
                    Aucune action pour l&apos;instant.
                  </td>
                </tr>
              ) : null}
              {items.map((item) => (
                <tr key={item.id} className={TR}>
                  <td className={`${TD} whitespace-nowrap`}>{formatDate(item.createdAt)}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Badge tone="info">{AUDIT_ACTION_LABELS[item.action] ?? item.action}</Badge>
                  </td>
                  <td className={`${TD} hidden md:table-cell`}>
                    {item.targetType === "organization" && item.targetId ? (
                      <Link href={`/admin/organization?id=${item.targetId}`} className="text-brand underline underline-offset-2 hover:text-brand-hover">
                        {item.organizationName ?? "Organisation supprimée"}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{item.admin.name}</td>
                  <td className={`${TD} max-w-0 break-words text-ink-2`}>{describe(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination meta={meta} idPrefix="audit" onPage={(page) => setParams({ ...params, page })} onPageSize={(pageSize) => setParams({ ...params, pageSize, page: 1 })} />
      </Card>
    </div>
  );
}
