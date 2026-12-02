import type { NextRequest, NextResponse } from "next/server";

import { isProduction } from "@/server/config/env";

/**
 * Le cookie de session : HttpOnly (le JavaScript de la page ne le lit jamais), SameSite=Lax, Secure en
 * production. En production le nom commence par « __Host- » : le navigateur refuse alors tout cookie de
 * ce nom qui ne serait pas Secure, sans Domain et sur Path=/, ce qui empêche un sous-domaine d'en poser un.
 */
export function sessionCookieName(): string {
  return isProduction() ? "__Host-docdoc_session" : "docdoc_session";
}

export function readSessionToken(request: NextRequest): string | undefined {
  return request.cookies.get(sessionCookieName())?.value;
}

export function setSessionCookie(response: NextResponse, token: string, expiresAt: Date): void {
  response.cookies.set({
    name: sessionCookieName(),
    value: token,
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: sessionCookieName(),
    value: "",
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
