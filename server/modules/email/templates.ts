/**
 * Le texte des e-mails (en français). Chaque fonction renvoie le sujet, la version texte et la version
 * HTML. Tout ce qui vient d'un utilisateur (nom, organisation) est échappé avant d'entrer dans le HTML.
 */
import type { OutgoingEmail } from "./transports";

type Template = Omit<OutgoingEmail, "to">;

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

function layout(title: string, paragraphs: string[], options: { code?: string; button?: { label: string; url: string } } = {}): string {
  const body = paragraphs.map((paragraph) => `<p style="margin:0 0 16px;line-height:1.5">${paragraph}</p>`).join("");
  const code = options.code
    ? `<p style="margin:24px 0;font-size:32px;letter-spacing:8px;font-weight:700;font-family:monospace">${escapeHtml(options.code)}</p>`
    : "";
  const button = options.button
    ? `<p style="margin:24px 0"><a href="${escapeHtml(options.button.url)}" style="background:#1a73e8;color:#fff;padding:12px 24px;border-radius:4px;text-decoration:none;font-weight:600">${escapeHtml(options.button.label)}</a></p>`
    : "";
  return `<!doctype html><html lang="fr"><body style="margin:0;padding:24px;background:#f8f9fa;font-family:Roboto,Arial,sans-serif;color:#202124"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #dadce0;border-radius:8px;padding:32px"><h1 style="margin:0 0 20px;font-size:22px;font-weight:500">${escapeHtml(title)}</h1>${body}${code}${button}<p style="margin:24px 0 0;color:#5f6368;font-size:12px">DocDoc</p></div></body></html>`;
}

export function verificationCodeEmail(name: string, code: string, minutes: number): Template {
  return {
    subject: "Votre code de vérification DocDoc",
    text: `Bonjour ${name},\n\nVotre code de vérification DocDoc est : ${code}\n\nIl est valable ${minutes} minutes et ne peut servir qu'une fois. Si vous n'avez pas créé de compte, ignorez ce message.\n\nNe communiquez jamais ce code : personne chez DocDoc ne vous le demandera.`,
    html: layout(
      "Vérifiez votre adresse e-mail",
      [`Bonjour ${escapeHtml(name)},`, `Voici votre code de vérification. Il est valable ${minutes} minutes et ne peut servir qu'une fois.`],
      { code },
    ).replace("</div></body>", `<p style="margin:16px 0 0;color:#5f6368;font-size:12px">Si vous n'avez pas créé de compte, ignorez ce message. Ne communiquez jamais ce code.</p></div></body>`),
  };
}

export function passwordResetCodeEmail(name: string, code: string, minutes: number): Template {
  return {
    subject: "Réinitialisation de votre mot de passe DocDoc",
    text: `Bonjour ${name},\n\nVotre code pour réinitialiser votre mot de passe DocDoc est : ${code}\n\nIl est valable ${minutes} minutes et ne peut servir qu'une fois. Si vous n'avez pas demandé cette réinitialisation, ignorez ce message : votre mot de passe n'a pas changé.\n\nNe communiquez jamais ce code.`,
    html: layout(
      "Réinitialiser votre mot de passe",
      [`Bonjour ${escapeHtml(name)},`, `Voici votre code pour choisir un nouveau mot de passe. Il est valable ${minutes} minutes et ne peut servir qu'une fois.`, "Si vous n'avez pas fait cette demande, ignorez ce message : votre mot de passe n'a pas changé."],
      { code },
    ),
  };
}

/** Envoyé quand quelqu'un tente de créer un compte avec une adresse déjà inscrite : la page, elle, n'a rien révélé. */
export function accountAlreadyExistsEmail(name: string): Template {
  return {
    subject: "Tentative d'inscription avec votre adresse",
    text: `Bonjour ${name},\n\nQuelqu'un a essayé de créer un compte DocDoc avec votre adresse e-mail, qui est déjà inscrite.\n\nSi c'était vous, connectez-vous, ou utilisez « Mot de passe oublié » si vous ne vous souvenez plus du vôtre. Sinon, vous n'avez rien à faire.`,
    html: layout("Vous avez déjà un compte", [`Bonjour ${escapeHtml(name)},`, "Quelqu'un a essayé de créer un compte DocDoc avec votre adresse e-mail, qui est déjà inscrite.", "Si c'était vous, connectez-vous, ou utilisez « Mot de passe oublié » si vous ne vous souvenez plus du vôtre. Sinon, vous n'avez rien à faire."]),
  };
}

export function passwordChangedEmail(name: string): Template {
  return {
    subject: "Votre mot de passe DocDoc a été modifié",
    text: `Bonjour ${name},\n\nLe mot de passe de votre compte DocDoc vient d'être modifié, et vos autres sessions ont été déconnectées.\n\nSi ce n'est pas vous, réinitialisez-le immédiatement avec « Mot de passe oublié » et contactez le support.`,
    html: layout("Mot de passe modifié", [`Bonjour ${escapeHtml(name)},`, "Le mot de passe de votre compte DocDoc vient d'être modifié, et vos autres sessions ont été déconnectées.", "Si ce n'est pas vous, réinitialisez-le immédiatement avec « Mot de passe oublié » et contactez le support."]),
  };
}

export function invitationEmail(input: { inviterName: string; organizationName: string; roleLabel: string; link: string; expiresInDays: number }): Template {
  const { inviterName, organizationName, roleLabel, link, expiresInDays } = input;
  return {
    subject: `${inviterName} vous invite à rejoindre ${organizationName} sur DocDoc`,
    text: `Bonjour,\n\n${inviterName} vous invite à rejoindre l'organisation « ${organizationName} » sur DocDoc, avec le rôle ${roleLabel}.\n\nPour accepter, ouvrez ce lien (connectez-vous ou créez un compte avec cette adresse e-mail) :\n${link}\n\nLe lien est valable ${expiresInDays} jours et ne peut servir qu'une fois. Si vous ne connaissez pas cette personne, ignorez ce message.`,
    html: layout(
      `Rejoindre ${organizationName}`,
      [`${escapeHtml(inviterName)} vous invite à rejoindre l'organisation <strong>${escapeHtml(organizationName)}</strong> sur DocDoc, avec le rôle ${escapeHtml(roleLabel)}.`, `Le lien est valable ${expiresInDays} jours et ne peut servir qu'une fois. Utilisez l'adresse e-mail à laquelle ce message a été envoyé. Si vous ne connaissez pas cette personne, ignorez ce message.`],
      { button: { label: "Accepter l'invitation", url: link } },
    ),
  };
}

export function invitationAcceptedEmail(input: { inviteeName: string; organizationName: string }): Template {
  return {
    subject: `${input.inviteeName} a rejoint ${input.organizationName}`,
    text: `${input.inviteeName} a accepté votre invitation et fait maintenant partie de l'organisation « ${input.organizationName} ».`,
    html: layout("Invitation acceptée", [`<strong>${escapeHtml(input.inviteeName)}</strong> a accepté votre invitation et fait maintenant partie de l'organisation <strong>${escapeHtml(input.organizationName)}</strong>.`]),
  };
}
