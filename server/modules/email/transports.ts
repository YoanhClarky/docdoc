import nodemailer, { type Transporter } from "nodemailer";

import { getEnv } from "@/server/config/env";
import { logger } from "@/server/lib/logger";

/**
 * Comment un e-mail part. La logique métier ne connaît que `EmailTransport` : changer de fournisseur
 * (SMTP, Amazon SES, Resend...) revient à écrire un autre transport, sans toucher au reste.
 */
export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  send(message: OutgoingEmail): Promise<void>;
}

/** Envoi réel par SMTP (nodemailer). */
export class SmtpTransport implements EmailTransport {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor() {
    const env = getEnv();
    this.transporter = nodemailer.createTransport({
      host: env.MAIL_HOST,
      port: env.MAIL_PORT ?? 465,
      secure: (env.MAIL_SECURE ?? "true") === "true",
      auth: { user: env.MAIL_USER, pass: env.MAIL_PASSWORD },
      // Un serveur SMTP qui ne répond pas ne doit pas figer une requête : on abandonne.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    this.from = `"${env.EMAIL_FROM.replace(/["\r\n]/g, "")}" <${env.MAIL_FROM ?? env.MAIL_USER}>`;
  }

  async send(message: OutgoingEmail): Promise<void> {
    await this.transporter.sendMail({ from: this.from, to: message.to, subject: message.subject, text: message.text, html: message.html });
  }
}

/**
 * Sans serveur SMTP configuré (développement seulement : la production l'exige, voir config/env.ts),
 * les e-mails sont écrits dans la console du serveur, codes compris, pour pouvoir essayer l'inscription.
 */
export class ConsoleTransport implements EmailTransport {
  async send(message: OutgoingEmail): Promise<void> {
    logger.info({ to: message.to, subject: message.subject }, "e-mail non envoyé (aucun SMTP configuré) : contenu ci-dessous");
    // Volontairement dans la sortie standard et pas dans le journal structuré : le contenu contient un code, que le journal doit ignorer.
    console.log(`\n--- E-MAIL (non envoyé) -------------------------------\nÀ : ${message.to}\nObjet : ${message.subject}\n\n${message.text}\n-------------------------------------------------------\n`);
  }
}

/** Garde les messages en mémoire, pour que les tests lisent le code envoyé. */
export class MemoryTransport implements EmailTransport {
  readonly outbox: OutgoingEmail[] = [];

  async send(message: OutgoingEmail): Promise<void> {
    this.outbox.push(message);
  }

  /** Les messages envoyés à une adresse, du plus récent au plus ancien. */
  to(address: string): OutgoingEmail[] {
    return this.outbox.filter((message) => message.to.toLowerCase() === address.toLowerCase()).reverse();
  }

  clear(): void {
    this.outbox.length = 0;
  }
}

export function hasSmtpConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.MAIL_HOST && env.MAIL_USER && env.MAIL_PASSWORD);
}
