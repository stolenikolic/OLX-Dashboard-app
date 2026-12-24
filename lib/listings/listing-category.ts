import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

let columnMissing = false;

/** Postgres 42703 i PostgREST PGRST204: kolona još nije dodana migracijom. */
function isMissingColumn(code: string | undefined): boolean {
  return code === "42703" || code === "PGRST204";
}

/**
 * Pamti kategoriju u kojoj oglas stvarno stoji na OLX-u. Zaseban upis, da
 * objava i uvoz rade i prije migracije 0025; greška nikad ne ruši posao.
 */
export async function saveListingOlxCategory(
  admin: Admin,
  profileId: string,
  productId: string,
  olxCategoryId: number,
): Promise<void> {
  if (columnMissing || !(olxCategoryId > 0)) return;
  const { error } = await admin
    .from("listings")
    .update({ olx_category_id: olxCategoryId })
    .eq("profile_id", profileId)
    .eq("product_id", productId);
  if (!error) return;
  if (isMissingColumn(error.code)) columnMissing = true;
  console.warn(`OLX kategorija oglasa nije sačuvana: ${error.message}`);
}
