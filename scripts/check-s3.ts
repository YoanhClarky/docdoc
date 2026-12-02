/**
 * Vérifie le VRAI bucket S3 avec les identifiants du .env, de bout en bout, comme le fait l'application :
 *
 *   npm run s3:check
 *
 * Étapes : configuration -> adresse d'envoi signée (PUT de 5 octets sous tenants/_check/) -> objet lu par HeadObject
 * (taille, type, chiffrement) -> adresse de téléchargement signée (GET) -> objet absent reconnu comme absent (404, ce qui
 * demande s3:ListBucket) -> suppression. L'objet de contrôle est effacé à la fin, même si une étape a échoué.
 *
 * N'affiche JAMAIS une clé d'accès, un secret ni une adresse signée : seulement le nom de l'étape, le résultat et le code
 * d'erreur AWS. Il ne vérifie pas le CORS (réglage du bucket pour le navigateur) : seul un envoi depuis un navigateur le teste.
 */
import { randomUUID } from "node:crypto";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

type Step = { name: string; run: () => Promise<string> };

async function main(): Promise<void> {
  const { getEnv } = await import("../server/config/env");
  const { createS3Storage } = await import("../server/modules/storage/s3-storage");

  const env = getEnv();
  if (!env.AWS_REGION || !env.AWS_S3_BUCKET) {
    console.error("✘ AWS_REGION et AWS_S3_BUCKET doivent être définis dans le .env.");
    process.exitCode = 1;
    return;
  }
  console.log(`Bucket « ${env.AWS_S3_BUCKET} », région ${env.AWS_REGION}, identifiants : ${env.AWS_ACCESS_KEY_ID ? "du .env" : "rôle IAM ou profil de la machine"}`);

  const storage = createS3Storage({ region: env.AWS_REGION, bucket: env.AWS_S3_BUCKET });
  const key = `tenants/_check/${randomUUID()}`;
  const content = "DocDoc";
  const contentType = "text/plain";
  let failed = false;

  const steps: Step[] = [
    {
      name: "envoi par adresse signée (PUT)",
      run: async () => {
        const signed = await storage.presignUpload({ key, sizeBytes: content.length, contentType, expiresInSeconds: 60 });
        const response = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: content });
        if (!response.ok) throw new Error(`HTTP ${response.status} ${awsCode(await response.text())}`);
        return "objet reçu";
      },
    },
    {
      name: "lecture des caractéristiques (HeadObject)",
      run: async () => {
        const stored = await storage.head(key);
        if (!stored) throw new Error("l'objet envoyé est introuvable");
        if (stored.sizeBytes !== content.length) throw new Error(`taille ${stored.sizeBytes} au lieu de ${content.length}`);
        if (stored.contentType !== contentType) throw new Error(`type ${stored.contentType}`);
        return `taille ${stored.sizeBytes}, type ${stored.contentType}, chiffrement ${stored.serverSideEncryption ?? "AUCUN (activez SSE-S3 par défaut sur le bucket)"}`;
      },
    },
    {
      name: "téléchargement par adresse signée (GET)",
      run: async () => {
        const signed = await storage.presignDownload({ key, filename: "contrôle.txt", expiresInSeconds: 60 });
        const response = await fetch(signed.url);
        if (!response.ok) throw new Error(`HTTP ${response.status} ${awsCode(await response.text())}`);
        if ((await response.text()) !== content) throw new Error("le contenu relu est différent");
        return `contenu identique, Content-Disposition : ${response.headers.get("content-disposition")?.startsWith("attachment") ? "attachment" : "ABSENT"}`;
      },
    },
    {
      name: "objet absent reconnu comme absent (demande s3:ListBucket)",
      run: async () => {
        const missing = await storage.head(`tenants/_check/${randomUUID()}`);
        if (missing !== null) throw new Error("un objet qui n'existe pas a été trouvé");
        return "404 reçu";
      },
    },
  ];

  for (const step of steps) {
    try {
      console.log(`✔ ${step.name} : ${await step.run()}`);
    } catch (error) {
      failed = true;
      console.error(`✘ ${step.name} : ${describe(error)}`);
    }
  }

  try {
    await storage.delete(key);
    console.log("✔ suppression de l'objet de contrôle (DeleteObject)");
  } catch (error) {
    failed = true;
    console.error(`✘ suppression de l'objet de contrôle : ${describe(error)} (supprimez à la main : ${key})`);
  }

  console.log(failed ? "\nAu moins une étape a échoué : corrigez la politique IAM ou le bucket (docs/DEPLOYMENT.md, « Amazon S3»)." : "\nTout fonctionne.");
  if (failed) process.exitCode = 1;
}

/** Le code d'erreur AWS d'un corps XML d'erreur (« AccessDenied », « SignatureDoesNotMatch »...). */
function awsCode(body: string): string {
  return body.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? "";
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message.replace(/AKIA[0-9A-Z]{12,}/g, "<clé masquée>");
  return String(error);
}

main()
  .catch((error: unknown) => {
    console.error("Échec :", describe(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    const { closeDb } = await import("../server/db/client");
    await closeDb();
  });
