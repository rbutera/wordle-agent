// Replays finished puzzles and compares ways of treating used words.
//
//   bun scripts/backtest.ts [--from 2026-02-01] [--opener tares]
//
// Each day sees only the games before it. The player types the opener, then
// always takes the top suggestion. Prints totals only, never an answer.
import { parseArgs } from "node:util";
import type { Row, TileState } from "../src/board.ts";
import { buildCandidateAnswers, loadGuesses, loadPastGames, loadWords } from "../src/hurdle/data.ts";
import { reuseModel } from "../src/hurdle/prior.ts";
import { gameDate } from "../src/hurdle/refresh.ts";
import { constraintsFromRows, suggest, type UsedWords } from "../src/hurdle/suggest.ts";

const { values } = parseArgs({ options: { from: { type: "string", default: "2026-02-01" }, opener: { type: "string", default: "tares" } } });

function scoreGuess(guess: string, answer: string): Row {
  const left = new Map<string, number>();
  for (let i = 0; i < 5; i++) if (guess[i] !== answer[i]) left.set(answer[i]!, (left.get(answer[i]!) ?? 0) + 1);
  const tiles = Array.from(guess).map((letter, i) => {
    let state: TileState = "absent";
    if (letter === answer[i]) state = "correct";
    else if ((left.get(letter) ?? 0) > 0) {
      state = "present";
      left.set(letter, left.get(letter)! - 1);
    }
    return { letter, state };
  });
  return { word: guess, tiles, evaluated: true };
}

interface Way {
  pool: string[];
  used?: UsedWords;
  guesses?: string[];
  /** Pool to switch to when nothing matches. */
  fallback?: string[];
}

/** Guesses needed, or null if not solved in six. */
function play(answer: string, way: Way): number | null {
  const rows: Row[] = [];
  let guess = values.opener!;
  for (let n = 1; n <= 6; n++) {
    if (guess === answer) return n;
    rows.push(scoreGuess(guess, answer));
    const c = constraintsFromRows(rows);
    const next = suggest(way.pool, c, 1, way.used, way.guesses).suggestions[0] ?? suggest(way.fallback ?? [], c, 1).suggestions[0];
    if (!next) return null;
    guess = next.word;
  }
  return null;
}

const words = loadWords();
const guesses = loadGuesses();
const ordinary = new Set(words);
const games = (await loadPastGames()).map((g) => g.toLowerCase());
const results: Record<string, { got: (number | null)[]; impossible: number }> = {};
const kinds: ("ordinary" | "reused" | "rare")[] = [];

for (let game = 0; game < games.length; game++) {
  if (gameDate(game) < values.from!) continue;
  const answer = games[game]!;
  const before = games.slice(0, game);
  const all = [...new Set([...words, ...before])];
  const unused = buildCandidateAnswers(words, before);
  const { used } = reuseModel(before, words);
  const flat = new Map([...used].map(([w, u]) => [w, { ...u, weight: 1 }] as const));
  kinds.push(used.has(answer) ? "reused" : ordinary.has(answer) ? "ordinary" : "rare");
  const ways: Record<string, Way> = {
    "old: exclude used words": { pool: unused },
    "old, then all words if none match": { pool: unused, fallback: all },
    "all words equal": { pool: all, used: flat },
    "weighted, no rare words": { pool: all, used },
    "weighted, with rare words": { pool: all, used, guesses },
  };
  for (const [name, way] of Object.entries(ways)) {
    const r = (results[name] ??= { got: [], impossible: 0 });
    r.got.push(play(answer, way));
    if (!way.pool.includes(answer) && !way.fallback?.includes(answer) && !way.guesses?.includes(answer)) r.impossible++;
  }
}

const mean = (xs: (number | null)[]) => (xs.reduce<number>((a, g) => a + (g ?? 7), 0) / xs.length).toFixed(3);
const count = (k: string) => kinds.filter((x) => x === k).length;
console.log(`${kinds.length} days from ${values.from}: ${count("ordinary")} ordinary, ${count("reused")} reused, ${count("rare")} rare. Opener ${values.opener}. A loss counts as 7.`);
for (const [name, { got, impossible }] of Object.entries(results)) {
  const part = (label: string, xs: (number | null)[]) => `${label} ${xs.filter((g) => g !== null).length}/${xs.length} avg ${mean(xs)}`;
  const parts = (["ordinary", "reused", "rare"] as const).map((k) => part(k, got.filter((_, i) => kinds[i] === k)));
  console.log(`${name.padEnd(34)} ${[part("all", got), ...parts].join("  ")}  could never win ${impossible}`);
}
const [a, b] = [results["weighted, no rare words"]!.got, results["weighted, with rare words"]!.got];
const change = (k: string, better: boolean) => a.filter((g, i) => kinds[i] === k && (better ? (b[i] ?? 7) < (g ?? 7) : (b[i] ?? 7) > (g ?? 7))).length;
console.log(`rare words added: ordinary days better ${change("ordinary", true)}, worse ${change("ordinary", false)}`);
