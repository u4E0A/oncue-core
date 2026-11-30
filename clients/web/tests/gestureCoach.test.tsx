import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WeekGridView } from "../src/components/WeekGridView";
import {
  COACH_FAIL_WINDOW_MS,
  COACH_STORAGE_KEY,
  markCoachDismissed,
  markCoachSeen,
  recordCoachFailure,
  recordCoachSuccess,
  resetCoachRuntimeForTests,
  shouldAutoShowCoach,
} from "../src/lib/gestureCoach";
import type { Scope, ScopeMember, TaskCard } from "../src/lib/types";

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

function makeTask(partial: Partial<TaskCard> & { task_id: string; title: string }): TaskCard {
  return {
    scope_id: "default",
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

beforeEach(() => {
  window.localStorage.removeItem(COACH_STORAGE_KEY);
  resetCoachRuntimeForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("GestureCoach engine & repeated-failure replay", () => {
  it("auto-shows only on first visit, respects dismissal/mastery, and replays on 2 rapid failures", () => {
    const store = makeMemoryStorage();
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(true);

    markCoachSeen("week_drag_reschedule", store);
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(false);

    markCoachDismissed("week_drag_reschedule", store);
    recordCoachSuccess("week_drag_reschedule", store);
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(false);

    // Failure outside 20s window resets streak instead of firing prematurely
    expect(recordCoachFailure("week_drag_reschedule", 1_000)).toEqual({
      count: 1,
      shouldReplay: false,
    });
    expect(
      recordCoachFailure("week_drag_reschedule", 1_000 + COACH_FAIL_WINDOW_MS + 100),
    ).toEqual({
      count: 1,
      shouldReplay: false,
    });

    // Second failure within 20s replays animation even if dismissed/mastered
    expect(
      recordCoachFailure("week_drag_reschedule", 1_000 + COACH_FAIL_WINDOW_MS + 2_000),
    ).toEqual({
      count: 2,
      shouldReplay: true,
    });
  });

  it("shows animated coach on WeekGridView without dry static copy and replays after 2 failed drags", async () => {
    const scopesById: Record<string, Scope> = {
      default: {
        scope_id: "default",
        name: "默认空间",
        parent_scope_id: null,
        liaison_user_id: "u_me",
        accent_color: "#4F46E5",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: "SHARED",
        version: 1,
      },
    };
    const membersMap: Record<string, ScopeMember> = {
      u_other: {
        scope_id: "default",
        user_id: "u_other",
        display_name: "阿杰",
        unique_aliases: [],
        status: "SHADOW",
        role: "MEMBER",
      },
    };

    const todayNoon = new Date();
    todayNoon.setHours(12, 0, 0, 0);
    const otherTask = makeTask({
      task_id: "t_other",
      title: "拍摄活动样片",
      assignee_id: "u_other",
      due_at: todayNoon.toISOString(),
    });

    render(
      <WeekGridView
        tasks={[otherTask]}
        scopesById={scopesById}
        membersMap={membersMap}
        currentUserId="u_me"
        showAssignee={true}
        onReschedule={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    // Dry instructional paragraph is removed; animated coach is shown
    expect(
      screen.queryByText(/拖拽卡片可改期（15 分钟吸附）/),
    ).not.toBeInTheDocument();
    expect(screen.getByText("拖卡片改期 · 停顿显涟漪")).toBeInTheDocument();

    // Dismiss the first-visit coach
    fireEvent.click(screen.getByRole("button", { name: "收起操作演示" }));
    await waitFor(() => {
      expect(screen.queryByText("拖卡片改期 · 停顿显涟漪")).not.toBeInTheDocument();
    });

    // Simulate two unsuccessful drag attempts on another user's non-draggable card
    // (construct pointer events with explicit clientX/clientY for JSDOM compatibility)
    const dispatchPointer = (
      target: EventTarget,
      type: "pointerdown" | "pointermove" | "pointerup",
      clientX: number,
      clientY: number,
    ) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
      fireEvent(target, ev);
    };

    const blockEl = screen.getByText("拍摄活动样片");
    for (let i = 0; i < 2; i += 1) {
      dispatchPointer(blockEl, "pointerdown", 100, 100);
      dispatchPointer(window, "pointermove", 130, 140);
      dispatchPointer(window, "pointerup", 130, 140);
    }

    // Automatically replays with retry caption
    await waitFor(() => {
      expect(screen.getByText("仅本人未完成卡片可拖移")).toBeInTheDocument();
    });
  });
});
