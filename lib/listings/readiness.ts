import { getOlxAttributeProfile } from "@/lib/listings/attribute-catalog";
import {
  buildAttributes,
  type AttributeMappingRow,
} from "@/lib/listings/map-attributes";
import type { ProductInput } from "@/lib/listings/product-facts";
import { resolveOlxCategory } from "@/lib/listings/resolve-category";

export type ReadinessStatus =
  | "READY"
  | "READY_APPROX"
  | "EXCLUDED"
  | "CANNOT_POST";

export type Readiness = {
  status: ReadinessStatus;
  olxCategoryId: number | null;
  /** Zašto nije READY; za CANNOT_POST samo razlozi iz odjeljka 10.2 plana. */
  reasons: string[];
};

export type ReadinessInput = ProductInput & {
  baseOlxCategoryId: number | null;
  mappings: AttributeMappingRow[];
  hasImage: boolean;
  hasOffer: boolean;
};

const QUALITY_LABEL = {
  nearest: "najbliža vrijednost",
  other: "Ostalo",
  fallback: "rezervna vrijednost",
} as const;

/** Da li artikal ima sve za oglas, nezavisno od profila. Ništa ne upisuje. */
export function assessReadiness(input: ReadinessInput): Readiness {
  const { olxCategoryId, excluded, approximate } = resolveOlxCategory(input);
  if (excluded) {
    return { status: "EXCLUDED", olxCategoryId, reasons: ["kategorija isključena"] };
  }

  const blockers: string[] = [];
  if (olxCategoryId == null) blockers.push("nema OLX odredišta");
  if (!input.hasImage) blockers.push("nema slike");
  if (!input.hasOffer) blockers.push("nema cijene ili ponude");
  if (olxCategoryId == null || blockers.length > 0) {
    return { status: "CANNOT_POST", olxCategoryId, reasons: blockers };
  }

  const reasons: string[] = [];
  if (approximate) reasons.push("podtip nije jasan");
  if (!getOlxAttributeProfile(olxCategoryId)) {
    reasons.push("atributi odredišta nisu pročitani");
  }
  for (const attr of buildAttributes({ ...input, olxCategoryId }, input.mappings)) {
    if (attr.required && attr.quality !== "exact") {
      reasons.push(`${attr.name}: ${QUALITY_LABEL[attr.quality]}`);
    }
  }
  return {
    status: reasons.length > 0 ? "READY_APPROX" : "READY",
    olxCategoryId,
    reasons,
  };
}
