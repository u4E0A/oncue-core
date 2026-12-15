import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { formatModShortcut } from "../lib/platform";
import { GestureCoachGallery } from "./GestureCoach";

interface ShortcutsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function getShortcutGroups() {
  return [
    {
      title: "全局与导航",
      items: [
        { keys: formatModShortcut("K"), desc: "命令与搜索" },
        { keys: "C", desc: "聚焦输入框" },
        { keys: "1 / 2 / 3", desc: "时间轴 / 周视图 / 看板" },
        { keys: "?", desc: "打开帮助" },
        { keys: "Esc", desc: "关闭浮层" },
      ],
    },
    {
      title: "排期与操作",
      items: [
        { keys: "← / → / T", desc: "切换上一周 / 下一周 / 本周" },
        { keys: "J / K", desc: "上下移动焦点" },
        { keys: "Enter / Space", desc: "打开右侧详情" },
        { keys: "L", desc: "锁定或解锁时间" },
        { keys: "E", desc: "仅看可执行" },
        { keys: formatModShortcut("Z"), desc: "5 秒内撤销" },
      ],
    },
  ];
}

export function ShortcutsModal({ open, onOpenChange }: ShortcutsModalProps) {
  const [tab, setTab] = useState<"demos" | "keys">("demos");
  const shortcutGroups = getShortcutGroups();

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
                操作演示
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
                键盘快捷键
              </button>
            </div>
            <Dialog.Title className="sr-only">操作演示与快捷键</Dialog.Title>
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
