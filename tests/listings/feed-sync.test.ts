import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";

import { syncFeed } from "../../lib/feed/sync";
import { parseFeedProducts, type FeedProduct } from "../../lib/feed/types";
import type { Database } from "../../types/database";

type Row = Record<string, unknown>;

/** Mala baza u memoriji s filterima koje sync koristi. */
function database(tables: Record<string, Row[]>, onWrite?: (op: string, table: string) => void) {
  const from = (table: string) => {
    let rows = (tables[table] ??= []);
    const filters: Array<(r: Row) => boolean> = [];
    let op = "select";
    let values: Row | Row[] = [];
    let options: { onConflict?: string; ignoreDuplicates?: boolean; head?: boolean } = {};
    let limit = Infinity;
    const run = () => {
      if (op !== "select") onWrite?.(op, table);
      if (op === "upsert") {
        const keys = options.onConflict!.split(",");
        const out = (values as Row[]).map((v) => {
          const old = rows.find((r) => keys.every((k) => r[k] === v[k]));
          if (old) return options.ignoreDuplicates ? old : Object.assign(old, v);
          const row = { id: `${table}-${rows.length}`, ...v };
          rows.push(row);
          return row;
        });
        return { data: out, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit);
      if (op === "update") hit.forEach((r) => Object.assign(r, values));
      if (op === "delete") rows = tables[table] = rows.filter((r) => !hit.includes(r));
      return { data: hit.map((r) => ({ ...r })), count: hit.length, error: null };
    };
    const query: Record<string, unknown> = {
      select: (_: string, o = {}) => ((options = { ...options, ...o }), query),
      upsert: (v: Row[], o: typeof options) => ((op = "upsert"), (values = v), (options = o), query),
      update: (v: Row) => ((op = "update"), (values = v), query),
      delete: () => ((op = "delete"), query),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), query),
      lt: (k: string, v: string) => (filters.push((r) => String(r[k]) < v), query),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), query),
      limit: (n: number) => ((limit = n), query),
      then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(ok, fail),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

const product = (id: string, offers: FeedProduct["offers"] = {}): FeedProduct => ({
  id, title: id, offers, category: { name: "K", slug: "k" }, specs: {},
});
const offer = (price: number) => ({ acquisition_price: price, acquisition_currency: "HUF" });
const existing = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`, feed_uuid: `f${i}`, in_feed: true, last_seen_at: "2020-01-01", import_override: "on",
  }));

test("nestali artikli se označavaju u serijama, uvozna odluka ostaje", async () => {
  const tables: Record<string, Row[]> = { products: existing(1000) };
  const feed = Array.from({ length: 850 }, (_, i) => product(`f${i}`));
  const stats = await syncFeed(database(tables), feed, 0);
  assert.equal(stats.pruned, 150);
  assert.equal(tables.products!.filter((p) => p.in_feed).length, 850);
  assert.ok(tables.products!.every((p) => p.import_override === "on"));
});

test("nepotpun feed ne označava ostatak kao nestao", async () => {
  const tables: Record<string, Row[]> = { products: existing(100) };
  await assert.rejects(syncFeed(database(tables), [product("f0")], 0), /nepotpun/);
  assert.equal(tables.products!.filter((p) => p.in_feed).length, 100);
});

test("neispravan artikal koji je u feedu nije nestao", async () => {
  const parsed = parseFeedProducts([product("f0"), { id: "f1" }]);
  assert.deepEqual(parsed.invalidIds, ["f1"]);
  const tables: Record<string, Row[]> = { products: existing(2) };
  await syncFeed(database(tables), parsed.products, parsed.invalid, parsed.invalidIds);
  assert.equal(tables.products![1]!.in_feed, true);
});

test("ponude se prvo upisuju, a stara se briše samo kad nestane iz feeda", async () => {
  const tables: Record<string, Row[]> = {
    products: existing(1),
    product_offers: [
      { product_id: "p0", origin: "HUF", acquisition_price: 1 },
      { product_id: "p0", origin: "BIH", acquisition_price: 2 },
    ],
  };
  const writes: string[] = [];
  const db = database(tables, (op, table) => table === "product_offers" && writes.push(op));
  await syncFeed(db, [product("f0", { HU: offer(5) })], 0);
  assert.equal(writes[0], "upsert");
  assert.deepEqual(
    tables.product_offers!.map((o) => [o.origin, o.acquisition_price]),
    [["HUF", 5]],
  );
});
