import type { RefObject } from "react";
import * as Popover from "@radix-ui/react-popover";
import { PlusCircle, X } from "lucide-react";
import { toDatetimeLocalValue } from "../../lib/dateUtils";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../../lib/textWidth";
import type {
  ScopeMember,
  ScopeSuggestionsResponse,
  TaskAssignSuggestionItem,
} from "../../lib/types";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";

interface QuickCreatePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFromDraft: () => void;
  llmDisabledUpfront: boolean;
  llmConfigured: boolean;
  quickTitleRef: RefObject<HTMLInputElement | null>;
  targetScope: string;
  scopeMembers: ScopeMember[];
  scopeSuggestions: ScopeSuggestionsResponse | null;
  aiTaskSuggestions: TaskAssignSuggestionItem[];
  loadingAiTasks: boolean;
  onGenerateAiTasks: () => Promise<void>;
  onApplySuggestion: (item: TaskAssignSuggestionItem) => void;
  qTitle: string;
  setQTitle: (v: string) => void;
  qChecklist: string;
  setQChecklist: (v: string) => void;
  maxChecklistItems: number;
  maxChecklistItemChars: number;
  qTimeMode: "EXACT" | "FLEXIBLE" | "TBD";
  setQTimeMode: (m: "EXACT" | "FLEXIBLE" | "TBD") => void;
  qDueLocal: string;
  setQDueLocal: (v: string) => void;
  qDuration: number;
  setQDuration: (n: number) => void;
  qAssignee: string;
  setQAssignee: (uid: string) => void;
  qRigidity: "NEGOTIABLE" | "HARD_LOCK";
  setQRigidity: (r: "NEGOTIABLE" | "HARD_LOCK") => void;
  qDeliverable: string;
  setQDeliverable: (v: string) => void;
  onSubmit: () => Promise<void>;
}

export function QuickCreatePopover({
  open,
  onOpenChange,
  onOpenFromDraft,
  llmDisabledUpfront,
  llmConfigured,
  quickTitleRef,
  targetScope,
  scopeMembers,
  scopeSuggestions,
  aiTaskSuggestions,
  loadingAiTasks,
  onGenerateAiTasks,
  onApplySuggestion,
  qTitle,
  setQTitle,
  qChecklist,
  setQChecklist,
  maxChecklistItems,
  maxChecklistItemChars,
  qTimeMode,
  setQTimeMode,
  qDueLocal,
  setQDueLocal,
  qDuration,
  setQDuration,
  qAssignee,
  setQAssignee,
  qRigidity,
  setQRigidity,
  qDeliverable,
  setQDeliverable,
  onSubmit,
}: QuickCreatePopoverProps) {
  const qChecklistLines = qChecklist.split("\n").map((s) => s.trim()).filter(Boolean);
  const qHasChecklistErr =
    qChecklistLines.length > maxChecklistItems ||
    qChecklistLines.some((l) => l.length > maxChecklistItemChars);

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title="手动新建任务"
          onClick={onOpenFromDraft}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
            llmDisabledUpfront
              ? "border-[#0F172A] bg-[#0F172A] text-white hover:bg-[#1E293B]"
              : "border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
          }`}
        >
          <PlusCircle className="h-3.5 w-3.5" />
          <span>快速新建</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 max-h-[80vh] w-80 overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_14px_34px_rgba(15,23,42,0.14)]"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#0F172A]">新建任务</span>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-col gap-2.5 text-xs">
            {((scopeSuggestions?.task_suggestions?.length ?? 0) > 0 ||
              aiTaskSuggestions.length > 0 ||
              llmConfigured) && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#475569]">推荐任务</span>
                  {llmConfigured && (
                    <button
                      type="button"
                      disabled={loadingAiTasks}
                      onClick={() => void onGenerateAiTasks()}
                      className="rounded-md border border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3B5BDB] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] disabled:opacity-50"
                    >
                      {loadingAiTasks ? "生成中…" : "AI 推荐"}
                    </button>
                  )}
                </div>
                {((scopeSuggestions?.task_suggestions?.length ?? 0) > 0 ||
                  aiTaskSuggestions.length > 0) && (
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      ...(scopeSuggestions?.task_suggestions ?? []),
                      ...aiTaskSuggestions,
                    ].map((sug) => (
                      <button
                        key={sug.suggestion_id}
                        type="button"
                        title={sug.description}
                        onClick={() => onApplySuggestion(sug)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#CBD5E1] bg-white px-2.5 py-0.5 text-[11px] text-[#334155] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] hover:text-[#3B5BDB]"
                      >
                        {sug.source === "llm" && (
                          <span className="rounded bg-[#EEF2FF] px-1 text-[10px] font-semibold text-[#3B5BDB]">
                            AI
                          </span>
                        )}
                        <span>{sug.title}</span>
                        {sug.assignee_name && !targetScope.startsWith("personal/") && (
                          <span className="text-[10px] text-[#64748B]">· {sug.assignee_name}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                <span>任务标题</span>
                <span
                  className={`font-mono-num ${
                    visualWidth(qTitle) > MAX_TITLE_VISUAL_UNITS ? "font-semibold text-[#E11D48]" : ""
                  }`}
                >
                  {visualWidth(qTitle)}/{MAX_TITLE_VISUAL_UNITS}
                </span>
              </div>
              <input
                ref={quickTitleRef}
                type="text"
                maxLength={30}
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    qTitle.trim() &&
                    visualWidth(qTitle.trim()) <= MAX_TITLE_VISUAL_UNITS
                  ) {
                    e.preventDefault();
                    void onSubmit();
                  }
                }}
                placeholder="例如：调试会议室投影仪"
                className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                <span>执行步骤（每行 ≤{maxChecklistItemChars} 字）</span>
                <span
                  className={`font-mono-num ${
                    qHasChecklistErr ? "font-semibold text-[#E11D48]" : ""
                  }`}
                >
                  {qChecklistLines.length}/{maxChecklistItems} 项
                </span>
              </div>
              <textarea
                rows={2}
                value={qChecklist}
                onChange={(e) => setQChecklist(e.target.value)}
                placeholder={`执行步骤（最多 ${maxChecklistItems} 行，选填）`}
                className="cue-field w-full resize-none rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div className="flex flex-col gap-2">
              <CueSegmented
                ariaLabel="时间模式"
                size="sm"
                value={qTimeMode}
                onValueChange={(nextMode) => {
                  setQTimeMode(nextMode);
                  if (nextMode === "EXACT" && !qDueLocal) {
                    const d = new Date();
                    d.setDate(d.getDate() + 1);
                    const p = (n: number) => String(n).padStart(2, "0");
                    setQDueLocal(
                      `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`
                    );
                  }
                }}
                options={[
                  { value: "EXACT", label: "指定时间" },
                  { value: "FLEXIBLE", label: "本周弹性" },
                  { value: "TBD", label: "待定" },
                ]}
              />
              {qTimeMode === "EXACT" && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <input
                      type="datetime-local"
                      aria-label="开始时间"
                      value={qDueLocal}
                      onChange={(e) => setQDueLocal(e.target.value)}
                      className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    <CueSelect
                      ariaLabel="预计时长"
                      size="sm"
                      value={String(qDuration)}
                      onValueChange={(v) => setQDuration(Number(v))}
                      options={[
                        { value: "15", label: "15分钟" },
                        { value: "30", label: "30分钟" },
                        { value: "45", label: "45分钟" },
                        { value: "60", label: "1小时" },
                        { value: "90", label: "1.5小时" },
                        { value: "120", label: "2小时" },
                      ]}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748B]">
                    <span>快捷填充：</span>
                    {(scopeSuggestions?.assignee_free_slots ?? []).map((slot) => (
                      <button
                        key={slot.start_at}
                        type="button"
                        onClick={() => setQDueLocal(toDatetimeLocalValue(slot.start_at))}
                        className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                      >
                        {slot.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const d = new Date();
                        const p = (n: number) => String(n).padStart(2, "0");
                        setQDueLocal(
                          `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T18:00`
                        );
                      }}
                      className="text-[#0E7490] hover:underline"
                    >
                      今天 18:00
                    </button>
                    <span className="text-[#CBD5E1]">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        const d = new Date();
                        d.setDate(d.getDate() + 1);
                        const p = (n: number) => String(n).padStart(2, "0");
                        setQDueLocal(
                          `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`
                        );
                      }}
                      className="text-[#0E7490] hover:underline"
                    >
                      明天 10:00
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {scopeMembers.length > 0 ? (
                <CueSelect
                  ariaLabel="负责人"
                  size="sm"
                  value={qAssignee}
                  onValueChange={setQAssignee}
                  options={scopeMembers.map((m) => ({
                    value: m.user_id,
                    label: m.display_name,
                    avatarText: m.display_name.slice(0, 1),
                  }))}
                />
              ) : (
                <div className="flex items-center px-1 text-[11px] text-[#64748B]">指派给自己</div>
              )}
              <CueSelect
                ariaLabel="排期弹性"
                size="sm"
                value={qRigidity}
                onValueChange={(v) => setQRigidity(v as "NEGOTIABLE" | "HARD_LOCK")}
                options={[
                  { value: "NEGOTIABLE", label: "可协商" },
                  { value: "HARD_LOCK", label: "已锁定" },
                ]}
              />
            </div>
            <input
              type="text"
              value={qDeliverable}
              onChange={(e) => setQDeliverable(e.target.value)}
              placeholder="交付物（选填）"
              className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={!qTitle.trim()}
              onClick={() => void onSubmit()}
              className="mt-1 rounded-lg bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
            >
              创建任务
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
