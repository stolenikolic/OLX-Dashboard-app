import type { CatalogAttribute } from "@/lib/listings/attribute-catalog";

/**
 * Vrijednost koju pravilo pročita iz feeda/naslova:
 * - string: tekst opcije ili slobodan tekst
 * - number: broj; za select se traži najbliža opcija
 * - { gb }: memorija; opcije mogu biti u MB/GB/TB
 * - boolean: checkbox ili Da/Ne
 * - { approx }: vrijednost izvedena posredno, vodi se kao približna
 */
export type PlainValue = string | number | boolean | { gb: number };
export type RuleValue = PlainValue | { approx: PlainValue } | null;

export type AttributeQuality = "exact" | "nearest" | "other" | "fallback";
export type ResolvedValue = { value: string; quality: AttributeQuality };

/** Najbliža opcija kad postoji i "Ostalo". */
const MAX_DEVIATION = 0.05;
/** 1024 GB i 1 TB su ista veličina, ne približna. */
const SAME_MEMORY = 0.025;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export function findOtherOption(options: string[]): string | null {
  return options.find((o) => /^ostal[oi]$/i.test(o.trim())) ?? null;
}

type NumericOption = { option: string; min: number; max: number };

function parseNumericOption(option: string, memory: boolean): NumericOption | null {
  const t = option.trim().toLowerCase().replace(",", ".");
  if (t === "nema" || t === "nema (0)") return { option, min: 0, max: 0 };

  const scale = (n: string, unit?: string) => {
    const v = Number(n);
    if (!memory) return v;
    if (unit === "tb") return v * 1_000_000;
    if (unit === "mb") return v;
    return v * 1000;
  };
  const unit = "(tb|gb|mb|m|min)?";

  const range = t.match(/^([\d.]+) do ([\d.]+)(?: min)?$/);
  if (range) return { option, min: scale(range[1]), max: scale(range[2]) };

  const above =
    t.match(new RegExp(`^više od ([\\d.]+)\\s*${unit}$`)) ??
    t.match(/^([\d.]+) i više$/);
  if (above) {
    const edge = scale(above[1], above[2]);
    return {
      option,
      min: t.startsWith("više") ? edge * 1.000001 : edge,
      max: Number.POSITIVE_INFINITY,
    };
  }

  const below = t.match(new RegExp(`^(?:manje od|do) ([\\d.]+)\\s*${unit}$`));
  if (below) {
    return { option, min: 0, max: scale(below[1], below[2]) * 0.999999 };
  }

  const plain = t.match(new RegExp(`^([\\d.]+)\\s*${unit}$`));
  if (!plain) return null;
  const v = scale(plain[1], plain[2]);
  return Number.isFinite(v) ? { option, min: v, max: v } : null;
}

function matchNumber(
  options: string[],
  n: number,
  memory: boolean,
): ResolvedValue | null {
  const parsed = options
    .map((o) => parseNumericOption(o, memory))
    .filter((o): o is NumericOption => o != null);

  const inside = parsed.filter((o) => n >= o.min && n <= o.max);
  if (inside.length > 0) {
    // Tačan broj ima prednost pred rasponom.
    inside.sort((a, b) => a.max - a.min - (b.max - b.min));
    return { value: inside[0].option, quality: "exact" };
  }

  const highest = Math.max(...parsed.map((o) => o.max));
  const more = options.find((o) => /^više$/i.test(o.trim()));
  if (more && n > highest) return { value: more, quality: "exact" };

  let best: { option: NumericOption; distance: number } | null = null;
  for (const o of parsed) {
    // Otvorene granice važe samo kad je broj unutar njih; 0 znači "Nema".
    if (o.max === Number.POSITIVE_INFINITY || o.max === 0) continue;
    if (o.min === 0) continue;
    const distance = n < o.min ? o.min - n : n - o.max;
    const closer = best == null || distance < best.distance - 1e-9;
    const tieLower =
      best != null &&
      Math.abs(distance - best.distance) <= 1e-9 &&
      o.max < best.option.max;
    if (closer || tieLower) best = { option: o, distance };
  }
  if (!best || n <= 0) return null;

  const deviation = best.distance / n;
  if (memory && deviation <= SAME_MEMORY) {
    return { value: best.option.option, quality: "exact" };
  }
  if (findOtherOption(options) && deviation > MAX_DEVIATION) return null;
  return { value: best.option.option, quality: "nearest" };
}

function formatNumber(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Vrijednost pretvara u tekst koji OLX prima za taj atribut, ili null. */
export function toOlxValue(
  attr: CatalogAttribute,
  input: RuleValue,
): ResolvedValue | null {
  if (input == null) return null;
  if (typeof input === "object" && "approx" in input) {
    const inner = toOlxValue(attr, input.approx);
    if (!inner) return null;
    return inner.quality === "exact" ? { ...inner, quality: "nearest" } : inner;
  }

  if (attr.inputType === "checkbox") {
    return input === true ? { value: "1", quality: "exact" } : null;
  }

  if (attr.options?.length) {
    const options = attr.options;
    const text =
      typeof input === "boolean" ? (input ? "Da" : "Ne") : String(input);

    if (typeof input === "number" || typeof input === "object") {
      const memory = typeof input === "object";
      const n = memory ? input.gb * 1000 : input;
      if (!Number.isFinite(n)) return null;
      const hit = matchNumber(options, n, memory);
      if (hit) return hit;
    } else {
      const hit = options.find((o) => norm(o) === norm(text));
      const other = findOtherOption(options);
      if (hit) return { value: hit, quality: hit === other ? "other" : "exact" };
    }

    const other = findOtherOption(options);
    return other ? { value: other, quality: "other" } : null;
  }

  if (typeof input === "boolean") return null;
  const numeric = typeof input === "object" ? input.gb : input;
  if (typeof numeric === "number") {
    return Number.isFinite(numeric) && numeric > 0
      ? { value: formatNumber(numeric), quality: "exact" }
      : null;
  }
  const text = numeric.trim();
  if (!text) return null;
  if (attr.type === "number" && !/^[\d.]+$/.test(text)) return null;
  return { value: text, quality: "exact" };
}
