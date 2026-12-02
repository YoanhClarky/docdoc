import { z } from "zod";

import { PASSWORD_MAX_LENGTH } from "@/server/lib/password";
import { cleanName, normalizeEmail } from "@/server/lib/text";

/**
 * Ce que l'API d'authentification accepte. Tous les objets sont `strict()` : une propriété inconnue,
 * donc a fortiori `role`, `isSuperAdmin`, `tenantId` ou `permissions`, est REFUSÉE (422), pas ignorée.
 */
export const emailSchema = z.string().trim().max(254).pipe(z.email("Adresse e-mail invalide")).transform(normalizeEmail);

/** Pour la connexion on ne juge pas le mot de passe, on borne seulement sa taille (un mot de passe géant coûterait cher à hacher). */
export const passwordInputSchema = z.string().min(1, "Le mot de passe est obligatoire").max(PASSWORD_MAX_LENGTH, `Le mot de passe ne peut pas dépasser ${PASSWORD_MAX_LENGTH} caractères`);

export const nameSchema = z
  .string()
  .transform(cleanName)
  .pipe(z.string().min(2, "Le nom doit faire au moins 2 caractères").max(120, "Le nom ne peut pas dépasser 120 caractères"));

export const otpCodeSchema = z.string().trim().regex(/^\d{6}$/, "Le code est composé de 6 chiffres");

/** Un code TOTP (6 chiffres) ou un code de secours (XXXXX-XXXXX). */
export const secondFactorCodeSchema = z.string().trim().min(6, "Code invalide").max(20, "Code invalide");

export const registerSchema = z.strictObject({ email: emailSchema, password: passwordInputSchema, name: nameSchema });
export const verifyEmailSchema = z.strictObject({ email: emailSchema, code: otpCodeSchema });
export const resendVerificationSchema = z.strictObject({ email: emailSchema });
export const loginSchema = z.strictObject({ email: emailSchema, password: passwordInputSchema });
export const forgotPasswordSchema = z.strictObject({ email: emailSchema });
export const resetPasswordSchema = z.strictObject({ email: emailSchema, code: otpCodeSchema, newPassword: passwordInputSchema });
export const changePasswordSchema = z.strictObject({ currentPassword: passwordInputSchema, newPassword: passwordInputSchema });
export const updateProfileSchema = z.strictObject({ name: nameSchema });
export const twoFactorSetupSchema = z.strictObject({ password: passwordInputSchema });
export const twoFactorEnableSchema = z.strictObject({ code: otpCodeSchema });
export const twoFactorDisableSchema = z.strictObject({ password: passwordInputSchema, code: secondFactorCodeSchema });
export const twoFactorVerifySchema = z.strictObject({ challengeToken: z.string().trim().min(20).max(100), code: secondFactorCodeSchema });
export const sessionParamsSchema = z.strictObject({ id: z.uuid("Identifiant de session invalide") });
