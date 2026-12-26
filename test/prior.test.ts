import { describe, expect, it } from "bun:test";
import { reuseModel } from "../src/hurdle/prior.ts";
import { rank, suggest } from "../src/hurdle/suggest.ts";
import { loadGuesses, loadPastGames } from "../src/hurdle/data.ts";
import { emptyConstraints } from "../src/hurdle/constraints.ts";

/** Distinct made-up words: zaaaa, zbaaa, ... */
const fake = (n: number) => "z" + String.fromCharCode(97 + (n % 26), 97 + (Math.floor(n / 26) % 26)) + "aa";
const games = Array.from({ length: 100 }, (_, i) => fake(i));

describe("reuseModel", () => {
  it("keeps used words possible but unlikely when nothing was ever reused", () => {
    const m = reuseModel(games, ["crane", "moist", ...games]);
    expect(m.rate).toBeLessThan(0.01);
    expect(m.used.size).toBe(100);
    for (const u of m.used.values()) {
      expect(u.weight).toBeGreaterThan(0);
      expect(u.weight).toBeLessThan(0.01);
    }
    expect(m.used.has("crane")).toBe(false);
  });

  it("counts the rate, and learns that long-unused words come back more", () => {
    const reused = [...games, fake(0), fake(1), fake(2), fake(3)]; // each the longest unused at the time
    const m = reuseModel(reused, ["crane", ...games]);
    expect(m.rate).toBeCloseTo(4.5 / 105, 10);
    expect(m.ageShares[0]).toBeCloseTo(5 / 9, 10);
    expect(m.used.get(fake(4))!.weight).toBeGreaterThan(m.used.get(fake(99))!.weight * 4);
    // a word that just came back counts as recent
    expect(m.used.get(fake(0))!.weight).toBe(m.used.get(fake(99))!.weight);
    expect(m.used.get(fake(0))!.lastUsed).toBe("2021-09-27");
    expect(m.used.get(fake(4))!.lastUsed).toBe("2021-06-23");
  });

  it("gives used words the measured reuse rate as their total share", () => {
    const words = ["crane", "moist", "joist"];
    const m = reuseModel([...games, fake(0)], words);
    const usedTotal = [...m.used.values()].reduce((a, u) => a + u.weight, 0);
    expect(usedTotal / (usedTotal + words.length)).toBeCloseTo(m.rate, 10);
  });

  it("follows recent habits: old reuses leave the rate window", () => {
    const later = Array.from({ length: 365 }, (_, i) => "y" + fake(i).slice(1, 3) + "bb");
    expect(reuseModel([...games, fake(0), ...later], games).rate).toBeCloseTo(0.5 / 366, 10);
  });
});

describe("ranking with used words", () => {
  const used = new Map([["moist", { weight: 0.01, lastUsed: "2022-01-02" }]]);

  it("puts a used word below comparable unused ones, and says when it was used", () => {
    const { total, usedBefore, suggestions } = suggest(["hoist", "joist", "moist"], emptyConstraints(), 10, used);
    expect([total, usedBefore]).toEqual([3, 1]);
    expect(suggestions[2]).toMatchObject({ word: "moist", lastUsed: "2022-01-02" });
    expect(suggestions[0]).not.toHaveProperty("lastUsed");
  });

  it("still offers a used word when it is all that is left", () => {
    expect(rank(["moist"], used).map((s) => s.word)).toEqual(["moist"]);
  });
});

describe("rare words", () => {
  const pool = ["hoist", "joist", "moist"];
  const guesses = ["foist", "joist", "roist", "zzzzz"];

  it("come after the whole pool, flagged, and are counted apart", () => {
    const out = suggest(pool, { ...emptyConstraints(), greys: ["z"] }, 10, new Map(), guesses);
    expect([out.total, out.rare]).toEqual([3, 2]);
    expect(out.suggestions.map((s) => s.rare ?? false)).toEqual([false, false, false, true, true]);
  });

  it("never change the order or scores of the pool", () => {
    const alone = suggest(pool, emptyConstraints(), 3).suggestions;
    expect(suggest(pool, emptyConstraints(), 3, new Map(), loadGuesses()).suggestions).toEqual(alone);
  });

  it("are offered when nothing else fits", () => {
    const out = suggest(pool, { ...emptyConstraints(), greens: ["f", null, null, null, null] }, 5, new Map(), guesses);
    expect(out.suggestions).toEqual([{ word: "foist", score: 0, rare: true }]);
  });

  it("the guess list covers every past answer", async () => {
    const all = new Set(loadGuesses());
    expect((await loadPastGames()).filter((g) => !all.has(g.toLowerCase())).length).toBe(0);
  });
});
