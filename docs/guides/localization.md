# Localization & Translation Guide

This guide explains how OnCue (`oncue-core`) handles localization across the Python backend and the React/TypeScript Web SPA, and how third-party contributors can add or maintain a new language.

- Native desktop and mobile client translations live in [u4E0A/oncue-client](https://github.com/u4E0A/oncue-client) (`docs/localization.md`).
- Writing tone, UI microcopy standards, and the cross-platform terminology glossary live in [Documentation, Copy & Style](../maintainers/writing-and-style.md).

---

## 1. Architecture & Language Negotiation

OnCue currently ships with two locales:

- `en` — canonical source catalog and default fallback
- `zh-CN` — Simplified Chinese

### Language Resolution Order

- **Backend HTTP requests** (`core/backend/oncue/domain/i18n/locale.py`, `api/app.py`):
  1. `Accept-Language` header (parsed with RFC 9110 `q=` quality weights)
  2. Authenticated user's `user_preferences.locale`
  3. Instance setting `instance_settings.default_locale`
  4. Environment fallback `ONCUE_DEFAULT_LOCALE` (default `en`)
  5. Hardcoded fallback `en`
  
  Responses emit `Content-Language` and `Vary: Accept-Language` so proxies and clients respect negotiated language variants.
- **Web SPA** (`core/clients/web/src/i18n/store.ts`):
  1. Explicit user choice stored in `localStorage` under `oncue_locale`
  2. For signed-in users whose local preference is `system`, the account's `user_preferences.locale` synced via `syncLocaleFromUserPreference()`
  3. Browser preference list (`navigator.languages`, falling back to `navigator.language`)
  4. Default fallback `en`

### Protocol & Domain Invariance

Database enums, API field names, SSE event names, and RFC 7807 error `code` / `meta` payloads stay language-independent machine identifiers.

- Never branch application logic on translated strings.
- Clients localize structured error `code` + `meta` payloads and structured notification, audit, and negotiation records, falling back to the server `detail` text only for unknown codes.
- Built-in default copy that can be customized by an instance admin (such as `site_subtitle`) uses an **anti-freeze** rule: unmodified defaults dynamically follow the active locale, while admin-customized values are returned verbatim across all locales.

---

## 2. Copy, Placeholder & Formatting Rules

Follow [Documentation, Copy & Style](../maintainers/writing-and-style.md) when translating or reviewing strings. Key rules for translators:

1. **Consistent product terminology**: Align core terms across backend, Web, and native clients:
   - `Workspace` / `Personal Space` / `Inbox` / `Flexible This Week` / `Project Facts` / `Notification Center`
   - `Negotiable` / `Locked` / `Decline` / `Propose Change` / `Now HH:mm`
2. **Tone and punctuation**: Keep copy calm, concise, and direct. Use **Sentence case** for English buttons, labels, and dialog titles. Avoid marketing hype, exclamation spam, and literal idioms. Never leave CJK or fullwidth punctuation (`：`, `、`, `（`, `）`, `「`, `」`, `。`, `…`, `！`, `？`, `，`) inside non-CJK locales.
3. **Native endonyms in language switchers**: Always display language names in their own script (e.g., `English`, `简体中文`, `日本語`, `繁體中文`) so users can always switch back if they accidentally select an unfamiliar language.
4. **Placeholders (`{name}`)**: Preserve every `{placeholder}` variable name and brace syntax exactly. You may reorder placeholders to match target grammar, but never translate or drop placeholder identifiers.
5. **Plurals**:
   - Backend uses `{key}_one` / `{key}_other` variants through `t_plural()`.
   - Web uses `Intl.PluralRules(locale).select(count)` with `{key}_<rule>` falling back to `{key}_other` through `tPlural()`.
6. **Visual-width validation hints**: Task titles cap at `MAX_TITLE_VISUAL_UNITS = 30` and checklist items cap at `MAX_CHECKLIST_ITEM_VISUAL_UNITS = 50` (CJK/fullwidth characters count as `2` units; ASCII/Latin characters count as `1` unit). Adapt user-facing hints for the target script (for example, `Up to 30 characters` in Latin scripts or `约 15 个汉字` / `約 15 文字` in CJK scripts) instead of literally translating `"15 Chinese characters"`.
7. **Bilingual slash commands & AI prompts**: Built-in slash triggers accept both English and Chinese forms (`/assign` & `/安排`, `/private` & `/私事`, `/notes` & `/纪要`, `/plan` & `/规划`, `/batch` & `/批量`) regardless of active UI language. AI prompts instruct models to reply in the user's input language rather than hardcoding a single output locale.

---

## 3. Adding a New Locale — Backend

The backend localization package (`core/backend/oncue/domain/i18n/`) must remain **pure Python standard library only** (zero third-party imports). This boundary is enforced by `core/backend/tests/test_architecture_boundaries.py`.

1. **Create the message catalog**
   - Copy `core/backend/oncue/domain/i18n/locales/en.py` (`MESSAGES_EN`) to `core/backend/oncue/domain/i18n/locales/<lang_snake>.py` (for example, `ja.py` exporting `MESSAGES_JA`, or `zh_tw.py` exporting `MESSAGES_ZH_TW`).
   - Translate every value while keeping all keys and `{placeholder}` names identical to `MESSAGES_EN`.

2. **Register the locale tag in `core/backend/oncue/domain/i18n/locale.py`**
   - Add the canonical BCP-47 tag (e.g., `"ja"` or `"zh-TW"`) to `SupportedLocale` and `SUPPORTED_LOCALES`.
   - Add a normalization branch in `normalize_locale()`.
     > **Ordering pitfall (`zh-TW` / Traditional Chinese):** Match `zh-tw`, `zh-hk`, `zh-mo`, and `zh-hant` **before** the generic `zh` / `zh-` fallback to `zh-CN`.
   - Add the localized default site subtitle to `BUILTIN_DEFAULT_SUBTITLES` and `resolve_site_subtitle()`.

3. **Wire the catalog in `core/backend/oncue/domain/i18n/catalog.py`**
   - Import the new dictionary and add it to `CATALOGS`.
   - Review `t_plural()`: it currently selects `"one"` only when `resolved == "en" and count == 1`. If the new language follows different CLDR plural rules (for example, `fr` where `0` and `1` use `"one"`, or Slavic languages with `"few"` / `"many"`), extend the plural category selection in `t_plural()`.

4. **Update tests**
   - Update `core/backend/tests/api/test_i18n.py` to include the new locale in `SUPPORTED_LOCALES` assertions, key/placeholder parity checks, and any script-specific lint checks.

5. **Optional parser and attribution hints**
   - `core/backend/oncue/domain/rules/perspective.py` contains pronoun heuristics for task attribution (already covers `zh`, `en`, and `ja`).
   - `core/backend/oncue/adapters/parsers/builtin.py` handles localized meeting-note date headers if you want native ingestion support for the new language.

---

## 4. Adding a New Locale — Web Frontend

The Web SPA (`core/clients/web/src/i18n/`) splits translations by locale **and** namespace using dynamic `import()` so inactive locales and optional consoles never bloat the initial bundle.

### Namespace Layout

| Namespace | Loading | Contents |
| --------- | ------- | -------- |
| `common` | Core (active locale on startup) | Shared actions, HTTP errors, language switcher, day/state/timing labels |
| `auth` | Core (active locale on startup) | Sign-in, registration, verification, password reset |
| `workspace` | Core (active locale on startup) | Timeline, 7-day week grid, board, composer, slash commands |
| `inspector` | Core (active locale on startup) | Task detail drawer, attachments, checklist, negotiation, audit diffs |
| `notifications` | Core (active locale on startup) | Notification center, toast summaries, categories |
| `settings` | Core (active locale on startup) | Profile, preferences, work schedules, tokens, BYOK model config |
| `admin` | Optional lazy | Admin console (loaded only when entering `/admin`) |
| `billing` | Optional lazy | SPI-gated commercial UI namespace (must never be imported statically into core modules) |

### Step-by-Step Checklist

1. **Create the namespace files**
   - Create `core/clients/web/src/i18n/locales/<tag>/` containing all 8 TypeScript files (`common.ts`, `auth.ts`, `workspace.ts`, `inspector.ts`, `notifications.ts`, `settings.ts`, `admin.ts`, `billing.ts`), mirroring `locales/en/`.
   - Preserve the `AssertCatalogMatch<typeof <ns>En, ...>` type check from `src/i18n/types.ts` (see `locales/zh-CN/` for examples) so `tsc --noEmit` fails on missing keys or mismatched `{param}` placeholders at compile time.

2. **Register types and native endonym in `core/clients/web/src/i18n/types.ts`**
   - Add the tag to `SupportedLocale` and `SUPPORTED_LOCALES`.
   - Add its native endonym to `LOCALE_ENDONYMS` (e.g., `ja: "日本語"`, `"zh-TW": "繁體中文"`).

3. **Register lazy loaders in `core/clients/web/src/i18n/registry.ts`**
   - Add dynamic `() => import("./locales/<tag>/<ns>")` entries to `LOADERS`.
   - Add an empty `{}` slot to `loadedCatalogs`.
   - Never replace dynamic `import()` calls with static imports.

4. **Update normalization in `core/clients/web/src/i18n/store.ts`**
   - Add a branch in `normalizeLocale()`. Again, match `zh-tw` / `zh-hk` / `zh-mo` / `zh-hant` **before** the generic `zh` / `zh-` fallback.

5. **Check UI and formatting touchpoints**
   - `core/clients/web/src/components/ui/LanguageSwitcher.tsx`: the `compact` and `select` variants render `SUPPORTED_LOCALES` dynamically, while the `segmented` variant uses `grid-cols-3` (sized for `system` plus 2 locales). When adding a 3rd+ locale, adjust the `segmented` grid layout or use `select` so labels do not clip.
   - `core/clients/web/src/components/AuthScreen.tsx`: keep `BUILTIN_SUBTITLES` aligned if adding a new built-in default site subtitle.
   - `core/clients/web/src/i18n/format.ts` and `core/clients/web/src/lib/dateUtils.ts`: dates, numbers, lists, currencies, and relative times use standard `Intl.*` APIs. Review formatted output in the target locale (including the fallback list separator in `formatIntlList()`), and keep CJK IME `isComposing` / `keyCode === 229` guards intact.

6. **Update tests**
   - Add the new locale catalogs to `CATALOG_PAIRS` and parity/switching assertions in `core/clients/web/tests/i18n.test.tsx`.

7. **Verify bundle hygiene**
   - Run `npm --prefix core/clients/web run build` and `npm --prefix core/clients/web run verify:bundle` (`core/clients/web/scripts/verify-bundle.mjs`).
   - Confirm every JS chunk stays `< 500 kB` and `dist/assets/index-*.js` contains no `/api/v1/admin`, optional commercial API routes, or commercial UI terms.

---

## 5. Verification Commands

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
# Backend checks
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy --config-file core/backend/pyproject.toml core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests/test_architecture_boundaries.py core/backend/tests/api/test_i18n.py -v
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm and not live_db and not live_s3 and not live_redis" -v

# Web checks & bundle verification
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
npm --prefix core/clients/web run verify:bundle
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
# Backend checks
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy --config-file core\backend\pyproject.toml core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests\test_architecture_boundaries.py core\backend\tests\api\test_i18n.py -v
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm and not live_db and not live_s3 and not live_redis" -v

# Web checks & bundle verification
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
npm --prefix core/clients/web run verify:bundle
```

</details>

---

## 6. Translator Pull Request Checklist

- All backend and Web keys match `en` with identical `{placeholder}` names.
- Native endonym is configured in `LOCALE_ENDONYMS` and language switchers stay readable with 3+ locales.
- Visual-width hints match the target script (`30` title units / `50` checklist units).
- `core/backend/oncue/domain/i18n/` remains pure stdlib (`test_architecture_boundaries.py` passes).
- Web `verify:bundle` passes with `0` Vite warnings and all JS chunks `< 500 kB`.
- UI checked for text clipping/overflow at mobile (`390×844`) and desktop (`1280×800`).
- Commit message follows Conventional Commits (e.g., `feat(i18n): add Japanese (ja) localization`).
