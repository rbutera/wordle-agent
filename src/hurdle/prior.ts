// How likely each word is to be today's answer, given every finished puzzle.
//
// NYT began reusing answers in February 2026. Nothing here is typed in: the
// reuse rate and its age profile are counted from the games list, so they
// follow NYT if it changes its habits. An unused word always weighs 1.
import { gameDate } from "./refresh.ts";

/** The reuse rate is counted over this many most recent games. */
const RATE_WINDOW = 365;
/** Used words are split into this many equal groups, longest unused first. */
const AGE_GROUPS = 5;

export interface UsedWord {
  /** Relative to an unused word, which weighs 1. */
  weight: number;
  /** Date of its latest appearance, YYYY-MM-DD. */
  lastUsed: string;
}

export interface ReuseModel {
  /** Share of recent puzzles that reused an old answer. */
  rate: number;
  /** Share of reuses that came from each age group, longest unused first. */
  ageShares: number[];
  used: Map<string, UsedWord>;
}

/** The age group of the word at `rank` (0 = longest unused) among `total`. */
const ageGroup = (rank: number, total: number) => Math.min(AGE_GROUPS - 1, Math.floor((rank / total) * AGE_GROUPS));

/** `games[n]` is the answer to puzzle n; `words` is the pool of ordinary words. */
export function reuseModel(games: string[], words: string[]): ReuseModel {
  const lastGame = new Map<string, number>(); // kept in order of latest use, oldest first
  const reusesByAge = Array.from({ length: AGE_GROUPS }, () => 0);
  let recentReuses = 0;

  games.forEach((raw, game) => {
    const word = raw.toLowerCase();
    if (lastGame.has(word)) {
      let rank = 0;
      for (const w of lastGame.keys()) {
        if (w === word) break;
        rank++;
      }
      reusesByAge[ageGroup(rank, lastGame.size)]!++;
      if (game >= games.length - RATE_WINDOW) recentReuses++;
      lastGame.delete(word);
    }
    lastGame.set(word, game);
  });

  // Half a count (rate) and one count per group (ages) keep every weight above
  // zero: a reuse nobody has seen yet is unlikely, not impossible.
  const rate = (recentReuses + 0.5) / (Math.min(games.length, RATE_WINDOW) + 1);
  const reuses = reusesByAge.reduce((a, b) => a + b, 0);
  const ageShares = reusesByAge.map((n) => (n + 1) / (reuses + AGE_GROUPS));

  const groupSizes = Array.from({ length: AGE_GROUPS }, () => 0);
  for (let rank = 0; rank < lastGame.size; rank++) groupSizes[ageGroup(rank, lastGame.size)]!++;
  const unused = words.filter((w) => !lastGame.has(w.toLowerCase())).length;
  const unusedChance = (1 - rate) / Math.max(1, unused);

  const used = new Map<string, UsedWord>();
  let rank = 0;
  for (const [word, game] of lastGame) {
    const group = ageGroup(rank++, lastGame.size);
    used.set(word, { weight: (rate * ageShares[group]!) / groupSizes[group]! / unusedChance, lastUsed: gameDate(game) });
  }
  return { rate, ageShares, used };
}
