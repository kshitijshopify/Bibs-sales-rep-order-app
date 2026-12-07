// Money formatting for the browser and the server (same output on both).

const formatters = new Map();

function formatterFor(currency) {
  if (!formatters.has(currency)) {
    formatters.set(
      currency,
      new Intl.NumberFormat("en-GB", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    );
  }
  return formatters.get(currency);
}

export function formatMoney(amount, currency) {
  const value = Number(amount);
  if (amount === null || amount === undefined || amount === "" || !Number.isFinite(value)) return "—";
  if (!currency) return value.toFixed(2);
  try {
    return formatterFor(currency).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/** "€4.50" or "€4.50 – €6.00". */
export function formatPriceRange(min, max, currency) {
  if (min === null || min === undefined) return "—";
  if (max === null || max === undefined || Math.abs(max - min) < 0.005) return formatMoney(min, currency);
  return `${formatMoney(min, currency)} – ${formatMoney(max, currency)}`;
}

export const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
