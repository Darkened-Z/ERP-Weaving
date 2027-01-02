import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Tells the offline screen that the server itself answers, and who is signed in. */
export async function GET() {
  const s = await getSession();
  return NextResponse.json({ ok: true, userId: s?.userId ?? null });
}
