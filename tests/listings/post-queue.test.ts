import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCategoryQueue,
  getNextCategoryInQueue,
  rotateCategoryQueue,
} from "@/lib/listings/post-queue";

const categories = ["toneri", "antene", "procesori", "laptopi", "nova", "serveri"].map(
  (slug) => ({ id: slug, internal_slug: slug }),
);
const row = (id: string, priority: number, always_first = false, enabled = true) => ({
  category_id: id,
  priority,
  always_first,
  enabled,
});
const rows = [
  row("toneri", 900),
  row("antene", 100),
  row("procesori", 2, true),
  row("laptopi", 1, true),
  row("serveri", 3, true, false),
];
const ids = (queue: Array<{ categoryId: string }>) => queue.map((c) => c.categoryId);

test("stalne kategorije idu prve, isključena ispada, nova bez podešavanja ostaje", () => {
  assert.deepEqual(ids(buildCategoryQueue(categories, rows)), [
    "laptopi",
    "procesori",
    "antene",
    "toneri",
    "nova",
  ]);
});

test("rotacija ne pomjera stalne kategorije", () => {
  const queue = buildCategoryQueue(categories, rows);
  assert.deepEqual(ids(rotateCategoryQueue(queue, "toneri")), [
    "laptopi",
    "procesori",
    "toneri",
    "nova",
    "antene",
  ]);
  assert.deepEqual(ids(rotateCategoryQueue(queue, "laptopi")), ids(queue));
  assert.deepEqual(ids(rotateCategoryQueue(queue, null)), ids(queue));
});

test("krug ostalih kategorija se zatvara bez stalnih", () => {
  const rest = buildCategoryQueue(categories, rows).filter((c) => !c.alwaysFirst);
  assert.equal(getNextCategoryInQueue(rest, "nova"), "antene");
});

test("bez ikakvih podešavanja red ostaje abecedni", () => {
  assert.deepEqual(ids(buildCategoryQueue(categories, [])), [
    "antene",
    "laptopi",
    "nova",
    "procesori",
    "serveri",
    "toneri",
  ]);
});
