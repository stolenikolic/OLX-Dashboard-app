/**
 * Izvještaj spremnosti artikala za OLX, po kategoriji i profilu.
 * Čita feed i bazu; ne poziva OLX i ne upisuje ništa osim izlaznog fajla.
 *
 * npm run report:readiness -- [--out=docs/fajl.md]
 */
import { writeFileSync } from "node:fs";

import { fetchFeed } from "../lib/feed/fetch";
import { getOlxCategoryName } from "../lib/listings/attribute-catalog";
import type { AttributeMappingRow } from "../lib/listings/map-attributes";
import {
  assessReadiness,
  type Readiness,
  type ReadinessStatus,
} from "../lib/listings/readiness";
import { createAdminClient } from "../lib/supabase/admin";

const PAGE = 1000;
const PARALLEL = 6;
const STATUSES: ReadinessStatus[] = [
  "READY",
  "READY_APPROX",
  "EXCLUDED",
  "CANNOT_POST",
];

type Admin = ReturnType<typeof createAdminClient>;
type Counter = Map<string, number>;

const add = (c: Counter, key: string) => c.set(key, (c.get(key) ?? 0) + 1);
const top = (c: Counter, limit = Infinity) =>
  [...c].sort((a, b) => b[1] - a[1]).slice(0, limit);
const num = (n: number) => n.toLocaleString("de-DE");
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");

function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error || res.data == null) {
    throw new Error(`Čitanje baze nije uspjelo: ${res.error?.message ?? "nema podataka"}`);
  }
  return res.data;
}

/** Artikli (feed_uuid) koji na profilu već imaju oglas; "failed" se ponavlja. */
async function loadListed(admin: Admin, profileId: string): Promise<Set<string>> {
  const { count, error } = await admin
    .from("listings")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", profileId);
  if (error) throw new Error(`Brojanje oglasa nije uspjelo: ${error.message}`);

  const listed = new Set<string>();
  const pages = Math.ceil((count ?? 0) / PAGE);
  for (let start = 0; start < pages; start += PARALLEL) {
    const batch = Array.from(
      { length: Math.min(PARALLEL, pages - start) },
      (_, i) => (start + i) * PAGE,
    );
    const results = await Promise.all(
      batch.map((from) =>
        admin
          .from("listings")
          .select("status, products(feed_uuid)")
          .eq("profile_id", profileId)
          .order("id")
          .range(from, from + PAGE - 1),
      ),
    );
    for (const row of results.flatMap(unwrap)) {
      if (row.status !== "failed" && row.products) listed.add(row.products.feed_uuid);
    }
  }
  return listed;
}

async function main() {
  const date = new Date().toISOString().slice(0, 10);
  const out =
    process.argv.find((a) => a.startsWith("--out="))?.slice(6) ??
    `docs/feed-olx-spremnost-${date}.md`;
  const admin = createAdminClient();

  const [feed, categories, mappings, profiles, priorities, blacklist] =
    await Promise.all([
      fetchFeed(),
      admin
        .from("categories")
        .select("id, internal_slug, internal_name, olx_category_id, is_postable")
        .then(unwrap),
      admin
        .from("attribute_mappings")
        .select(
          "category_id, spec_key, olx_attribute_id, required, fallback_value, attribute_value_mappings(feed_value, olx_value)",
        )
        .limit(PAGE)
        .then(unwrap),
      admin.from("profiles").select("id, name").order("name").then(unwrap),
      admin
        .from("profile_category_priority")
        .select("profile_id, category_id, enabled")
        .limit(PAGE)
        .then(unwrap),
      admin.from("products").select("feed_uuid").eq("blacklisted", true).limit(PAGE).then(unwrap),
    ]);
  console.log(`Feed: ${feed.products.length} artikala (neispravnih ${feed.invalid}).`);
  if (mappings.length === PAGE || priorities.length === PAGE || blacklist.length === PAGE) {
    throw new Error("Tabela ima više od 1000 redova; dodati straničenje.");
  }

  const listedByProfile = new Map(
    await Promise.all(
      profiles.map(async (p) => [p.id, await loadListed(admin, p.id)] as const),
    ),
  );

  const categoryBySlug = new Map(categories.map((c) => [c.internal_slug, c]));
  const mappingsByCategory = new Map<string, AttributeMappingRow[]>();
  for (const m of mappings) {
    const list = mappingsByCategory.get(m.category_id) ?? [];
    list.push(m);
    mappingsByCategory.set(m.category_id, list);
  }

  type Group = {
    name: string;
    slug: string;
    mapped: boolean;
    total: number;
    status: Counter;
    targets: Counter;
    reasons: Counter;
  };
  const groups = new Map<string, Group>();
  const totals: Counter = new Map();
  const blockers: Counter = new Map();
  const assessed: Array<{ id: string; slug: string; result: Readiness }> = [];

  for (const p of feed.products) {
    const slug = p.category.slug;
    const cat = categoryBySlug.get(slug);
    const offers = [p.offers.HU, p.offers.BA];
    const result = assessReadiness({
      slug,
      title: p.title,
      specs: p.specs,
      baseOlxCategoryId: cat?.olx_category_id ?? null,
      mappings: (cat && mappingsByCategory.get(cat.id)) ?? [],
      hasImage: Boolean(p.main_image),
      hasOffer: offers.some((o) => o != null && o.acquisition_price > 0),
    });
    assessed.push({ id: p.id, slug, result });

    const g: Group = groups.get(slug) ?? {
      name: p.category.name,
      slug,
      mapped: cat?.olx_category_id != null && cat.is_postable,
      total: 0,
      status: new Map(),
      targets: new Map(),
      reasons: new Map(),
    };
    groups.set(slug, g);
    g.total++;
    add(g.status, result.status);
    add(totals, result.status);
    if (result.olxCategoryId != null && result.status !== "EXCLUDED") {
      add(g.targets, String(result.olxCategoryId));
    }
    for (const r of result.reasons) {
      add(g.reasons, r);
      if (result.status === "CANNOT_POST") add(blockers, r);
    }
  }

  const sum = STATUSES.reduce((s, k) => s + (totals.get(k) ?? 0), 0);
  if (sum !== feed.products.length) {
    throw new Error(`Zbir statusa ${sum} se ne slaže s feedom ${feed.products.length}.`);
  }

  const blacklisted = new Set(blacklist.map((b) => b.feed_uuid));
  const profileTables = profiles.map((profile) => {
    const rows = priorities.filter((r) => r.profile_id === profile.id);
    const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.category_id));
    const counts: Counter = new Map();
    for (const { id, slug, result } of assessed) {
      const cat = categoryBySlug.get(slug);
      let key: string;
      if (listedByProfile.get(profile.id)?.has(id)) key = "Već ima oglas";
      else if (result.status === "EXCLUDED") key = "Isključena kategorija";
      else if (result.status === "CANNOT_POST") key = "Nema slike, cijene ili ponude";
      else if (blacklisted.has(id)) key = "Artikal ručno blokiran";
      // Bez ijednog uključenog reda red za objavu uzima sve mapirane kategorije.
      else if (
        cat?.olx_category_id == null ||
        !cat.is_postable ||
        (enabled.size > 0 && !enabled.has(cat.id))
      ) {
        key = "Kategorija još nije uključena";
      } else key = `Čeka objavu: ${result.status}`;
      add(counts, key);
    }
    return { name: profile.name, counts };
  });

  const lines = [
    `# Spremnost feeda za OLX — ${date}`,
    "",
    "Izvještaj je napravljen komandom `npm run report:readiness`. Čita feed i bazu; na OLX i u bazu ništa nije upisano.",
    "",
    `Artikala u feedu: **${num(feed.products.length)}**. Zbir statusa: **${num(sum)}**.`,
    ...(feed.invalid > 0 ? [`Neispravnih zapisa u feedu: ${num(feed.invalid)}.`] : []),
    "",
    "| Status | Artikala | Značenje |",
    "|---|---:|---|",
    `| READY | ${num(totals.get("READY") ?? 0)} | Svi obavezni atributi su tačni i odredište je jasno |`,
    `| READY_APPROX | ${num(totals.get("READY_APPROX") ?? 0)} | Objavljuje se; neki atribut ide kao Ostalo, najbliža ili rezervna vrijednost |`,
    `| EXCLUDED | ${num(totals.get("EXCLUDED") ?? 0)} | Kategorija je izričito isključena |`,
    `| CANNOT_POST | ${num(totals.get("CANNOT_POST") ?? 0)} | ${top(blockers).map(([r, n]) => `${r}: ${num(n)}`).join("; ") || "Nema takvih"} |`,
    "",
    "Status govori da li artikal ima sve za oglas. Da li je kategorija uključena za profil je odvojeno, u sljedećoj tabeli.",
    "",
    "## Po profilu",
    "",
    ...profileTables.flatMap(({ name, counts }) => [
      `### ${name}`,
      "",
      "| Stanje | Artikala |",
      "|---|---:|",
      ...top(counts).map(([k, n]) => `| ${k} | ${num(n)} |`),
      "",
    ]),
    "## Po kategoriji",
    "",
    "`Uključena` znači da kategorija ima upisano OLX odredište u bazi. Broj uz razlog je broj artikala.",
    "",
    "| Kategorija | Uključena | Ukupno | READY | APPROX | EXCL. | CANNOT | OLX odredišta | Šta je približno ili nedostaje |",
    "|---|---|---:|---:|---:|---:|---:|---|---|",
    ...[...groups.values()]
      .sort((a, b) => b.total - a.total)
      .map((g) => {
        const targets = top(g.targets)
          .map(([id, n]) => {
            const name = getOlxCategoryName(Number(id));
            return `#${id}${name ? ` ${name}` : ""}${g.targets.size > 1 ? ` (${num(n)})` : ""}`;
          })
          .join("; ");
        const reasons = top(g.reasons, 5)
          .map(([r, n]) => `${r} (${num(n)})`)
          .join("; ");
        return `| ${cell(g.name)} (\`${g.slug}\`) | ${g.mapped ? "da" : "ne"} | ${num(g.total)} | ${STATUSES.map((s) => num(g.status.get(s) ?? 0)).join(" | ")} | ${cell(targets) || "—"} | ${cell(reasons) || "—"} |`;
      }),
    "",
  ];
  writeFileSync(out, lines.join("\n"), "utf8");
  console.log(STATUSES.map((s) => `${s}=${totals.get(s) ?? 0}`).join(", "));
  console.log(`Izvještaj: ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
