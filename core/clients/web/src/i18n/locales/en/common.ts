const commonEn = {
  "common.language.label": "Language",
  "common.language.system": "Follow System",
  "common.language.systemShort": "System",
  "common.document.adminTitle": "{siteName} · Admin",
} as const satisfies Record<string, string>;

export type CommonCatalog = Record<keyof typeof commonEn, string>;
export default commonEn;
