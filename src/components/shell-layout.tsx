"use client";

import { Suspense, useState } from "react";
import { SidebarNav } from "./sidebar-nav";
import { CommandPalette, CommandPaletteTrigger } from "./command-palette";
import { FormKeyboard } from "./form-keyboard";
import { FormPersist } from "./form-persist";
import { BRAND } from "@/lib/brand";
import { MuseChat, MuseTrigger } from "./muse-chat";
import { MuseHints } from "./muse-manager";
import { OfflineStatus } from "./offline-status";
import { clearOfflineData } from "@/lib/offline-store";

type NavItem = { href: string; label: string; key: string; bg?: string };
type SubSection = { label: string; items: NavItem[]; itemBg?: string };
type Section = { label: string | null; items?: NavItem[]; subsections?: SubSection[]; itemBg?: string };

export function ShellLayout({
  children,
  sections,
  active,
  sessionName,
  sessionRole,
  logoutAction,
  muse = false,
  offlineUser = null,
}: {
  children: React.ReactNode;
  sections: Section[];
  active?: string;
  sessionName: string;
  sessionRole: string;
  logoutAction: () => Promise<void>;
  /** Show the Muse assistant (top-bar button + chat panel) when the user has the Muse module. */
  muse?: boolean;
  /** The signed-in user, when they may enter vouchers offline. */
  offlineUser?: number | null;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-screen">
      {open && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setOpen(false)}
        />
      )}

      <aside
        className={`w-56 bg-[var(--sidebar-bg)] text-[var(--sidebar-fg)] border-r border-[var(--sidebar-border)] flex flex-col fixed h-screen overflow-y-auto scrollbar-thin z-50 transition-transform duration-200 ${
          open ? "translate-x-0" : "-translate-x-full"
        } lg:translate-x-0`}
      >
        <div className="p-5 border-b border-[var(--sidebar-border)] flex items-center justify-between">
          <div className="-mx-5 -mt-5 mb-2">
            <img src={BRAND.logo} alt={BRAND.name} style={{ width: '100%', height: '110px', objectFit: 'cover', objectPosition: 'center', mixBlendMode: 'screen', filter: 'brightness(1.5)' }} />
            <div className="text-[10px] uppercase tracking-[0.15em] text-[var(--sidebar-muted)] mt-1">
              Weaving Management
            </div>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="lg:hidden text-[var(--sidebar-muted)] hover:text-[var(--sidebar-fg)] text-xl leading-none cursor-pointer p-1"
          >
            &times;
          </button>
        </div>

        <SidebarNav sections={sections} active={active} onNavigate={() => setOpen(false)} />

        <div className="p-5 border-t border-[var(--sidebar-border)]">
          <div className="text-[12px] font-medium">{sessionName}</div>
          <div className="text-[9px] uppercase tracking-[0.1em] text-[var(--sidebar-muted)] mt-0.5">
            {sessionRole}
          </div>
          <form action={logoutAction} onSubmit={() => void clearOfflineData().catch(() => {})}>
            <button
              type="submit"
              className="mt-2 text-[10px] uppercase tracking-[0.08em] text-[var(--sidebar-muted)] hover:text-[var(--sidebar-fg)] transition-colors cursor-pointer"
            >
              Sign out
            </button>
          </form>
        </div>
      </aside>

      <main className="flex-1 min-w-0 lg:ml-56">
        <div className="sticky top-0 z-30 bg-white border-b border-[var(--border-light)] px-4 py-3 flex items-center gap-3 lg:hidden no-print">
          <button
            onClick={() => setOpen(true)}
            className="cursor-pointer p-1"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 5h14M3 10h14M3 15h14" />
            </svg>
          </button>
          <img src={BRAND.logo} alt={BRAND.name} className="h-10 object-contain" />
          <div className="flex-1" />
          <div className="w-40">
            <CommandPaletteTrigger />
          </div>
          {muse && active !== "muse" && <MuseTrigger compact />}
        </div>
        <div className="sticky top-0 z-30 bg-white border-b border-[var(--border-light)] px-6 py-3 hidden lg:flex items-center justify-end gap-3 no-print">
          {offlineUser !== null && <OfflineStatus userId={offlineUser} />}
          <CommandPaletteTrigger />
          {muse && active !== "muse" && <MuseTrigger />}
        </div>
        <div className="p-4 sm:p-6 lg:p-8">
          {muse && active !== "muse" && <Suspense fallback={null}><MuseHints /></Suspense>}
          {children}
        </div>
      </main>

      <CommandPalette sections={sections} />
      <FormKeyboard />
      <FormPersist />
      {muse && active !== "muse" && <MuseChat />}
    </div>
  );
}
