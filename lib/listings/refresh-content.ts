import type { SupabaseClient } from "@supabase/supabase-js";

import { renderDescription } from "@/lib/listings/description";
import { isSpecLine } from "@/lib/listings/description-shape";
import { mapProductAttributes } from "@/lib/listings/map-attributes";
import type { ResolvedAttribute } from "@/lib/listings/resolve-attributes";
import { randomDelayMs, sleep } from "@/lib/listings/post-queue";
import { isPayloadRejection } from "@/lib/listings/submit-listing";
import { OlxApiError, formatOlxError, type OlxClient } from "@/lib/olx/client";
import {
  handleOlxAuthFailure,
  isAuthFailure,
  isFinishedListingError,
} from "@/lib/olx/suspension";
import type {
  OlxListingAttribute,
  OlxListingDetail,
  UpdateListingPayload,
} from "@/lib/olx/types";
import { getPacing } from "@/lib/workers/job-pacing";
import { createClientForProfile, loadProfileForWorker } from "@/lib/workers/profile";
import { isShutdownRequested } from "@/lib/workers/shutdown";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

const PAGE_SIZE = 500;

export type RefreshContentOptions = {
  profileId: string;
  maxListings: number;
  timeBudgetMs: number;
  dryRun?: boolean;
};

export type RefreshContentResult = {
  scanned: number;
  updated: number;
  /** Opis je ručno mijenjan: ostaje kakav jeste, dopunjeni su samo atributi. */
  manual: number;
  /** OLX je odbio nove atribute; dopunjen je samo opis. */
  attributesRejected: number;
  gone: number;
  failed: number;
};

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Tekst bez HTML-a, oznaka za podebljanje i razmaka, za poređenje opisa. */
export function plainText(html: string): string {
  return stripHtml(html)
    .replace(/[\s*]+/g, "")
    .toLowerCase();
}

/**
 * GET /listings/:id vraća opis u `additional.description`. Null znači da opis
 * nije pročitan, pa se ne smije ni mijenjati.
 */
export function readDescription(listing: OlxListingDetail): string | null {
  const additional = listing.additional;
  if (additional && typeof additional === "object" && "description" in additional) {
    return additional.description == null ? "" : String(additional.description);
  }
  return typeof listing.description === "string" ? listing.description : null;
}

function readAttributes(listing: OlxListingDetail): OlxListingAttribute[] {
  if (!Array.isArray(listing.attributes)) return [];
  return listing.attributes.flatMap((a: { id?: unknown; value?: unknown }) =>
    typeof a?.id === "number" && a.value != null && String(a.value) !== ""
      ? [{ id: a.id, value: String(a.value) }]
      : [],
  );
}

/**
 * Na ručno uređenom oglasu podatak iz feeda ispravlja vrijednost, ali rezerva
 * ("Ostalo") ne briše ono što već piše, a ostali atributi ostaju.
 */
export function mergeAttributes(
  current: OlxListingAttribute[],
  resolved: Array<Pick<ResolvedAttribute, "id" | "value" | "quality">>,
  manual: boolean,
): OlxListingAttribute[] {
  const next = new Map(resolved.map((a) => [a.id, a.value]));
  if (manual) {
    const fallbacks = new Set(
      resolved
        .filter((a) => a.quality === "fallback" || a.quality === "other")
        .map((a) => a.id),
    );
    for (const a of current) {
      if (!next.has(a.id) || fallbacks.has(a.id)) next.set(a.id, a.value);
    }
  }
  return [...next].map(([id, value]) => ({ id, value }));
}

/**
 * Opis se smije zamijeniti samo ako ga je napravio sistem: prazan je, jednak
 * novom, ili ispred šablona profila ima samo naziv i redove specifikacija.
 */
export function canReplaceDescription(
  current: string,
  template: string | null,
  next: string,
  titles: string[] = [],
): boolean {
  const text = plainText(current);
  if (text === "" || text === plainText(next)) return true;

  const generated = plainText((template ?? "").replace(/\{\{(title|specs)\}\}/g, ""));
  const names = new Set(titles.map(plainText));
  const lines = current.split(/<br\s*\/?>|<\/p>|\n/i).map(stripHtml);
  for (let i = 0; i <= lines.length; i++) {
    if (plainText(lines.slice(i).join("")) === generated) return true;
    const line = lines[i] ?? "";
    if (plainText(line) !== "" && !names.has(plainText(line)) && !isSpecLine(line)) {
      return false;
    }
  }
  return false;
}

type ContentRow = {
  id: string;
  olx_listing_id: number;
  products: {
    title: string;
    specs: unknown;
    category_id: string | null;
    categories: { internal_slug: string } | null;
  };
};

async function loadBatch(
  admin: Admin,
  profileId: string,
  limit: number,
): Promise<ContentRow[]> {
  const rows: ContentRow[] = [];
  while (rows.length < limit) {
    const from = rows.length;
    const size = Math.min(PAGE_SIZE, limit - from);
    const { data, error } = await admin
      .from("listings")
      .select(
        "id, olx_listing_id, products!inner(title, specs, category_id, in_feed, categories(internal_slug))",
      )
      .eq("profile_id", profileId)
      .eq("status", "active")
      .not("olx_listing_id", "is", null)
      .is("content_synced_at", null)
      .eq("products.in_feed", true)
      // Najnoviji oglasi prvi: njih kupci sada vide.
      .order("last_published_at", { ascending: false, nullsFirst: false })
      .order("id")
      .range(from, from + size - 1);
    if (error) {
      throw new Error(`Čitanje oglasa za dopunu nije uspjelo: ${error.message}`);
    }
    rows.push(...(data as unknown as ContentRow[]));
    if (data.length < size) break;
  }
  return rows;
}

async function send(
  client: OlxClient,
  id: number,
  payload: UpdateListingPayload,
): Promise<"all" | "description"> {
  try {
    await client.updateListing(id, payload);
    return "all";
  } catch (err) {
    if (!isPayloadRejection(err) || payload.description == null) throw err;
    await client.updateListing(id, { description: payload.description });
    return "description";
  }
}

/**
 * Dopunjava opis i atribute postojećih oglasa, svaki jednom. Ne mijenja cijenu,
 * naslov ni kategoriju i ne pravi nove oglase.
 */
export async function runRefreshContentWorker(
  admin: Admin,
  options: RefreshContentOptions,
): Promise<RefreshContentResult> {
  const { profileId, dryRun = false } = options;
  const profile = await loadProfileForWorker(admin, profileId, {
    job: "refresh_listings",
  });
  const { data: settings, error } = await admin
    .from("profiles")
    .select("description_template")
    .eq("id", profileId)
    .single();
  if (error) throw new Error(`Čitanje šablona nije uspjelo: ${error.message}`);
  const template = settings.description_template;

  const rows = await loadBatch(admin, profileId, options.maxListings);
  const client = await createClientForProfile(admin, profile);
  const pacing = getPacing(profile, "refresh_prices");
  const deadline = Date.now() + options.timeBudgetMs;
  const result: RefreshContentResult = {
    scanned: 0,
    updated: 0,
    manual: 0,
    attributesRejected: 0,
    gone: 0,
    failed: 0,
  };
  console.log(`Oglasa u ovom pokretanju: ${rows.length}`);

  for (const row of rows) {
    if (isShutdownRequested() || Date.now() >= deadline) break;
    result.scanned++;
    const { title, categories, category_id: categoryId } = row.products;
    const specs = (row.products.specs ?? {}) as Record<string, unknown>;
    let done: { olx_category_id?: number } | null = null;

    try {
      const current = await client.getListing(row.olx_listing_id);
      // Atributi moraju odgovarati kategoriji u kojoj oglas stvarno stoji.
      const olxCategoryId = Number(current.category_id);
      const known = Number.isInteger(olxCategoryId) && olxCategoryId > 0;
      const description = renderDescription(
        template,
        title,
        specs,
        profileId,
        categories?.internal_slug,
      );
      const currentDescription = readDescription(current);
      const replace =
        currentDescription != null &&
        canReplaceDescription(currentDescription, template, description, [
          title,
          current.title,
        ]);
      const resolved =
        known && categoryId && categories
          ? await mapProductAttributes(admin, {
              categoryId,
              olxCategoryId,
              slug: categories.internal_slug,
              title,
              specs,
            })
          : [];
      const attributes = mergeAttributes(readAttributes(current), resolved, !replace);
      const payload: UpdateListingPayload = {
        ...(replace ? { description } : {}),
        ...(resolved.length > 0 ? { attributes } : {}),
      };

      if (!replace) result.manual++;
      if (dryRun) {
        console.log(`[dry-run] #${row.olx_listing_id} ${JSON.stringify(payload).slice(0, 300)}`);
      } else if (Object.keys(payload).length > 0) {
        const sent = await send(client, row.olx_listing_id, payload);
        if (sent === "description") result.attributesRejected++;
        result.updated++;
      }
      done = known ? { olx_category_id: olxCategoryId } : {};
    } catch (err) {
      const missing =
        isFinishedListingError(err) ||
        (err instanceof OlxApiError && [404, 410].includes(err.status));
      if (missing || isPayloadRejection(err)) {
        // Ponavljanje ne bi pomoglo; oglas ostaje kakav jeste.
        if (missing) result.gone++;
        else result.failed++;
        done = {};
      } else {
        result.failed++;
        if (isAuthFailure(err)) {
          await handleOlxAuthFailure(admin, profileId, profile.name, err);
          throw err;
        }
      }
      console.error(`#${row.olx_listing_id}: ${formatOlxError(err).slice(0, 300)}`);
    }

    if (done && !dryRun) {
      const { error: saveError } = await admin
        .from("listings")
        .update({ ...done, content_synced_at: new Date().toISOString() })
        .eq("id", row.id);
      if (saveError) {
        throw new Error(`Upis stanja oglasa nije uspio: ${saveError.message}`);
      }
    }
    await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
  }
  return result;
}
