import type { SupabaseClient } from "@supabase/supabase-js";

import { saveListingOlxCategory } from "@/lib/listings/listing-category";
import { resolveProductCategory } from "@/lib/listings/resolve-category";
import { safeAttributes } from "@/lib/listings/resolve-attributes";
import { submitListing } from "@/lib/listings/submit-listing";
import { buildListingPayload } from "@/lib/listings/build-payload";
import {
  fetchImageBuffer,
  filenameForProfile,
  transformForProfile,
} from "@/lib/listings/image-transform";
import { mapProductAttributes } from "@/lib/listings/map-attributes";
import { calculateProductPrice } from "@/lib/pricing/context";
import { OlxClient } from "@/lib/olx/client";
import type { CreateListingPayload, OlxListingImage } from "@/lib/olx/types";
import { appendJobLog } from "@/lib/workers/job-log";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

export type PostListingOptions = {
  profileId: string;
  productId: string;
  client: OlxClient;
  dryRun?: boolean;
  /** Samo uz dryRun: sadržaj i za artikal koji već ima oglas. */
  ignoreExisting?: boolean;
  jobRunId?: string;
};

export type PostListingResult =
  | {
      ok: true;
      dryRun: true;
      payload: CreateListingPayload;
      price: number;
      title: string;
    }
  | {
      ok: true;
      dryRun: false;
      olxListingId: number;
      price: number;
      listingRowId: string;
      title: string;
    }
  | { ok: false; reason: "already_posted"; olxListingId?: number | null };

async function uploadListingImageWithFallback(
  client: OlxClient,
  admin: Admin,
  input: {
    listingId: number;
    imageUrl: string;
    profileId: string;
    productId: string;
    jobRunId?: string;
  },
): Promise<OlxListingImage[]> {
  try {
    const raw = await fetchImageBuffer(input.imageUrl);
    const transformed = await transformForProfile(raw, input.profileId);
    const filename = filenameForProfile(input.profileId, input.productId);
    return await client.uploadListingImageBinary(
      input.listingId,
      transformed,
      filename,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `Multipart upload nije uspio, fallback na image_url: ${message}`,
    );
    if (input.jobRunId) {
      await appendJobLog(admin, input.jobRunId, {
        level: "warn",
        message: `Multipart slika nije uspjela, fallback na image_url (#${input.listingId})`,
        context: { error: message, listingId: input.listingId },
      });
    }
    return client.uploadListingImage(input.listingId, input.imageUrl);
  }
}

export async function loadProductForListing(admin: Admin, productId: string) {
  const { data, error } = await admin
    .from("products")
    .select(
      `
      id,
      feed_uuid,
      title,
      main_image_url,
      specs,
      category_id,
      category_slug,
      categories (
        id,
        olx_category_id,
        internal_slug
      )
    `,
    )
    .eq("id", productId)
    .single();

  if (error || !data) {
    throw new Error(`Proizvod ${productId} nije pronađen.`);
  }

  const cat = data.categories;
  if (!cat?.olx_category_id) {
    throw new Error(
      `Kategorija "${cat?.internal_slug ?? data.category_id}" nema mapiran olx_category_id.`,
    );
  }

  const target = resolveProductCategory(data);
  if (target.excluded || target.olxCategoryId == null) {
    throw new Error(`Kategorija "${cat.internal_slug}" je isključena iz objave.`);
  }

  if (!data.main_image_url) {
    throw new Error(`Proizvod "${data.title}" nema main_image_url.`);
  }

  return {
    id: data.id,
    feedUuid: data.feed_uuid,
    title: data.title,
    mainImageUrl: data.main_image_url,
    specs: (data.specs ?? {}) as Record<string, unknown>,
    categoryId: cat.id,
    slug: cat.internal_slug,
    olxCategoryId: target.olxCategoryId,
  };
}

export async function checkExistingListing(
  admin: Admin,
  profileId: string,
  productId: string,
): Promise<{ exists: boolean; olxListingId?: number | null; status?: string }> {
  const { data } = await admin
    .from("listings")
    .select("olx_listing_id, status")
    .eq("profile_id", profileId)
    .eq("product_id", productId)
    .maybeSingle();

  if (!data) return { exists: false };
  return {
    exists: true,
    olxListingId: data.olx_listing_id,
    status: data.status,
  };
}

export async function postProductListing(
  admin: Admin,
  options: PostListingOptions,
): Promise<PostListingResult> {
  const { profileId, productId, client, dryRun = false } = options;

  const { data: existingRow } = await admin
    .from("listings")
    .select("olx_listing_id, status, manual_price")
    .eq("profile_id", profileId)
    .eq("product_id", productId)
    .maybeSingle();

  if (
    !(dryRun && options.ignoreExisting) &&
    existingRow &&
    existingRow.status !== "failed" &&
    existingRow.status !== "draft"
  ) {
    return {
      ok: false,
      reason: "already_posted",
      olxListingId: existingRow.olx_listing_id,
    };
  }

  const product = await loadProductForListing(admin, productId);

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("description_template")
    .eq("id", profileId)
    .single();

  if (profileError || !profile) {
    throw new Error(`Profil ${profileId} nije pronađen.`);
  }

  const attributes = await mapProductAttributes(admin, product);

  const pricing = await calculateProductPrice(admin, profileId, productId, {
    applyVariance: true,
  });

  const finalPrice =
    existingRow?.manual_price != null
      ? Math.round(Number(existingRow.manual_price))
      : pricing.finalPrice;

  const payload = buildListingPayload({
    profileId,
    title: product.title,
    slug: product.slug,
    olxCategoryId: product.olxCategoryId,
    price: finalPrice,
    descriptionTemplate: profile.description_template,
    specs: product.specs,
    attributes: attributes.map(({ id, value }) => ({ id, value })),
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      payload,
      price: finalPrice,
      title: product.title,
    };
  }

  const submitted = await submitListing(client, {
    existingListingId: existingRow?.olx_listing_id ?? null,
    payload,
    safeAttributes: safeAttributes(product.olxCategoryId, product),
    onNotice: async (message, context) => {
      console.warn(message);
      if (!options.jobRunId) return;
      await appendJobLog(admin, options.jobRunId, {
        level: "warn",
        message: `${message} (${product.title})`,
        context: { productId, ...context },
      });
    },
  });
  const olxListingId = submitted.id;

  // Zapis prije slike i objave: ako se posao ugasi usred oglasa, sljedeći put se
  // nastavlja isti oglas umjesto da ostane nepoznat ili se objavi dvaput.
  const { error: pendingError } = await admin.from("listings").upsert(
    {
      profile_id: profileId,
      product_id: productId,
      feed_uuid: product.feedUuid,
      olx_listing_id: olxListingId,
      status: "failed",
      error: "Objava nije dovršena.",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "profile_id,product_id" },
  );
  if (pendingError) {
    console.warn(`Zapis prije objave nije uspio: ${pendingError.message}`);
  }

  try {
    if (!submitted.hasImages) {
      const images = await uploadListingImageWithFallback(client, admin, {
        listingId: olxListingId,
        imageUrl: product.mainImageUrl,
        profileId,
        productId,
        jobRunId: options.jobRunId,
      });
      const main = images.find((i) => i.main) ?? images[0];
      if (main && !main.main) {
        await client.setMainImage(olxListingId, main.id);
      }
    }

    if (!submitted.published) await submitted.publish();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin.from("listings").upsert(
      {
        profile_id: profileId,
        product_id: productId,
        feed_uuid: product.feedUuid,
        olx_listing_id: olxListingId,
        status: "failed",
        posted_price: finalPrice,
        price_origin: pricing.origin,
        was_import: pricing.wasImport,
        manual_price: existingRow?.manual_price ?? null,
        error: message,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "profile_id,product_id" },
    );
    throw err;
  }

  const { data: row, error: insertError } = await admin
    .from("listings")
    .upsert(
      {
        profile_id: profileId,
        product_id: productId,
        feed_uuid: product.feedUuid,
        olx_listing_id: olxListingId,
        status: "active",
        posted_price: finalPrice,
        price_origin: pricing.origin,
        was_import: pricing.wasImport,
        manual_price: existingRow?.manual_price ?? null,
        last_published_at: new Date().toISOString(),
        // Nov oglas već ima trenutni opis i atribute; refresh-content ga preskače.
        content_synced_at: new Date().toISOString(),
        error: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "profile_id,product_id" },
    )
    .select("id")
    .single();

  if (insertError || !row) {
    throw new Error(
      `OLX oglas #${olxListingId} objavljen, ali zapis u listings nije uspio: ${insertError?.message}`,
    );
  }

  await saveListingOlxCategory(
    admin,
    profileId,
    productId,
    product.olxCategoryId,
  );

  return {
    ok: true,
    dryRun: false,
    olxListingId,
    price: finalPrice,
    listingRowId: row.id,
    title: product.title,
  };
}
