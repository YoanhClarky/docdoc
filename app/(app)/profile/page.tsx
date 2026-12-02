import type { Metadata } from "next";

import { CameraIcon } from "@/components/icons";
import { PasswordField } from "@/components/password-field";
import { StaticForm } from "@/components/static-form";
import { Avatar, Badge, Button, Card, Checkbox, TextField } from "@/components/ui";
import { currentUser } from "@/lib/data";

export const metadata: Metadata = { title: "Profil" };

/** Un bloc du profil : un titre, une phrase d'explication, puis le formulaire. */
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

export default function ProfilePage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6 lg:mx-0 lg:ml-12 lg:py-8">
      <Card className="flex flex-wrap items-center gap-5 p-5 sm:p-6">
        <Avatar initials={currentUser.initials} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-[22px] leading-7 text-ink">
            {currentUser.firstName} {currentUser.lastName}
          </p>
          <p className="mt-0.5 break-all text-ink-2">{currentUser.email}</p>
          <div className="mt-2">
            <Badge>Offre {currentUser.plan}</Badge>
          </div>
        </div>
        <Button variant="secondary" icon={<CameraIcon width={18} height={18} />}>
          Changer la photo
        </Button>
      </Card>

      <Section id="personal-title" title="Informations personnelles" description="Ces informations sont visibles par les personnes avec qui vous partagez des fichiers.">
        {/* Gabarit : rien n'est enregistré. */}
        <StaticForm className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField id="first-name" name="firstName" label="Prénom" autoComplete="given-name" defaultValue={currentUser.firstName} required />
            <TextField id="last-name" name="lastName" label="Nom" autoComplete="family-name" defaultValue={currentUser.lastName} required />
            <TextField id="email" name="email" type="email" label="Adresse e-mail" autoComplete="email" defaultValue={currentUser.email} required />
            <TextField id="phone" name="phone" type="tel" label="Téléphone" autoComplete="tel" defaultValue={currentUser.phone} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="reset" variant="text">
              Annuler
            </Button>
            <Button type="submit">Enregistrer</Button>
          </div>
        </StaticForm>
      </Section>

      <Section id="password-title" title="Mot de passe" description="Choisissez un mot de passe d'au moins 8 caractères que vous n'utilisez pas ailleurs.">
        <StaticForm className="space-y-5">
          <PasswordField id="current-password" name="currentPassword" label="Mot de passe actuel" autoComplete="current-password" required />
          <div className="grid gap-5 sm:grid-cols-2">
            <PasswordField id="new-password" name="newPassword" label="Nouveau mot de passe" autoComplete="new-password" minLength={8} required />
            <PasswordField id="confirm-password" name="confirmPassword" label="Confirmer le mot de passe" autoComplete="new-password" minLength={8} required />
          </div>
          <div className="flex justify-end">
            <Button type="submit">Modifier le mot de passe</Button>
          </div>
        </StaticForm>
      </Section>

      <Section id="notifications-title" title="Notifications" description="Quand voulez-vous être prévenu par e-mail ?">
        <StaticForm className="space-y-4">
          <Checkbox id="notify-share" name="notifyShare" label="Quand quelqu'un partage un fichier avec moi" defaultChecked />
          <Checkbox id="notify-edit" name="notifyEdit" label="Quand un fichier partagé est modifié" defaultChecked />
          <Checkbox id="notify-summary" name="notifySummary" label="Un résumé de l'activité chaque semaine" />
          <div className="flex justify-end pt-2">
            <Button type="submit">Enregistrer</Button>
          </div>
        </StaticForm>
      </Section>
    </div>
  );
}
