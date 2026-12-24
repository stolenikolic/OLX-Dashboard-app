import assert from "node:assert/strict";
import test from "node:test";

import { submitListing } from "../../lib/listings/submit-listing";
import { OlxApiError } from "../../lib/olx/client";
import type { CreateListingPayload, OlxListingDetail } from "../../lib/olx/types";

const payload: CreateListingPayload = {
  title: "T", category_id: 31, price: 10, listing_type: "sell", state: "new",
  available: false, attributes: [{ id: 1, value: "A" }, { id: 2, value: "B" }],
};
const safe = [{ id: 1, value: "Ostalo" }];
const reject = (status: number, body = "{}") => new OlxApiError(`OLX ${status}`, status, body);

function fake(options: {
  existing?: Partial<OlxListingDetail> | Error;
  create?: Error[];
  publish?: Error[];
} = {}) {
  const calls: string[] = [];
  const sent: unknown[] = [];
  const shift = (list?: Error[]) => {
    const err = list?.shift();
    if (err) throw err;
  };
  return {
    calls, sent,
    getListing: async (id: number) => {
      calls.push("get");
      if (options.existing instanceof Error) throw options.existing;
      return { id, title: "T", price: 1, status: "draft", ...options.existing };
    },
    createListing: async (body: CreateListingPayload) => {
      calls.push("create"); sent.push(body.attributes); shift(options.create);
      return { id: 99, title: "T" };
    },
    updateListing: async (id: number, body: { attributes?: unknown }) => {
      calls.push("update"); sent.push(body.attributes);
      return { id, title: "T", price: 1, status: "draft" };
    },
    publishListing: async () => {
      calls.push("publish"); shift(options.publish);
      return { message: "", status: "active" };
    },
  };
}
const submit = (client: ReturnType<typeof fake>, existingListingId: number | null = null) =>
  submitListing(client, { existingListingId, payload, safeAttributes: safe });

test("odbijeni atributi se ponavljaju jednom sa sigurnim skupom", async () => {
  const client = fake({ create: [reject(422)] });
  assert.equal((await submit(client)).id, 99);
  assert.deepEqual(client.sent, [payload.attributes, safe]);

  const twice = fake({ create: [reject(422), reject(422)] });
  await assert.rejects(submit(twice), /422/);
  assert.equal(twice.calls.length, 2);
});

test("dnevni limit, prijava i kvar servera se ne ponavljaju", async () => {
  const limit = reject(400, '{"error":{"message":"Prekoračili ste limit objave oglasa od 350 po danu!"}}');
  for (const err of [limit, reject(401), reject(403), reject(500)]) {
    const client = fake({ create: [err] });
    await assert.rejects(submit(client));
    assert.deepEqual(client.calls, ["create"]);
  }
});

test("neuspjela objava nastavlja isti draft bez drugog oglasa", async () => {
  const client = fake({ existing: { images: [{ id: 1 }] } });
  const result = await submit(client, 7);
  await result.publish();
  assert.equal(result.id, 7);
  assert.equal(result.hasImages, true);
  assert.deepEqual(client.calls, ["get", "update", "publish"]);
});

test("obrisan draft se pravi ponovo, a kvar servera ne pravi duplikat", async () => {
  assert.equal((await submit(fake({ existing: reject(404) }), 7)).id, 99);
  const down = fake({ existing: reject(503) });
  await assert.rejects(submit(down, 7), /503/);
  assert.deepEqual(down.calls, ["get"]);
});

test("već objavljen oglas se samo ažurira", async () => {
  const result = await submit(fake({ existing: { status: "active" } }), 7);
  assert.equal(result.published, true);
});

test("odbijanje tek pri objavi mijenja atribute i pokušava još jednom", async () => {
  const client = fake({ publish: [reject(422)] });
  await (await submit(client)).publish();
  assert.deepEqual(client.calls, ["create", "publish", "update", "publish"]);
  assert.deepEqual(client.sent[1], safe);
});
