import type { Metadata } from "next";
import { Roboto } from "next/font/google";
import "./globals.css";

// Roboto, la police des interfaces Google : texte courant 400, titres et boutons 500.
const roboto = Roboto({
  variable: "--font-roboto",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

export const metadata: Metadata = {
  title: { default: "DocDoc", template: "%s · DocDoc" },
  description: "DocDoc : vos fichiers, partagés simplement.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr" className={`${roboto.variable} h-full`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
