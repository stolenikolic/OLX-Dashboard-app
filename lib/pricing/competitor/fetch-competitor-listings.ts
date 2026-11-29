import type { SupabaseClient } from "@supabase/supabase-js";

import { randomDelayMs, sleep } from "@/lib/listings/post-queue";
import { assertOlxAllowed } from "@/lib/olx/net-guard";
import {
  DEFAULT_PRICE_BUCKETS,
  fetchPriceBucket,
  type PriceRange,
} from "@/lib/olx/price-buckets";
import { generateBrowserIdentity } from "@/lib/profile/browser-identity";
import { ES_WINDOW } from "@/lib/profile/pagination";
import { loadCompetitorSellers } from "@/lib/pricing/competitor/sellers";
import { isShutdownRequested } from "@/lib/workers/shutdown";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

const SEARCH_BASE = "https://api.olx.ba/search";
const UPSERT_BATCH = 500;
/** Fiksno 1000: manje poziva po shopu. maxPage drži upit unutar ES prozora od 10.000. */
const PER_PAGE = 1000;
const MAX_PAGE = ES_WINDOW / PER_PAGE;
const DELAY_MIN_MS = 400;
const DELAY_MAX_MS = 800;
const RETRY_BASE_MS = 2000;
const RETRY_MAX_ATTEMPTS = 5;
const RETRY_CAP_MS = 60_000;

/** @deprecated Koristi DEFAULT_PRICE_BUCKETS iz lib/olx/price-buckets.ts. Ostaje radi kompatibilnosti postojećeg re-exporta. */
export const PRICE_BUCKETS = DEFAULT_PRICE_BUCKETS;

type SearchAd = {
  id: number;
  title: string;
  price: number | null;
  discounted_price: number | null;
  category_id: number | null;
};

export type SyncCompetitorsResult = {
  sellers: number;
  fetched: number;
  upserted: number;
  bucketsSplit: number;
  errors: string[];
  cancelled: boolean;
};

async function fetchSearchPage(params: {
  userId: number;
  range: PriceRange;
  page: number;
  perPage: number;
  headers: Record<string, string>;
}): Promise<{ ads: SearchAd[]; total: number; lastPage: number }> {
  const qs = new URLSearchParams({
    attr: "",
    attr_encoded: "1",
    user_id: String(params.userId),
    price_from: String(params.range.from),
    per_page: String(params.perPage),
    state: "1",
    page: String(params.page),
    sort_by: "price",
    sort_order: "asc",
  });
  if (params.range.to != null) {
    qs.set("price_to", String(params.range.to));
  }

  const url = `${SEARCH_BASE}?${qs}`;
  const label =
    `user=${params.userId} price=${params.range.from}-${params.range.to ?? "+"} page=${params.page}`;

  let res: Response | null = null;
  for (let attempt = 1; attempt <= RETRY_MAX_ATTEMPTS; attempt++) {
    res = await fetch(url, { headers: params.headers });
    if (res.status !== 429) break;
    if (attempt === RETRY_MAX_ATTEMPTS) break;
    const waitMs = retryWaitMs(attempt, res);
    console.warn(
      `OLX search HTTP 429 ${label} — čekam ${Math.round(waitMs / 1000)}s, pokušaj ${attempt}/${RETRY_MAX_ATTEMPTS}`,
    );
    await sleep(waitMs);
  }

  if (!res || !res.ok) {
    throw new Error(
      `OLX search HTTP ${res?.status ?? "?"} ${label}`,
    );
  }

  const json = (await res.json()) as {
    data?: Array<{
      id: number;
      title?: string;
      price?: number;
      discounted_price_float?: number | null;
      category_id?: number;
    }>;
    meta?: { total?: number; last_page?: number };
  };

  const ads: SearchAd[] = (json.data ?? []).map((row) => {
    const listPrice =
      typeof row.price === "number" ? row.price : Number(row.price) || null;
    const discounted =
      typeof row.discounted_price_float === "number"
        ? row.discounted_price_float
        : listPrice;
    return {
      id: row.id,
      title: row.title ?? "",
      price: listPrice,
      discounted_price: discounted,
      category_id: row.category_id ?? null,
    };
  });

  return {
    ads,
    total: json.meta?.total ?? ads.length,
    lastPage: json.meta?.last_page ?? 1,
  };
}

async function upsertBatch(
  admin: Admin,
  rows: Database["public"]["Tables"]["competitor_listings"]["Insert"][],
): Promise<number> {
  if (rows.length === 0) return 0;
  const { error } = await admin.from("competitor_listings").upsert(rows, {
    onConflict: "olx_listing_id",
  });
  if (error) {
    throw new Error(`Upsert competitor_listings: ${error.message}`);
  }
  return rows.length;
}

/** Headeri za javni search — koherentan set generisan jednom po run-u (nije vezano za profil). */
function buildRunHeaders(seed: string): Record<string, string> {
  const identity = generateBrowserIdentity(seed);
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Accept-Language": identity.acceptLanguage,
    "User-Agent": identity.userAgent,
    "Accept-Encoding": "gzip, deflate, br",
  };
  if (identity.secChUa) headers["sec-ch-ua"] = identity.secChUa;
  if (identity.secChUaMobile) headers["sec-ch-ua-mobile"] = identity.secChUaMobile;
  if (identity.secChUaPlatform) headers["sec-ch-ua-platform"] = identity.secChUaPlatform;
  return headers;
}

function retryWaitMs(attempt: number, res: Response): number {
  const headerSec = Number(res.headers.get("retry-after"));
  const fromHeader =
    Number.isFinite(headerSec) && headerSec >= 0 ? headerSec * 1000 : 0;
  const backoff = Math.round(
    RETRY_BASE_MS * 2 ** (attempt - 1) * (0.65 + Math.random() * 0.7),
  );
  return Math.min(RETRY_CAP_MS, Math.max(backoff, fromHeader));
}

/**
 * Re-fetch competitor listings via price buckets.
 * Stare redove shopa briše tek kad taj shop prođe bez greške.
 */
export async function syncCompetitorListings(
  admin: Admin,
): Promise<SyncCompetitorsResult> {
  assertOlxAllowed("sync-competitor-listings");
  const sellers = await loadCompetitorSellers(admin);
  const result: SyncCompetitorsResult = {
    sellers: sellers.length,
    fetched: 0,
    upserted: 0,
    bucketsSplit: 0,
    errors: [],
    cancelled: false,
  };

  if (sellers.length === 0) {
    console.log("Nema aktivnih competitor_sellers — sync preskočen.");
    return result;
  }

  const fetchedAt = new Date().toISOString();
  const headers = buildRunHeaders(`competitor-run:${fetchedAt}`);

  for (const seller of sellers) {
    if (isShutdownRequested()) {
      result.cancelled = true;
      console.error("Sync konkurenata prekinut (cancel workflow).");
      break;
    }

    console.log(
      `Sync competitor ${seller.name} (user_id=${seller.olx_user_id})…`,
    );
    const byId = new Map<number, SearchAd>();
    let sellerFailed = false;

    for (const range of DEFAULT_PRICE_BUCKETS) {
      if (isShutdownRequested()) {
        result.cancelled = true;
        sellerFailed = true;
        console.error("Sync konkurenata prekinut (cancel workflow).");
        break;
      }

      try {
        await fetchPriceBucket(range, byId, {
          maxPage: MAX_PAGE,
          delay: () => sleep(randomDelayMs(DELAY_MIN_MS, DELAY_MAX_MS)),
          getId: (ad) => ad.id,
          fetchPage: async (r, page) => {
            const { ads, total, lastPage } = await fetchSearchPage({
              userId: seller.olx_user_id,
              range: r,
              page,
              perPage: PER_PAGE,
              headers,
            });
            return { items: ads, total, lastPage };
          },
          onBucketSplit: (splitRange, mid, total) => {
            result.bucketsSplit++;
            console.log(
              `  Split bucket ${splitRange.from}-${splitRange.to} (total=${total}) → ${splitRange.from}-${mid}, ${mid}-${splitRange.to}`,
            );
          },
          onBucketDone: (doneRange, info) => {
            console.log(
              `  Bucket ${doneRange.from}-${doneRange.to ?? "+"}: total=${info.total}, collected=${info.collectedSoFar}`,
            );
          },
        });
        await sleep(randomDelayMs(DELAY_MIN_MS, DELAY_MAX_MS));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`${seller.name} ${range.from}-${range.to}: ${msg}`);
        console.error(msg);
        sellerFailed = true;
        break;
      }
    }

    result.fetched += byId.size;

    const rows: Database["public"]["Tables"]["competitor_listings"]["Insert"][] =
      [];
    for (const ad of byId.values()) {
      rows.push({
        olx_listing_id: ad.id,
        seller_user_id: seller.olx_user_id,
        seller_name: seller.name,
        title: ad.title,
        category_id: ad.category_id,
        price: ad.price,
        discounted_price: ad.discounted_price,
        fetched_at: fetchedAt,
      });
    }

    for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
      const chunk = rows.slice(i, i + UPSERT_BATCH);
      result.upserted += await upsertBatch(admin, chunk);
    }

    console.log(`  ${seller.name}: upserted ${byId.size} listings`);

    if (sellerFailed) {
      console.log(
        `  ${seller.name}: nepotpun sync, stari oglasi ostaju.`,
      );
      continue;
    }

    const { count: removed, error: pruneError } = await admin
      .from("competitor_listings")
      .delete({ count: "exact" })
      .eq("seller_user_id", seller.olx_user_id)
      .lt("fetched_at", fetchedAt);

    if (pruneError) {
      throw new Error(
        `Brisanje starih oglasa (${seller.name}) nije uspjelo: ${pruneError.message}`,
      );
    }
    console.log(`  ${seller.name}: uklonjeno ${removed ?? 0} starih oglasa.`);
  }

  return result;
}
