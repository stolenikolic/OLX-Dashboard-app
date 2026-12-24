import { isTruthyFlag } from "@/lib/listings/transform-spec";
import {
  SPEC_FEATURES,
  SPEC_GROUPS,
  SPEC_LABELS,
} from "@/lib/listings/spec-labels";
import { HEADING, specHeading, specIcon } from "@/lib/listings/spec-style";
import { fnv1a } from "@/lib/workers/profile-shuffle";

const MAX_LINES = 30;

export type DescriptionShape = {
  joiner: ": " | " - ";
};

export function getDescriptionShape(profileId: string): DescriptionShape {
  const h = fnv1a(`desc-shape:${profileId}`);
  return {
    joiner: ([": ", " - "] as const)[(h >>> 8) % 2]!,
  };
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const UNKNOWN =
  /^(-|ne|no|nema|n\/a|ostalo|other|nem támogat|nincs|does not .*|unknown|nepoznato|false)$/i;

/** Čitljiva vrijednost za kupca, ili null kad podatak ništa ne govori. */
export function formatSpecValue(value: unknown): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) {
    const parts = value.map(formatSpecValue).filter((v) => v != null);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (typeof value === "object") return null;

  const s = String(value).replace(/\s+/g, " ").trim();
  if (!s || UNKNOWN.test(s)) return null;
  // Nula u feedu znači nepoznato ili da toga nema.
  if (/^0+([.,]0+)?(\s*[a-zčćšžđ/²%°"]+)?$/i.test(s)) return null;
  if (/^(da|yes|true)$/i.test(s)) return "Da";

  const length = s.match(/^(\d+(?:\.\d+)?) mm$/);
  if (length && Number(length[1]) >= 1000) {
    return `${String(Number(length[1]) / 1000).replace(".", ",")} m`;
  }
  const terabytes = s.match(/^(\d+) GB$/i);
  if (terabytes) {
    const gb = Number(terabytes[1]);
    const unit = [1000, 1024].find((u) => gb >= u && gb % u === 0);
    if (unit) return `${gb / unit} TB`;
  }
  return s
    .replace(/^(\d+(?:[.,]\d+)?)\s*(kom|pcs|page)$/i, "$1")
    .replace(/\btűs/g, "pin")
    .replace(/\bRózsaarany\b/gi, "Rozezlatna")
    .replace(/^Kabel$/, "Kabl")
    .replace(/(\d)\s*inch\b/gi, '$1"')
    .replace(/(\d)\s*watt\b/gi, "$1 W")
    .replace(/(\d)(GHz|MHz|MB|GB|TB|mm|bit|cd\/m²|db)$/i, "$1 $2");
}

/** Redovi specifikacija istim redom za sve; svaka oznaka samo jednom. */
export function specLines(specs: Record<string, unknown>): Array<[string, string]> {
  const lines = new Map<string, string>();
  for (const [key, label] of SPEC_LABELS) {
    const value = formatSpecValue(specs[key]);
    if (value && !lines.has(label)) lines.set(label, value);
  }
  // "Intel Core i5-1334U" već kaže da je familija Intel Core i5.
  const family = lines.get("Familija procesora")?.toLowerCase();
  if (family && lines.get("Procesor")?.toLowerCase().includes(family)) {
    lines.delete("Familija procesora");
  }

  const present = (members: Readonly<Record<string, string>>) => [
    ...new Set(
      Object.entries(members)
        .filter(([key]) => specs[key] != null && isTruthyFlag(String(specs[key])))
        .map(([, name]) => name),
    ),
  ];
  const extra: Array<[string, string]> = [
    ...SPEC_GROUPS.map(([label, m]): [string, string] => [label, present(m).join(", ")]),
    ["Mogućnosti", present(SPEC_FEATURES).join(", ")] as [string, string],
  ].filter(([, value]) => value !== "");
  return [...[...lines].slice(0, MAX_LINES - extra.length), ...extra];
}

const LABELS = [
  ...SPEC_LABELS.map(([, label]) => label),
  ...SPEC_GROUPS.map(([label]) => label),
  "Mogućnosti",
];

/** Red koji je mogao napraviti samo renderSpecsBlock, u bilo kojem obliku. */
export function isSpecLine(line: string): boolean {
  // Ikonica, crtica ili tačka ispred naziva; svi nazivi počinju slovom.
  const text = line.replace(/^[^\p{L}]+/u, "");
  if (text.toLowerCase().startsWith(HEADING.toLowerCase())) return true;
  return LABELS.some(
    (label) => text.startsWith(`${label}: `) || text.startsWith(`${label} - `),
  );
}

/** HTML blok s naslovom i ikonicama; vrijednosti iz feeda su escapovane. */
export function renderSpecsBlock(
  specs: Record<string, unknown>,
  profileId: string,
  slug?: string | null,
): string {
  const { joiner } = getDescriptionShape(profileId);
  const lines = specLines(specs);
  if (lines.length === 0) return "";
  const colon = joiner === ": ";
  const rows = lines.map(
    ([label, value]) =>
      `${specIcon(label)} <b>${escapeHtml(label)}${colon ? ":" : ""}</b>${colon ? " " : joiner}${escapeHtml(value)}`,
  );
  return [`📋 <b>${specHeading(slug).toUpperCase()}</b><br>`, ...rows].join("<br>\n");
}
