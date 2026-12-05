import { test } from "node:test";
import assert from "node:assert/strict";
import { resultEventFor } from "./result";
import { applyAction, ChinchonState, startMatch, emptyState, addPlayer } from "../chinchon/actions";

test("victoria: youWon al ganador y lose al otro", () => {
  const result = { type: "win", winnerId: "p2" } as const;
  assert.equal(resultEventFor(result, "p1"), "lose");
  assert.equal(resultEventFor(result, "p2"), "youWon");
});

test("empate: los dos reciben tie", () => {
  assert.equal(resultEventFor({ type: "tie" }, "p1"), "tie");
  assert.equal(resultEventFor({ type: "tie" }, "p2"), "tie");
});

/** Fin de ronda con los puntajes dados, listo para que confirmen en el orden indicado. */
function finishByPoints(scores: { p1: number; p2: number }, order: string[]) {
  const s: ChinchonState = emptyState("room1");
  addPlayer(s, "p1");
  addPlayer(s, "p2");
  startMatch(s);
  s.phase = "roundEnd";
  s.scores = { ...scores };
  const outcomes = order.map(id => applyAction(s, id, { type: "nextRound" }));
  return outcomes[outcomes.length - 1].result!;
}

for (const order of [["p1", "p2"], ["p2", "p1"]]) {
  test(`chinchon por puntos, confirma ultimo ${order[1]}: gana el de menos puntos`, () => {
    for (const [scores, winner, loser] of [
      [{ p1: 128, p2: 82 }, "p2", "p1"],
      [{ p1: 40, p2: 100 }, "p1", "p2"],   // con 100 justos ya se pierde
      [{ p1: 130, p2: 105 }, "p2", "p1"],  // los dos pasaron 100
    ] as const) {
      const result = finishByPoints(scores, order);
      assert.equal(resultEventFor(result, winner), "youWon");
      assert.equal(resultEventFor(result, loser), "lose");
    }
  });

  test(`chinchon por puntos, confirma ultimo ${order[1]}: mismo puntaje es empate`, () => {
    const result = finishByPoints({ p1: 110, p2: 110 }, order);
    assert.deepEqual(result, { type: "tie" });
  });
}
