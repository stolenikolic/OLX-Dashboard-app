/**
 * Probna objava izabranih artikala i provjera šta je OLX stvarno sačuvao.
 * Služi prije uključivanja novih kategorija; is_postable se namjerno ne gleda.
 *
 * PROFILE_ID, PRODUCT_IDS (uuid, zarez), ATTRIBUTE_CATEGORY_IDS (OLX id, zarez),
 * PROBE_PRODUCT_IDS: već objavljeni artikli na kojima se provjerava izmjena
 * opisa i atributa postojećeg oglasa.
 */
import "./_olx-guard";

import { checkExistingListing, postProductListing } from "@/lib/listings/post-listing";
import { randomDelayMs, sleep } from "@/lib/listings/post-queue";
import { formatOlxError } from "@/lib/olx/client";
import { isAuthFailure, isDailyPostLimitError } from "@/lib/olx/suspension";
import { createJobAdminClient } from "@/lib/supabase/job-admin";
import { getPacing } from "@/lib/workers/job-pacing";
import { createClientForProfile, loadProfileForWorker } from "@/lib/workers/profile";
import { isShutdownRequested } from "@/lib/workers/shutdown";

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((v) => v.trim()).filter(Boolean);

async function main() {
  const profileId = process.env.PROFILE_ID?.trim();
  if (!profileId) throw new Error("PROFILE_ID nije postavljen.");

  const admin = createJobAdminClient();
  const profile = await loadProfileForWorker(admin, profileId, { job: "post_listings" });
  const client = await createClientForProfile(admin, profile);
  const pacing = getPacing(profile, "post_listings");

  for (const id of list(process.env.ATTRIBUTE_CATEGORY_IDS)) {
    try {
      const attrs = await client.getCategoryAttributes(Number(id));
      const slim = attrs.map((a) => ({
        id: a.id,
        name: a.display_name,
        inputType: a.input_type,
        type: a.type,
        required: a.required,
        options: a.options,
      }));
      console.log(`ATTR ${id} ${JSON.stringify(slim)}`);
    } catch (err) {
      console.log(`ATTR ${id} GREŠKA ${formatOlxError(err).slice(0, 300)}`);
    }
    await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
  }

  for (const productId of list(process.env.PROBE_PRODUCT_IDS)) {
    try {
      const { exists, olxListingId } = await checkExistingListing(admin, profileId, productId);
      if (!exists || !olxListingId) throw new Error("nema oglasa");
      const show = async (label: string) => {
        const l = await client.getListing(olxListingId);
        const { title, price, state, available, images, attributes, category_id, status, additional } = l;
        const imageCount = Array.isArray(images) ? images.length : null;
        console.log(
          `PROBE ${label} #${olxListingId} ${JSON.stringify({ title, price, state, available, imageCount, status, category_id, attributes, additional }).slice(0, 5000)}`,
        );
      };
      await show("prije");
      const preview = await postProductListing(admin, { profileId, productId, client, dryRun: true, ignoreExisting: true });
      if (!preview.ok || !preview.dryRun) throw new Error("nema sadržaja");
      const { description, attributes } = preview.payload;
      await client.updateListing(olxListingId, { description, attributes });
      await show("poslije");
    } catch (err) {
      console.log(`PROBE GREŠKA ${productId} ${formatOlxError(err).slice(0, 500)}`);
    }
    await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
  }

  const counts = { ok: 0, skipped: 0, failed: 0 };
  for (const productId of list(process.env.PRODUCT_IDS)) {
    if (isShutdownRequested()) break;
    try {
      const posted = await postProductListing(admin, { profileId, productId, client });
      if (!posted.ok || posted.dryRun) {
        counts.skipped++;
        console.log(`SKIP ${productId}`);
        continue;
      }
      counts.ok++;
      const saved = await client.getListing(posted.olxListingId);
      const attributes = Array.isArray(saved.attributes) ? saved.attributes.length : "?";
      console.log(
        `OK ${productId} #${posted.olxListingId} ${saved.status} kat=${JSON.stringify(saved.category_id ?? null)} atributa=${attributes} ${posted.title}`,
      );
    } catch (err) {
      counts.failed++;
      console.log(`FAIL ${productId} ${formatOlxError(err).slice(0, 500)}`);
      if (isAuthFailure(err) || isDailyPostLimitError(err)) break;
    }
    await sleep(randomDelayMs(pacing.minMs, pacing.maxMs));
  }
  console.log(`PILOT ok=${counts.ok} skip=${counts.skipped} fail=${counts.failed}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
