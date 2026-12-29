import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InspectorScheduleSection } from "../src/components/inspector/InspectorScheduleSection";
import { WeekGridView } from "../src/components/WeekGridView";
import { setLocalePreference } from "../src/i18n/store";
import {
  computeSegmentLanes,
  formatClockRangeFromMinutes,
  formatDatetimeLocalFromDate,
  formatTimeRange,
  getWeekDays,
  projectTaskToDaySegments,
  projectTasksToWeekSegments,
  toLocalDateKey,
} from "../src/lib/dateUtils";
import type { Scope, TaskCard } from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

function makeTask(overrides: Partial<TaskCard>): TaskCard {
  return {
    task_id: "t_1",
    scope_id: "personal/u1",
    creator_id: "u1",
    assignee_id: "u1",
    pending_handoff_to: null,
    state: "READY",
    title: "Overnight cutover",
    checklist: [],
    deliverable: null,
    due_at: new Date(2026, 11, 28, 23, 0, 0, 0).toISOString(),
    duration_minutes: 180,
    time_mode: "EXACT",
    flex_window_end: null,
    rigidity: "NEGOTIABLE",
    depends_on: [],
    fact_refs: [],
    fact_ack_versions: {},
    linked_facts: [],
    missing_slots: [],
    locked_fields: [],
    pending_diff: [],
    source_spans: [],
    source_text: null,
    contract_bridge_id: null,
    upstream_cancelled: false,
    external_refs: {},
    version: 1,
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

describe("Overnight scheduling helpers & day-segment projection", () => {
  beforeEach(async () => {
    await setLocalePreference("zh-CN");
    useUIStore.setState({ weekOffset: 0, inspectedTaskId: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats same-day, exact-midnight, and overnight ranges cleanly", async () => {
    const d10 = new Date(2026, 11, 28, 10, 0, 0, 0).toISOString();
    expect(formatTimeRange(d10, 60, "EXACT")).toBe("10:00");
    expect(formatTimeRange(d10, 90, "EXACT")).toBe("10:00–11:30");

    const d22 = new Date(2026, 11, 28, 22, 0, 0, 0).toISOString();
    expect(formatTimeRange(d22, 120, "EXACT")).toBe("22:00–24:00");

    const d2330 = new Date(2026, 11, 28, 23, 30, 0, 0).toISOString();
    expect(formatTimeRange(d2330, 60, "EXACT")).toBe("23:30–次日 00:30");

    expect(formatClockRangeFromMinutes(23 * 60, 180)).toBe("23:00–次日 02:00");

    await setLocalePreference("en");
    expect(formatTimeRange(d2330, 60, "EXACT")).toBe("23:30–+1d 00:30");
    expect(formatClockRangeFromMinutes(23 * 60, 180)).toBe("23:00–+1d 02:00");
  });

  it("does not emit day-2 segment when ending exactly at local midnight", () => {
    const task = makeTask({
      due_at: new Date(2026, 11, 28, 22, 0, 0, 0).toISOString(),
      duration_minutes: 120,
    });
    const segs = projectTaskToDaySegments(task);
    expect(segs).toHaveLength(1);
    expect(segs[0].startMin).toBe(22 * 60);
    expect(segs[0].endMin).toBe(1440);
    expect(segs[0].continuesAfter).toBe(false);
  });

  it("splits overnight tasks across local midnight, handles day-2 lane collisions, and crosses week boundary", () => {
    const night = makeTask({
      task_id: "t_night",
      due_at: new Date(2026, 11, 28, 23, 0, 0, 0).toISOString(),
      duration_minutes: 180,
    });
    const segs = projectTaskToDaySegments(night);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({
      dayKey: "2026-12-28",
      startMin: 23 * 60,
      endMin: 1440,
      continuesBefore: false,
      continuesAfter: true,
    });
    expect(segs[1]).toMatchObject({
      dayKey: "2026-12-29",
      startMin: 0,
      endMin: 120,
      continuesBefore: true,
      continuesAfter: false,
    });

    const morning = makeTask({
      task_id: "t_0100",
      due_at: new Date(2026, 11, 29, 1, 0, 0, 0).toISOString(),
      duration_minutes: 60,
    });
    const day2 = projectTasksToWeekSegments(
      [night, morning],
      new Set(["2026-12-29"])
    ).get("2026-12-29")!;
    expect(day2).toHaveLength(2);
    const lanes = computeSegmentLanes(day2);
    expect(lanes.get("t_night@2026-12-29")?.laneCount).toBe(2);
    expect(lanes.get("t_0100@2026-12-29")?.laneCount).toBe(2);
    expect(lanes.get("t_night@2026-12-29")?.lane).not.toBe(
      lanes.get("t_0100@2026-12-29")?.lane
    );

    // Sunday 23:00 + 180m projects onto Monday of the next week.
    const sunNight = makeTask({
      task_id: "t_sun",
      due_at: new Date(2026, 11, 27, 23, 0, 0, 0).toISOString(),
      duration_minutes: 180,
    });
    const nextWeekMap = projectTasksToWeekSegments(
      [sunNight],
      new Set(["2026-12-28"])
    );
    expect(nextWeekMap.get("2026-12-28")).toHaveLength(1);
    expect(nextWeekMap.get("2026-12-28")![0].continuesBefore).toBe(true);
    expect(nextWeekMap.get("2026-12-28")![0].endMin).toBe(120);
  });

  it("renders start and continuation blocks in WeekGridView and opens Inspector from continuation", () => {
    const days = getWeekDays(0);
    const monday = days[0].dateObj;
    const tuesdayKey = toLocalDateKey(days[1].dateObj);
    const overnight = makeTask({
      task_id: "t_grid_night",
      title: "夜间割接",
      due_at: new Date(
        monday.getFullYear(),
        monday.getMonth(),
        monday.getDate(),
        23,
        0,
        0,
        0
      ).toISOString(),
      duration_minutes: 180,
    });
    const scopes: Record<string, Scope> = {
      "personal/u1": {
        scope_id: "personal/u1",
        name: "Personal",
        parent_scope_id: null,
        accent_color: "#0E7490",
        liaison_user_id: "u1",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: "PERSONAL",
        version: 1,
      },
    };
    const { container } = render(
      <WeekGridView
        tasks={[overnight]}
        scopesById={scopes}
        membersMap={{}}
        currentUserId="u1"
        showAssignee={false}
        onReschedule={vi.fn(async () => undefined)}
      />
    );

    expect(screen.getAllByText("00:00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("23:00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/接前日/)).toBeTruthy();
    const contBlock = container.querySelector(
      `[data-segment-key="t_grid_night@${tuesdayKey}"]`
    );
    expect(contBlock).toBeTruthy();
    fireEvent.click(contBlock!);
    expect(useUIStore.getState().inspectedTaskId).toBe("t_grid_night");
  });

  it("computes overnight duration from synced End Time input in InspectorScheduleSection", () => {
    const start = new Date(2026, 11, 28, 23, 0, 0, 0);
    const nextEnd = new Date(2026, 11, 29, 2, 30, 0, 0);
    const task = makeTask({ due_at: start.toISOString(), duration_minutes: 60 });

    function Harness() {
      const [mode, setMode] = useState<"EXACT" | "FLEXIBLE" | "TBD">("EXACT");
      const [due, setDue] = useState(formatDatetimeLocalFromDate(start));
      const [dur, setDur] = useState(60);
      return (
        <div>
          <span data-testid="dur-val">{dur}</span>
          <InspectorScheduleSection
            task={task}
            timeMode={mode}
            setTimeMode={setMode}
            dueLocal={due}
            setDueLocal={setDue}
            flexWindowEndLocal=""
            setFlexWindowEndLocal={() => {}}
            durationMin={dur}
            setDurationMin={setDur}
            ripple={null}
          />
        </div>
      );
    }

    render(<Harness />);
    const endInput = screen.getByLabelText("结束时间");
    fireEvent.change(endInput, {
      target: { value: formatDatetimeLocalFromDate(nextEnd) },
    });
    expect(screen.getByTestId("dur-val").textContent).toBe("210");
    expect(screen.getByText("跨天 · 次日 02:30")).toBeTruthy();
  });
});
