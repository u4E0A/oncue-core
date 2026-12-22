import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useT } from "../i18n";
import { formatModShortcut } from "../lib/platform";
import { GestureCoachGallery } from "./GestureCoach";

interface ShortcutsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsModal({ open, onOpenChange }: ShortcutsModalProps) {
  const { t } = useT();
  const [tab, setTab] = useState<"demos" | "keys">("demos");
  const shortcutGroups = [
    {
      title: t("common.shortcuts.groupGlobal"),
      items: [
        { keys: formatModShortcut("K"), desc: t("common.shortcuts.cmdPalette") },
        { keys: "C", desc: t("common.shortcuts.focusComposer") },
        { keys: "1 / 2 / 3", desc: t("common.shortcuts.switchViews") },
        { keys: "?", desc: t("common.shortcuts.openHelp") },
        { keys: "Esc", desc: t("common.shortcuts.closeOverlay") },
      ],
    },
    {
      title: t("common.shortcuts.groupSchedule"),
      items: [
        { keys: "← / → / T", desc: t("common.shortcuts.shiftWeek") },
        { keys: "J / K", desc: t("common.shortcuts.moveFocus") },
        { keys: "Enter / Space", desc: t("common.shortcuts.openInspector") },
        { keys: "L", desc: t("common.shortcuts.toggleLock") },
        { keys: "E", desc: t("common.shortcuts.readyOnly") },
        { keys: formatModShortcut("Z"), desc: t("common.shortcuts.undo5s") },
      ],
    },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[92vw] max-w-[568px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-2xl">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab("demos")}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  tab === "demos"
                    ? "bg-white text-[#0F172A] shadow-2xs"
                    : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                {t("common.shortcuts.tabDemos")}
              </button>
              <button
                type="button"
                onClick={() => setTab("keys")}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  tab === "keys"
                    ? "bg-white text-[#0F172A] shadow-2xs"
                    : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                {t("common.shortcuts.tabKeys")}
              </button>
            </div>
            <Dialog.Title className="sr-only">{t("common.shortcuts.dialogTitle")}</Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#64748B] hover:bg-[#F1F5F9]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          {tab === "demos" ? (
            <GestureCoachGallery />
          ) : (
            <div className="flex flex-col gap-4">
              {shortcutGroups.map((g) => (
                <div key={g.title}>
                  <div className="mb-2 text-[11px] font-semibold text-[#64748B]">{g.title}</div>
                  <div className="flex flex-col gap-1.5">
                    {g.items.map((it) => (
                      <div
                        key={it.keys}
                        className="flex items-center justify-between rounded-lg bg-[#F4F7FA] px-3 py-1.5 text-xs"
                      >
                        <span className="text-[#475569]">{it.desc}</span>
                        <kbd className="font-mono-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]">
                          {it.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
