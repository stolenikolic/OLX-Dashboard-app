import {
  getDefaultOlxCategoryId,
  isExcludedCategory,
} from "@/lib/listings/attribute-catalog";
import { ProductFacts, type ProductInput } from "@/lib/listings/product-facts";

/**
 * Jedini izvor konačne OLX kategorije artikla.
 *
 * `categories.olx_category_id` znači "interna kategorija je uključena" i
 * istovremeno je njeno rezervno odredište. Za široke grupe pravila ispod
 * mogu izabrati drugo odredište za pojedini artikal.
 */
export type ResolvedCategory = {
  olxCategoryId: number | null;
  /** Kategorija ima upisan OLX ID u bazi, pa artikli iz nje smiju na objavu. */
  mapped: boolean;
  /** Izričito isključena kategorija (serveri). */
  excluded: boolean;
  /** Podtip nije jasan, pa artikal ide na rezervno odredište. */
  approximate: boolean;
};

export type CategoryInput = ProductInput & {
  /** categories.olx_category_id iz baze. */
  baseOlxCategoryId: number | null;
};

/** Broj = prepoznat podtip, null = nije jasno (rezervno odredište). */
type SplitRule = (f: ProductFacts) => number | null;

const hasDock = (f: ProductFacts) => /\bdock(ing)?\b/.test(f.t);

const PHOTO_BY_TYPE: Record<string, number> = {
  filter: 1070,
  stativ: 1073,
  blic: 1069,
  "senilo objektiva": 1071,
};

const COMPUTER_ACCESSORIES =
  /štampač|kućište|gaming|web-kamera|digitalna tabla|ups|napajanje|mrežno skladište|grafička|mini računar|skener|memorija/i;

const SPLIT_RULES: Record<string, SplitRule> = {
  "barebone-sistemi": (f) => {
    const memory = f.titleMemory("ram");
    return memory.ram && memory.storage ? 38 : 894;
  },
  "mini-racunari": (f) => {
    if (/raspberry|\bpi [345]\b|\bkit\b/.test(f.t)) return 894;
    const memory = f.titleMemory("ram");
    return memory.ram && memory.storage ? 38 : null;
  },
  "baterije-i-punjaci": (f) => {
    if (/laptop|notebook|thinkpad|macbook/.test(f.t)) return 2326;
    if (/\b(np-?fw?|lp-?e|en-?el)\d|gopro|\bcamera\b/.test(f.t)) {
      return /charger/.test(f.t) ? 2143 : 2156;
    }
    return 2575;
  },
  "cetke-i-stajleri-za-kosu": (f) => {
    if (/straighten/.test(f.t)) return 1400;
    if (/curl/.test(f.t)) return 2669;
    if (/hair ?dryer/.test(f.t)) return 1401;
    return /brush|hot air|air ?style|styler/.test(f.t) ? 1402 : null;
  },
  dodaci: (f) => {
    const type = f.str("misc_accessory_type");
    if (!type) return null;
    return COMPUTER_ACCESSORIES.test(type) ? 894 : 250;
  },
  "foto-i-video-pribor": (f) => {
    const type = f.str("photo_accessory_type")?.toLowerCase();
    if (!type) {
      if (/\bfilters?\b/.test(f.t)) return 1070;
      if (/\b(tripod|monopod)\b/.test(f.t)) return 1073;
      if (/\b(battery|akku)\b/.test(f.t) && !/charger/.test(f.t)) return 2156;
      return null;
    }
    if (PHOTO_BY_TYPE[type]) return PHOTO_BY_TYPE[type];
    if (type === "objektiv") {
      return /microscope|mikroszk|smartphone|okostelefon|switchblade/.test(f.t)
        ? 1077
        : 1072;
    }
    if (type.startsWith("baterije")) {
      return /charger|töltő/.test(f.t) ? 2143 : 2156;
    }
    if (type.startsWith("studijska")) {
      const light = /\bled\b|\blight\b|lamp|lámpa/.test(f.t);
      return light && !/light stand|softbox|diffuser|umbrella/.test(f.t)
        ? 1075
        : 1077;
    }
    return 1077;
  },
  "kvm-i-usb-preklopnici": (f) => {
    if (/\bkvm\b/.test(f.t)) return 894;
    return /\busb\b/.test(f.t) && /hub|switch|shar/.test(f.t) ? 1516 : null;
  },
  "memorija-i-diskovi": (f) =>
    /\bhdd\b|hard ?d(isk|rive)|3\.5"|7200/.test(f.t) ||
    (/\bwd\b/.test(f.t) && !/sd/.test(f.t))
      ? 1681
      : 271,
  mikrofoni: (f) => {
    if (/gam(er|ing)/.test(f.t)) return 1875;
    if (/shotgun|on-camera|videomic|\bcamera\b|lavalier|clip-?on/.test(f.t)) {
      return 1076;
    }
    return 1229;
  },
  "mrezni-kablovi-i-konektori": (f) => {
    const type = f.str("network_component_type");
    if (!type) {
      return /\b(patch|connecting|bulk|installation) cable\b/.test(f.t) ? 196 : null;
    }
    const length = f.num("length");
    const cable = /kabel/i.test(type) && (length == null || length > 60);
    return cable ? 196 : 198;
  },
  "nastavci-za-elektricne-cetkice": (f) =>
    /flosser|irrigator|water ?jet|nozzle|jet tip/.test(f.t) ? 1412 : 1409,
  "pribor-za-laptop": (f) => {
    const type = f.str("laptop_accessory_type")?.toLowerCase() ?? "";
    if (/\block\b/.test(f.t)) return 894;
    if (type.startsWith("punjač")) return 1874;
    if (type.startsWith("baterija")) return 2326;
    if (type.startsWith("torba")) return 1493;
    if (type.startsWith("hladnjak") || /\bcooler\b|cooling pad/.test(f.t)) {
      return 152;
    }
    if (type.startsWith("stalak")) return 2610;
    if (type.startsWith("proširenje")) return hasDock(f) ? 2595 : 1516;
    if (type) return 894;

    if (/filter|privacy|protector|\bskin\b/.test(f.t)) return 894;
    if (hasDock(f)) return 2595;
    if (/\bhub\b|multiport|\d+[- ]?in[- ]?1\b/.test(f.t)) return 1516;
    if (/charger|power adapter|ac adapter|laptop adapter/.test(f.t)) return 1874;
    if (/\bbattery\b|\bakku\b/.test(f.t)) return 2326;
    if (/\bbag\b|sleeve|backpack|briefcase/.test(f.t)) return 1493;
    if (/cooling/.test(f.t)) return 152;
    if (/\bstand\b|riser/.test(f.t)) return 2610;
    return null;
  },
  "racunarski-kablovi-i-adapteri": (f) => {
    const length = f.num("length");
    const adapter = /adapter|converter|coupler|splitter|gender changer/.test(f.t);
    // "Adapter 2m" je kabl s različitim krajevima.
    return adapter && (length == null || length < 500) ? 151 : 156;
  },
  slusalice: (f) =>
    /\bstudio headphones?\b|hi-?fi|\bdj headphones?\b|monitor(ing)? headphones?/.test(f.t)
      ? 1235
      : 1499,
  "usb-adapteri": (f) => {
    const network =
      f.num("wifi_max_speed") != null ||
      f.num("number_of_lan_ports") != null ||
      /wi-?fi|wlan|wireless|\butp\b|\blan\b|rj-?45|ethernet|\d ?gbe\b/.test(f.t);
    return network ? 193 : 151;
  },
  "usb-hubovi-i-docking-stanice": (f) => (hasDock(f) ? 2595 : 1516),
};

export const SPLIT_CATEGORY_SLUGS: readonly string[] = Object.keys(SPLIT_RULES);

export function resolveOlxCategory(input: CategoryInput): ResolvedCategory {
  const base = input.baseOlxCategoryId;
  const mapped = base != null;
  if (isExcludedCategory(input.slug)) {
    return { olxCategoryId: base, mapped, excluded: true, approximate: false };
  }

  const split = SPLIT_RULES[input.slug];
  const hit = split?.(new ProductFacts(input)) ?? null;
  return {
    olxCategoryId: hit ?? base ?? getDefaultOlxCategoryId(input.slug),
    mapped,
    excluded: false,
    approximate: split != null && hit == null,
  };
}

/** Samo ovi ključevi iz specs utiču na odabir kategorije. */
const CATEGORY_SPEC_KEYS = [
  "misc_accessory_type",
  "photo_accessory_type",
  "network_component_type",
  "laptop_accessory_type",
  "length",
  "wifi_max_speed",
  "number_of_lan_ports",
] as const;

/**
 * Kolone tabele products za resolver, bez cijelog specs JSON-a. Lista je
 * napisana doslovno da Supabase tipovi mogu pročitati upit.
 */
export const PRODUCT_CATEGORY_SELECT = `
  title,
  category_slug,
  misc_accessory_type:specs->>misc_accessory_type,
  photo_accessory_type:specs->>photo_accessory_type,
  network_component_type:specs->>network_component_type,
  laptop_accessory_type:specs->>laptop_accessory_type,
  length:specs->>length,
  wifi_max_speed:specs->>wifi_max_speed,
  number_of_lan_ports:specs->>number_of_lan_ports,
  categories (
    internal_slug,
    olx_category_id
  )
` as const;

export type ProductCategoryRow = {
  title: string;
  category_slug?: string | null;
  specs?: unknown;
  categories: {
    internal_slug?: string | null;
    olx_category_id: number | null;
  } | null;
} & Partial<Record<(typeof CATEGORY_SPEC_KEYS)[number], unknown>>;

/** Isto pravilo za red iz baze: cijeli specs ili PRODUCT_CATEGORY_SELECT. */
export function resolveProductCategory(row: ProductCategoryRow): ResolvedCategory {
  const base = row.categories?.olx_category_id;
  const specs =
    row.specs ?? Object.fromEntries(CATEGORY_SPEC_KEYS.map((k) => [k, row[k]]));
  return resolveOlxCategory({
    slug: row.categories?.internal_slug ?? row.category_slug ?? "",
    title: row.title,
    specs: specs as Record<string, unknown>,
    baseOlxCategoryId: base != null ? Number(base) : null,
  });
}
