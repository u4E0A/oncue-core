import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const DIST_ASSETS = resolve(process.cwd(), "dist", "assets");
const MAX_JS_CHUNK_BYTES = 500 * 1024;

const FORBIDDEN_MAIN_BUNDLE_PATTERNS = [
  { label: "/api/v1/billing", regex: /\/api\/v1\/billing/ },
  { label: "/api/v1/admin", regex: /\/api\/v1\/admin/ },
  { label: "BILLING_CONFIG_ERROR", regex: /BILLING_CONFIG_ERROR/ },
  { label: "PAYMENT_CHANNEL_DISABLED", regex: /PAYMENT_CHANNEL_DISABLED/ },
  { label: "PAYMENT_GATEWAY_ERROR", regex: /PAYMENT_GATEWAY_ERROR/ },
  { label: "CURRENCY_MISMATCH", regex: /CURRENCY_MISMATCH/ },
  { label: "BILLING_NOT_FOUND", regex: /BILLING_NOT_FOUND/ },
  { label: "Alipay", regex: /\bAlipay\b/ },
  { label: "WeChat Pay", regex: /\bWeChat Pay\b/ },
  { label: "支付宝", regex: /支付宝/ },
  { label: "微信支付", regex: /微信支付/ },
];

const files = readdirSync(DIST_ASSETS);
const jsFiles = files.filter((name) => name.endsWith(".js"));

const failures = [];

for (const name of jsFiles) {
  const fullPath = join(DIST_ASSETS, name);
  const sizeBytes = statSync(fullPath).size;
  if (sizeBytes >= MAX_JS_CHUNK_BYTES) {
    failures.push(`Chunk ${name} exceeds 500 kB limit (${(sizeBytes / 1024).toFixed(1)} kB).`);
  }
}

const mainBundleName = jsFiles.find((name) => /^index-[A-Za-z0-9_-]+\.js$/.test(name));
if (!mainBundleName) {
  failures.push("Could not locate main bundle dist/assets/index-*.js.");
} else {
  const mainContent = readFileSync(join(DIST_ASSETS, mainBundleName), "utf8");
  for (const check of FORBIDDEN_MAIN_BUNDLE_PATTERNS) {
    if (check.regex.test(mainContent)) {
      failures.push(`Main bundle ${mainBundleName} leaked forbidden token: ${check.label}`);
    }
  }
}

const hasEnCommonChunk = jsFiles.some((name) => /^common-[A-Za-z0-9_-]+\.js$/.test(name));
if (!hasEnCommonChunk) {
  console.warn("Note: no standalone common-*.js locale chunk detected; verify dynamic import splitting.");
}

if (failures.length > 0) {
  console.error("Bundle verification failed:");
  for (const f of failures) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log(
  `Bundle verification passed (${jsFiles.length} JS chunks all < 500 kB, main bundle clean).`
);
