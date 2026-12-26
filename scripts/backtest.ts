// Replays finished puzzles and compares ways of treating used words.
//
//   bun scripts/backtest.ts [--from 2026-02-01] [--opener tares]
//
// Each day sees only the games before it. The player types the opener, then
// always takes the top suggestion. Prints totals only, never an answer.
import { parseArgs } from "node:util";
import type { Row, TileState } from "../src/board.ts";
import { buildCandidateAnswers, loadPastGames, loadWords } from "../src/hurdle/data.ts";
import { reuseModel } from "../src/hurdle/prior.ts";
import { gameDate } from "../src/hurdle/refresh.ts";
import { constraintsFromRows, rank, type UsedWords } from "../src/hurdle/suggest.ts";
import { applyConstraints } from "../src/hurdle/query.ts";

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
    let left = applyConstraints(way.pool, c);
    if (left.length === 0 && way.fallback) left = applyConstraints(way.fallback, c);
    const next = rank(left, way.used)[0];
    if (!next) return null;
    guess = next.word;
  }
  return null;
}

const words = loadWords();
const games = (await loadPastGames()).map((g) => g.toLowerCase());
const results: Record<string, { got: (number | null)[]; impossible: number }> = {};
const reused: boolean[] = [];

for (let game = 0; game < games.length; game++) {
  if (gameDate(game) < values.from!) continue;
  const answer = games[game]!;
  const before = games.slice(0, game);
  const all = [...new Set([...words, ...before])];
  const unused = buildCandidateAnswers(words, before);
  const { used } = reuseModel(before, words);
  const flat = new Map([...used].map(([w, u]) => [w, { ...u, weight: 1 }] as const));
  reused.push(used.has(answer));
  const ways: Record<string, Way> = {
    "old: exclude used words": { pool: unused },
    "old, then all words if none match": { pool: unused, fallback: all },
    "all words equal": { pool: all, used: flat },
    "new: weighted": { pool: all, used },
  };
  for (const [name, way] of Object.entries(ways)) {
    const r = (results[name] ??= { got: [], impossible: 0 });
    r.got.push(play(answer, way));
    if (!way.pool.includes(answer) && !way.fallback?.includes(answer)) r.impossible++;
  }
}

const mean = (xs: number[]) => (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3);
console.log(`${reused.length} days from ${values.from}, ${reused.filter(Boolean).length} reused answers, opener ${values.opener}`);
for (const [name, { got, impossible }] of Object.entries(results)) {
  const solved = got.filter((g) => g !== null);
  const on = (r: boolean) => got.filter((_, i) => reused[i] === r);
  const part = (r: boolean) => `${on(r).filter((g) => g !== null).length}/${on(r).length}`;
  console.log(
    `${name.padEnd(34)} solved ${solved.length}/${got.length}  avg when solved ${mean(solved)}  avg, loss = 7 ${mean(got.map((g) => g ?? 7))}` +
      `  new answers ${part(false)}  reused ${part(true)}  could never win ${impossible}`,
  );
}
