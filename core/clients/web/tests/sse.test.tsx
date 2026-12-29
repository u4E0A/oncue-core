import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRealtimeEvents } from "../src/lib/sse";
import { useUIStore } from "../src/store/uiStore";

const connections: TestStream[] = [];

class TestStream extends EventTarget {
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    connections.push(this);
  }

  send(type: string, id: number | string | null, data = JSON.stringify({ event_type: type, payload: {} })) {
    this.dispatchEvent(new MessageEvent(type, { data, lastEventId: id === null ? "" : String(id) }));
  }
}

function subscribe() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const hook = renderHook((user: string) => useRealtimeEvents(user), {
    initialProps: "alice",
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { ...hook, stream: connections[0], invalidate };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", TestStream);
  vi.stubGlobal("fetch", undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  connections.length = 0;
});

it("batches replay refreshes and updates the actual member query", () => {
  const { stream, invalidate } = subscribe();
  const initialTick = useUIStore.getState().notifSyncTick;
  act(() => {
    for (let i = 1; i <= 200; i++) stream.send("task.updated", i);
    stream.send("member.added", 201);
    stream.send("notification.created", 202);
    vi.advanceTimersByTime(100);
  });
  const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
  expect(keys.sort()).toEqual(["members-all", "my-facts", "my-inbox", "my-schedule", "scope-schedule", "scopes", "task"]);
  expect(useUIStore.getState().notifSyncTick).toBe(initialTick + 1);
});

it("keeps progress local and discards pending work when the account changes", () => {
  const { stream, invalidate, rerender, result } = subscribe();
  act(() => {
    stream.send("run.stage_changed", 7);
    vi.advanceTimersByTime(100);
  });
  expect(result.current.liveStage).not.toBeNull();
  act(() => stream.send("task.created", 8));
  rerender("bob");
  act(() => {
    stream.send("scope.updated", 9);
    vi.advanceTimersByTime(100);
  });
  expect(stream.close).toHaveBeenCalledOnce();
  expect(connections[1].url).not.toContain("after_event_id");
  expect(result.current.liveStage).toBeNull();
  expect(invalidate).not.toHaveBeenCalled();
});

it("reconnects from the last decoded event", () => {
  const { stream } = subscribe();
  act(() => {
    stream.send("task.updated", 20);
    stream.send("task.updated", 21, "{");
    stream.onerror?.();
    vi.advanceTimersByTime(1000);
  });
  expect(connections[1].url).toContain("after_event_id=20");
});

it("refreshes full snapshot on stream.resync_required and keeps opaque range cursors across reconnect", () => {
  const { stream, invalidate } = subscribe();
  const adm0 = useUIStore.getState().adminSyncTick;
  act(() => {
    stream.send("task.updated", "100:102-180");
    stream.send(
      "stream.resync_required",
      null,
      JSON.stringify({
        event_type: "stream.resync_required",
        payload: { reason: "gap_window_exceeded", latest_event_id: 2200 },
      })
    );
    vi.advanceTimersByTime(100);
  });
  const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
  expect(keys.sort()).toEqual([
    "capabilities",
    "me",
    "members-all",
    "my-facts",
    "my-inbox",
    "my-invites",
    "my-schedule",
    "organizations",
    "pending-runs",
    "scope-schedule",
    "scopes",
    "task",
    "tokens",
  ]);
  expect(useUIStore.getState().adminSyncTick).toBeGreaterThan(adm0);
  act(() => {
    stream.onerror?.();
    vi.advanceTimersByTime(1000);
  });
  expect(connections[1].url).toContain("after_event_id=100%3A102-180");
});

it("refreshes pending-runs and sync ticks for run.*, bot.grant_updated, invite.updated, and billing.updated", () => {
  const { stream, invalidate } = subscribe();
  const s0 = useUIStore.getState();
  const org0 = s0.orgSyncTick;
  const tok0 = s0.tokensSyncTick;
  const inv0 = s0.scopeInvitesSyncTick;
  const bill0 = s0.billingSyncTick;
  act(() => {
    stream.send("run.interrupted", 301);
    stream.send("bot.grant_updated", 302);
    stream.send("invite.updated", 303);
    stream.send("billing.updated", 304);
    vi.advanceTimersByTime(100);
  });
  const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
  expect(keys).toContain("pending-runs");
  expect(keys).toContain("scopes");
  expect(keys).toContain("my-invites");
  const s1 = useUIStore.getState();
  expect(s1.orgSyncTick).toBeGreaterThan(org0);
  expect(s1.tokensSyncTick).toBeGreaterThan(tok0);
  expect(s1.scopeInvitesSyncTick).toBeGreaterThan(inv0);
  expect(s1.billingSyncTick).toBeGreaterThan(bill0);
});

it("refreshes capabilities, adminSyncTick, and billingSyncTick on instance.settings_updated (#10)", () => {
  const { stream, invalidate } = subscribe();
  const adm0 = useUIStore.getState().adminSyncTick;
  const bill0 = useUIStore.getState().billingSyncTick;
  act(() => {
    stream.send("instance.settings_updated", 401);
    vi.advanceTimersByTime(100);
  });
  const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
  expect(keys).toContain("capabilities");
  expect(useUIStore.getState().adminSyncTick).toBeGreaterThan(adm0);
  expect(useUIStore.getState().billingSyncTick).toBeGreaterThan(bill0);
});

it("bumps billingSyncTick on organization.updated and organization.member_removed", () => {
  const { stream } = subscribe();
  const bill0 = useUIStore.getState().billingSyncTick;
  act(() => {
    stream.send("organization.updated", 501);
    vi.advanceTimersByTime(100);
  });
  const bill1 = useUIStore.getState().billingSyncTick;
  expect(bill1).toBeGreaterThan(bill0);

  act(() => {
    stream.send("organization.member_removed", 502);
    vi.advanceTimersByTime(100);
  });
  expect(useUIStore.getState().billingSyncTick).toBeGreaterThan(bill1);
});
