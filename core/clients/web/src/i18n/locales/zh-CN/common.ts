import type { AssertCatalogMatch } from "../../types";
import type commonEn from "../en/common";

const commonZh = {
  "common.language.label": "界面语言",
  "common.language.system": "跟随系统",
  "common.language.systemShort": "系统",
  "common.document.adminTitle": "{siteName} · 管理后台",
} as const satisfies Record<keyof typeof commonEn, string>;

const _check: AssertCatalogMatch<typeof commonEn, typeof commonZh> = commonZh;
void _check;

export default commonZh;
