import { logger } from "@/server/lib/logger";
import { maskEmail } from "@/server/lib/text";

import {
  accountAlreadyExistsEmail,
  invitationAcceptedEmail,
  invitationEmail,
  passwordChangedEmail,
  passwordResetCodeEmail,
  verificationCodeEmail,
} from "./templates";
import { ConsoleTransport, SmtpTransport, hasSmtpConfigured, type EmailTransport } from "./transports";

/**
 * Le service d'envoi d'e-mails transactionnels. Il ne connaît ni le métier ni le fournisseur : il
 * compose un message (templates.ts) et le confie au transport.
 *
 * Un échec d'envoi ne remonte JAMAIS à l'appelant HTTP : si « adresse inconnue » répondait plus vite
 * que « adresse connue, e-mail en échec », on pourrait deviner quelles adresses sont inscrites. Il est
 * écrit dans le journal (sans le contenu du message) et l'opération continue.
 */
let transport: EmailTransport | undefined;

function getTransport(): EmailTransport {
  transport ??= hasSmtpConfigured() ? new SmtpTransport() : new ConsoleTransport();
  return transport;
}

/** Pour les tests : impose un transport (MemoryTransport). Sans argument, revient au transport normal. */
export function setEmailTransportForTests(next?: EmailTransport): void {
  transport = next;
}

async function deliver(to: string, template: { subject: string; text: string; html: string }, kind: string): Promise<boolean> {
  try {
    await getTransport().send({ to, ...template });
    return true;
  } catch (error) {
    logger.error({ kind, to: maskEmail(to), error: error instanceof Error ? error.message : "inconnue" }, "échec d'envoi d'e-mail");
    return false;
  }
}

export const emailService = {
  sendVerificationCode: (to: string, name: string, code: string, minutes: number) => deliver(to, verificationCodeEmail(name, code, minutes), "verification_code"),
  sendPasswordResetCode: (to: string, name: string, code: string, minutes: number) => deliver(to, passwordResetCodeEmail(name, code, minutes), "password_reset_code"),
  sendAccountAlreadyExists: (to: string, name: string) => deliver(to, accountAlreadyExistsEmail(name), "account_exists"),
  sendPasswordChanged: (to: string, name: string) => deliver(to, passwordChangedEmail(name), "password_changed"),
  sendInvitation: (to: string, input: Parameters<typeof invitationEmail>[0]) => deliver(to, invitationEmail(input), "invitation"),
  sendInvitationAccepted: (to: string, input: Parameters<typeof invitationAcceptedEmail>[0]) => deliver(to, invitationAcceptedEmail(input), "invitation_accepted"),
};
