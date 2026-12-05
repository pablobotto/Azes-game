import { test } from "node:test";
import assert from "node:assert/strict";
import { voteRematch } from "./rematch";

const members = ["p1", "p2"];

for (const [first, second] of [["p1", "p2"], ["p2", "p1"]]) {
  test(`arranca cuando estan los dos (primero ${first})`, () => {
    const votes = new Set<string>();
    assert.equal(voteRematch(votes, members, first, 2), false);
    assert.equal(voteRematch(votes, members, second, 2), true);
    assert.equal(votes.size, 0, "la proxima revancha empieza de cero");
  });
}

test("pedirla dos veces no cuenta doble", () => {
  const votes = new Set<string>();
  assert.equal(voteRematch(votes, members, "p1", 2), false);
  assert.equal(voteRematch(votes, members, "p1", 2), false);
});

test("si el rival se fue no arranca", () => {
  assert.equal(voteRematch(new Set(["p2"]), ["p1"], "p1", 2), false);
});
