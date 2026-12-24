import type { SupabaseClient } from "@supabase/supabase-js";

import { importListingsFromOlx } from "@/lib/listings/import-from-olx";
import { postProductListing } from "@/lib/listings/post-listing";
import {
  countPostedToday,
  findCandidateProductIds,
  getNextCategoryInQueue,
  getPostingCategoryQueueFromCursor,
  loadListedProductIds,
  randomDelayMs,
  savePostingCategoryCursor,
  sleep,
  type CategoryQueueItem,
} from "@/lib/listings/post-queue";
import {
  ensurePostingWindowStarted,
  POST_MAX_DAILY_ATTEMPTS,
  recordPostAttempt,
} from "@/lib/listings/post-schedule";
import { getWindowEndAt, isPostingWindowOpen } from "@/lib/listings/post-schedule-time";
import {
  handleOlxAuthFailure,
  isAuthFailure,
  isDailyPostLimitError,
} from "@/lib/olx/suspension";
import { notifyJobFailed } from "@/lib/notify/email";
import {
  isJobDisabledError,
  recordJobSkipped,
} from "@/lib/workers/jobs-enabled";
import { getPacing } from "@/lib/workers/job-pacing";
import {
  createClientForProfile,
  loadProfileForWorker,
} from "@/lib/workers/profile";
import {
  appendJobLog,
  attachGithubRunId,
  finishJobRun,
  isJobCancelRequested,
  startJobRun,
} from "@/lib/workers/job-log";
import { isShutdownRequested } from "@/lib/workers/shutdown";
import {
  formatOlxError,
  olxErrorDetails,
  type OlxClient,
} from "@/lib/olx/client";
import type { Database, Json } from "@/types/database";

type Admin = SupabaseClient<Database>;

export type PostWorkerOptions = {
  profileId: string;
  categoryId?: string;
  maxPosts?: number;
  skipImport?: boolean;
  dryRun?: boolean;
  postDelayMinMs?: number;
  postDelayMaxMs?: number;
  jobRunId?: string;
};

export type PostWorkerResult = {
  importResult: Awaited<ReturnType<typeof importListingsFromOlx>> | null;
  posted: number;
  skipped: number;
  failed: number;
  remainingDaily: number;
  cancelled: boolean;
  hitOlxDailyLimit: boolean;
  errors: string[];
};

function resolveMaxPosts(explicit?: number): number {
  if (explicit != null) return explicit;
  const fromEnv = process.env.POST_LISTINGS_MAX_PER_RUN;
  if (fromEnv != null && fromEnv !== "") return Math.max(0, Number(fromEnv));
  return Number.POSITIVE_INFINITY;
}

async function logItem(
  admin: Admin,
  jobRunId: string | undefined,
  level: "info" | "warn" | "error",
  message: string,
  context?: Json,
): Promise<void> {
  if (!jobRunId) return;
  await appendJobLog(admin, jobRunId, { level, message, context });
}

async function resolveCategories(
  admin: Admin,
  profileId: string,
  categoryId?: string,
): Promise<{ categories: CategoryQueueItem[]; trackCursor: boolean }> {
  if (!categoryId) {
    const { queue } = await getPostingCategoryQueueFromCursor(admin, profileId);
    return { categories: queue, trackCursor: true };
  }

  const { data: cat, error } = await admin
    .from("categories")
    .select("id, internal_slug, olx_category_id, is_postable")
    .eq("id", categoryId)
    .single();

  if (error || !cat) {
    throw new Error(`Kategorija ${categoryId} nije pronađena.`);
  }
  if (!cat.olx_category_id || !cat.is_postable) {
    throw new Error(
      `Kategorija ${cat.internal_slug} nije spremna (mapiranje / postable).`,
    );
  }

  const { data: priority } = await admin
    .from("profile_category_priority")
    .select("enabled, priority")
    .eq("profile_id", profileId)
    .eq("category_id", categoryId)
    .maybeSingle();

  if (priority && !priority.enabled) {
    throw new Error(
      `Kategorija ${cat.internal_slug} je isključena za ovaj profil.`,
    );
  }

  return {
    categories: [
      {
        categoryId: cat.id,
        slug: cat.internal_slug,
        priority: priority?.priority ?? 0,
        alwaysFirst: false,
      },
    ],
    trackCursor: false,
  };
}

export async function runPostListingsWorker(
  admin: Admin,
  options: PostWorkerOptions,
): Promise<PostWorkerResult> {
  const profile = await loadProfileForWorker(admin, options.profileId, {
    job: "post_listings",
  });
  const username = profile.olx_username ?? profile.olx_login_email;
  if (!username) {
    throw new Error(`Profil "${profile.name}" nema olx_username.`);
  }

  const maxPosts = resolveMaxPosts(options.maxPosts);
  const dryRun = options.dryRun ?? false;
  const pacing = getPacing(profile, "post_listings");
  const postDelayMinMs = options.postDelayMinMs ?? pacing.minMs;
  const postDelayMaxMs = options.postDelayMaxMs ?? pacing.maxMs;
  const jobRunId = options.jobRunId;
  console.log(
    `Pacing post_listings: ${postDelayMinMs}–${postDelayMaxMs} ms`,
  );

  let client: OlxClient | null = null;
  if (!dryRun || !options.skipImport) {
    client = await createClientForProfile(admin, profile);
  }

  let importResult: PostWorkerResult["importResult"] = null;
  if (!options.skipImport && client) {
    console.log(`Import postojećih OLX oglasa za ${username}…`);
    try {
      importResult = await importListingsFromOlx(
        admin,
        client,
        profile.id,
        username,
      );
      console.log(
        `Import završen: OLX=${importResult.olxTotal}, matched=${importResult.matched}, novi=${importResult.inserted}, preskočeno=${importResult.skipped}`,
      );
      await logItem(admin, jobRunId, "info", "Import sa OLX-a završen", {
        ...importResult,
      } as unknown as Json);
    } catch (err) {
      if (isAuthFailure(err)) {
        await handleOlxAuthFailure(admin, profile.id, profile.name, err);
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      await logItem(admin, jobRunId, "warn", "Import sa OLX-a neuspješan", {
        error: message,
      });
      console.warn(`Import preskočen zbog greške: ${message}`);
    }
  }

  // Soft counter za log/dashboard — NE forsiramo lokalni stop na 350.
  // Worker staje tek kad OLX vrati grešku dnevnog limita.
  const postedToday = await countPostedToday(admin, profile.id);
  const dailyLimit = profile.daily_post_limit;
  const budget = maxPosts;

  const result: PostWorkerResult = {
    importResult,
    posted: 0,
    skipped: 0,
    failed: 0,
    remainingDaily: Math.max(0, dailyLimit - postedToday),
    cancelled: false,
    hitOlxDailyLimit: false,
    errors: [],
  };

  console.log(
    `Soft brojač objava u 24h prozoru: ${postedToday}/${dailyLimit} (limit forsira OLX, ne mi).`,
  );
  await logItem(
    admin,
    jobRunId,
    "info",
    `Soft brojač: ${postedToday}/${dailyLimit} u 24h prozoru — postajemo dok OLX ne odbije.`,
  );

  if (dryRun) {
    console.log(`DRY RUN — budget=${budget} novih oglasa (ne šalje se na OLX).`);
  }

  const listedIds = await loadListedProductIds(admin, profile.id);
  const { categories, trackCursor } = await resolveCategories(
    admin,
    profile.id,
    options.categoryId,
  );

  if (categories.length === 0) {
    console.log("Nema mapiranih kategorija za postavljanje.");
    await logItem(admin, jobRunId, "warn", "Nema mapiranih kategorija.");
    return result;
  }

  // Cursor pamti samo dokle je stigla rotacija; stalne kategorije ga ne pomjeraju.
  const rotating = categories.filter((c) => !c.alwaysFirst);
  const startCursorId = rotating[0]?.categoryId ?? null;
  let nextCursorCategoryId: string | null = startCursorId;

  await logItem(admin, jobRunId, "info", "Postavljanje pokrenuto", {
    budget,
    postedToday,
    dailyLimit,
    skipImport: options.skipImport ?? false,
    categoryId: options.categoryId ?? null,
    postingCategoryCursor: trackCursor ? startCursorId : null,
    categories: categories.map((c) => c.slug),
  });

  let remaining = budget;
  let hitOlxDailyLimit = false;

  for (const category of categories) {
    if (remaining <= 0) break;
    const moveCursor = trackCursor && !category.alwaysFirst;

    if (
      isShutdownRequested() ||
      (jobRunId && (await isJobCancelRequested(admin, jobRunId)))
    ) {
      result.cancelled = true;
      await logItem(admin, jobRunId, "warn", "Zaustavljeno (cancel).");
      break;
    }

    const candidateIds = await findCandidateProductIds(
      admin,
      profile.id,
      category.categoryId,
      listedIds,
      remaining,
    );

    if (candidateIds.length === 0) {
      console.log(`Kategorija ${category.slug}: nema novih kandidata.`);
      await logItem(
        admin,
        jobRunId,
        "info",
        `Kategorija ${category.slug}: nema novih kandidata.`,
      );
      if (moveCursor) {
        nextCursorCategoryId = getNextCategoryInQueue(
          rotating,
          category.categoryId,
        );
      }
      continue;
    }

    if (moveCursor) {
      nextCursorCategoryId = category.categoryId;
    }

    console.log(
      `Kategorija ${category.slug}: ${candidateIds.length} kandidata (limit run-a: ${remaining}).`,
    );
    await logItem(
      admin,
      jobRunId,
      "info",
      `Kategorija ${category.slug}: ${candidateIds.length} kandidata.`,
      { categoryId: category.categoryId, slug: category.slug },
    );

    for (const productId of candidateIds) {
      if (remaining <= 0) break;

      if (
        isShutdownRequested() ||
        (jobRunId && (await isJobCancelRequested(admin, jobRunId)))
      ) {
        result.cancelled = true;
        await logItem(admin, jobRunId, "warn", "Zaustavljeno (cancel).");
        break;
      }

      try {
        if (dryRun) {
          const preview = await postProductListing(admin, {
            profileId: profile.id,
            productId,
            client: client!,
            dryRun: true,
          });
          if (preview.ok && preview.dryRun) {
            console.log(
              `[dry-run] ${preview.payload.title} — ${preview.price} KM`,
            );
            await logItem(
              admin,
              jobRunId,
              "info",
              `[dry-run] ${preview.title} — ${preview.price} KM`,
              {
                productId,
                title: preview.title,
                price: preview.price,
              },
            );
            result.posted++;
            listedIds.add(productId);
            remaining--;
          } else {
            result.skipped++;
          }
          continue;
        }

        const posted = await postProductListing(admin, {
          profileId: profile.id,
          productId,
          client: client!,
          jobRunId,
        });

        if (!posted.ok || posted.dryRun) {
          result.skipped++;
          if (posted.ok && posted.dryRun) {
            listedIds.add(productId);
          }
          continue;
        }

        result.posted++;
        listedIds.add(productId);
        remaining--;

        if (result.posted === 1) {
          const windowStart = await ensurePostingWindowStarted(
            admin,
            profile.id,
          );
          await logItem(
            admin,
            jobRunId,
            "info",
            `OLX 24h prozor započet: ${windowStart}`,
            { posting_window_started_at: windowStart },
          );
        }

        console.log(
          `Objavljeno OLX #${posted.olxListingId} (${result.posted}/${budget}) — ${posted.title}`,
        );
        await logItem(
          admin,
          jobRunId,
          "info",
          `Objavljeno: ${posted.title} (#${posted.olxListingId}, ${posted.price} KM)`,
          {
            productId,
            title: posted.title,
            olxListingId: posted.olxListingId,
            price: posted.price,
            categorySlug: category.slug,
          },
        );

        if (remaining > 0) {
          await sleep(randomDelayMs(postDelayMinMs, postDelayMaxMs));
        }
      } catch (err) {
        if (isAuthFailure(err)) {
          await handleOlxAuthFailure(admin, profile.id, profile.name, err);
          throw err;
        }
        if (isDailyPostLimitError(err)) {
          hitOlxDailyLimit = true;
          result.hitOlxDailyLimit = true;
          const windowStart = await ensurePostingWindowStarted(
            admin,
            profile.id,
          );
          const windowEndIso = getWindowEndAt(windowStart)?.toISOString() ?? null;
          console.log(
            `OLX dnevni limit — postavljanje za danas završeno. Objavljeno u runu: ${result.posted}.${windowEndIso ? ` Prozor do ${windowEndIso}.` : ""}`,
          );
          await logItem(
            admin,
            jobRunId,
            "info",
            `Dnevni limit OLX-a dostignut — postavljanje za danas završeno.${windowEndIso ? ` Prozor do ${windowEndIso}.` : ""}`,
            {
              productId,
              postedInRun: result.posted,
              softPostedToday: postedToday + result.posted,
              dailyLimit,
              posting_window_started_at: windowStart,
            },
          );
          break;
        }
        const details = olxErrorDetails(err);
        const message = formatOlxError(err);
        result.failed++;
        result.errors.push(`${productId}: ${message}`);
        console.error(`Greška za proizvod ${productId}: ${message}`);
        await logItem(admin, jobRunId, "error", `Greška: ${message}`, {
          productId,
          error: details.message,
          olxStatus: details.status,
          olxBody: details.body,
          categorySlug: category.slug,
        });
      }
    }

    if (result.cancelled || hitOlxDailyLimit) {
      if (moveCursor) {
        nextCursorCategoryId = category.categoryId;
      }
      break;
    }

    if (moveCursor) {
      const hasMore =
        (
          await findCandidateProductIds(
            admin,
            profile.id,
            category.categoryId,
            listedIds,
            1,
          )
        ).length > 0;
      if (!hasMore) {
        nextCursorCategoryId = getNextCategoryInQueue(
          rotating,
          category.categoryId,
        );
      }
    }
  }

  if (trackCursor && !dryRun && (result.posted > 0 || nextCursorCategoryId !== startCursorId)) {
    await savePostingCategoryCursor(admin, profile.id, nextCursorCategoryId);
    console.log(
      `Cursor kategorije ažuriran → ${nextCursorCategoryId ?? "null"}`,
    );
    await logItem(admin, jobRunId, "info", "Cursor kategorije ažuriran", {
      posting_category_cursor_id: nextCursorCategoryId,
    });
  }

  if (
    !options.categoryId &&
    !dryRun &&
    !hitOlxDailyLimit &&
    result.posted === 0 &&
    !result.cancelled
  ) {
    const { data: windowRow } = await admin
      .from("profiles")
      .select("posting_window_started_at")
      .eq("id", profile.id)
      .single();
    if (!isPostingWindowOpen(windowRow?.posting_window_started_at ?? null)) {
      const attempt = await recordPostAttempt(admin, profile.id);
      await logItem(
        admin,
        jobRunId,
        "info",
        `Pokušaj postavljanja bez objave (${attempt}/${POST_MAX_DAILY_ATTEMPTS}) — sljedeći pokušaj kad cron bude due.`,
        { posting_attempt_count: attempt },
      );
    }
  }

  result.remainingDaily = Math.max(
    0,
    dailyLimit - (postedToday + result.posted),
  );
  return result;
}

export type RunPostListingsJobOptions = {
  dryRun?: boolean;
  skipImport?: boolean;
  categoryId?: string;
  maxPosts?: number;
  postDelayMinMs?: number;
  postDelayMaxMs?: number;
};

export async function runPostListingsJob(
  admin: Admin,
  profileId: string,
  options?: RunPostListingsJobOptions,
): Promise<PostWorkerResult> {
  let profile;
  try {
    profile = await loadProfileForWorker(admin, profileId, {
      job: "post_listings",
    });
  } catch (err) {
    if (isJobDisabledError(err)) {
      await recordJobSkipped(admin, {
        job: "post_listings",
        profileId,
        profileName: err.profileName,
      });
      return {
        importResult: null,
        posted: 0,
        skipped: 0,
        failed: 0,
        remainingDaily: 0,
        cancelled: false,
        hitOlxDailyLimit: false,
        errors: [],
      };
    }
    throw err;
  }

  const jobRunId = await startJobRun(admin, {
    job: "post_listings",
    profileId,
  });

  const githubRunIdRaw = process.env.GITHUB_RUN_ID?.trim();
  if (githubRunIdRaw) {
    const githubRunId = Number(githubRunIdRaw);
    if (Number.isFinite(githubRunId)) {
      await attachGithubRunId(admin, jobRunId, githubRunId);
    }
  }

  const startedAt = Date.now();

  try {
    const stats = await runPostListingsWorker(admin, {
      profileId,
      dryRun: options?.dryRun,
      skipImport: options?.skipImport,
      categoryId: options?.categoryId,
      maxPosts: options?.maxPosts,
      postDelayMinMs: options?.postDelayMinMs,
      postDelayMaxMs: options?.postDelayMaxMs,
      jobRunId,
    });
    const durationMs = Date.now() - startedAt;
    const categoryPart = options?.categoryId
      ? ` category=${options.categoryId};`
      : "";
    const summary = stats.cancelled
      ? `Zaustavljeno.${categoryPart} objavljeno=${stats.posted}; preskočeno=${stats.skipped}; greške=${stats.failed}.`
      : stats.hitOlxDailyLimit
        ? `OLX dnevni limit — postavljanje za danas završeno.${categoryPart} objavljeno=${stats.posted}; preskočeno=${stats.skipped}.`
        : `Import matched=${stats.importResult?.matched ?? 0};${categoryPart} objavljeno=${stats.posted}; preskočeno=${stats.skipped}; greške=${stats.failed}.`;

    const status = stats.cancelled
      ? "cancelled"
      : stats.hitOlxDailyLimit
        ? stats.posted > 0
          ? "partial"
          : "success"
        : stats.failed > 0 && stats.posted === 0
          ? "failed"
          : stats.failed > 0
            ? "partial"
            : "success";

    await finishJobRun(admin, jobRunId, {
      status,
      items_processed: stats.posted + stats.skipped + stats.failed,
      items_succeeded: stats.posted,
      items_failed: stats.failed,
      summary,
    });

    await appendJobLog(admin, jobRunId, {
      level:
        stats.cancelled || (stats.failed > 0 && !stats.hitOlxDailyLimit)
          ? "warn"
          : "info",
      message: stats.cancelled
        ? "post_listings zaustavljen"
        : "post_listings završen",
      context: { ...stats, durationMs } as unknown as Json,
    });

    if (status === "failed") {
      await notifyJobFailed("post_listings", profile.name, summary);
    }

    return stats;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    await finishJobRun(admin, jobRunId, {
      status: "failed",
      summary: message,
    });

    await appendJobLog(admin, jobRunId, {
      level: "error",
      message: "post_listings neuspješan",
      context: { error: message },
    });

    await notifyJobFailed("post_listings", profile.name, message);

    throw err;
  }
}
