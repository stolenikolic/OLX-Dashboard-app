import type { SupabaseClient } from "@supabase/supabase-js";

import { randomDelayMs, sleep } from "@/lib/listings/post-queue";
import type { OlxClient } from "@/lib/olx/client";
import type { OlxMessage } from "@/lib/olx/types";
import { handleOlxAuthFailure, isAuthFailure } from "@/lib/olx/suspension";
import { notifyJobFailed } from "@/lib/notify/email";
import {
  isJobDisabledError,
  recordJobSkipped,
} from "@/lib/workers/jobs-enabled";
import {
  createClientForProfile,
  ensureOlxUserId,
  loadProfileForWorker,
} from "@/lib/workers/profile";
import { getPacing } from "@/lib/workers/job-pacing";
import { scheduleNextRun } from "@/lib/workers/job-schedule";
import { appendJobLog, finishJobRun, startJobRun } from "@/lib/workers/job-log";
import { runSyncConversationsWorker } from "@/lib/messages/sync-conversations";
import type { Database, Json } from "@/types/database";

type Admin = SupabaseClient<Database>;

const PAGE_SIZE = 15;
const TARGET_PAGE = 200;
/** Koliko OLX stranica poruka smije jedan run, da ne pojede timeout. */
const MAX_OLX_PAGES_PER_RUN = 800;
/** Ako OLX nikad ne vrati kratku stranicu, prekini thread da ne vrti u krug. */
const MAX_PAGES_PER_CONVERSATION = 100;

export type SyncMessagesOptions = {
  profileId: string;
  /** Explicit OLX conversation IDs (lazy load from UI). */
  conversationIds?: number[];
  /** Zadržano zbog poziva; izbor više ne gleda unread. */
  onlyUnread?: boolean;
  /** Starting page (1 = newest). */
  page?: number;
  /** Max pages to fetch per conversation. */
  maxPagesPerConversation?: number;
  dryRun?: boolean;
  jobRunId?: string;
  client?: OlxClient;
  skipConversationSync?: boolean;
};

export type SyncMessagesResult = {
  conversations: number;
  scanned: number;
  upserted: number;
  failed: number;
};

function unixToIso(unix: number | null | undefined): string | null {
  if (unix == null || !Number.isFinite(unix) || unix <= 0) return null;
  return new Date(unix * 1000).toISOString();
}

function mapMessageRow(
  profileId: string,
  conversationRef: string,
  olxConversationId: number,
  olxListingId: number | null,
  olxUserId: number,
  msg: OlxMessage,
): Database["public"]["Tables"]["messages"]["Insert"] {
  const senderId = msg.sender_id ?? msg.sender?.id ?? null;
  const direction =
    senderId != null && senderId === olxUserId ? "out" : "in";

  return {
    profile_id: profileId,
    conversation_ref: conversationRef,
    olx_conversation_id: olxConversationId,
    olx_listing_id: olxListingId,
    olx_message_id: msg.id,
    type: msg.type ?? "text",
    status: msg.status ?? null,
    direction,
    sender_id: senderId,
    body: msg.content ?? "",
    data: msg as unknown as Json,
    sent_at: unixToIso(msg.created_at),
    is_read: true,
  };
}

const CONV_COLUMNS =
  "id, olx_conversation_id, olx_listing_id, buyer_avatar, unread_count, last_message_at, messages_synced_at, messages_history_complete, messages_backfill_page";

type ConvTarget = {
  id: string;
  olx_conversation_id: number;
  olx_listing_id: number | null;
  buyer_avatar: string | null;
  unread_count: number;
  last_message_at: string | null;
  messages_synced_at: string | null;
  messages_history_complete: boolean;
  messages_backfill_page: number;
};

function needsMessageSync(row: ConvTarget): boolean {
  if (!row.messages_history_complete) return true;
  if (!row.messages_synced_at) return true;
  if (!row.last_message_at) return false;
  return (
    new Date(row.last_message_at).getTime() >
    new Date(row.messages_synced_at).getTime()
  );
}

function syncStamp(lastMessageAt: string | null): string {
  return lastMessageAt ?? new Date(0).toISOString();
}

async function loadConversationTargets(
  admin: Admin,
  profileId: string,
  options: SyncMessagesOptions,
): Promise<ConvTarget[]> {
  if (options.conversationIds && options.conversationIds.length > 0) {
    const { data, error } = await admin
      .from("conversations")
      .select(CONV_COLUMNS)
      .eq("profile_id", profileId)
      .in("olx_conversation_id", options.conversationIds);

    if (error) {
      throw new Error(`Učitavanje konverzacija nije uspjelo: ${error.message}`);
    }
    return data ?? [];
  }

  const targets: ConvTarget[] = [];
  let from = 0;

  for (;;) {
    const { data, error } = await admin
      .from("conversations")
      .select(CONV_COLUMNS)
      .eq("profile_id", profileId)
      .eq("is_system", false)
      .order("last_message_at", { ascending: false })
      .range(from, from + TARGET_PAGE - 1);

    if (error) {
      throw new Error(
        `Učitavanje konverzacija za poruke nije uspjelo: ${error.message}`,
      );
    }

    const rows = data ?? [];
    targets.push(...rows.filter(needsMessageSync));
    if (rows.length < TARGET_PAGE) break;
    from += TARGET_PAGE;
  }

  targets.sort((a, b) => {
    if (a.messages_history_complete !== b.messages_history_complete) {
      return a.messages_history_complete ? 1 : -1;
    }
    const at = a.last_message_at ? Date.parse(a.last_message_at) : 0;
    const bt = b.last_message_at ? Date.parse(b.last_message_at) : 0;
    return bt - at;
  });

  return targets;
}

async function existingMessageIds(
  admin: Admin,
  profileId: string,
  ids: number[],
): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await admin
    .from("messages")
    .select("olx_message_id")
    .eq("profile_id", profileId)
    .in("olx_message_id", ids);
  if (error) {
    throw new Error(`Provjera postojećih poruka nije uspjela: ${error.message}`);
  }
  return new Set(
    (data ?? [])
      .map((row) => row.olx_message_id)
      .filter((id): id is number => id != null),
  );
}

export async function runSyncMessagesWorker(
  admin: Admin,
  options: SyncMessagesOptions,
): Promise<SyncMessagesResult> {
  const profile = await loadProfileForWorker(admin, options.profileId, {
    job: "sync_messages",
  });
  const dryRun = options.dryRun ?? false;

  const result: SyncMessagesResult = {
    conversations: 0,
    scanned: 0,
    upserted: 0,
    failed: 0,
  };

  const olx = options.client ?? (await createClientForProfile(admin, profile));
  const pacing = getPacing(profile, "sync_messages");

  if (!options.skipConversationSync) {
    const convStats = await runSyncConversationsWorker(admin, {
      profileId: profile.id,
      client: olx,
      skipJobToggle: true,
      dryRun,
      jobRunId: options.jobRunId,
    });
    console.log(
      `Sync conversations (preko messages): pages=${convStats.pages} upserted=${convStats.upserted} stop=${convStats.stoppedReason}`,
    );
  }

  const olxUserId = await ensureOlxUserId(admin, profile, olx);
  const targets = await loadConversationTargets(admin, profile.id, options);

  console.log(
    `Sync messages: profile=${profile.name} targets=${targets.length} (istorija + poruke koje fale)`,
  );

  let olxPages = 0;

  for (const conv of targets) {
    if (olxPages >= MAX_OLX_PAGES_PER_RUN) {
      console.log(
        `Budžet ${MAX_OLX_PAGES_PER_RUN} OLX stranica, ostatak u sljedećem runu.`,
      );
      break;
    }

    result.conversations++;
    try {
      const pagesAtStart = olxPages;
      let buyerAvatar = conv.buyer_avatar;
      const historyComplete = conv.messages_history_complete;
      let page = historyComplete
        ? Math.max(1, options.page ?? 1)
        : Math.max(1, conv.messages_backfill_page || 1);
      const startedAtPage = page;
      let reachedEnd = false;
      let overlapped = false;
      let hitConvCap = false;

      while (olxPages < MAX_OLX_PAGES_PER_RUN) {
        if (!historyComplete && page > MAX_PAGES_PER_CONVERSATION) {
          hitConvCap = true;
          console.warn(
            `Konverzacija ${conv.olx_conversation_id}: kap ${MAX_PAGES_PER_CONVERSATION} stranica, označavam istoriju kompletnom.`,
          );
          break;
        }
        if (
          options.maxPagesPerConversation != null &&
          page >= startedAtPage + options.maxPagesPerConversation
        ) {
          break;
        }

        let pageData: OlxMessage[];
        try {
          const res = await olx.getConversationMessages(
            conv.olx_conversation_id,
            page,
          );
          pageData = res.data ?? [];
        } catch (err) {
          if (isAuthFailure(err)) {
            await handleOlxAuthFailure(admin, profile.id, profile.name, err);
          }
          throw err;
        }
        olxPages++;

        if (pageData.length === 0) {
          reachedEnd = true;
          break;
        }

        if (historyComplete) {
          const known = await existingMessageIds(
            admin,
            profile.id,
            pageData.map((msg) => msg.id),
          );
          if (pageData.every((msg) => known.has(msg.id))) {
            overlapped = true;
            break;
          }
        }

        const rows: Database["public"]["Tables"]["messages"]["Insert"][] = [];
        for (const msg of pageData) {
          result.scanned++;
          const row = mapMessageRow(
            profile.id,
            conv.id,
            conv.olx_conversation_id,
            conv.olx_listing_id,
            olxUserId,
            msg,
          );
          rows.push(row);
          if (row.direction === "in" && msg.sender?.avatar && !buyerAvatar) {
            buyerAvatar = msg.sender.avatar;
          }
        }

        if (!dryRun) {
          const { error } = await admin.from("messages").upsert(rows, {
            onConflict: "profile_id,olx_message_id",
          });
          if (error) {
            throw new Error(`Upsert messages nije uspio: ${error.message}`);
          }
        }
        result.upserted += rows.length;

        if (pageData.length < PAGE_SIZE) {
          reachedEnd = true;
          break;
        }

        page++;
        await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
      }

      if (!dryRun && (olxPages > pagesAtStart || hitConvCap)) {
        const historyDone =
          !historyComplete && (reachedEnd || hitConvCap);
        const incrementalDone =
          historyComplete && (overlapped || reachedEnd);
        const advanced = page > startedAtPage;

        const { error: updateError } = await admin
          .from("conversations")
          .update({
            ...(buyerAvatar ? { buyer_avatar: buyerAvatar } : {}),
            ...(conv.unread_count > 0 ? { archived: false } : {}),
            ...(historyDone
              ? {
                  messages_history_complete: true,
                  messages_backfill_page: 1,
                  messages_synced_at: syncStamp(conv.last_message_at),
                }
              : !historyComplete && advanced
                ? { messages_backfill_page: page }
                : {}),
            ...(incrementalDone
              ? { messages_synced_at: syncStamp(conv.last_message_at) }
              : {}),
          })
          .eq("id", conv.id);
        if (updateError) {
          throw new Error(
            `Ažuriranje konverzacije nije uspjelo: ${updateError.message}`,
          );
        }
      }
    } catch (err) {
      result.failed++;
      console.error(
        `Sync messages failed for conv ${conv.olx_conversation_id}:`,
        err instanceof Error ? err.message : err,
      );
      if (isAuthFailure(err)) throw err;
    }

    await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
  }

  return result;
}

export async function runSyncMessagesJob(
  admin: Admin,
  profileId: string,
  options?: {
    dryRun?: boolean;
    onlyUnread?: boolean;
    conversationIds?: number[];
  },
): Promise<SyncMessagesResult> {
  let profile;
  try {
    profile = await loadProfileForWorker(admin, profileId, {
      job: "sync_messages",
    });
  } catch (err) {
    if (isJobDisabledError(err)) {
      await recordJobSkipped(admin, {
        job: "sync_messages",
        profileId,
        profileName: err.profileName,
      });
      return {
        conversations: 0,
        scanned: 0,
        upserted: 0,
        failed: 0,
      };
    }
    throw err;
  }

  const jobRunId = await startJobRun(admin, {
    job: "sync_messages",
    profileId,
  });
  const startedAt = Date.now();

  try {
    const stats = await runSyncMessagesWorker(admin, {
      profileId,
      dryRun: options?.dryRun,
      onlyUnread: options?.onlyUnread ?? true,
      conversationIds: options?.conversationIds,
      jobRunId,
    });
    const durationMs = Date.now() - startedAt;
    const summary =
      `Konverzacija=${stats.conversations}; skenirano=${stats.scanned}; ` +
      `upsert=${stats.upserted}; greške=${stats.failed}.`;

    await finishJobRun(admin, jobRunId, {
      status: stats.failed > 0 && stats.upserted === 0 ? "failed" : "success",
      items_processed: stats.scanned,
      items_succeeded: stats.upserted,
      items_failed: stats.failed,
      summary,
    });

    if (!(stats.failed > 0 && stats.upserted === 0)) {
      await scheduleNextRun(admin, profile, "sync_messages");
    }

    await appendJobLog(admin, jobRunId, {
      level: "info",
      message: "sync_messages završen",
      context: { ...stats, durationMs } as unknown as Json,
    });

    return stats;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finishJobRun(admin, jobRunId, {
      status: "failed",
      summary: message,
    });
    await appendJobLog(admin, jobRunId, {
      level: "error",
      message: "sync_messages neuspješan",
      context: { error: message },
    });
    await notifyJobFailed("sync_messages", profile.name, message);
    throw err;
  }
}
