import { AlertTriangle, Calendar, CheckCircle2, Clock } from "lucide-react";
import {
  fromDatetimeLocalValue,
  getQuickTimePresetDates,
  toDatetimeLocalValue,
} from "../../lib/dateUtils";
import type { RippleImpact, TaskCard } from "../../lib/types";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";

const DURATION_OPTIONS = [
  { value: "30", label: "30 分钟" },
  { value: "60", label: "1 小时" },
  { value: "90", label: "1.5 小时" },
  { value: "120", label: "2 小时" },
  { value: "180", label: "3 小时" },
];

interface InspectorScheduleSectionProps {
  task: TaskCard;
  timeMode: "EXACT" | "FLEXIBLE" | "TBD";
  setTimeMode: (m: "EXACT" | "FLEXIBLE" | "TBD") => void;
  dueLocal: string;
  setDueLocal: (v: string) => void;
  durationMin: number;
  setDurationMin: (v: number) => void;
  ripple: RippleImpact | null;
}

export function InspectorScheduleSection({
  task,
  timeMode,
  setTimeMode,
  dueLocal,
  setDueLocal,
  durationMin,
  setDurationMin,
  ripple,
}: InspectorScheduleSectionProps) {
  const presets =
    timeMode === "EXACT"
      ? getQuickTimePresetDates(fromDatetimeLocalValue(dueLocal) || task.due_at)
      : null;

  return (
    <div className="flex flex-col gap-2.5 border-t border-[#E2E8F0] pt-3.5 text-xs">
      <span className="font-medium text-[#475569]">时间与排期</span>

      <CueSegmented
        ariaLabel="时间模式"
        value={timeMode}
        onValueChange={(next) => {
          const nextMode = next as "EXACT" | "FLEXIBLE" | "TBD";
          setTimeMode(nextMode);
          if (nextMode === "EXACT" && !dueLocal) {
            const d = new Date();
            d.setMinutes(0, 0, 0);
            d.setHours(d.getHours() + 1);
            setDueLocal(toDatetimeLocalValue(d.toISOString()));
          }
        }}
        options={[
          { value: "EXACT", label: "指定时间" },
          { value: "FLEXIBLE", label: "本周弹性" },
          { value: "TBD", label: "待定" },
        ]}
      />

      {timeMode === "EXACT" && (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_118px]">
            <div className="cue-field flex items-center gap-2 rounded-lg px-2.5 py-1.5">
              <Calendar className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              <input
                type="datetime-local"
                aria-label="开始时间"
                value={dueLocal}
                onChange={(e) => setDueLocal(e.target.value)}
                className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
              />
            </div>
            <CueSelect
              ariaLabel="预计时长"
              leadingIcon={<Clock className="h-3.5 w-3.5" />}
              value={String(durationMin)}
              onValueChange={(v) => setDurationMin(Number(v))}
              options={DURATION_OPTIONS}
              align="end"
            />
          </div>

          {presets && (
            <div className="flex items-center gap-2 px-0.5 text-[11px] text-[#64748B]">
              <span>快捷调整：</span>
              <button
                type="button"
                onClick={() => setDueLocal(toDatetimeLocalValue(presets.plusOneHour.toISOString()))}
                className="text-[#0E7490] hover:underline"
              >
                推迟 1 小时
              </button>
              <span className="text-[#CBD5E1]">·</span>
              <button
                type="button"
                onClick={() =>
                  setDueLocal(toDatetimeLocalValue(presets.tomorrowMorning.toISOString()))
                }
                className="text-[#0E7490] hover:underline"
              >
                明天 10:00
              </button>
            </div>
          )}
        </>
      )}

      {ripple && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            ripple.has_hard_conflict || ripple.causes_cascade
              ? "border-[#FCD34D] bg-[#FFFBEB] text-[#78350F]"
              : "border-[#A7F3D0] bg-[#ECFDF5]/70 text-[#065F46]"
          }`}
        >
          {ripple.has_hard_conflict || ripple.causes_cascade ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#059669]" />
          )}
          <span>
            {ripple.has_hard_conflict
              ? "目标时段与已锁定日程冲突，无法保存"
              : ripple.downstream_impacts.length === 0
                ? "无后续关联任务"
                : ripple.causes_cascade
                  ? `将带动 ${
                      ripple.downstream_impacts.filter((d) => d.requires_shift).length
                    } 项后续任务顺延`
                  : `余量充足，${ripple.downstream_impacts.length} 项后续任务无需顺延`}
          </span>
        </div>
      )}
    </div>
  );
}
