import { useT } from "../../i18n";
import type { WeekDayInfo } from "../../lib/dateUtils";

interface WeekDayHeaderProps {
  visibleDays: Array<{ day: WeekDayInfo; dayIdx: number }>;
  dragMovedDayIdx: number | null;
}

export function WeekDayHeader({ visibleDays, dragMovedDayIdx }: WeekDayHeaderProps) {
  const { t } = useT();
  return (
    <div
      className="sticky top-14 z-20 grid border-b border-[#E2E8F0] bg-[#F1F5F9] text-xs"
      style={{ gridTemplateColumns: `52px repeat(${visibleDays.length}, minmax(0, 1fr))` }}
    >
      <div className="font-mono-num sticky left-0 z-30 bg-[#F1F5F9] px-1.5 py-2 text-right text-[10px] text-[#64748B]">
        {t("workspace.week.timeCol")}
      </div>
      {visibleDays.map(({ day: d, dayIdx }) => {
        const isDragTarget = dragMovedDayIdx === dayIdx;
        return (
          <div
            key={d.isoDate}
            className={`flex items-center justify-between border-l border-[#E2E8F0] px-1.5 py-2 transition-colors ${
              isDragTarget ? "bg-[#ECFEFF]" : d.isToday ? "bg-[#ECFEFF]/55" : ""
            }`}
          >
            <strong className={d.isToday || isDragTarget ? "text-[#0E7490]" : "text-[#0F172A]"}>
              {d.shortLabel}
            </strong>
            <span
              className={`font-mono-num text-[11px] ${
                d.isToday
                  ? "rounded-md bg-[#0E7490] px-1.5 py-0.5 font-medium text-white"
                  : "text-[#64748B]"
              }`}
            >
              {d.dateLabel}
            </span>
          </div>
        );
      })}
    </div>
  );
}
