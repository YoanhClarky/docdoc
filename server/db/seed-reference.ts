import { PERMISSIONS, ROLES, ROLE_KEYS, type PermissionKey } from "@/server/config/permissions";
import { CURRENCY, PLANS, PLAN_CONFIG_VERSION } from "@/server/config/plans";
import type { PlanCode, PrismaClient } from "@/server/generated/prisma/client";

/**
 * Copie en base les données de référence définies dans le code : permissions, rôles et plans.
 * Sûr à rejouer autant de fois que nécessaire (upsert) : à chaque déploiement, `npm run db:seed`.
 * Ne touche jamais aux organisations, aux utilisateurs ni aux abonnements.
 */
export async function seedReferenceData(db: PrismaClient): Promise<void> {
  // Permissions
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await db.permission.upsert({ where: { key }, update: { description }, create: { key, description } });
  }

  // Rôles et liens rôle-permission
  const permissionIds = new Map((await db.permission.findMany()).map((permission) => [permission.key, permission.id]));
  for (const key of ROLE_KEYS) {
    const definition = ROLES[key];
    const role = await db.role.upsert({
      where: { key },
      update: { name: definition.name, description: definition.description, isSystem: true },
      create: { key, name: definition.name, description: definition.description, isSystem: true },
    });
    const wanted = new Set<string>(definition.permissions.map((permission: PermissionKey) => permissionIds.get(permission)!));
    const existing = await db.rolePermission.findMany({ where: { roleId: role.id } });
    const toRemove = existing.filter((link) => !wanted.has(link.permissionId));
    if (toRemove.length > 0) {
      await db.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { in: toRemove.map((link) => link.permissionId) } } });
    }
    const present = new Set(existing.map((link) => link.permissionId));
    const toAdd = [...wanted].filter((permissionId) => !present.has(permissionId));
    if (toAdd.length > 0) {
      await db.rolePermission.createMany({ data: toAdd.map((permissionId) => ({ roleId: role.id, permissionId })) });
    }
  }

  // Plans
  for (const [code, plan] of Object.entries(PLANS) as Array<[PlanCode, (typeof PLANS)[PlanCode]]>) {
    const values = {
      name: plan.name,
      price: plan.price,
      currency: CURRENCY,
      storageLimitBytes: plan.storageLimitBytes === null ? null : BigInt(plan.storageLimitBytes),
      maxUsers: plan.maxUsers,
      features: [...plan.features],
      configVersion: PLAN_CONFIG_VERSION,
      isActive: true,
    };
    await db.plan.upsert({ where: { code }, update: values, create: { code, ...values } });
  }
}
