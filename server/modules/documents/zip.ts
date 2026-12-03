import { Zip, ZipPassThrough } from "fflate";

import { AppError } from "@/server/lib/errors";
import type { ObjectStorage } from "@/server/modules/storage/object-storage";

/**
 * Fabrique une archive ZIP en flux : les fichiers sont lus un par un depuis le stockage et écrits tout de suite dans la réponse, sans jamais
 * être gardés en entier en mémoire (le serveur n'a besoin que de quelques morceaux de 64 Kio, quelle que soit la taille de l'archive).
 *
 * Choix de conception :
 *  - format « stocké » (sans compression) : la plupart des fichiers d'une organisation (PDF, images, archives, Office) sont déjà compressés,
 *    et la compression coûterait de la puissance pour presque rien ;
 *  - pas de Zip64 : la taille totale est plafonnée bien en dessous de 4 Gio (voir `MAX_ZIP_BYTES`), chaque fichier aussi ;
 *  - les noms viennent de la base, jamais du client, et passent par `safeEntryPath` : pas de « .. », pas de barre initiale, pas de caractère de
 *    contrôle, et deux fichiers du même nom ne s'écrasent pas (l'extraction d'une archive qui contiendrait « ../ » est une attaque classique) ;
 *  - un plafond est recompté PENDANT l'écriture : si la base et le stockage se contredisent sur une taille, l'archive s'arrête au lieu de dépasser.
 */
export interface ZipEntry {
  /** Le chemin dans l'archive (déjà assaini), « dossier/sous-dossier/fichier.pdf ». */
  path: string;
  /** La clé du stockage, fabriquée par le serveur. */
  key: string;
  sizeBytes: number;
  modifiedAt: Date;
}

/** Une partie d'un chemin : un nom, jamais un chemin. Jamais vide, jamais « . » ni « .. », sans caractère de contrôle ni barre. */
export function safeSegment(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g, "") // contrôle et marques bidirectionnelles (affichage trompeur)
    .replace(/[\\/:*?"<>|]/g, "_") // séparateurs et caractères refusés par Windows
    .replace(/^\.+/, "_") // jamais « .. » ni un nom caché qui s'échapperait
    .replace(/[. ]+$/, "") // Windows retire les points et espaces finaux
    .trim();
  const safe = cleaned.length > 0 ? cleaned.slice(0, 200) : "_";
  // Windows réserve ces noms (même avec une extension) : « nul.txt » ne peut pas être extrait sur ce système.
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(.|$)/i.test(safe) ? `_${safe}` : safe;
}

/** Le chemin d'un fichier dans l'archive à partir des noms de ses dossiers et du sien. Les doublons reçoivent « (2) », « (3) »... avant l'extension. */
export function buildEntryPaths(items: Array<{ folders: string[]; name: string }>): string[] {
  const used = new Set<string>();
  return items.map((item) => {
    const directory = item.folders.map(safeSegment).join("/");
    const name = safeSegment(item.name);
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    let candidate = directory ? `${directory}/${name}` : name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${directory ? `${directory}/` : ""}${stem} (${n})${extension}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Un flux d'octets qui est l'archive. `maxBytes` : plafond du total réellement lu. */
export function createZipStream(entries: ZipEntry[], storage: ObjectStorage, options: { maxBytes: number; onClose?: () => void }): ReadableStream<Uint8Array> {
  async function* generate(): AsyncGenerator<Uint8Array> {
    try {
      yield* run();
    } finally {
      options.onClose?.(); // fin normale, erreur, ou client parti : toujours libéré
    }
  }

  async function* run(): AsyncGenerator<Uint8Array> {
    const pending: Uint8Array[] = [];
    let failure: Error | null = null;
    const zip = new Zip((error, chunk) => {
      if (error) failure = error;
      else pending.push(chunk);
    });
    const drain = function* (): Generator<Uint8Array> {
      if (failure) throw failure;
      while (pending.length > 0) yield pending.shift()!;
    };

    let total = 0;
    for (const entry of entries) {
      const file = new ZipPassThrough(entry.path);
      file.mtime = entry.modifiedAt.getTime();
      zip.add(file);
      const reader = (await storage.getStream(entry.key)).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > options.maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "L'archive dépasse la taille maximale autorisée.", 413);
          file.push(value, false);
          yield* drain();
        }
      } finally {
        await reader.cancel().catch(() => undefined); // si on s'arrête avant la fin (client parti, plafond), on libère la connexion au stockage
      }
      file.push(new Uint8Array(0), true);
      yield* drain();
    }
    zip.end();
    yield* drain();
  }
  // Un flux « à la demande » : le générateur n'avance que quand le client lit (contre-pression), et s'arrête si le client s'en va.
  const iterator = generate();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
}
