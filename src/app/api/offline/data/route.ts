import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getSession } from "@/lib/auth";
import { acc } from "@/lib/gl-accounts";
import { canAccess } from "@/lib/nav";
import { OFFLINE_PAGE, OFFLINE_TYPES } from "@/lib/offline-entry";

export const dynamic = "force-dynamic";

/** What the offline screen needs on the PC: account names and codes. No balances. */
export async function GET() {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const types = OFFLINE_TYPES.filter((t) => canAccess(s, OFFLINE_PAGE[t]));
  if (!types.length) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const accounts = await db.select({ code: schema.chartOfAccounts.code, name: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts).where(eq(schema.chartOfAccounts.level, 5)).orderBy(schema.chartOfAccounts.code);
  return NextResponse.json({
    user: { id: s.userId, name: s.fullName }, types, accounts,
    cashAcc: (await acc("CASH_IN_HAND")) ?? "", at: new Date().toISOString(),
  });
}
