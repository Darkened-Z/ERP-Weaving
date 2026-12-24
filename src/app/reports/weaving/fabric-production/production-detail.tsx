import { PrintButton } from "@/components/print-button";
import { ExcelExportButton } from "@/components/excel-export-button";
import { loadProductionDetail, type BillingFilter, type BillingRow } from "@/lib/fabric-billing";

const mtr = (n: number) => new Intl.NumberFormat("en-PK", { maximumFractionDigits: 2 }).format(n);
const round2 = (n: number) => Math.round(n * 100) / 100;
const dmy = (d: string) => d.split("-").reverse().join("-");

export async function ProductionDetail({ filter, contNo, row, note, back }: {
  filter: BillingFilter;
  contNo: string;
  row?: BillingRow;
  note: string;
  back: string;
}) {
  const lines = await loadProductionDetail(filter, contNo);
  const total = lines.reduce((s, l) => s + Number(l.metres), 0);
  const looms = new Map<string, { shed: string; loom: number | null; thans: number; metres: number }>();
  for (const l of lines) {
    const k = `${l.shed}|${l.loom}`;
    const v = looms.get(k) ?? { shed: l.shed ?? "", loom: l.loom, thans: 0, metres: 0 };
    v.thans += 1;
    v.metres += Number(l.metres);
    looms.set(k, v);
  }
  const byLoom = [...looms.values()].sort((a, b) => a.shed.localeCompare(b.shed, undefined, { numeric: true }) || (a.loom ?? 0) - (b.loom ?? 0));
  const heading = [row?.quality, contNo].filter((x) => x && x !== "—").join(" · ") || "No contract";

  return (
    <div className="animate-in">
      <a href={back} className="btn btn-outline btn-sm mb-4 no-print">Back to report</a>
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between mb-6 gap-4">
        <div>
          <h1 className="page-title">Production Detail</h1>
          <p className="text-[15px] font-semibold mt-2">{heading}</p>
          {row?.construction && <p className="text-[12px] text-[var(--muted)]">{row.construction}</p>}
          <p className="text-[13px] text-[var(--muted)] mt-1">{dmy(filter.from)} to {dmy(filter.to)} &middot; {note}</p>
          <p className="mono text-[15px] font-bold mt-2">{mtr(total)} mtr &middot; {lines.length} thans</p>
        </div>
        <div className="flex gap-2 items-center flex-wrap no-print">
          <PrintButton />
          <ExcelExportButton
            rows={lines.map((l) => ({ date: dmy(l.vDate), vNo: l.vNo, shed: l.shed, loom: l.loom, beam: l.beam, than: l.than, metres: round2(Number(l.metres)) }))}
            columns={[
              { key: "date", label: "Date" },
              { key: "vNo", label: "Voucher" },
              { key: "shed", label: "Shed" },
              { key: "loom", label: "Loom" },
              { key: "beam", label: "Beam" },
              { key: "than", label: "Than No" },
              { key: "metres", label: "Meters" },
            ]}
            totals={{ date: "TOTAL", than: `${lines.length} thans`, metres: round2(total) }}
            filename={`production-detail-${contNo === "—" ? "no-contract" : contNo}`}
            title={`${heading}  ${dmy(filter.from)} to ${dmy(filter.to)}`}
          />
        </div>
      </div>

      <div className="overflow-x-auto mb-8">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Than No</th>
              <th className="text-right">Meters</th>
              <th>Shed</th>
              <th>Loom</th>
              <th>Beam</th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr><td colSpan={6} className="text-center text-[var(--muted)] py-8">No production in this period</td></tr>
            ) : lines.map((l) => (
              <tr key={l.setId}>
                <td className="mono whitespace-nowrap">{dmy(l.vDate)}</td>
                <td className="mono whitespace-nowrap">
                  <a href={`/inventory/daily-production?id=${l.productionId}`} className="underline underline-offset-4">{l.than || l.vNo}</a>
                </td>
                <td className="mono text-right font-bold">{mtr(Number(l.metres))}</td>
                <td className="mono">{l.shed ?? "—"}</td>
                <td className="mono">{l.loom ?? "—"}</td>
                <td className="mono whitespace-nowrap">{l.beam ?? "—"}</td>
              </tr>
            ))}
          </tbody>
          {lines.length > 0 && (
            <tfoot>
              <tr style={{ borderTop: "2px solid black", fontWeight: 700 }}>
                <td>TOTAL</td>
                <td className="mono">{lines.length} thans</td>
                <td className="mono text-right">{mtr(total)}</td>
                <td colSpan={3}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {byLoom.length > 1 && (
        <div className="overflow-x-auto" style={{ maxWidth: 560 }}>
          <div className="text-[11px] uppercase tracking-[0.1em] font-semibold mb-2">Loom-wise</div>
          <table>
            <thead>
              <tr><th>Shed</th><th>Loom</th><th className="text-right">Thans</th><th className="text-right">Meters</th></tr>
            </thead>
            <tbody>
              {byLoom.map((v) => (
                <tr key={`${v.shed}|${v.loom}`}>
                  <td className="mono">{v.shed || "—"}</td>
                  <td className="mono">{v.loom ?? "—"}</td>
                  <td className="mono text-right">{v.thans}</td>
                  <td className="mono text-right font-bold">{mtr(v.metres)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
