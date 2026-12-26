"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

export type TaskToCheck = { id: number; taskNo: string; title: string; by: string; sentAt: string };

const SEEN = "tasks-to-check-seen";
const keyOf = (t: TaskToCheck) => `${t.id}@${t.sentAt}`;

/** Tells the person who gave a task that it is finished and needs their check. Once per task until it is sent again. */
export function TaskCheckPopup({ tasks }: { tasks: TaskToCheck[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  const path = usePathname();
  const quiet = path.startsWith("/tasks") || path === "/my-tasks";
  const keys = tasks.map(keyOf).join(",");

  useEffect(() => {
    const seen = (sessionStorage.getItem(SEEN) ?? "").split(",");
    const dialog = ref.current;
    if (!quiet && keys && keys.split(",").some((k) => !seen.includes(k)) && !dialog?.open) dialog?.showModal();
  }, [keys, quiet]);

  const markSeen = () => sessionStorage.setItem(SEEN, keys);

  return (
    <dialog ref={ref} onClose={markSeen} className="no-print m-auto w-[min(440px,92vw)] border-2 border-black bg-white p-0 backdrop:bg-black/50">
      <div className="px-4 py-3 border-b border-black font-bold text-[15px]">
        {tasks.length === 1 ? "A task is ready for you to check" : `${tasks.length} tasks are ready for you to check`}
      </div>
      <div className="max-h-[50vh] overflow-y-auto divide-y divide-[var(--border-light)]">
        {tasks.map((t) => (
          <a key={t.id} href={`/tasks/${t.id}`} onClick={markSeen} className="flex items-center gap-3 px-4 py-3 no-underline text-inherit hover:bg-[var(--bg)]">
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-[14px] truncate">{t.title}</div>
              <div className="text-[12px] text-[var(--muted)]">{t.by} finished {t.taskNo}</div>
            </div>
            <span className="text-[12px] font-bold underline shrink-0">Check</span>
          </a>
        ))}
      </div>
      <form method="dialog" className="px-4 py-3 border-t border-black flex justify-end">
        <button className="btn btn-outline btn-sm">Later</button>
      </form>
    </dialog>
  );
}
