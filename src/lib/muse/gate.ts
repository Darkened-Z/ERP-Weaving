import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canAccess } from "@/lib/nav";
import type { Session } from "@/lib/session-token";
import { MUSE_ON } from "@/lib/brand";

export const MUSE_HREF = "/muse";

/**
 * Muse is on for the demo and the live ERP (owner 2026-12-06). It needs no
 * outside service; MUSE=0 on a deployment switches it off everywhere.
 */
export function museEnabled(): boolean {
  return MUSE_ON;
}

export function museAllowed(s: Session): boolean {
  return museEnabled() && canAccess(s, MUSE_HREF);
}

// A light per-instance brake on scripted floods; real users never reach it
// (each page load also asks for the briefing badge and the page hints).
const hits = new Map<number, number[]>();
function tooFast(userId: number): boolean {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(userId, recent);
  return recent.length > 90;
}

/**
 * Checks every Muse request: enabled, signed in, allowed, same-site. The demo's
 * session cookie is SameSite=None (it is framed by the portfolio), so the
 * Origin check is what stops another site from posting as the user.
 */
export async function museRequest(req: Request): Promise<Session | NextResponse> {
  if (!museEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Sign in again" }, { status: 401 });
  if (!canAccess(s, MUSE_HREF)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (tooFast(s.userId)) return NextResponse.json({ error: "Too many messages — wait a minute." }, { status: 429 });
  return s;
}
