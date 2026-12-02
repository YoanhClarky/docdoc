import { describe, expect, it } from "vitest";

import { getEnv, resetEnvForTests } from "@/server/config/env";
import { decryptSecret, encryptSecret, hmac, normalizeBackupCode, randomBackupCode, randomDigits, randomToken, safeEqual, sha256 } from "@/server/lib/crypto";
import { addMonths } from "@/server/lib/dates";
import { assertAcceptablePassword, hashPassword, needsRehash, verifyPassword } from "@/server/lib/password";
import { FailureTracker, RateLimiter, lockDurationSeconds } from "@/server/lib/rate-limit";
import { cleanName, maskEmail, normalizeEmail, slugify } from "@/server/lib/text";
import { ipRateKey } from "@/server/http/request";
import { safeMetadata } from "@/server/modules/audit/activity.service";

describe("mots de passe", () => {
  it("sont hachés en Argon2id, avec un sel différent à chaque fois", async () => {
    const first = await hashPassword("Correct-Horse-9!");
    const second = await hashPassword("Correct-Horse-9!");
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(first).not.toEqual(second);
    expect(first).not.toContain("Correct-Horse");
  });

  it("se vérifient, et un mauvais mot de passe ou une empreinte illisible sont refusés sans exception", async () => {
    const hash = await hashPassword("Correct-Horse-9!");
    expect(await verifyPassword(hash, "Correct-Horse-9!")).toBe(true);
    expect(await verifyPassword(hash, "correct-horse-9!")).toBe(false);
    expect(await verifyPassword("pas une empreinte", "x")).toBe(false);
    expect(await verifyPassword("", "x")).toBe(false);
  });

  it("signalent une empreinte plus faible que la règle actuelle", async () => {
    expect(needsRehash(await hashPassword("Correct-Horse-9!"))).toBe(false);
    expect(needsRehash("$argon2id$v=19$m=4096,t=1,p=1$c29tZXNhbHQ$aGFzaGhhc2hoYXNo")).toBe(true);
    expect(needsRehash("nimporte quoi")).toBe(true);
  });

  it("refusent ce qui est trop court, trop courant, répétitif, ou tiré de l'identité", () => {
    const refused = (password: string, context = {}) => {
      try {
        assertAcceptablePassword(password, context);
        return null;
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(refused("court")).toBe("WEAK_PASSWORD");
    expect(refused("x".repeat(129))).toBe("WEAK_PASSWORD");
    expect(refused("motdepasse123")).toBe("WEAK_PASSWORD");
    expect(refused("aaaaaaaaaaaa")).toBe("WEAK_PASSWORD");
    expect(refused("camille.martin@exemple.fr", { email: "camille.martin@exemple.fr" })).toBe("WEAK_PASSWORD");
    expect(refused("camille.martin", { email: "camille.martin@exemple.fr" })).toBe("WEAK_PASSWORD");
    expect(refused("Camille Martin", { name: "Camille Martin" })).toBe("WEAK_PASSWORD");
    expect(refused("Correct-Horse-9!")).toBeNull();
    expect(refused("une phrase de passe assez longue")).toBeNull();
  });
});

describe("cryptographie", () => {
  it("tire des jetons uniques de 256 bits, des codes à 6 chiffres et des codes de secours lisibles", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => randomToken()));
    expect(tokens.size).toBe(200);
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (let i = 0; i < 200; i++) expect(randomDigits(6)).toMatch(/^\d{6}$/);
    expect(randomBackupCode()).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
  });

  it("tire les chiffres de façon uniforme (aucun chiffre ne domine)", () => {
    const counts = Array(10).fill(0) as number[];
    for (let i = 0; i < 6000; i++) for (const digit of randomDigits(10)) counts[Number(digit)]!++;
    const expected = 6000;
    for (const count of counts) expect(Math.abs(count - expected)).toBeLessThan(expected * 0.08);
  });

  it("fait des empreintes stables, et des HMAC qui dépendent de la clé du serveur et du motif", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const before = hmac("otp", "123456");
    expect(hmac("otp", "123456")).toBe(before);
    expect(hmac("autre-motif", "123456")).not.toBe(before);
    const secret = process.env["AUTH_SECRET"];
    process.env["AUTH_SECRET"] = "une-autre-cle-une-autre-cle-une-autre-cle-une-autre-cle";
    resetEnvForTests();
    expect(hmac("otp", "123456")).not.toBe(before);
    process.env["AUTH_SECRET"] = secret;
    resetEnvForTests();
    expect(hmac("otp", "123456")).toBe(before);
  });

  it("compare en temps constant et refuse des longueurs différentes", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  it("chiffre un secret (AES-256-GCM) et détecte toute altération", () => {
    const blob = encryptSecret("JBSWY3DPEHPK3PXP");
    expect(blob).not.toContain("JBSWY3DPEHPK3PXP");
    expect(encryptSecret("JBSWY3DPEHPK3PXP")).not.toBe(blob); // nonce différent à chaque fois
    expect(decryptSecret(blob)).toBe("JBSWY3DPEHPK3PXP");
    const [version, nonce, tag, body] = blob.split(".");
    const flipped = `${version}.${nonce}.${tag}.${body!.slice(0, -2)}${body!.endsWith("AA") ? "BB" : "AA"}`;
    expect(() => decryptSecret(flipped)).toThrow();
    expect(() => decryptSecret("n'importe quoi")).toThrow();
  });

  it("remet un code de secours saisi à la main sous sa forme canonique", () => {
    expect(normalizeBackupCode("abcde fghjk")).toBe("ABCDE-FGHJK");
    expect(normalizeBackupCode("abcde-fghjk")).toBe("ABCDE-FGHJK");
  });
});

describe("limiteur de débit", () => {
  it("accepte `limit` requêtes par fenêtre, refuse la suivante et dit quand réessayer", () => {
    const limiter = new RateLimiter();
    const start = 1_000_000;
    for (let i = 0; i < 3; i++) expect(limiter.consume("k", 3, 60, start + i).allowed).toBe(true);
    const refused = limiter.consume("k", 3, 60, start + 10);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(55);
    expect(limiter.consume("k", 3, 60, start + 61_000).allowed).toBe(true); // la fenêtre a glissé
  });

  it("compte chaque clé séparément", () => {
    const limiter = new RateLimiter();
    expect(limiter.consume("a", 1, 60).allowed).toBe(true);
    expect(limiter.consume("a", 1, 60).allowed).toBe(false);
    expect(limiter.consume("b", 1, 60).allowed).toBe(true);
  });

  it("bloque 1, 2, 4... minutes dès le cinquième échec, jusqu'à 30 minutes", () => {
    expect([1, 2, 3, 4].map(lockDurationSeconds)).toEqual([0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9, 10, 11, 50].map(lockDurationSeconds)).toEqual([60, 120, 240, 480, 960, 1800, 1800, 1800]);
  });

  it("suit les échecs d'une adresse sans compte exactement comme ceux d'un compte", () => {
    const tracker = new FailureTracker();
    const now = 5_000_000;
    for (let i = 0; i < 4; i++) expect(tracker.recordFailure("x@y.fr", now).lockSeconds).toBe(0);
    expect(tracker.lockRemainingSeconds("x@y.fr", now)).toBe(0);
    expect(tracker.recordFailure("x@y.fr", now).lockSeconds).toBe(60);
    expect(tracker.lockRemainingSeconds("x@y.fr", now + 1000)).toBe(59);
    expect(tracker.lockRemainingSeconds("x@y.fr", now + 61_000)).toBe(0);
    tracker.clear("x@y.fr");
    expect(tracker.recordFailure("x@y.fr", now).failures).toBe(1);
  });
});

describe("dates : ajouter des mois civils", () => {
  const iso = (value: string, months = 1) => addMonths(new Date(value), months).toISOString();

  it("ajoute un mois en gardant le jour et l'heure", () => {
    expect(iso("2026-12-02T23:01:05.000Z")).toBe("2027-01-02T23:01:05.000Z"); // passage d'année
    expect(iso("2026-03-15T08:00:00.000Z")).toBe("2026-04-15T08:00:00.000Z");
  });

  it("ne déborde jamais sur le mois suivant : le 31 janvier plus un mois est la fin de février", () => {
    expect(iso("2027-01-31T10:00:00.000Z")).toBe("2027-02-28T10:00:00.000Z");
    expect(iso("2028-01-31T10:00:00.000Z")).toBe("2028-02-29T10:00:00.000Z"); // année bissextile
    expect(iso("2026-03-31T10:00:00.000Z")).toBe("2026-04-30T10:00:00.000Z");
    expect(iso("2026-08-31T10:00:00.000Z")).toBe("2026-09-30T10:00:00.000Z");
  });

  it("sait aussi ajouter plusieurs mois, et ne modifie pas la date d'origine", () => {
    const origin = new Date("2026-11-30T00:00:00.000Z");
    expect(addMonths(origin, 3).toISOString()).toBe("2027-02-28T00:00:00.000Z");
    expect(origin.toISOString()).toBe("2026-11-30T00:00:00.000Z");
  });
});

describe("texte et adresses", () => {
  it("normalise les adresses e-mail", () => {
    expect(normalizeEmail("  Camille.Martin@Exemple.FR ")).toBe("camille.martin@exemple.fr");
    expect(normalizeEmail("ＡＢＣ@exemple.fr")).toBe("abc@exemple.fr");
  });

  it("nettoie un nom : espaces, caractères de contrôle et d'inversion de sens d'écriture", () => {
    const rtlOverride = String.fromCodePoint(0x202e); // le caractère invisible qui inverse le sens du texte (jamais écrit en clair dans le code)
    expect(cleanName(`  Camille ${rtlOverride} Martin${String.fromCodePoint(0)}  `)).toBe("Camille Martin");
    expect(cleanName("a\n\tb")).toBe("a b");
  });

  it("fabrique des identifiants lisibles", () => {
    expect(slugify("Société Générale & Fils")).toBe("societe-generale-et-fils");
    expect(slugify("  --Mon équipe 2026--  ")).toBe("mon-equipe-2026");
    expect(slugify("日本語")).toBe("");
  });

  it("masque une adresse pour un message ou un journal", () => {
    expect(maskEmail("camille.martin@exemple.fr")).toBe(`ca${"*".repeat(12)}@exemple.fr`);
    expect(maskEmail("ab@x.fr")).toBe("ab**@x.fr");
  });

  it("compte une IPv6 par son préfixe /64, une IPv4 telle quelle", () => {
    expect(ipRateKey("203.0.113.10")).toBe("203.0.113.10");
    expect(ipRateKey("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd:12::/64");
    expect(ipRateKey("2001:db8:abcd:12::1")).toBe("2001:db8:abcd:12::/64");
    expect(ipRateKey("2001:db8:abcd:12:ffff:ffff:ffff:ffff")).toBe("2001:db8:abcd:12::/64");
    expect(ipRateKey("::1")).toBe("0:0:0:0::/64");
  });

  it("retire de l'historique tout ce qui ressemble à un secret", () => {
    const safe = safeMetadata({ failures: 3, password: "x", newPassword: "y", token: "t", otpCode: "123456", apiKey: "k", sessionCookie: "c", passwordHash: "h", role: "ADMIN" });
    expect(safe).toEqual({ failures: 3, role: "ADMIN" });
  });
});

describe("configuration du stockage (S3)", () => {
  const MAIL = { MAIL_HOST: "h", MAIL_USER: "u", MAIL_PASSWORD: "p", MAIL_FROM: "f@x.fr" };

  /** Lit la configuration avec ces variables, puis remet l'environnement des tests tel qu'il était. */
  function withEnv(values: Record<string, string | undefined>, read: () => void): void {
    const names = Object.keys(values);
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else Reflect.set(process.env, name, value);
    }
    resetEnvForTests();
    try {
      read();
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else Reflect.set(process.env, name, value);
      }
      resetEnvForTests();
    }
  }

  it("n'exige pas S3 en développement, mais le serveur de production refuse de démarrer sans bucket ni région (en nommant la variable, jamais sa valeur)", () => {
    withEnv({ AWS_REGION: undefined, AWS_S3_BUCKET: undefined }, () => expect(() => getEnv()).not.toThrow());
    withEnv({ NODE_ENV: "production", APP_URL: "https://docdoc.codigone.com", ...MAIL, AWS_REGION: undefined, AWS_S3_BUCKET: undefined }, () => {
      expect(() => getEnv()).toThrowError(/AWS_REGION est obligatoire en production/);
      expect(() => getEnv()).toThrowError(/AWS_S3_BUCKET est obligatoire en production/);
    });
    withEnv({ NODE_ENV: "production", APP_URL: "https://docdoc.codigone.com", ...MAIL, AWS_REGION: "eu-north-1", AWS_S3_BUCKET: "mon-bucket" }, () => expect(getEnv().AWS_S3_BUCKET).toBe("mon-bucket"));
  });

  it("refuse une clé d'accès sans son secret, ou l'inverse, sans jamais citer la valeur", () => {
    withEnv({ AWS_ACCESS_KEY_ID: "AKIAFAKEFAKEFAKE1234", AWS_SECRET_ACCESS_KEY: undefined }, () => {
      expect(() => getEnv()).toThrowError(/vont ensemble/);
      try {
        getEnv();
      } catch (error) {
        expect(String(error)).not.toContain("AKIAFAKEFAKEFAKE1234");
      }
    });
    withEnv({ AWS_ACCESS_KEY_ID: undefined, AWS_SECRET_ACCESS_KEY: "secret-sans-sa-cle" }, () => expect(() => getEnv()).toThrowError(/vont ensemble/));
    withEnv({ AWS_ACCESS_KEY_ID: "AKIAFAKEFAKEFAKE1234", AWS_SECRET_ACCESS_KEY: "secret" }, () => expect(() => getEnv()).not.toThrow());
  });

  it("accepte un stockage compatible S3 (AWS_S3_ENDPOINT), mais en https seulement en production", () => {
    withEnv({ AWS_S3_ENDPOINT: "http://127.0.0.1:9100" }, () => expect(getEnv().AWS_S3_ENDPOINT).toBe("http://127.0.0.1:9100")); // en développement : permis
    withEnv({ AWS_S3_ENDPOINT: "pas une adresse" }, () => expect(() => getEnv()).toThrowError(/AWS_S3_ENDPOINT/));
    const production = { NODE_ENV: "production", APP_URL: "https://docdoc.codigone.com", ...MAIL, AWS_REGION: "eu-north-1", AWS_S3_BUCKET: "mon-bucket" };
    withEnv({ ...production, AWS_S3_ENDPOINT: "http://minio.interne:9000" }, () => expect(() => getEnv()).toThrowError(/AWS_S3_ENDPOINT doit être en https en production/));
    withEnv({ ...production, AWS_S3_ENDPOINT: "https://minio.exemple.fr" }, () => expect(getEnv().AWS_S3_ENDPOINT).toBe("https://minio.exemple.fr"));
  });

  it("borne la durée des adresses signées : 900 s à l'envoi et 60 s au téléchargement par défaut", () => {
    withEnv({ UPLOAD_URL_TTL_SECONDS: undefined, DOWNLOAD_URL_TTL_SECONDS: undefined }, () => {
      expect(getEnv().UPLOAD_URL_TTL_SECONDS).toBe(900);
      expect(getEnv().DOWNLOAD_URL_TTL_SECONDS).toBe(60);
    });
    withEnv({ DOWNLOAD_URL_TTL_SECONDS: "120", UPLOAD_URL_TTL_SECONDS: "1800" }, () => {
      expect(getEnv().DOWNLOAD_URL_TTL_SECONDS).toBe(120);
      expect(getEnv().UPLOAD_URL_TTL_SECONDS).toBe(1800);
    });
    for (const [name, value] of [["DOWNLOAD_URL_TTL_SECONDS", "9"], ["DOWNLOAD_URL_TTL_SECONDS", "601"], ["UPLOAD_URL_TTL_SECONDS", "59"], ["UPLOAD_URL_TTL_SECONDS", "3601"], ["DOWNLOAD_URL_TTL_SECONDS", "abc"]] as const) {
      withEnv({ [name]: value }, () => expect(() => getEnv(), `${name}=${value}`).toThrowError(new RegExp(name)));
    }
  });
});
