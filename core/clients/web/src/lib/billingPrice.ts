// Keep the decimal point in text. Even a safe integer can lose a cent on division.
export function toMajorString(amount: number | null, minor: number): string {
  if (amount === null) return "";
  if (!Number.isSafeInteger(amount) || !Number.isInteger(minor) || minor < 0 || minor > 4) return "—";
  if (minor === 0) return String(amount);
  const digits = String(Math.abs(amount)).padStart(minor + 1, "0");
  return `${amount < 0 ? "-" : ""}${digits.slice(0, -minor)}.${digits.slice(-minor)}`;
}

export class PriceInputError extends Error {}

export function parsePrice(raw: string, minor: number, label: string): number {
  const text = raw.trim();
  const [whole, fraction = ""] = text.split(".");
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || fraction.length > minor) {
    const precision = minor === 0 ? "请填写非负整数" : `请填写非负金额，最多保留 ${minor} 位小数`;
    throw new PriceInputError(`${label}无效，${precision}`);
  }
  const amount = Number(whole + fraction.padEnd(minor, "0"));
  if (!Number.isSafeInteger(amount)) throw new PriceInputError(`${label}超出可保存的范围`);
  return amount;
}
