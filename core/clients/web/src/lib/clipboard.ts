import type { ToastItem } from "../store/uiStore";

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

export async function copyTextWithToast(
  text: string,
  label: string,
  pushToast?: PushToastFn
): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      throw new Error("clipboard unavailable");
    }
    await navigator.clipboard.writeText(text);
    pushToast?.({ message: `已复制${label}`, tone: "success" });
    return true;
  } catch {
    pushToast?.({ message: "请手动复制下方内容", tone: "info" });
    return false;
  }
}
