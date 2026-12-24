import {
  getOlxAttributeProfile,
  type CatalogAttribute,
} from "@/lib/listings/attribute-catalog";
import {
  findOtherOption,
  toOlxValue,
  type AttributeQuality,
  type ResolvedValue,
} from "@/lib/listings/attribute-options";
import { getAttributeRule } from "@/lib/listings/attribute-rules";
import { ProductFacts, type ProductInput } from "@/lib/listings/product-facts";
import type { OlxListingAttribute } from "@/lib/olx/types";

export type ResolvedAttribute = {
  id: number;
  name: string;
  value: string;
  required: boolean;
  quality: AttributeQuality;
};

/** Vrijednost iz tabele attribute_mappings za atribut bez pravila u kodu. */
export type MappedValueReader = (attr: CatalogAttribute) => string | null;

function resolveOne(
  attr: CatalogAttribute,
  olxCategoryId: number,
  facts: ProductFacts,
  mapped?: MappedValueReader,
): ResolvedValue | null {
  const rule = getAttributeRule(olxCategoryId, attr.id);
  if (rule) return toOlxValue(attr, rule(facts));
  const raw = mapped?.(attr);
  if (!raw) return null;
  if (attr.inputType === "checkbox") {
    return raw === "1" ? { value: "1", quality: "exact" } : null;
  }
  return toOlxValue(attr, raw);
}

/**
 * Atributi za konačnu OLX kategoriju. Nikad ne baca grešku zbog podatka koji
 * nedostaje: obavezan atribut dobija "Ostalo" ili rezervnu vrijednost, a
 * nepoznat neobavezni se izostavlja. Vraća null kad profil nije snimljen.
 */
export function resolveAttributes(
  olxCategoryId: number,
  product: ProductInput,
  mapped?: MappedValueReader,
): ResolvedAttribute[] | null {
  const profile = getOlxAttributeProfile(olxCategoryId);
  if (!profile) return null;

  const facts = new ProductFacts(product);
  const out: ResolvedAttribute[] = [];
  for (const attr of profile) {
    let hit = resolveOne(attr, olxCategoryId, facts, mapped);
    if (!hit && attr.required) {
      const other = attr.options ? findOtherOption(attr.options) : null;
      const value = other ?? attr.fallback;
      if (value) hit = { value, quality: other ? "other" : "fallback" };
    }
    if (hit) {
      out.push({ id: attr.id, name: attr.name, required: attr.required, ...hit });
    }
  }
  return out;
}

/**
 * Najmanji skup za ponovni pokušaj kad OLX odbije atribute: samo obavezni, s
 * "Ostalo"; bez te opcije sigurna vrijednost iz pravila ili rezerva.
 */
export function safeAttributes(
  olxCategoryId: number,
  product: ProductInput,
): OlxListingAttribute[] {
  return (resolveAttributes(olxCategoryId, product) ?? [])
    .filter((a) => a.required)
    .map((a) => {
      const attr = getOlxAttributeProfile(olxCategoryId)?.find(
        (x) => x.id === a.id,
      );
      const other = attr?.options ? findOtherOption(attr.options) : null;
      const keep = attr?.options != null && a.quality === "exact";
      return { id: a.id, value: other ?? (keep ? a.value : (attr?.fallback ?? a.value)) };
    });
}
