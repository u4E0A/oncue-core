export const MAX_TITLE_VISUAL_UNITS = 30;
export const MAX_CHECKLIST_ITEM_VISUAL_UNITS = 50;

export function charVisualWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function visualWidth(text: string): number {
  let total = 0;
  for (const ch of text) {
    total += charVisualWidth(ch);
  }
  return total;
}

export function clipToVisualWidth(input: string, maxUnits: number): string {
  let out = "";
  for (const ch of input) {
    const candidate = out + ch;
    if (visualWidth(candidate) > maxUnits) break;
    out = candidate;
  }
  return out.trim();
}
