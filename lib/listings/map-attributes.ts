import type { SupabaseClient } from "@supabase/supabase-js";

import type { CatalogAttribute } from "@/lib/listings/attribute-catalog";
import type { ProductInput } from "@/lib/listings/product-facts";
import {
  resolveAttributes,
  type MappedValueReader,
  type ResolvedAttribute,
} from "@/lib/listings/resolve-attributes";
import {
  transformSpecValue,
  withDerivedSpecs,
} from "@/lib/listings/transform-spec";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

export type AttributeMappingRow = {
  spec_key: string;
  olx_attribute_id: number;
  required: boolean;
  fallback_value: string | null;
  attribute_value_mappings: Array<{
    feed_value: string;
    olx_value: string;
  }>;
};

export type MapAttributesInput = ProductInput & {
  /** Interna kategorija; za ručna mapiranja iz baze. */
  categoryId: string;
  /** Konačno OLX odredište artikla. */
  olxCategoryId: number;
};

function readMappedValue(
  row: AttributeMappingRow,
  specs: Record<string, unknown>,
): string | null {
  const raw = specs[row.spec_key];
  const feed = raw != null ? String(raw).trim() : "";
  if (!feed) return null;

  const values = new Map(
    (row.attribute_value_mappings ?? []).map((v) => [v.feed_value, v.olx_value]),
  );
  const direct = values.get(feed);
  if (direct) return direct;
  const transformed = transformSpecValue(row.spec_key, raw);
  if (!transformed) return null;
  return values.get(transformed) ?? transformed;
}

/** Atributi iz snimljenog profila; tabela iz baze dopunjava ono što kod ne pokriva. */
export function buildAttributes(
  input: Omit<MapAttributesInput, "categoryId">,
  mappings: AttributeMappingRow[],
): ResolvedAttribute[] {
  const specs = withDerivedSpecs(input.specs);
  const reader: MappedValueReader = (attr: CatalogAttribute) => {
    for (const row of mappings) {
      if (row.olx_attribute_id !== attr.id) continue;
      const value = readMappedValue(row, specs);
      if (value) return value;
    }
    return null;
  };

  const resolved = resolveAttributes(input.olxCategoryId, input, reader);
  if (resolved) return resolved;

  // Odredište bez snimljenog profila: šalje se samo ono što je ručno mapirano.
  return mappings.flatMap((row): ResolvedAttribute[] => {
    const value = readMappedValue(row, specs);
    const final = value ?? row.fallback_value;
    if (!final) return [];
    return [
      {
        id: row.olx_attribute_id,
        name: row.spec_key,
        required: row.required,
        value: final,
        quality: value ? "exact" : "fallback",
      },
    ];
  });
}

export async function mapProductAttributes(
  admin: Admin,
  input: MapAttributesInput,
): Promise<ResolvedAttribute[]> {
  const { data, error } = await admin
    .from("attribute_mappings")
    .select(
      `
      spec_key,
      olx_attribute_id,
      required,
      fallback_value,
      attribute_value_mappings (
        feed_value,
        olx_value
      )
    `,
    )
    .eq("category_id", input.categoryId);

  if (error) {
    throw new Error(`Učitavanje attribute_mappings nije uspjelo: ${error.message}`);
  }

  return buildAttributes(input, (data ?? []) as AttributeMappingRow[]);
}
