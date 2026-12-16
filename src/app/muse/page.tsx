import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { MuseChat } from "@/components/muse-chat";
import { BriefCard, SuggestedQuestions } from "@/components/muse-manager";
import { museEnabled } from "@/lib/muse/gate";
import { requireSession } from "@/lib/auth";
import { buildBriefing } from "@/lib/muse/briefing";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function MusePage() {
  if (!museEnabled()) notFound();
  const session = await requireSession();
  const brief = await buildBriefing(session, today()).catch(() => null);
  return (
    <Shell active="muse">
      <div className="animate-in">
        <h1 className="page-title mb-2">Muse Assistant</h1>
        <p className="text-[13px] text-[var(--muted)] mb-4 max-w-3xl">
          Muse watches the books for you: everything that needs fixing in the modules your user can open, and your tasks. Ask it about balances, ledgers,
          yarn stock, production, vouchers and tasks. It never changes anything on its own: a task waits for your Confirm, and a voucher stays a draft that
          you enter and save yourself. Nothing you type leaves this server; messages and replies are kept in the Muse Log, which admins can read.
        </p>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start">
          <div className="space-y-6">
          <section className="border-2 border-black p-5 bg-white">
            <div className="label mb-3">Suggested questions — tap to ask</div>
            <SuggestedQuestions />
          </section>
          <section className="border-2 border-black p-5 bg-white">
            <div className="label mb-3">Needs attention</div>
            {brief ? <BriefCard b={brief} all /> : <p className="text-[13px] text-[var(--muted)]">Couldn&apos;t load the checks right now — refresh the page.</p>}
          </section>
          </div>
          <MuseChat inline />
        </div>
      </div>
    </Shell>
  );
}
