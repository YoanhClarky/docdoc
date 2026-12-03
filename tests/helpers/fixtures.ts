import { TOTP, Secret } from "otpauth";

import type { SeatPackCode } from "@/server/config/plans";
import type { PlanCode } from "@/server/generated/prisma/client";
import { setEmailTransportForTests } from "@/server/modules/email/email.service";
import { MemoryTransport } from "@/server/modules/email/transports";
import { grantSeatPack, setArchiveSubscription, type ArchiveAssignment } from "@/server/modules/plans/subscription.service";
import { setObjectStorageForTests } from "@/server/modules/storage/object-storage";

import { ApiClient } from "./api-client";
import { closeTestDb, resetDatabase, resetMemoryState, testDb } from "./db";
import { MemoryObjectStorage } from "./memory-storage";

/** La boîte aux lettres des tests : tous les e-mails « envoyés » y arrivent. */
export const mailbox = new MemoryTransport();

export const PASSWORD = "Correct-Horse-9!";

export const MIB = 1024 ** 2;
export const GIB = 1024 ** 3;

let storage = new MemoryObjectStorage();
/** Le faux S3 du test en cours (un neuf à chaque test). */
export const memoryStorage = (): MemoryObjectStorage => storage;

/** À appeler dans beforeEach : base propre, compteurs à zéro, boîte vide, faux S3 vide. */
export async function freshState(): Promise<void> {
  await resetDatabase();
  resetMemoryState();
  mailbox.clear();
  setEmailTransportForTests(mailbox);
  storage = new MemoryObjectStorage();
  setObjectStorageForTests(storage);
}

export async function shutdown(): Promise<void> {
  setEmailTransportForTests(undefined);
  setObjectStorageForTests(undefined);
  await closeTestDb();
}

/** Le code à 6 chiffres du dernier e-mail envoyé à cette adresse. */
export function lastCode(email: string): string {
  const message = mailbox.to(email)[0];
  if (!message) throw new Error(`Aucun e-mail envoyé à ${email}`);
  const code = message.text.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error(`Pas de code dans l'e-mail « ${message.subject} »`);
  return code;
}

/** Le lien d'invitation du dernier e-mail d'invitation envoyé à cette adresse. */
export function lastInvitationToken(email: string): string {
  const message = mailbox.to(email).find((candidate) => /invite/i.test(candidate.subject));
  if (!message) throw new Error(`Aucune invitation envoyée à ${email}`);
  const token = message.text.match(/token=([A-Za-z0-9_-]+)/)?.[1];
  if (!token) throw new Error("Pas de jeton dans l'e-mail d'invitation");
  return token;
}

let counter = 0;
export const uniqueEmail = (prefix = "user") => `${prefix}${++counter}-${Math.random().toString(36).slice(2, 7)}@exemple.fr`;

export interface TestUser {
  client: ApiClient;
  email: string;
  password: string;
  name: string;
  id: string;
}

let ipCounter = 10;
const nextIp = () => `198.51.100.${(ipCounter = (ipCounter % 240) + 1)}`;

/** Inscrit, vérifie l'adresse et (par défaut) connecte un utilisateur, par l'API réelle. */
export async function createUser(options: { email?: string; name?: string; password?: string; login?: boolean } = {}): Promise<TestUser> {
  const email = options.email ?? uniqueEmail();
  const password = options.password ?? PASSWORD;
  const name = options.name ?? "Camille Martin";
  const client = new ApiClient(nextIp());

  const registered = await client.post("/api/v1/auth/register", { email, password, name });
  if (registered.status !== 202) throw new Error(`inscription : ${registered.status} ${JSON.stringify(registered.body)}`);
  const verified = await client.post("/api/v1/auth/verify-email", { email, code: lastCode(email) });
  if (verified.status !== 200) throw new Error(`vérification : ${verified.status} ${JSON.stringify(verified.body)}`);

  if (options.login !== false) {
    const login = await client.post("/api/v1/auth/login", { email, password });
    if (login.status !== 200) throw new Error(`connexion : ${login.status} ${JSON.stringify(login.body)}`);
  }
  const user = await testDb().user.findUniqueOrThrow({ where: { email: email.toLowerCase() } }); // l'adresse est stockée en minuscules
  return { client, email, password, name, id: user.id };
}

/** Le code TOTP valide maintenant pour un secret donné (en base 32), comme le ferait l'application du téléphone. */
export function totpNow(secretBase32: string, timestamp = Date.now()): string {
  return new TOTP({ algorithm: "SHA1", digits: 6, period: 30, secret: Secret.fromBase32(secretBase32) }).generate({ timestamp });
}

// ------------------------------------------------------------------ organisations


/** Crée une organisation par l'API (l'utilisateur en devient OWNER) et renvoie son identifiant. */
export async function createOrg(owner: TestUser, name = "Mon équipe"): Promise<string> {
  const response = await owner.client.post("/api/v1/organizations", { name });
  if (response.status !== 201) throw new Error(`création d'organisation : ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data.organization.id as string;
}

/**
 * Accorde un plan à une organisation, directement en base : c'est ce que fera le SUPER_ADMIN (module 8), qu'on ne
 * peut pas appeler par l'API de test puisque aucun utilisateur ordinaire ne peut le faire. Les limites sont copiées
 * du plan, comme le fera l'attribution réelle.
 */
export async function grantPlan(organizationId: string, code: PlanCode, overrides: { maxUsers?: number; storageLimitBytes?: bigint; status?: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED"; endsAt?: Date | null; features?: string[] } = {}): Promise<void> {
  const db = testDb();
  const plan = await db.plan.findUniqueOrThrow({ where: { code } });
  await db.subscription.update({
    where: { organizationId },
    data: {
      planId: plan.id,
      status: overrides.status ?? "ACTIVE",
      endsAt: overrides.endsAt === undefined ? null : overrides.endsAt,
      storageLimitBytes: overrides.storageLimitBytes ?? plan.storageLimitBytes ?? BigInt(1024 ** 3),
      maxUsers: overrides.maxUsers ?? plan.maxUsers ?? 50,
      features: overrides.features ?? plan.features,
    },
  });
}

/** Attribue un lot d'utilisateurs, comme le fera le SUPER_ADMIN (module 9). */
export async function grantSeats(organizationId: string, code: SeatPackCode, options: { endsAt?: Date | null; now?: Date } = {}): Promise<string> {
  return (await grantSeatPack(testDb(), organizationId, code, { assignedById: null, ...options })).id;
}

/** Attribue un abonnement d'archive (par défaut le palier de 500 Mo). */
export async function grantArchive(organizationId: string, options: Partial<ArchiveAssignment> = {}): Promise<void> {
  await setArchiveSubscription(testDb(), organizationId, { assignedById: null, ...(options.storageLimitBytes === undefined && !options.tierCode ? { tierCode: "ARCHIVE_500MB" as const } : {}), ...options });
}

export interface UploadedDocument {
  id: string;
  name: string;
  sizeBytes: number;
  contentType: string;
}

/** Les trois étapes d'un envoi, comme le ferait le navigateur : initiate, envoi à l'adresse signée, complete. */
export async function uploadDocument(
  user: TestUser,
  organizationId: string,
  options: { name?: string; size?: number; contentType?: string; folderId?: string | null; /** Le contenu réel du fichier (la taille en découle). */ content?: Buffer } = {},
): Promise<UploadedDocument> {
  const size = options.content?.length ?? options.size ?? 1000;
  const contentType = options.contentType ?? "application/pdf";
  const name = options.name ?? "contrat.pdf";
  const initiated = await user.client.post(`/api/v1/organizations/${organizationId}/documents/upload/initiate`, { name, size, contentType, ...(options.folderId !== undefined && { folderId: options.folderId }) });
  if (initiated.status !== 201) throw new Error(`initiate : ${initiated.status} ${JSON.stringify(initiated.body)}`);
  const put = memoryStorage().clientPut(initiated.body.data.upload.url, { size, contentType, ...(options.content ? { body: options.content } : {}) });
  if (put.status !== 200) throw new Error(`envoi vers S3 refusé : ${put.status}`);
  const completed = await user.client.post(`/api/v1/organizations/${organizationId}/documents/upload/complete`, { documentId: initiated.body.data.document.id });
  if (completed.status !== 200) throw new Error(`complete : ${completed.status} ${JSON.stringify(completed.body)}`);
  const document = completed.body.data.document;
  return { id: document.id, name: document.name, sizeBytes: document.sizeBytes, contentType: document.contentType };
}

/** Ajoute à une organisation un nouvel utilisateur ADMIN ou MEMBER, par le vrai parcours : invitation, e-mail, acceptation. */
export async function addMember(owner: TestUser, organizationId: string, role: "ADMIN" | "MEMBER", options: { name?: string } = {}): Promise<TestUser> {
  const member = await createUser({ name: options.name ?? (role === "ADMIN" ? "Alex Admin" : "Marie Membre") });
  const invited = await owner.client.post(`/api/v1/organizations/${organizationId}/invitations`, { email: member.email, role });
  if (invited.status !== 201) throw new Error(`invitation : ${invited.status} ${JSON.stringify(invited.body)}`);
  const accepted = await member.client.post("/api/v1/invitations/accept", { token: lastInvitationToken(member.email) });
  if (accepted.status !== 200) throw new Error(`acceptation : ${accepted.status} ${JSON.stringify(accepted.body)}`);
  return member;
}

/** L'identifiant d'appartenance (memberId) d'un utilisateur dans une organisation. */
export async function memberIdOf(organizationId: string, userId: string): Promise<string> {
  return (await testDb().organizationMember.findUniqueOrThrow({ where: { organizationId_userId: { organizationId, userId } } })).id;
}
