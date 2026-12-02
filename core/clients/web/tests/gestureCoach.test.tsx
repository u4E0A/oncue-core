import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShortcutsModal } from "../src/components/ShortcutsModal";
import { WeekGridView } from "../src/components/WeekGridView";
import {
  COACH_FAIL_WINDOW_MS,
  COACH_STORAGE_KEY,
  getCoachState,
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

const SCOPES_BY_ID: Record<string, Scope> = {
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

const MEMBERS_MAP: Record<string, ScopeMember> = {
  u_me: {
    scope_id: "default",
    user_id: "u_me",
    username: "linxi",
    display_name: "林希",
    unique_aliases: [],
    status: "ACTIVE",
    role: "OWNER",
  },
  u_other: {
    scope_id: "default",
    user_id: "u_other",
    username: "ajie",
    display_name: "阿杰",
    unique_aliases: [],
    status: "SHADOW",
    role: "MEMBER",
  },
};

function dispatchPointer(
  target: Window | Document | Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number,
  clientY: number,
) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
  fireEvent(target, ev);
}

beforeEach(() => {
  window.localStorage.removeItem(COACH_STORAGE_KEY);
  resetCoachRuntimeForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("GestureCoach engine & targeted contextual replay", () => {
  it("auto-shows only on first visit, respects dismissal/mastery, and replays on 2 rapid failures", () => {
    const store = makeMemoryStorage();
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(true);

    markCoachSeen("week_drag_reschedule", store);
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(false);

    markCoachDismissed("week_drag_reschedule", store);
    recordCoachSuccess("week_drag_reschedule", store);
    expect(shouldAutoShowCoach("week_drag_reschedule", store)).toBe(false);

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

    expect(
      recordCoachFailure("week_drag_reschedule", 1_000 + COACH_FAIL_WINDOW_MS + 2_000),
    ).toEqual({
      count: 2,
      shouldReplay: true,
    });
  });

  it("renders invisible-by-default coach without demo buttons and plays targeted animation per gesture failure", async () => {
    const todayNoon = new Date();
    todayNoon.setHours(12, 0, 0, 0);
    const todayTwo = new Date();
    todayTwo.setHours(14, 0, 0, 0);

    const otherTask = makeTask({
      task_id: "t_other",
      title: "拍摄活动样片",
      assignee_id: "u_other",
      due_at: todayNoon.toISOString(),
    });
    const ownTask = makeTask({
      task_id: "t_own",
      title: "核对上线清单",
      assignee_id: "u_me",
      due_at: todayTwo.toISOString(),
    });

    render(
      <WeekGridView
        tasks={[otherTask, ownTask]}
        scopesById={SCOPES_BY_ID}
        membersMap={MEMBERS_MAP}
        currentUserId="u_me"
        showAssignee={true}
        onReschedule={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    // Zero permanent demo buttons or dry copy on the canvas
    expect(screen.queryByRole("button", { name: "播放操作演示" })).not.toBeInTheDocument();
    expect(screen.queryByText(/拖拽卡片可改期（15 分钟吸附）/)).not.toBeInTheDocument();

    // First-visit animation auto-plays
    expect(screen.getByText("拖动卡片改期 · 停顿预览影响")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起操作演示" }));
    await waitFor(() => {
      expect(screen.queryByText("拖动卡片改期 · 停顿预览影响")).not.toBeInTheDocument();
    });

    // 1. Two failed drags on another member's card replay targeted 'open to request reschedule' guidance
    const otherEl = screen.getByText("拍摄活动样片");
    for (let i = 0; i < 2; i += 1) {
      dispatchPointer(otherEl, "pointerdown", 100, 100);
      dispatchPointer(window, "pointermove", 130, 140);
      dispatchPointer(window, "pointerup", 130, 140);
    }
    await waitFor(() => {
      expect(screen.getByText("他人任务无法拖动 · 点开申请改期")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "收起操作演示" }));
    await waitFor(() => {
      expect(screen.queryByText("他人任务无法拖动 · 点开申请改期")).not.toBeInTheDocument();
    });

    // 2. Two failed no-op drags on own card (drag 12px inside same slot -> snaps back without rescheduling)
    const ownEl = screen.getByText("核对上线清单");
    for (let i = 0; i < 2; i += 1) {
      dispatchPointer(ownEl, "pointerdown", 200, 200);
      dispatchPointer(window, "pointermove", 212, 200);
      dispatchPointer(window, "pointerup", 202, 200);
    }
    await waitFor(() => {
      expect(screen.getByText("按住拖到目标时段 · 停顿预览影响")).toBeInTheDocument();
    });
  });

  it("defers first-visit drag coach until an own draggable task exists", async () => {
    const todayTwo = new Date();
    todayTwo.setHours(14, 0, 0, 0);
    const ownTask = makeTask({
      task_id: "t_own_deferred",
      title: "完成支付回调联调",
      assignee_id: "u_me",
      due_at: todayTwo.toISOString(),
    });

    const { rerender } = render(
      <WeekGridView
        tasks={[]}
        scopesById={SCOPES_BY_ID}
        membersMap={MEMBERS_MAP}
        currentUserId="u_me"
        showAssignee={true}
        onReschedule={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.queryByText("拖动卡片改期 · 停顿预览影响")).not.toBeInTheDocument();
    expect(getCoachState("week_drag_reschedule").seenCount).toBe(0);

    rerender(
      <WeekGridView
        tasks={[ownTask]}
        scopesById={SCOPES_BY_ID}
        membersMap={MEMBERS_MAP}
        currentUserId="u_me"
        showAssignee={true}
        onReschedule={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("拖动卡片改期 · 停顿预览影响")).toBeInTheDocument();
    });
    expect(getCoachState("week_drag_reschedule").seenCount).toBe(1);
  });

  it("renders ShortcutsModal gallery scenes with fixed-geometry stages, grabbing/pointer cursors, and WeekDragDemo card", () => {
    render(<ShortcutsModal open={true} onOpenChange={vi.fn()} />);

    const stages = screen.getAllByTestId("gesture-demo-stage");
    expect(stages).toHaveLength(4);

    const cursors = screen.getAllByTestId("demo-cursor");
    expect(cursors).toHaveLength(4);

    expect(screen.getByTestId("demo-drag-card")).toHaveTextContent("联调接口");
    expect(screen.getByText("后续发布")).toBeInTheDocument();

    expect(document.body.querySelector('[data-cursor-mode="grab"]')).not.toBeNull();
    expect(document.body.querySelector('[data-cursor-mode="resize-y"]')).not.toBeNull();
    expect(document.body.querySelectorAll('[data-cursor-shape="pointer"]').length).toBe(4);
    expect(document.body.querySelector('[data-cursor-state="grab"]')).not.toBeNull();
    expect(document.body.querySelector('[data-cursor-state="resize-y"]')).not.toBeNull();
  });
});
