import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllUserListings } from "@/lib/listings/fetch-user-listings";
import {
  buildTitleIndex,
  findProductForOlxListing,
  type TitleMatchProduct,
} from "@/lib/listings/match-title";
import { saveListingOlxCategory } from "@/lib/listings/listing-category";
import {
  PRODUCT_CATEGORY_SELECT,
  resolveProductCategory,
  type ProductCategoryRow,
} from "@/lib/listings/resolve-category";
import type { OlxClient } from "@/lib/olx/client";
import { loadPacingForProfile } from "@/lib/workers/job-pacing";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

/**
 * Artikal iz grupe s više odredišta može imati stari oglas na rezervnom i novi
 * na riješenom odredištu. Kategorija bez OLX ID-ja u bazi se ne uparuje.
 */
export function matchableOlxCategoryIds(row: ProductCategoryRow): number[] {
  const { olxCategoryId, mapped } = resolveProductCategory(row);
  if (!mapped) return [];
  const ids = [olxCategoryId, Number(row.categories?.olx_category_id)];
  return [...new Set(ids.filter((id): id is number => id != null))];
}

export type ImportFromOlxResult = {
  olxTotal: number;
  matched: number;
  inserted: number;
  updated: number;
  skipped: number;
  unmatched: number;
};

const PAGE_SIZE = 1000;

async function loadProductsForMatching(admin: Admin): Promise<TitleMatchProduct[]> {
  const products: TitleMatchProduct[] = [];
  let from = 0;

  for (;;) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await admin
      .from("products")
      .select(
        `
        id,
        feed_uuid,
        ${PRODUCT_CATEGORY_SELECT}
      `,
      )
      .eq("in_feed", true)
      .order("id", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(
        `Učitavanje proizvoda za import nije uspjelo: ${error.message}`,
      );
    }

    const rows = (data ?? []) as unknown as Array<
      ProductCategoryRow & { id: string; feed_uuid: string }
    >;
    for (const row of rows) {
      products.push({
        id: row.id,
        feed_uuid: row.feed_uuid,
        title: row.title,
        olxCategoryIds: matchableOlxCategoryIds(row),
      });
    }

    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return products;
}

async function loadExistingListingMaps(
  admin: Admin,
  profileId: string,
): Promise<{
  byProduct: Map<string | null, number | null>;
  byOlxId: Set<number>;
}> {
  const byProduct = new Map<string | null, number | null>();
  const byOlxId = new Set<number>();
  let from = 0;

  for (;;) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await admin
      .from("listings")
      .select("product_id, olx_listing_id")
      .eq("profile_id", profileId)
      .order("id", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(
        `Učitavanje postojećih listings nije uspjelo: ${error.message}`,
      );
    }

    const rows = data ?? [];
    for (const row of rows) {
      byProduct.set(row.product_id, row.olx_listing_id);
      if (row.olx_listing_id != null) byOlxId.add(row.olx_listing_id);
    }

    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return { byProduct, byOlxId };
}

export async function importListingsFromOlx(
  admin: Admin,
  client: OlxClient,
  profileId: string,
  username: string,
): Promise<ImportFromOlxResult> {
  const products = await loadProductsForMatching(admin);
  const { index, byCategory } = buildTitleIndex(products);
  const mappedCategories = [...byCategory.keys()].sort((a, b) => a - b);

  if (mappedCategories.length === 0) {
    console.log("Nema mapiranih OLX kategorija — import preskočen.");
    return {
      olxTotal: 0,
      matched: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      unmatched: 0,
    };
  }

  console.log(
    `Import samo mapiranih kategorija: ${mappedCategories.join(", ")}`,
  );

  const { byProduct, byOlxId } = await loadExistingListingMaps(
    admin,
    profileId,
  );

  let matched = 0;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let unmatched = 0;

  const pendingProductIds = new Set(
    products
      .filter((p) => p.olxCategoryIds.length > 0)
      .map((p) => p.id)
      .filter((id) => !byProduct.has(id)),
  );

  console.log(
    `Proizvoda bez zapisa u listings: ${pendingProductIds.size} (mapirane kategorije)`,
  );

  const pacing = await loadPacingForProfile(admin, profileId, "import_listings");
  const olxListings = await fetchAllUserListings(client, username, profileId, pacing);
  const olxTotal = olxListings.size;

  for (const olx of olxListings.values()) {
    if (byOlxId.has(olx.id)) {
      skipped++;
      continue;
    }

    const product = findProductForOlxListing(
      index,
      olx.title,
      olx.category_id,
      byCategory,
    );

    if (!product || product.olxCategoryIds.length === 0) {
      unmatched++;
      continue;
    }

    matched++;

    const existingOlxId = byProduct.get(product.id);
    if (existingOlxId === olx.id) {
      skipped++;
      pendingProductIds.delete(product.id);
      continue;
    }

    // Ne diraj last_published_at — to je samo za stvarni worker publish
    // (inače import napuhava "posted today" brojač).
    const { error } = await admin.from("listings").upsert(
      {
        profile_id: profileId,
        product_id: product.id,
        feed_uuid: product.feed_uuid,
        olx_listing_id: olx.id,
        status: olx.status === "active" ? "active" : "draft",
        posted_price: olx.price,
        error: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "profile_id,product_id" },
    );

    if (error) {
      skipped++;
      continue;
    }

    await saveListingOlxCategory(admin, profileId, product.id, olx.category_id);
    byProduct.set(product.id, olx.id);
    byOlxId.add(olx.id);
    pendingProductIds.delete(product.id);
    if (existingOlxId == null) inserted++;
    else updated++;
  }

  console.log(
    `Import gotov: matched=${matched}, novi=${inserted}, preostalo=${pendingProductIds.size}`,
  );

  return {
    olxTotal,
    matched,
    inserted,
    updated,
    skipped,
    unmatched,
  };
}
