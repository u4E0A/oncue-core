import { AlertTriangle, Calendar, CheckCircle2, Clock } from "lucide-react";
import { useState } from "react";
import { useT } from "../../i18n";
import {
  buildDurationOptions,
  computeDurationFromLocalRange,
  computeEndDatetimeLocal,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  getNextWholeHourLocal,
  getQuickTimePresetDates,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../../lib/dateUtils";
import type { RippleImpact, TaskCard } from "../../lib/types";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";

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
  const { t, tPlural } = useT();
  const [endTimeErr, setEndTimeErr] = useState<string | null>(null);
  const durationOptions = buildDurationOptions(durationMin);
  const presets =
    timeMode === "EXACT"
      ? getQuickTimePresetDates(fromDatetimeLocalValue(dueLocal) || task.due_at)
      : null;
  const endLocal = timeMode === "EXACT" ? computeEndDatetimeLocal(dueLocal, durationMin) : "";
  const dueIso = fromDatetimeLocalValue(dueLocal);
  const isOvernight = timeMode === "EXACT" && taskCrossesLocalMidnight(dueIso, durationMin);
  const endDateObj = endLocal ? new Date(endLocal) : null;
  const endClock =
    endDateObj && !Number.isNaN(endDateObj.getTime())
      ? formatMinutesHHMM(endDateObj.getHours() * 60 + endDateObj.getMinutes())
      : "";

  return (
    <div className="flex flex-col gap-2.5 border-t border-[#E2E8F0] pt-3.5 text-xs">
      <span className="font-medium text-[#475569]">{t("inspector.schedule.heading")}</span>

      <CueSegmented
        ariaLabel={t("inspector.schedule.timeModeAria")}
        value={timeMode}
        onValueChange={(next) => {
          const nextMode = next as "EXACT" | "FLEXIBLE" | "TBD";
          setTimeMode(nextMode);
          setEndTimeErr(null);
          if (nextMode === "EXACT" && !dueLocal) {
            setDueLocal(getNextWholeHourLocal());
          }
        }}
        options={[
          { value: "EXACT", label: t("common.timeMode.EXACT") },
          { value: "FLEXIBLE", label: t("common.timeMode.FLEXIBLE") },
          { value: "TBD", label: t("common.timeMode.TBD") },
        ]}
      />

      {timeMode === "EXACT" && (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_118px]">
            <div className="cue-field flex items-center gap-2 rounded-lg px-2.5 py-1.5">
              <Calendar className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              <input
                type="datetime-local"
                aria-label={t("inspector.schedule.startTimeAria")}
                value={dueLocal}
                onChange={(e) => {
                  setEndTimeErr(null);
                  setDueLocal(e.target.value);
                }}
                className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
              />
            </div>
            <CueSelect
              ariaLabel={t("inspector.schedule.durationAria")}
              leadingIcon={<Clock className="h-3.5 w-3.5" />}
              value={String(durationMin)}
              onValueChange={(v) => {
                setEndTimeErr(null);
                setDurationMin(Number(v));
              }}
              options={durationOptions}
              align="end"
            />
          </div>

          {dueLocal && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="cue-field flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5">
                <span className="shrink-0 text-[11px] text-[#64748B]">
                  {t("inspector.schedule.endTimeLabel")}
                </span>
                <input
                  type="datetime-local"
                  aria-label={t("inspector.schedule.endTimeAria")}
                  value={endLocal}
                  onChange={(e) => {
                    const nextDur = computeDurationFromLocalRange(dueLocal, e.target.value);
                    if (nextDur === null) {
                      setEndTimeErr(t("workspace.composer.endTimeRangeErr"));
                      return;
                    }
                    setEndTimeErr(null);
                    setDurationMin(nextDur);
                  }}
                  className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
                />
              </div>
              {isOvernight && endClock && (
                <span className="rounded-md border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-1 text-[11px] font-medium text-[#0E7490]">
                  {t("workspace.composer.overnightBadge", { time: endClock })}
                </span>
              )}
            </div>
          )}
          {endTimeErr && (
            <p className="text-[11px] text-[#BE123C]">{endTimeErr}</p>
          )}

          {presets && (
            <div className="flex items-center gap-2 px-0.5 text-[11px] text-[#64748B]">
              <span>{t("inspector.schedule.quickLabel")}</span>
              <button
                type="button"
                onClick={() => setDueLocal(toDatetimeLocalValue(presets.plusOneHour.toISOString()))}
                className="text-[#0E7490] hover:underline"
              >
                {t("inspector.schedule.plusOneHour")}
              </button>
              <span className="text-[#CBD5E1]">·</span>
              <button
                type="button"
                onClick={() =>
                  setDueLocal(toDatetimeLocalValue(presets.tomorrowMorning.toISOString()))
                }
                className="text-[#0E7490] hover:underline"
              >
                {t("inspector.schedule.tomorrow10")}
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
              ? t("inspector.schedule.hardConflict")
              : ripple.downstream_impacts.length === 0
                ? t("inspector.schedule.noDownstream")
                : ripple.causes_cascade
                  ? tPlural(
                      "inspector.schedule.cascade",
                      ripple.downstream_impacts.filter((d) => d.requires_shift).length
                    )
                  : tPlural("inspector.schedule.slackOk", ripple.downstream_impacts.length)}
          </span>
        </div>
      )}
    </div>
  );
}
