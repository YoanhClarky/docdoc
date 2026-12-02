/**
 * Limiteur de débit à fenêtre glissante, en mémoire.
 *
 * Valable pour UN processus : DocDoc se déploie avec une seule instance PM2 (docs/ARCHITECTURE.md §7).
 * Avec plusieurs instances, chacune compterait de son côté et la limite réelle serait multipliée : il
 * faudrait alors passer ce stockage sur PostgreSQL ou Redis (l'interface ci-dessous ne changerait pas).
 * Les protections qui doivent survivre à un redémarrage (blocage progressif d'un compte, essais d'un
 * code) sont, elles, en base.
 */
export interface RateLimitDecision {
  allowed: boolean;
  /** Secondes avant que la requête suivante soit acceptée (0 si elle l'est). */
  retryAfterSeconds: number;
  remaining: number;
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = Date.now();

  /** Compte une requête pour `key` et dit si elle passe : au plus `limit` requêtes par `windowSeconds`. */
  consume(key: string, limit: number, windowSeconds: number, now = Date.now()): RateLimitDecision {
    const windowMs = windowSeconds * 1000;
    this.sweep(now, windowMs);

    const recent = (this.hits.get(key) ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)), remaining: 0 };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0, remaining: limit - recent.length };
  }

  /** Oublie un compteur (après une connexion réussie, par exemple). */
  reset(key: string): void {
    this.hits.delete(key);
  }

  clear(): void {
    this.hits.clear();
  }

  // Nettoyage occasionnel : sans lui, la mémoire grandirait avec chaque adresse vue.
  private sweep(now: number, windowMs: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, times] of this.hits) {
      const last = times.at(-1);
      if (last === undefined || now - last >= Math.max(windowMs, 3_600_000)) this.hits.delete(key);
    }
  }
}

const globalForLimiter = globalThis as unknown as { __docdocLimiter?: RateLimiter };

/** Le limiteur du processus. */
export function getRateLimiter(): RateLimiter {
  globalForLimiter.__docdocLimiter ??= new RateLimiter();
  return globalForLimiter.__docdocLimiter;
}

// ------------------------------------------------------------------ blocage progressif après des échecs

/** Combien de secondes un compte reste bloqué après `failures` échecs de suite : rien jusqu'à 4, puis 1 min, 2, 4... jusqu'à 30 min. */
export function lockDurationSeconds(failures: number): number {
  if (failures < 5) return 0;
  return Math.min(60 * 2 ** (failures - 5), 1800);
}

/**
 * Suit les échecs de connexion d'une adresse qui n'a PAS de compte, avec exactement les mêmes seuils
 * que le blocage enregistré en base pour les vrais comptes. Sans cela, on pourrait savoir si une
 * adresse existe en comptant combien d'essais précèdent le blocage.
 */
export class FailureTracker {
  private readonly entries = new Map<string, { count: number; lockedUntil: number; last: number }>();

  /** Secondes de blocage restantes pour cette clé (0 si elle n'est pas bloquée). */
  lockRemainingSeconds(key: string, now = Date.now()): number {
    const entry = this.entries.get(key);
    return entry && entry.lockedUntil > now ? Math.ceil((entry.lockedUntil - now) / 1000) : 0;
  }

  recordFailure(key: string, now = Date.now()): { failures: number; lockSeconds: number } {
    const entry = this.entries.get(key) ?? { count: 0, lockedUntil: 0, last: now };
    entry.count += 1;
    entry.last = now;
    const lockSeconds = lockDurationSeconds(entry.count);
    if (lockSeconds > 0) entry.lockedUntil = now + lockSeconds * 1000;
    this.entries.set(key, entry);
    this.sweep(now);
    return { failures: entry.count, lockSeconds };
  }

  clear(key: string): void {
    this.entries.delete(key);
  }

  private sweep(now: number): void {
    if (this.entries.size < 1000) return;
    for (const [key, entry] of this.entries) if (now - entry.last > 3_600_000) this.entries.delete(key);
  }
}

const globalForTracker = globalThis as unknown as { __docdocFailures?: FailureTracker };

export function getFailureTracker(): FailureTracker {
  globalForTracker.__docdocFailures ??= new FailureTracker();
  return globalForTracker.__docdocFailures;
}
