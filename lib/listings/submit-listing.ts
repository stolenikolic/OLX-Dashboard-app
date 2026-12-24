import { OlxApiError, type OlxClient } from "@/lib/olx/client";
import {
  isDailyPostLimitError,
  isFinishedListingError,
} from "@/lib/olx/suspension";
import type {
  CreateListingPayload,
  OlxListingAttribute,
  OlxListingDetail,
} from "@/lib/olx/types";

type SubmitClient = Pick<
  OlxClient,
  "createListing" | "getListing" | "updateListing" | "publishListing"
>;

export type SubmitListingInput = {
  /** Oglas iz prethodnog neuspjelog pokušaja, ako postoji. */
  existingListingId: number | null;
  payload: CreateListingPayload;
  safeAttributes: OlxListingAttribute[];
  onNotice?: (
    message: string,
    context: Record<string, string | number>,
  ) => Promise<void>;
};

export type SubmittedListing = {
  id: number;
  hasImages: boolean;
  published: boolean;
  publish: () => Promise<void>;
};

/** OLX je odbio sadržaj oglasa (ne prijavu, limit ili privremeni kvar). */
export function isPayloadRejection(error: unknown): error is OlxApiError {
  return (
    error instanceof OlxApiError &&
    (error.status === 400 || error.status === 422) &&
    !isDailyPostLimitError(error)
  );
}

async function loadExisting(
  client: SubmitClient,
  id: number,
): Promise<OlxListingDetail | null> {
  try {
    const listing = await client.getListing(id);
    return /finish|expire|delete|sold/i.test(listing.status) ? null : listing;
  } catch (err) {
    // Oglas više nije dostupan nalogu; kvar servera ne smije napraviti duplikat.
    // 403 ovdje ne znači suspenziju: ako prijava ne radi, odbiće i novi oglas.
    if (err instanceof OlxApiError && [403, 404, 410].includes(err.status)) {
      return null;
    }
    throw err;
  }
}

/**
 * Šalje oglas na OLX: nastavlja postojeći draft umjesto da pravi drugi, a kad
 * OLX odbije sadržaj ponavlja jednom sa sigurnim atributima.
 */
export async function submitListing(
  client: SubmitClient,
  input: SubmitListingInput,
): Promise<SubmittedListing> {
  const { payload } = input;
  const safePayload = { ...payload, attributes: input.safeAttributes };
  let safeUsed = false;

  const notice = async (err: OlxApiError) =>
    input.onNotice?.("OLX odbio atribute, ponavljam s osnovnim skupom", {
      olxStatus: err.status,
      olxBody: err.body?.slice(0, 500) ?? "",
    });

  const withRetry = async <T>(
    send: (body: CreateListingPayload) => Promise<T>,
  ): Promise<T> => {
    try {
      return await send(payload);
    } catch (err) {
      if (!isPayloadRejection(err)) throw err;
      safeUsed = true;
      await notice(err);
      return send(safePayload);
    }
  };

  let existing =
    input.existingListingId != null
      ? await loadExisting(client, input.existingListingId)
      : null;

  if (existing) {
    const id = existing.id;
    try {
      await withRetry((body) => client.updateListing(id, body));
    } catch (err) {
      if (!isFinishedListingError(err)) throw err;
      existing = null;
      safeUsed = false;
    }
  }

  const id = existing?.id ?? (await withRetry((b) => client.createListing(b))).id;

  return {
    id,
    hasImages: Array.isArray(existing?.images) && existing.images.length > 0,
    published: existing?.status === "active",
    publish: async () => {
      try {
        await client.publishListing(id);
      } catch (err) {
        if (safeUsed || !isPayloadRejection(err)) throw err;
        safeUsed = true;
        await notice(err);
        await client.updateListing(id, safePayload);
        await client.publishListing(id);
      }
    },
  };
}
