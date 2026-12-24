import catalogJson from "@/lib/listings/olx-attribute-catalog.json";

/** Snimak OLX atributa i opcija po konačnoj OLX kategoriji (vidi scripts/build-olx-attribute-catalog.ts). */
export type CatalogAttribute = {
  id: number;
  name: string;
  /** select | checkbox | text | text-range; null kad OLX ne navodi tip. */
  inputType: string | null;
  type: string | null;
  required: boolean;
  options?: string[];
  /** Rezervna vrijednost; postoji za svaki obavezan atribut. */
  fallback?: string;
};

type Catalog = {
  source: string;
  defaults: Record<string, number>;
  excluded: string[];
  names: Record<string, string>;
  profiles: Record<string, CatalogAttribute[]>;
};

const catalog = catalogJson as unknown as Catalog;
const excluded = new Set(catalog.excluded);

export function getOlxAttributeProfile(
  olxCategoryId: number,
): CatalogAttribute[] | null {
  return catalog.profiles[String(olxCategoryId)] ?? null;
}

/** Predloženo rezervno odredište interne kategorije, i kad još nije uključena. */
export function getDefaultOlxCategoryId(slug: string): number | null {
  return catalog.defaults[slug] ?? null;
}

export function isExcludedCategory(slug: string): boolean {
  return excluded.has(slug);
}

export function getOlxCategoryName(olxCategoryId: number): string | null {
  return catalog.names[String(olxCategoryId)] ?? null;
}
