import { Shell } from "@/components/shell";
import { db, schema } from "@/db";
import { eq, sql } from "drizzle-orm";
import { requireAdmin, requireSession } from "@/lib/auth";
import { isTaskAdmin, loadTaskCategories } from "@/lib/tasks";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

const PATH = "/settings/task-categories";
// New tasks fall back to General, so it must always be offered.
const FIXED = "GENERAL";

const ERRORS: Record<string, string> = {
  admin_only: "Only an admin can change task categories.",
  label: "A category needs a name.",
  duplicate: "A category with that name already exists.",
};

async function adminOnly() {
  const s = await requireSession();
  if (!isTaskAdmin(s.roleName)) redirect(`${PATH}?error=admin_only`);
}

export default async function TaskCategoriesPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const sp = await searchParams;
  await requireAdmin(PATH);
  const cats = await loadTaskCategories();
  const used = new Map(
    (await db.select({ c: schema.tasks.category, n: sql<number>`count(*)` }).from(schema.tasks).groupBy(schema.tasks.category))
      .map((r) => [r.c, Number(r.n)]),
  );

  async function addCategory(formData: FormData) {
    "use server";
    await adminOnly();
    const label = String(formData.get("label") ?? "").trim().slice(0, 40);
    if (!label) redirect(`${PATH}?error=label`);
    const all = await loadTaskCategories();
    if (all.some((c) => c.label.toLowerCase() === label.toLowerCase())) redirect(`${PATH}?error=duplicate`);
    const base = label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "CATEGORY";
    let value = base;
    for (let i = 2; all.some((c) => c.value === value); i++) value = `${base}_${i}`;
    await db.insert(schema.taskCategories).values({ value, label, srno: all.length + 1, hidden: 0 });
    revalidatePath(PATH);
    redirect(`${PATH}?saved=1`);
  }

  async function saveAll(formData: FormData) {
    "use server";
    await adminOnly();
    const all = await loadTaskCategories();
    const labels = new Set<string>();
    const rows = all.map((c) => {
      const label = String(formData.get(`label_${c.value}`) ?? "").trim().slice(0, 40) || c.label;
      const srno = parseInt(String(formData.get(`srno_${c.value}`) ?? ""), 10);
      return { value: c.value, label, srno: Number.isFinite(srno) ? srno : 0, hidden: c.value !== FIXED && formData.get(`hidden_${c.value}`) === "1" ? 1 : 0 };
    });
    for (const r of rows) {
      if (labels.has(r.label.toLowerCase())) redirect(`${PATH}?error=duplicate`);
      labels.add(r.label.toLowerCase());
    }
    await db.transaction(async (tx) => {
      for (const r of rows) {
        await tx.update(schema.taskCategories).set({ label: r.label, srno: r.srno, hidden: r.hidden }).where(eq(schema.taskCategories.value, r.value));
      }
    });
    revalidatePath(PATH);
    redirect(`${PATH}?saved=1`);
  }

  return (
    <Shell active="task-categories">
      <div className="animate-in max-w-[760px]">
        <h1 className="page-title mb-1">Task Categories</h1>
        <p className="text-[13px] text-[var(--muted)] mb-4">
          The categories offered when a task is assigned, on the web and in the SK Tasks phone app. Renaming a category renames it on every
          task. A category already used by tasks can be hidden but not removed — the old tasks keep it.
        </p>
        {sp.error && <div className="border-2 border-[var(--danger)] px-3 py-2 mb-3 text-[12px] text-[var(--danger)]">{ERRORS[sp.error] ?? sp.error}</div>}
        {sp.saved && !sp.error && <div className="border border-[var(--success)] px-3 py-2 mb-3 text-[12px]">Saved.</div>}

        <form action={addCategory} className="border border-black bg-white p-4 mb-4 flex gap-2 items-end">
          <div className="flex-1">
            <label className="label block mb-1">New category</label>
            <input name="label" maxLength={40} required className="input-box" placeholder="e.g. Electricity" />
          </div>
          <button className="btn btn-sm">+ Add</button>
        </form>

        <form action={saveAll} className="border border-black bg-white">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="bg-[var(--bg)]">
                <th className="text-left px-3 py-2 w-[70px]">Order</th>
                <th className="text-left px-3 py-2">Name</th>
                <th className="text-right px-3 py-2 w-[80px]">Tasks</th>
                <th className="text-center px-3 py-2 w-[80px]">Hide</th>
              </tr>
            </thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c.value} className={`border-t border-[var(--border-light)] ${c.hidden ? "text-[var(--muted)]" : ""}`}>
                  <td className="px-3 py-1.5"><input name={`srno_${c.value}`} type="number" defaultValue={cats.indexOf(c) + 1} className="input-box mono !w-[56px] text-right" /></td>
                  <td className="px-3 py-1.5"><input name={`label_${c.value}`} defaultValue={c.label} maxLength={40} required className="input-box" /></td>
                  <td className="px-3 py-1.5 text-right mono">{used.get(c.value) ?? 0}</td>
                  <td className="px-3 py-1.5 text-center">
                    {c.value === FIXED
                      ? <span className="text-[11px] text-[var(--muted)]" title="New tasks fall back to General">always on</span>
                      : <input name={`hidden_${c.value}`} type="checkbox" value="1" defaultChecked={c.hidden} className="w-4 h-4" />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="border-t border-black p-3 flex justify-end">
            <button className="btn btn-sm">Save changes</button>
          </div>
        </form>
      </div>
    </Shell>
  );
}
