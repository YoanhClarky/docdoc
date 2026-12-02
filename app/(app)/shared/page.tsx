import type { Metadata } from "next";

import { SharedFilesTable } from "@/components/shared-files-table";
import { sharedWithMe } from "@/lib/data";

export const metadata: Metadata = { title: "Partagés avec moi" };

export default function SharedPage() {
  return (
    <div className="px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <SharedFilesTable files={sharedWithMe} />
    </div>
  );
}
