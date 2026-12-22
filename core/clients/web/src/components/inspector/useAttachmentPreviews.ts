import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { TaskAttachmentItem } from "../../lib/types";

const SAFE_IMAGE_PREVIEW_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function isSafeImagePreview(att: TaskAttachmentItem): boolean {
  const mime = (att.content_type || "").split(";")[0].trim().toLowerCase();
  return SAFE_IMAGE_PREVIEW_TYPES.has(mime);
}

export function useAttachmentPreviews(attachments: TaskAttachmentItem[]) {
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const previewUrlsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    previewUrlsRef.current = previewUrls;
  }, [previewUrls]);

  useEffect(() => {
    return () => {
      Object.values(previewUrlsRef.current).forEach((url) => {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      });
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set(attachments.map((a) => a.attachment_id));
    setPreviewUrls((prev) => {
      let removed = false;
      const next: Record<string, string> = {};
      for (const [id, url] of Object.entries(prev)) {
        if (activeIds.has(id)) {
          next[id] = url;
        } else {
          removed = true;
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        }
      }
      return removed ? next : prev;
    });

    if (typeof api.fetchAttachmentBlobUrl !== "function") return;
    const toFetch = attachments.filter(
      (att) => isSafeImagePreview(att) && !previewUrlsRef.current[att.attachment_id]
    );
    if (toFetch.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const att of toFetch) {
        try {
          const url = await api.fetchAttachmentBlobUrl(att);
          if (cancelled) {
            URL.revokeObjectURL?.(url);
            continue;
          }
          setPreviewUrls((prev) => {
            if (prev[att.attachment_id]) {
              URL.revokeObjectURL?.(url);
              return prev;
            }
            return { ...prev, [att.attachment_id]: url };
          });
        } catch {
          // Ignore thumbnail preview errors; download remains available.
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [attachments]);

  return previewUrls;
}
