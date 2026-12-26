import { Shell } from "@/components/shell";
import { requireSession } from "@/lib/auth";
import { DateBox } from "@/components/date-box";
import { listVoucherImages } from "@/lib/voucher-images";

export const dynamic = "force-dynamic";

const BASE = "/finance/images";
const PER_PAGE = 60;

const SOURCE_LABEL: Record<string, string> = {
  JV: "Journal Voucher",
  BP: "Bank Payment Voucher",
  BR: "Bank Receipt Voucher",
  CP: "Cash Payment Voucher",
  CR: "Cash Receipt Voucher",
  DAMI: "Grey Despatch Dami",
  YR: "Yarn Receipt",
  YPV: "Yarn Purchase Voucher",
  YSV: "Yarn Sale Voucher",
  PP: "Packi Parchi",
  KP: "Kachi Parchi",
  YPC: "Yarn Purchase Contract",
  YSC: "Yarn Sale Contract",
  GSC: "Grey Sale Contract",
  GCC: "Grey Conversion Contract",
  GCCI: "Internal Grey Conversion Contract",
  EOD: "End of Day Image",
};

// The kachi-parchi screen no longer exists and end-of-day photos have no form:
// their images still show, unlinked.
const SOURCE_FORM: Record<string, string> = {
  YPV: "/external/yarn/purchase",
  YSV: "/external/yarn/sale",
  YPC: "/external/contracts/yarn-purchase",
  YSC: "/external/contracts/yarn-sales",
  GSC: "/external/contracts/grey-sales",
  GCC: "/external/contracts/grey-conversion",
  PP: "/external/grey/packi-parchi",
  DAMI: "/inventory/grey-despatch-dami",
  YR: "/inventory/yarn-receipt",
  BP: "/finance/bp",
  BR: "/finance/br",
  CP: "/finance/cp",
  CR: "/finance/cr",
  JV: "/finance/jv",
  GCCI: "/inventory/contracts/grey-conversion",
};

type Params = { from?: string; to?: string; vtype?: string; party?: string; page?: string };

export default async function ImagesPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireSession();
  const p = await searchParams;
  const from = (p.from ?? "").trim();
  const to = (p.to ?? "").trim();
  const asked = (p.vtype ?? "").trim().toUpperCase();
  const sel = asked in SOURCE_LABEL ? asked : "";
  const q = (p.party ?? "").trim().toLowerCase();

  const inRange = await listVoucherImages({ from, to });
  const found = q ? inRange.filter((r) => `${r.party} ${r.vno} ${r.tag}`.toLowerCase().includes(q)) : inRange;
  const perType = new Map<string, number>();
  for (const r of found) perType.set(r.type, (perType.get(r.type) ?? 0) + r.count);

  const rows = sel ? found.filter((r) => r.type === sel) : found;
  const photos = rows.flatMap((r) => Array.from({ length: r.count }, (_, n) => ({ ...r, n })));
  const pages = Math.max(1, Math.ceil(photos.length / PER_PAGE));
  const page = Math.min(pages, Math.max(1, parseInt(p.page ?? "1", 10) || 1));
  const shown = photos.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  const href = (over: Partial<Params>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries({ from, to, vtype: sel, party: p.party ?? "", ...over })) if (v) qs.set(k, v);
    const str = qs.toString();
    return str ? `${BASE}?${str}` : BASE;
  };

  return (
    <Shell active="images">
      <div className="animate-in">
        <div className="mb-6">
          <h1 className="page-title">VOUCHER&nbsp;&nbsp;IMAGES</h1>
          <p className="text-[13px] text-[var(--muted)] mt-2">
            {photos.length} image{photos.length === 1 ? "" : "s"}{sel ? ` in ${SOURCE_LABEL[sel]}` : " across all vouchers"}, newest first
          </p>
        </div>

        <form method="GET" action={BASE} className="border border-black p-6 mb-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-3 gap-y-3">
            <div className="lg:col-span-2">
              <label className="label block mb-1">Date From</label>
              <DateBox name="from" className="input-box mono" defaultValue={from} />
            </div>
            <div className="lg:col-span-2">
              <label className="label block mb-1">Date To</label>
              <DateBox name="to" className="input-box mono" defaultValue={to} />
            </div>
            <div className="lg:col-span-3">
              <label className="label block mb-1">Voucher Type</label>
              <select name="vtype" className="input-box mono" defaultValue={sel}>
                <option value="">ALL</option>
                {Object.entries(SOURCE_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>{`${k} — ${l}`}</option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-3">
              <label className="label block mb-1">Party, voucher no or narration</label>
              <input name="party" className="input-box mono" defaultValue={p.party ?? ""} placeholder="JV-30" />
            </div>
            <div className="lg:col-span-2 flex items-end gap-2">
              <button type="submit" className="btn btn-sm">Find</button>
              <a href={BASE} className="btn btn-outline btn-sm">Clear</a>
            </div>
          </div>
        </form>

        <div className="border border-black mb-6">
          <div className="px-4 py-2 border-b border-black text-[11px] uppercase tracking-[0.1em] font-semibold">
            Summary
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-9 gap-0">
            {Object.keys(SOURCE_LABEL).map((k) => (
              <a
                key={k}
                href={href({ vtype: sel === k ? "" : k })}
                title={SOURCE_LABEL[k]}
                className={`border-r border-b border-black px-3 py-2 no-underline text-inherit hover:bg-white ${sel === k ? "bg-white font-bold" : ""}`}
              >
                <div className="text-[10px] uppercase tracking-[0.08em] text-[var(--muted)]">{k}</div>
                <div className="mono text-[15px]">{perType.get(k) ?? 0}</div>
              </a>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {shown.map((r) => {
            const file = `${BASE}/file?s=${r.slot}&id=${r.imgId}&n=${r.n}`;
            const form = SOURCE_FORM[r.type];
            return (
              <div key={`${r.key}-${r.n}`} className="border border-black p-2">
                <a href={file} target="_blank" rel="noopener" title="Open full size">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={file} loading="lazy" alt={`${r.vno} ${r.n + 1}`} className="w-full h-40 object-cover border border-[var(--border)]" />
                </a>
                <div className="mt-2 text-[12px] mono flex items-center justify-between gap-2">
                  <span className="font-semibold">{r.vno}{r.count > 1 ? ` (${r.n + 1}/${r.count})` : ""}</span>
                  <span className="text-[var(--muted)] text-[11px]">{r.date}</span>
                </div>
                {r.party && <div className="mt-1 text-[12px] truncate">{r.party}</div>}
                {r.tag && <div className="text-[11px] text-[var(--muted)] truncate" title={r.tag}>{r.tag}</div>}
                {form && (
                  <a href={`${form}?id=${r.openId}`} className="mt-1 inline-block text-[10px] mono text-[var(--accent)] uppercase tracking-[0.08em]">Open voucher →</a>
                )}
              </div>
            );
          })}
          {shown.length === 0 && (
            <div className="col-span-full border border-black px-4 py-8 text-center text-[13px] text-[var(--muted)]">
              No images match these filters.
            </div>
          )}
        </div>

        {pages > 1 && (
          <div className="flex items-center gap-3 mt-6 text-[13px]">
            {page > 1 && <a href={href({ page: String(page - 1) })} className="btn btn-outline btn-sm">← Newer</a>}
            <span className="mono">Page {page} of {pages}</span>
            {page < pages && <a href={href({ page: String(page + 1) })} className="btn btn-outline btn-sm">Older →</a>}
          </div>
        )}
      </div>
    </Shell>
  );
}
