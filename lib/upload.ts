import { ApiError, api, type DocumentItem } from "./api";

/**
 * L'envoi d'un fichier, étape par étape, comme le décrit docs/API.md :
 *   1. le serveur réserve la place et donne une adresse signée ;
 *   2. le navigateur envoie le fichier DIRECTEMENT à S3 (le serveur DocDoc ne le voit jamais) ;
 *   3. le serveur vérifie la taille et le type réels de l'objet, puis le rend disponible.
 * Un envoi interrompu ou refusé par S3 libère aussitôt la place réservée.
 */
export interface UploadHandle {
  promise: Promise<DocumentItem>;
  cancel: () => void;
}

interface InitiateResponse {
  document: DocumentItem;
  upload: { url: string; method: "PUT"; headers: Record<string, string> };
}

/** Le type que l'API accepte : « type/sous-type », en minuscules, sans paramètre. Sinon le type neutre. */
function contentTypeOf(file: File): string {
  const type = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type) ? type : "application/octet-stream";
}

export function uploadFile(organizationId: string, file: File, onProgress: (fraction: number) => void, folderId: string | null = null): UploadHandle {
  const xhr = new XMLHttpRequest();
  let cancelled = false;
  let pendingId: string | null = null;

  const discardPending = async () => {
    if (!pendingId) return;
    // Libère la place réservée ; sans effet grave si cela échoue (la réservation expire d'elle-même).
    await api(`/organizations/${organizationId}/documents/${pendingId}`, { method: "DELETE" }).catch(() => undefined);
  };

  const promise = (async () => {
    if (file.size === 0) throw new ApiError("EMPTY_FILE", "Ce fichier est vide : il ne peut pas être envoyé.", 422);

    const { data } = await api<InitiateResponse>(`/organizations/${organizationId}/documents/upload/initiate`, {
      method: "POST",
      body: { name: file.name, size: file.size, contentType: contentTypeOf(file), ...(folderId ? { folderId } : {}) },
    });
    pendingId = data.document.id;
    if (cancelled) {
      await discardPending();
      throw new ApiError("CANCELLED", "Envoi annulé.", 0);
    }

    await new Promise<void>((resolve, reject) => {
      xhr.open(data.upload.method, data.upload.url);
      for (const [name, value] of Object.entries(data.upload.headers)) xhr.setRequestHeader(name, value);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new ApiError("UPLOAD_FAILED", "Le stockage a refusé le fichier. Réessayez ; si cela continue, prévenez l'administrateur.", xhr.status));
      };
      // Une erreur réseau sans réponse est, le plus souvent, un CORS du bucket S3 mal réglé : le navigateur n'en dit pas plus.
      xhr.onerror = () => reject(new ApiError("UPLOAD_FAILED", "L'envoi vers le stockage a échoué (réseau ou autorisation du stockage). Vérifiez la configuration CORS du bucket S3.", 0));
      xhr.onabort = () => reject(new ApiError("CANCELLED", "Envoi annulé.", 0));
      xhr.send(file);
    }).catch(async (error: unknown) => {
      await discardPending();
      throw error;
    });

    onProgress(1);
    const completed = await api<{ document: DocumentItem }>(`/organizations/${organizationId}/documents/upload/complete`, {
      method: "POST",
      body: { documentId: data.document.id },
    }).catch(async (error: unknown) => {
      // Le serveur refuse un fichier dont la taille ou le type ne correspondent pas : il l'a déjà effacé et rendu la place.
      if (!(error instanceof ApiError) || error.code === "NETWORK") await discardPending();
      throw error;
    });
    return completed.data.document;
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      xhr.abort();
    },
  };
}
