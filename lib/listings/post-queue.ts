import type { SupabaseClient } from "@supabase/supabase-js";

import {
  getWindowEndAt,
  isPostingWindowOpen,
} from "@/lib/listings/post-schedule-time";
import { isProductEligibleNow } from "@/lib/listings/catalog-stagger";
import { sortByProfileOrder } from "@/lib/workers/profile-shuffle";
import type { Database } from "@/types/database";

type Admin = SupabaseClient<Database>;

/**
 * categories.olx_category_id ovdje samo znači da je kategorija uključena.
 * Konačno odredište artikla određuje resolve-category.ts pri objavi.
 */
export type CategoryQueueItem = {
  categoryId: string;
  slug: string;
  priority: number;
  /** Provjerava se na početku svake objave; ne učestvuje u rotaciji. */
  alwaysFirst: boolean;
};

type CategoryRow = { id: string; internal_slug: string };
type PriorityRow = {
  category_id: string;
  priority: number;
  enabled: boolean;
  always_first: boolean;
};

/**
 * Prvo stalne kategorije, zatim ostale, obje grupe po prioritetu. Kategorija bez
 * reda u podešavanjima (npr. tek uključena) ide na kraj i ne ispada iz objave.
 */
export function buildCategoryQueue(
  categories: CategoryRow[],
  rows: PriorityRow[],
): CategoryQueueItem[] {
  const settings = new Map(rows.map((row) => [row.category_id, row]));
  return categories
    .filter((cat) => settings.get(cat.id)?.enabled ?? true)
    .map((cat) => {
      const row = settings.get(cat.id);
      return {
        categoryId: cat.id,
        slug: cat.internal_slug,
        priority: row?.priority ?? Number.MAX_SAFE_INTEGER,
        alwaysFirst: row?.always_first ?? false,
      };
    })
    .sort(
      (a, b) =>
        Number(b.alwaysFirst) - Number(a.alwaysFirst) ||
        a.priority - b.priority ||
        a.slug.localeCompare(b.slug),
    );
}

export async function getPostingCategoryQueue(
  admin: Admin,
  profileId: string,
): Promise<CategoryQueueItem[]> {
  const [categories, settings] = await Promise.all([
    admin
      .from("categories")
      .select("id, internal_slug")
      .not("olx_category_id", "is", null)
      .eq("is_postable", true),
    admin
      .from("profile_category_priority")
      .select("category_id, priority, enabled, always_first")
      .eq("profile_id", profileId),
  ]);

  const error = categories.error ?? settings.error;
  if (error) {
    throw new Error(`Učitavanje kategorija nije uspjelo: ${error.message}`);
  }
  return buildCategoryQueue(categories.data ?? [], settings.data ?? []);
}

/** Stalne kategorije ostaju na početku; ostale počinju od cursora (wrap). */
export function rotateCategoryQueue(
  queue: CategoryQueueItem[],
  cursorCategoryId: string | null,
): CategoryQueueItem[] {
  const first = queue.filter((c) => c.alwaysFirst);
  const rest = queue.filter((c) => !c.alwaysFirst);
  const idx = rest.findIndex((c) => c.categoryId === cursorCategoryId);
  if (idx <= 0) return [...first, ...rest];
  return [...first, ...rest.slice(idx), ...rest.slice(0, idx)];
}

/** Sljedeća kategorija u queue-u (wrap na početak). */
export function getNextCategoryInQueue(
  queue: CategoryQueueItem[],
  currentCategoryId: string,
): string | null {
  if (queue.length === 0) return null;
  const idx = queue.findIndex((c) => c.categoryId === currentCategoryId);
  if (idx === -1) return queue[0]!.categoryId;
  return queue[(idx + 1) % queue.length]!.categoryId;
}

export async function loadPostingCategoryCursor(
  admin: Admin,
  profileId: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from("profiles")
    .select("posting_category_cursor_id")
    .eq("id", profileId)
    .single();

  if (error) {
    throw new Error(
      `Učitavanje posting cursora nije uspjelo: ${error.message}`,
    );
  }

  return data?.posting_category_cursor_id ?? null;
}

export async function savePostingCategoryCursor(
  admin: Admin,
  profileId: string,
  categoryId: string | null,
): Promise<void> {
  const { error } = await admin
    .from("profiles")
    .update({
      posting_category_cursor_id: categoryId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", profileId);

  if (error) {
    throw new Error(`Upis posting cursora nije uspio: ${error.message}`);
  }
}

export async function getPostingCategoryQueueFromCursor(
  admin: Admin,
  profileId: string,
): Promise<{ queue: CategoryQueueItem[]; cursorId: string | null }> {
  const [baseQueue, cursorId] = await Promise.all([
    getPostingCategoryQueue(admin, profileId),
    loadPostingCategoryCursor(admin, profileId),
  ]);

  const validCursor =
    cursorId &&
    baseQueue.some((c) => c.categoryId === cursorId && !c.alwaysFirst)
      ? cursorId
      : null;

  return {
    queue: rotateCategoryQueue(baseQueue, validCursor),
    cursorId: validCursor,
  };
}

/**
 * Soft brojač objava u tekućem 24h prozoru (od posting_window_started_at).
 * Samo za dashboard/log — NE koristi se kao hard stop (OLX forsira limit).
 * Ako prozor nije aktivan → 0 (novi ciklus).
 */
export async function countPostedToday(
  admin: Admin,
  profileId: string,
): Promise<number> {
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("posting_window_started_at")
    .eq("id", profileId)
    .single();

  if (profileError) {
    throw new Error(
      `Brojanje dnevnih oglasa nije uspjelo: ${profileError.message}`,
    );
  }

  const windowStart = profile?.posting_window_started_at ?? null;
  if (!isPostingWindowOpen(windowStart)) {
    return 0;
  }

  const { count, error } = await admin
    .from("listings")
    .select("*", { count: "exact", head: true })
    .eq("profile_id", profileId)
    .gte("last_published_at", windowStart!)
    .in("status", ["active", "draft"]);

  if (error) {
    throw new Error(`Brojanje dnevnih oglasa nije uspjelo: ${error.message}`);
  }

  return count ?? 0;
}

/** ISO kraj tekućeg prozora, ili null ako prozor nije aktivan. */
export async function getActivePostingWindowEndIso(
  admin: Admin,
  profileId: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from("profiles")
    .select("posting_window_started_at")
    .eq("id", profileId)
    .single();

  if (error) {
    throw new Error(`Čitanje posting window nije uspjelo: ${error.message}`);
  }

  const end = getWindowEndAt(data?.posting_window_started_at ?? null);
  if (!end || !isPostingWindowOpen(data?.posting_window_started_at ?? null)) {
    return null;
  }
  return end.toISOString();
}

const PAGE_SIZE = 1000;

/** Svi product_id iz listings za profil (paginacija — PostgREST default limit je 1000). */
export async function loadListedProductIds(
  admin: Admin,
  profileId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  let from = 0;

  for (;;) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await admin
      .from("listings")
      .select("product_id, status")
      .eq("profile_id", profileId)
      .not("product_id", "is", null)
      .order("product_id", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Učitavanje listings nije uspjelo: ${error.message}`);
    }

    const rows = data ?? [];
    for (const row of rows) {
      if (row.product_id && row.status !== "failed") {
        ids.add(row.product_id);
      }
    }

    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return ids;
}

async function loadEligibleProductIds(
  admin: Admin,
  categoryId: string,
  profileId: string,
): Promise<string[]> {
  const ids: string[] = [];
  let from = 0;
  const now = new Date();

  for (;;) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await admin
      .from("products")
      .select("id, created_at")
      .eq("category_id", categoryId)
      .eq("in_feed", true)
      .eq("blacklisted", false)
      .not("main_image_url", "is", null)
      .order("title", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Učitavanje kandidata nije uspjelo: ${error.message}`);
    }

    const rows = data ?? [];
    for (const row of rows) {
      if (!isProductEligibleNow(profileId, row.id, row.created_at, now)) continue;
      ids.push(row.id);
    }

    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  sortByProfileOrder(ids, profileId, (id) => id);
  return ids;
}

export async function findCandidateProductIds(
  admin: Admin,
  profileId: string,
  categoryId: string,
  listedProductIds: Set<string>,
  limit: number,
): Promise<string[]> {
  const eligible = await loadEligibleProductIds(admin, categoryId, profileId);
  const candidates: string[] = [];
  for (const id of eligible) {
    if (listedProductIds.has(id)) continue;
    candidates.push(id);
    if (candidates.length >= limit) break;
  }
  return candidates;
}

export type CategoryCandidateStats = {
  /** U feedu, eligible (in_feed, nije blacklist, ima sliku). */
  totalInFeed: number;
  /** Od toga već ima listing za profil. */
  alreadyListed: number;
  /** Još nisu listed — mogu se postaviti (prije dnevnog limita). */
  candidates: number;
};

/** Statistika kandidata u kategoriji (isti filteri kao post). */
export async function countCandidateProducts(
  admin: Admin,
  profileId: string,
  categoryId: string,
): Promise<CategoryCandidateStats> {
  const [listedProductIds, eligible] = await Promise.all([
    loadListedProductIds(admin, profileId),
    loadEligibleProductIds(admin, categoryId, profileId),
  ]);

  let alreadyListed = 0;
  let candidates = 0;
  for (const id of eligible) {
    if (listedProductIds.has(id)) alreadyListed++;
    else candidates++;
  }

  return {
    totalInFeed: eligible.length,
    alreadyListed,
    candidates,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomDelayMs(minMs: number, maxMs: number): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}
