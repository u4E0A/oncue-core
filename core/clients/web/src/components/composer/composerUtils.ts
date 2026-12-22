import { t } from "../../i18n";

export { clipToVisualWidth } from "../../lib/textWidth";

export const SLASH_COMMANDS = [
  {
    id: "assign",
    en: "/assign",
    zh: "/安排",
    get label() {
      return t("workspace.cmd.assign.label");
    },
    get desc() {
      return t("workspace.cmd.assign.desc");
    },
  },
  {
    id: "private",
    en: "/private",
    zh: "/私事",
    get label() {
      return t("workspace.cmd.private.label");
    },
    get desc() {
      return t("workspace.cmd.private.desc");
    },
  },
  {
    id: "notes",
    en: "/notes",
    zh: "/纪要",
    get label() {
      return t("workspace.cmd.notes.label");
    },
    get desc() {
      return t("workspace.cmd.notes.desc");
    },
  },
  {
    id: "plan",
    en: "/plan",
    zh: "/规划",
    get label() {
      return t("workspace.cmd.plan.label");
    },
    get desc() {
      return t("workspace.cmd.plan.desc");
    },
  },
  {
    id: "batch",
    en: "/batch",
    zh: "/批量",
    get label() {
      return t("workspace.cmd.batch.label");
    },
    get desc() {
      return t("workspace.cmd.batch.desc");
    },
  },
] as const;

export const STAGE_LABEL: Record<string, string> = {
  get starting() {
    return t("workspace.stage.starting");
  },
  get reading_context() {
    return t("workspace.stage.reading_context");
  },
  get extracting() {
    return t("workspace.stage.extracting");
  },
  get planning() {
    return t("workspace.stage.planning");
  },
  get verifying() {
    return t("workspace.stage.verifying");
  },
  get checking_conflicts() {
    return t("workspace.stage.checking_conflicts");
  },
};

export const SPEAKER_HEADER_RE =
  /(^|\n)\s*[\w\u4e00-\u9fff\u3040-\u30ff]+(?:\s+(?!\d{1,2}:\d{2})[\w\u4e00-\u9fff\u3040-\u30ff]+)?(?:\s+\d{1,2}:\d{2})?\s*[:：]/m;
