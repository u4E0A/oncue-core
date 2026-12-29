import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getTaskLimits, validateTaskFields } from "../src/lib/taskValidation";
import {
  formatTimeRange,
  getTaskTimingStatus,
  projectIntervalToDaySegments,
  projectTaskToDaySegments,
} from "../src/lib/dateUtils";
import { buildWorkspaceSearch, parseWorkspaceUrl } from "../src/lib/urlState";
import { request, setUnauthorizedHandler } from "../src/lib/api/http";
import type { Capabilities, TaskCard } from "../src/lib/types";

function makeTask(partial: Partial<TaskCard> & { task_id: string; title: string }): TaskCard {
  return {
    scope_id: "team_a",
    creator_id: "u_me",
    assignee_id: "u_me",
    pending_handoff_to: null,
    state: "READY",
    checklist: [],
    deliverable: null,
    due_at: null,
    duration_minutes: 60,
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
    ...partial,
  };
}

describe("Code review regression fixes (Web)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setUnauthorizedHandler(null);
  });

  it("uses visual-unit limits (30 title / 50 checklist) from capabilities instead of halving to 15/25 chars", () => {
    const caps = {
      limits: {
        max_task_title_chars: 15,
        max_task_title_visual_units: 30,
        max_checklist_items: 3,
        max_checklist_item_chars: 25,
        max_checklist_item_visual_units: 50,
      },
    } as Capabilities;
    const limits = getTaskLimits(caps);
    expect(limits.maxTitleUnits).toBe(30);
    expect(limits.maxChecklistItemVisualUnits).toBe(50);

    // 20 ASCII chars title and 40 ASCII chars checklist step are valid under visual units.
    expect(
      validateTaskFields(
        {
          title: "Review backend specs",
          checklist: ["Verify every single edge case thoroughly"],
        },
        caps
      )
    ).toBeNull();
  });

  it("does not trigger forced logout on password-confirmation 401 errors", async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ status: 401, code: "INVALID_PASSWORD", detail: "Wrong password" }),
            { status: 401, headers: { "Content-Type": "application/problem+json" } }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ status: 401, code: "UNAUTHORIZED", detail: "Wrong password" }),
            { status: 401, headers: { "Content-Type": "application/problem+json" } }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ status: 401, code: "UNAUTHORIZED", detail: "Expired" }),
            { status: 401, headers: { "Content-Type": "application/problem+json" } }
          )
        )
    );

    await expect(
      request("/api/v1/organizations/org_1/archive", { method: "POST" })
    ).rejects.toThrow();
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(
      request("/api/v1/auth/change-password", { method: "POST" })
    ).rejects.toThrow();
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(request("/api/v1/me/schedule")).rejects.toThrow();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("filters TBD tasks from day-segment projection, uses 1m timing floor, and supports +Nd formatting", () => {
    const staleTbd = makeTask({
      task_id: "t_tbd",
      title: "TBD task",
      time_mode: "TBD",
      due_at: "2026-12-28T10:00:00Z",
    });
    expect(projectTaskToDaySegments(staleTbd)).toEqual([]);

    const shortTask = makeTask({
      task_id: "t_short",
      title: "Quick ping",
      due_at: "2026-12-28T10:00:00Z",
      duration_minutes: 5,
    });
    const afterSixMin = Date.parse("2026-12-28T10:06:00Z");
    expect(getTaskTimingStatus(shortTask, afterSixMin)?.kind).toBe("overdue");

    // Fall-back-style overlapping local end fallback stays > startMin + 1 min when wallEnd <= startMin.
    const start = new Date(2026, 10, 1, 1, 30, 0);
    const sameWallEnd = new Date(start.getTime() + 60 * 60_000);
    const segs = projectIntervalToDaySegments({
      id: "dst",
      item: null,
      start,
      end: sameWallEnd,
    });
    expect(segs.length).toBeGreaterThanOrEqual(1);
    expect(segs[0].endMin - segs[0].startMin).toBeGreaterThanOrEqual(60);

    // Multi-day (+2d) label avoids hardcoding +1d/次日.
    const multiDayStart = new Date(2026, 11, 28, 23, 30, 0);
    const rangeLabel = formatTimeRange(multiDayStart.toISOString(), 25 * 60, "EXACT");
    expect(rangeLabel).toMatch(/\+2(d|天)/);
  });

  it("persists orgs nav and Personal Space scope filter in URL state", () => {
    expect(parseWorkspaceUrl("?nav=orgs").nav).toBe("orgs");
    expect(parseWorkspaceUrl("?scope=personal").scope).toBe("personal");
    expect(
      buildWorkspaceSearch({
        activeNav: "me",
        scopeFilter: "personal/u_1",
        calMode: "timeline",
        weekOffset: 0,
        inspectedTaskId: null,
      })
    ).toBe("?scope=personal");
    expect(
      buildWorkspaceSearch({
        activeNav: "orgs",
        scopeFilter: "ALL",
        calMode: "timeline",
        weekOffset: 0,
        inspectedTaskId: null,
      })
    ).toBe("?nav=orgs");
  });

  it("allows free-editing End Time from same-day to overnight without snapping back", async () => {
    const { QuickCreatePopover } = await import(
      "../src/components/composer/QuickCreatePopover"
    );
    const setQDuration = vi.fn();
    render(
      <QuickCreatePopover
        open={true}
        onOpenChange={vi.fn()}
        onOpenFromDraft={vi.fn()}
        llmDisabledUpfront={false}
        llmConfigured={false}
        quickTitleRef={{ current: null }}
        targetScope="team_a"
        scopeMembers={[]}
        scopeSuggestions={null}
        aiTaskSuggestions={[]}
        loadingAiTasks={false}
        onGenerateAiTasks={vi.fn(async () => {})}
        onApplySuggestion={vi.fn()}
        qTitle="Overnight edit"
        setQTitle={vi.fn()}
        qChecklist=""
        setQChecklist={vi.fn()}
        maxTitleUnits={30}
        maxChecklistItems={3}
        maxChecklistItemChars={25}
        maxChecklistItemVisualUnits={50}
        qTimeMode="EXACT"
        setQTimeMode={vi.fn()}
        qDueLocal="2026-12-28T22:00"
        setQDueLocal={vi.fn()}
        qFlexEndLocal=""
        setQFlexEndLocal={vi.fn()}
        qDuration={60}
        setQDuration={setQDuration}
        qAssignee="u_me"
        setQAssignee={vi.fn()}
        qRigidity="NEGOTIABLE"
        setQRigidity={vi.fn()}
        qDeliverable=""
        setQDeliverable={vi.fn()}
        onSubmit={vi.fn(async () => {})}
      />
    );

    const endInput = screen.getByLabelText("结束时间") as HTMLInputElement;
    // Step 1: change clock first (same day 02:00 -> negative duration) — must NOT snap back.
    fireEvent.change(endInput, { target: { value: "2026-12-28T02:00" } });
    expect(endInput.value).toBe("2026-12-28T02:00");
    expect(setQDuration).not.toHaveBeenCalled();

    // Step 2: advance date to next day (2026-12-29T02:00 -> 240 min).
    fireEvent.change(endInput, { target: { value: "2026-12-29T02:00" } });
    await waitFor(() => expect(setQDuration).toHaveBeenCalledWith(240));
  });
});
