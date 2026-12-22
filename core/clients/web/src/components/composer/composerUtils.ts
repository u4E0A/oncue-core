import { visualWidth } from "../../lib/textWidth";

export const SLASH_COMMANDS = [
  { id: "assign", en: "/assign", zh: "/安排", label: "安排任务", desc: "指派给成员并检查排期冲突" },
  { id: "private", en: "/private", zh: "/私事", label: "记录私事", desc: "仅自己可见，他人仅见忙碌时段" },
  { id: "notes", en: "/notes", zh: "/纪要", label: "导入纪要", desc: "从聊天或会议纪要提取任务" },
  { id: "plan", en: "/plan", zh: "/规划", label: "目标规划", desc: "按目标拆解分工并避开冲突" },
  { id: "batch", en: "/batch", zh: "/批量", label: "批量导入", desc: "导入长文并批量确认待办" },
] as const;

export const STAGE_LABEL: Record<string, string> = {
  starting: "已收到，准备整理…",
  reading_context: "正在对照已有安排与资料…",
  extracting: "正在逐条整理待办事项…",
  planning: "正在安排任务顺序…",
  verifying: "正在检查排期冲突…",
  checking_conflicts: "正在核对日程冲突…",
};

export const SPEAKER_HEADER_RE =
  /(^|\n)\s*[\w\u4e00-\u9fff\u3040-\u30ff]+(?:\s+(?!\d{1,2}:\d{2})[\w\u4e00-\u9fff\u3040-\u30ff]+)?(?:\s+\d{1,2}:\d{2})?\s*[:：]/m;

export function clipToVisualWidth(input: string, maxUnits: number): string {
  let out = "";
  for (const ch of input) {
    const candidate = out + ch;
    if (visualWidth(candidate) > maxUnits) break;
    out = candidate;
  }
  return out.trim();
}
