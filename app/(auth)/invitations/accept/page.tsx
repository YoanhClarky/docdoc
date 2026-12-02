import type { Metadata } from "next";

import { AcceptInvitation } from "@/components/accept-invitation";

export const metadata: Metadata = { title: "Invitation" };

export default function AcceptInvitationPage() {
  return (
    <>
      <h1 className="text-center text-2xl font-normal text-ink">Invitation à rejoindre une organisation</h1>
      <AcceptInvitation />
    </>
  );
}
