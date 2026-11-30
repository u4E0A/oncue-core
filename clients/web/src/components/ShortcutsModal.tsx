import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

interface ShortcutsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SHORTCUT_GROUPS = [
  {
    title: "全局与导航",
    items: [
      { keys: "⌘K / Ctrl+K", desc: "打开全局命令与搜索面板" },
      { keys: "C", desc: "聚焦顶部输入框" },
      { keys: "1 / 2 / 3", desc: "切换 时间轴 / 7 日周网格 / 状态看板" },
      { keys: "?", desc: "显示或关闭快捷键说明" },
      { keys: "Esc", desc: "关闭当前抽屉或弹窗" },
    ],
  },
  {
    title: "排期与列表操作",
    items: [
      { keys: "← / → / T", desc: "7 日周网格切换上一周 / 下一周 / 回到本周" },
      { keys: "J / K", desc: "在任务列表中上下移动高亮焦点" },
      { keys: "Enter / Space", desc: "打开当前焦点任务详情抽屉" },
      { keys: "L", desc: "快速锁定或解锁当前任务的僵化程度" },
      { keys: "E", desc: "开关「仅看可执行任务」过滤" },
      { keys: "⌘Z / Ctrl+Z", desc: "在 5 秒窗口内撤销刚完成或改期的动作" },
    ],
  },
];

export function ShortcutsModal({ open, onOpenChange }: ShortcutsModalProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#EAEAEF] bg-white p-5 shadow-2xl">
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-[#18181B]">
              键盘快捷键
            </Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#71717A] hover:bg-[#F4F4F5]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="flex flex-col gap-4">
            {SHORTCUT_GROUPS.map((g) => (
              <div key={g.title}>
                <div className="mb-2 text-[11px] font-semibold text-[#71717A]">{g.title}</div>
                <div className="flex flex-col gap-1.5">
                  {g.items.map((it) => (
                    <div
                      key={it.keys}
                      className="flex items-center justify-between rounded-lg bg-[#F7F7F8] px-3 py-1.5 text-xs"
                    >
                      <span className="text-[#52525B]">{it.desc}</span>
                      <kbd className="rounded border border-[#EAEAEF] bg-white px-2 py-0.5 font-mono-num text-[11px] font-medium text-[#18181B]">
                        {it.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
