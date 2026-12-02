"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { ApiError, api, describeAgent, formatDate, roleLabel, type DeviceItem } from "@/lib/api";

import { PasswordField } from "./password-field";
import { useSession } from "./session-provider";
import { Avatar, Badge, Button, Card, TextField } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const message = (caught: unknown, fallback: string) => (caught instanceof ApiError ? caught.message : fallback);

/** Un bloc du profil : un titre, une phrase d'explication, puis le contenu. */
function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card aria-labelledby={id} className="p-5 sm:p-6">
      <h2 id={id} className="text-base font-medium text-ink">
        {title}
      </h2>
      {description ? <p className="mt-1 text-ink-2">{description}</p> : null}
      <div className="mt-5">{children}</div>
    </Card>
  );
}

function Feedback({ error, notice }: { error: string | null; notice: string | null }) {
  return (
    <>
      {error ? (
        <p role="alert" className={ALERT}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className={NOTICE}>
          {notice}
        </p>
      ) : null}
    </>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => undefined);
      }}
    >
      {copied ? "Copié" : label}
    </Button>
  );
}

/**
 * Le profil, branché sur l'API : le nom (seul champ modifiable du compte), le mot de passe, la double authentification (activer avec
 * un secret et un code, codes de secours, désactiver) et les appareils connectés. L'adresse e-mail identifie le compte : elle ne se
 * modifie pas ici.
 */
export function Profile() {
  const { session } = useSession();
  if (session.status === "loading") return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Chargement…</div>;
  if (session.status === "error") return <div className="px-4 py-6 sm:px-6 lg:px-12">{session.message}</div>;

  const { user, organization, plan } = session;
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6 lg:mx-0 lg:ml-12 lg:py-8">
      <Card className="flex flex-wrap items-center gap-5 p-5 sm:p-6">
        <Avatar initials={user.initials} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-[22px] leading-7 break-words text-ink">{user.name}</p>
          <p className="mt-0.5 break-all text-ink-2">{user.email}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {user.platformRole === "SUPER_ADMIN" ? <Badge tone="warn">Super administrateur</Badge> : null}
            {user.emailVerified ? <Badge tone="ok">Adresse vérifiée</Badge> : <Badge tone="warn">Adresse non vérifiée</Badge>}
            {organization ? <Badge>{roleLabel(organization.role)} de « {organization.name} »</Badge> : null}
            {plan ? <Badge tone="info">Forfait {plan.name}</Badge> : null}
          </div>
        </div>
      </Card>

      <PersonalSection key={user.name} name={user.name} email={user.email} />
      <PasswordSection />
      <TwoFactorSection enabled={user.twoFactorEnabled} mandatory={user.platformRole === "SUPER_ADMIN"} />
      <DevicesSection />
    </div>
  );
}

function PersonalSection({ name, email }: { name: string; email: string }) {
  const { reload } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Section id="personal-title" title="Informations personnelles" description="Votre nom est visible par les membres de vos organisations et par les personnes avec qui vous partagez des fichiers.">
      <form
        className="space-y-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get("name") ?? "").trim();
          setBusy(true);
          setError(null);
          setNotice(null);
          try {
            await api("/auth/me", { method: "PATCH", body: { name: value } });
            setNotice("Nom enregistré.");
            reload();
          } catch (caught) {
            setError(message(caught, "Impossible d'enregistrer le nom."));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Feedback error={error} notice={notice} />
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField id="profile-name" name="name" label="Nom complet" autoComplete="name" defaultValue={name} minLength={2} maxLength={120} required />
          <TextField id="profile-email" label="Adresse e-mail" value={email} readOnly hint="Elle identifie votre compte : elle ne peut pas être modifiée ici." />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function PasswordSection() {
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Section id="password-title" title="Mot de passe" description="10 caractères au moins, que vous n'utilisez pas ailleurs. Vos autres appareils seront déconnectés.">
      <form
        ref={formRef}
        className="space-y-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const next = String(form.get("newPassword") ?? "");
          setError(null);
          setNotice(null);
          if (next !== String(form.get("confirmPassword") ?? "")) {
            setError("Les deux mots de passe ne sont pas identiques.");
            return;
          }
          setBusy(true);
          try {
            await api("/auth/change-password", { method: "POST", body: { currentPassword: String(form.get("currentPassword") ?? ""), newPassword: next } });
            formRef.current?.reset();
            setNotice("Mot de passe modifié. Vos autres appareils ont été déconnectés.");
          } catch (caught) {
            setError(message(caught, "Impossible de modifier le mot de passe."));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Feedback error={error} notice={notice} />
        <PasswordField id="current-password" name="currentPassword" label="Mot de passe actuel" autoComplete="current-password" required />
        <div className="grid gap-5 sm:grid-cols-2">
          <PasswordField id="new-password" name="newPassword" label="Nouveau mot de passe" autoComplete="new-password" minLength={10} required />
          <PasswordField id="confirm-password" name="confirmPassword" label="Confirmer le mot de passe" autoComplete="new-password" minLength={10} required />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? "Modification…" : "Modifier le mot de passe"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

type TwoFactorStep = "idle" | "password" | "scan" | "codes" | "disable";

function TwoFactorSection({ enabled, mandatory }: { enabled: boolean; mandatory: boolean }) {
  const { reload } = useSession();
  const [step, setStep] = useState<TwoFactorStep>("idle");
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(message(caught, fallback));
    } finally {
      setBusy(false);
    }
  };
  const field = (event: React.FormEvent<HTMLFormElement>, name: string) => String(new FormData(event.currentTarget).get(name) ?? "").trim();

  return (
    <Section
      id="two-factor-title"
      title="Double authentification"
      description="Un code à 6 chiffres, donné par une application d'authentification (Google Authenticator, Authy, 1Password...), est demandé à chaque connexion en plus du mot de passe."
    >
      <div className="space-y-4">
        <Feedback error={error} notice={notice} />

        {step === "idle" || step === "password" || step === "disable" ? (
          <p className="flex flex-wrap items-center gap-2">
            État : {enabled ? <Badge tone="ok">Activée</Badge> : <Badge tone="warn">Désactivée</Badge>}
            {mandatory ? <span className="text-ink-2">Obligatoire pour un super administrateur.</span> : null}
          </p>
        ) : null}

        {step === "idle" && !enabled ? <Button onClick={() => { setNotice(null); setStep("password"); }}>Activer la double authentification</Button> : null}
        {step === "idle" && enabled && !mandatory ? (
          <Button variant="secondary" onClick={() => { setNotice(null); setStep("disable"); }}>
            Désactiver
          </Button>
        ) : null}

        {step === "password" ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const password = field(event, "password");
              void run(async () => {
                const { data } = await api<{ secret: string; otpauthUri: string }>("/auth/2fa/setup", { method: "POST", body: { password } });
                setSecret({ secret: data.secret, uri: data.otpauthUri });
                setStep("scan");
              }, "Impossible de démarrer l'activation.");
            }}
          >
            <p className="text-ink-2">Confirmez votre mot de passe pour obtenir la clé à ajouter à votre application.</p>
            <PasswordField id="two-factor-password" name="password" label="Mot de passe" autoComplete="current-password" required />
            <div className="flex gap-2">
              <Button type="submit" disabled={busy}>
                Continuer
              </Button>
              <Button variant="text" onClick={() => { setError(null); setStep("idle"); }}>
                Annuler
              </Button>
            </div>
          </form>
        ) : null}

        {step === "scan" && secret ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const code = field(event, "code");
              void run(async () => {
                const { data } = await api<{ backupCodes: string[] }>("/auth/2fa/enable", { method: "POST", body: { code } });
                setCodes(data.backupCodes);
                setSecret(null);
                setStep("codes");
                reload();
              }, "Code refusé.");
            }}
          >
            <ol className="list-decimal space-y-2 pl-5">
              <li>
                Dans votre application, ajoutez un compte et choisissez la saisie manuelle de la clé (type : basé sur l&apos;heure).
              </li>
              <li>
                Clé :{" "}
                <code data-testid="two-factor-secret" className="rounded bg-hover px-2 py-1 font-mono text-sm break-all">
                  {secret.secret}
                </code>
              </li>
              <li>
                Sur téléphone, vous pouvez aussi{" "}
                <a href={secret.uri} className="font-medium text-brand hover:underline">
                  ouvrir directement dans l&apos;application
                </a>
                .
              </li>
              <li>Saisissez le code à 6 chiffres qu&apos;elle affiche.</li>
            </ol>
            <div className="flex flex-wrap items-end gap-3">
              <CopyButton text={secret.secret} label="Copier la clé" />
              <TextField id="two-factor-code" name="code" label="Code à 6 chiffres" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="w-44" />
              <Button type="submit" disabled={busy}>
                Activer
              </Button>
              <Button variant="text" onClick={() => { setError(null); setSecret(null); setStep("idle"); }}>
                Annuler
              </Button>
            </div>
          </form>
        ) : null}

        {step === "codes" ? (
          <div className="space-y-4">
            <p role="status" className={NOTICE}>
              La double authentification est activée.
            </p>
            <div>
              <p className="font-medium text-ink">Vos codes de secours</p>
              <p className="mt-1 text-ink-2">Chacun ne sert qu&apos;une fois si vous perdez votre téléphone. Ils ne seront plus jamais affichés : notez-les maintenant dans un endroit sûr.</p>
              <ul data-testid="backup-codes" className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm sm:grid-cols-3">
                {codes.map((code) => (
                  <li key={code} className="rounded bg-hover px-3 py-2">
                    {code}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-wrap gap-2">
              <CopyButton text={codes.join("\n")} label="Copier les codes" />
              <Button onClick={() => { setCodes([]); setNotice("Double authentification activée."); setStep("idle"); }}>J&apos;ai noté mes codes</Button>
            </div>
          </div>
        ) : null}

        {step === "disable" ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const password = field(event, "password");
              const code = field(event, "code");
              void run(async () => {
                await api("/auth/2fa/disable", { method: "POST", body: { password, code } });
                setNotice("Double authentification désactivée.");
                setStep("idle");
                reload();
              }, "Impossible de désactiver la double authentification.");
            }}
          >
            <p className="text-ink-2">Confirmez avec votre mot de passe et un code de l&apos;application (ou un code de secours).</p>
            <PasswordField id="disable-password" name="password" label="Mot de passe" autoComplete="current-password" required />
            <TextField id="disable-code" name="code" label="Code de l'application ou de secours" autoComplete="one-time-code" required className="max-w-xs" />
            <div className="flex gap-2">
              <Button type="submit" variant="danger" disabled={busy}>
                Désactiver
              </Button>
              <Button variant="text" onClick={() => { setError(null); setStep("idle"); }}>
                Annuler
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </Section>
  );
}

function DevicesSection() {
  const router = useRouter();
  const [devices, setDevices] = useState<DeviceItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    api<{ sessions: DeviceItem[] }>("/auth/sessions")
      .then(({ data }) => alive && setDevices(data.sessions))
      .catch((caught: unknown) => {
        if (!alive) return;
        setDevices([]);
        setError(message(caught, "Impossible de lire vos appareils."));
      });
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  async function revoke(device: DeviceItem) {
    setError(null);
    try {
      await api(`/auth/sessions/${device.id}`, { method: "DELETE" });
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setError(message(caught, "Impossible de déconnecter cet appareil."));
    }
  }

  async function revokeAll() {
    setError(null);
    try {
      await api("/auth/sessions", { method: "DELETE" }); // y compris celle-ci : retour à la connexion
      router.replace("/login");
    } catch (caught) {
      setError(message(caught, "Impossible de vous déconnecter partout."));
    }
  }

  return (
    <Section id="devices-title" title="Appareils connectés" description="Les sessions ouvertes avec votre compte. Déconnectez celles que vous ne reconnaissez pas.">
      <div className="space-y-4">
        <Feedback error={error} notice={null} />
        {devices === null ? <p className="text-ink-2">Chargement…</p> : null}
        <ul className="divide-y divide-line rounded border border-line" aria-label="Appareils connectés">
          {(devices ?? []).map((device) => (
            <li key={device.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-ink">
                  {describeAgent(device.userAgent)}
                  {device.current ? <Badge tone="info">Cet appareil</Badge> : null}
                </p>
                <p className="text-xs text-ink-2">
                  {device.ipAddress ? `${device.ipAddress} · ` : ""}dernière activité : {formatDate(device.lastSeenAt)}
                </p>
              </div>
              {device.current ? null : (
                <Button variant="text" onClick={() => void revoke(device)} aria-label={`Déconnecter ${describeAgent(device.userAgent)}`}>
                  Déconnecter
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => void revokeAll()}>
            Se déconnecter partout
          </Button>
        </div>
      </div>
    </Section>
  );
}
