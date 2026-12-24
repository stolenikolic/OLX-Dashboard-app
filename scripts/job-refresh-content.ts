import "./_olx-guard";

import { runRefreshContentWorker } from "@/lib/listings/refresh-content";
import { createJobAdminClient } from "@/lib/supabase/job-admin";
import { listActiveProfiles } from "@/lib/workers/profile";

async function main() {
  const admin = createJobAdminClient();
  const only = process.env.PROFILE_ID?.trim();
  const max = Number(process.env.REFRESH_CONTENT_MAX || 2500);
  const profiles = await listActiveProfiles(admin, { job: "refresh_listings" });
  // Vrijeme se dijeli da svi profili stanu u jedan GitHub posao.
  const timeBudgetMs = (75 * 60_000) / Math.max(1, only ? 1 : profiles.length);

  for (const profile of profiles) {
    if (only && profile.id !== only) continue;
    const result = await runRefreshContentWorker(admin, {
      profileId: profile.id,
      maxListings: max,
      timeBudgetMs,
      dryRun: process.argv.includes("--dry-run"),
    });
    console.log(`${profile.name}: ${JSON.stringify(result)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
