import { parseSourceDecimal } from "./numeric";

// Validate grouping and signs before the general source parser removes formatting.
export function parseVestedDecimal(value: unknown, message: string) {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(message);
  }

  const text = String(value).trim();
  const amount =
    text.startsWith("(") && text.endsWith(")")
      ? text.slice(1, -1).trim()
      : text;
  const hasValidFormat =
    /^(?:[+-]?\s*\$\s*|\$\s*[+-]?\s*|[+-]?\s*)(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(
      amount,
    );

  if (!hasValidFormat) throw new Error(message);

  let decimal;
  try {
    decimal = parseSourceDecimal(text);
  } catch {
    // Keep range errors in the same safe field/row context.
    throw new Error(message);
  }

  if (decimal === undefined) throw new Error(message);

  return decimal;
}
