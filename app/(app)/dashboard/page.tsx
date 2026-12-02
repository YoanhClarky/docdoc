import type { Metadata } from "next";
import Link from "next/link";

import { UploadIcon } from "@/components/icons";
import { LINK, TABLE, TD, TH, TR } from "@/components/table-styles";
import { Badge, Button, Card } from "@/components/ui";
import { currentUser, sharedWithMe, stats, storage } from "@/lib/data";

export const metadata: Metadata = { title: "Tableau de bord" };

const recent = [...sharedWithMe].reverse(); // du plus récent au plus ancien
const percent = Math.round((storage.usedGb / storage.totalGb) * 100);
const gb = (value: number) => `${value.toString().replace(".", ",")} Go`;

export default function DashboardPage() {
  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[22px] leading-7 font-normal text-ink">Bonjour {currentUser.firstName}</h2>
          <p className="mt-1 text-ink-2">Voici ce qui se passe dans votre espace DocDoc.</p>
        </div>
        <Button icon={<UploadIcon width={20} height={20} />}>Importer un fichier</Button>
      </div>

      <section aria-label="Chiffres clés">
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {stats.map((stat) => (
            <li key={stat.label}>
              <Card className="h-full p-5">
                <p className="text-ink-2">{stat.label}</p>
                <p className="mt-2 text-[28px] leading-9 font-normal text-ink">{stat.value}</p>
                <p className="mt-1 text-xs text-ink-2">{stat.detail}</p>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card aria-labelledby="recent-title">
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <h2 id="recent-title" className="text-base font-medium text-ink">
              Récemment partagés avec moi
            </h2>
            <Link href="/shared" className="rounded px-2 py-1 text-sm font-medium text-brand hover:bg-brand-soft">
              Tout afficher
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <caption className="sr-only">Les fichiers partagés le plus récemment</caption>
              <thead>
                <tr className="border-t border-line">
                  <th scope="col" className={`${TH} w-full`}>
                    Nom du fichier
                  </th>
                  <th scope="col" className={`${TH} hidden sm:table-cell`}>
                    Partagé par
                  </th>
                  <th scope="col" className={TH}>
                    Date
                  </th>
                </tr>
              </thead>
              <tbody>
                {recent.map((file) => (
                  <tr key={file.id} className={`${TR} h-[53px]`}>
                    <td className={`${TD} max-w-0`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href="/shared" className={`${LINK} inline-block py-1.5 break-all`}>
                          {file.name}
                        </Link>
                        {file.isNew ? <Badge tone="info">Nouveau</Badge> : null}
                      </div>
                    </td>
                    <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{file.sharedBy.name}</td>
                    <td className={`${TD} whitespace-nowrap`}>{file.sharedOn.date}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card aria-labelledby="storage-title" className="p-5">
          <h2 id="storage-title" className="text-base font-medium text-ink">
            Stockage
          </h2>
          <p className="mt-3 text-ink">
            <span className="text-[28px] leading-9">{gb(storage.usedGb)}</span> <span className="text-ink-2">utilisés sur {storage.totalGb} Go</span>
          </p>
          <div
            role="progressbar"
            aria-label="Espace utilisé"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="mt-3 h-2 overflow-hidden rounded-full bg-hover"
          >
            <div className="h-full rounded-full bg-brand" style={{ width: `${percent}%` }} />
          </div>
          <ul className="mt-5 divide-y divide-line">
            {storage.breakdown.map((part) => (
              <li key={part.label} className="flex items-center justify-between py-2.5">
                <span>{part.label}</span>
                <span className="text-ink-2">{gb(part.gb)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
