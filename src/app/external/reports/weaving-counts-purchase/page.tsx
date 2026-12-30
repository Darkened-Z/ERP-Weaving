import { CountsAccountsReport } from "@/app/reports/weaving/count-report/report";

export const dynamic = "force-dynamic";

// The purchase side: weavers on an EXTERNAL grey conversion contract of type
// CONV. Total = yarn we sent them (yarn sale), consumed = the count grid of
// their Grey Purchase In Stock lots. The mirror of the sale report.
export default async function WeavingCountsPurchasePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; party?: string; count?: string }>;
}) {
  return (
    <CountsAccountsReport
      searchParams={searchParams}
      title="Weaving Counts Accounts Report — Purchase"
      navKey="ext-r-weaving-purchase"
      partyScope="grey-conv-contract"
    />
  );
}
