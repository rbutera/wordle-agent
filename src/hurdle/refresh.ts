// Past-answers refresh.
//
// The repo's daily workflow (`--bundled`) builds data/past-answers.txt from
// johnfoland/nyt-wordle-played, a CC0 dataset published for programs. Everyone
// else (the local CLI, the Hurdle repo) reads the copy this repo publishes.
//
// Hard rule: a puzzle whose day has not finished in London never gets through.
import path from "node:path";
import { parseWordList } from "./data.ts";

export const SOURCE_URL = "https://raw.githubusercontent.com/johnfoland/nyt-wordle-played/master/played_5.json";
const PUBLISHED_BASE = "https://raw.githubusercontent.com/rbutera/wordle-agent/main/data";
export const PUBLISHED_URL = `${PUBLISHED_BASE}/past-answers.txt`;
export const PUBLISHED_META_URL = `${PUBLISHED_BASE}/past-answers.meta.json`;
export const PUBLISHED_GAMES_URL = `${PUBLISHED_BASE}/past-answers.games.txt`;

const DAY_MS = 86_400_000;
/** Wordle #0 was the puzzle for 19 June 2021; one game a day since. */
const GAME_ZERO = Date.UTC(2021, 5, 19);
/** A refresh may correct a few words, never drop a chunk of the list. */
const MAX_REMOVED = 5;

export interface PastAnswersMeta {
  /** Last puzzle included. */
  throughGame: number;
  /** That puzzle's date, YYYY-MM-DD. */
  throughDate: string;
  /** Distinct words in the list. NYT repeats answers, so this is below the game count. */
  count: number;
}

export interface PastAnswers {
  words: string[];
  /** The answer to every finished puzzle; the index is the game number. */
  games: string[];
  meta: PastAnswersMeta;
}

export function gameDate(game: number): string {
  return new Date(GAME_ZERO + game * DAY_MS).toISOString().slice(0, 10);
}

export function londonDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Parses the source's `{ played: { "<game>": "WORD" } }`, keeping only puzzles
 * whose London day has finished. Error messages never contain an answer.
 */
export function parsePlayed(raw: string, now: Date = new Date()): PastAnswers {
  let played: unknown;
  try {
    played = (JSON.parse(raw) as { played?: unknown } | null)?.played;
  } catch {
    throw new Error("past-answers source is not valid JSON");
  }
  if (!played || typeof played !== "object" || Array.isArray(played)) throw new Error("past-answers source has no `played` map");

  const today = londonDate(now);
  const finished: [number, string][] = [];
  for (const [key, word] of Object.entries(played)) {
    if (!/^\d{1,6}$/.test(key)) throw new Error("past-answers source has a bad game number");
    const game = Number(key);
    if (gameDate(game) >= today) continue;
    if (typeof word !== "string" || !/^[A-Za-z]{5}$/.test(word)) throw new Error(`past-answers source: game ${game} is not a five-letter word`);
    finished.push([game, word.toUpperCase()]);
  }
  if (finished.length === 0) throw new Error("past-answers source lists no finished games");
  finished.sort((a, b) => a[0] - b[0]);

  const throughGame = finished[finished.length - 1]![0];
  if (finished.length !== throughGame + 1) throw new Error(`past-answers source has gaps: ${finished.length} games up to #${throughGame}`);

  const games = finished.map(([, word]) => word);
  const words = [...new Set(games)].sort();
  return { words, games, meta: { throughGame, throughDate: gameDate(throughGame), count: words.length } };
}

/** Checks the files this repo publishes against each other. */
export function parsePublished(rawWords: string, rawGames: string, rawMeta: string, now: Date = new Date()): PastAnswers {
  const words = parseWordList(rawWords).map((w) => w.toUpperCase());
  const { throughGame, throughDate, count } = JSON.parse(rawMeta) as PastAnswersMeta;
  if (!Number.isInteger(throughGame) || throughDate !== gameDate(throughGame)) throw new Error("published past answers: bad meta file");
  if (throughDate >= londonDate(now)) throw new Error("published past answers include a puzzle whose day has not finished; refusing them");
  if (words.length === 0 || words.length !== count) throw new Error(`published past answers: ${words.length} words, meta says ${count}`);
  const games = parseGames(rawGames);
  if (games.length !== throughGame + 1 || new Set(games).size !== count) throw new Error("published past answers: the games file does not match the list");
  return { words, games, meta: { throughGame, throughDate, count } };
}

/** One uppercase word per line, line 1 is game #0. */
export function parseGames(raw: string): string[] {
  const games = raw.trim().split(/\r?\n/);
  if (!games.every((g) => /^[A-Z]{5}$/.test(g))) throw new Error("past-answers games file has a bad line");
  return games;
}

export function gamesPathFor(listPath: string): string {
  return path.join(path.dirname(listPath), `${path.basename(listPath, ".txt")}.games.txt`);
}

export function metaPathFor(listPath: string): string {
  return path.join(path.dirname(listPath), `${path.basename(listPath, ".txt")}.meta.json`);
}

async function get(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status} ${res.statusText}`);
  return res.text();
}

export interface UpdateResult extends PastAnswersMeta {
  total: number;
  added: string[];
  removed: string[];
  changed: boolean;
  outputPath: string;
}

/** Fetches, checks, diffs against `outputPath`, and writes the list, games and meta files only when changed. */
export async function updatePastAnswers(outputPath: string, from: "source" | "published", now: Date = new Date()): Promise<UpdateResult> {
  const { words, games, meta } =
    from === "source"
      ? parsePlayed(await get(SOURCE_URL), now)
      : parsePublished(await get(PUBLISHED_URL), await get(PUBLISHED_GAMES_URL), await get(PUBLISHED_META_URL), now);

  const list = Bun.file(outputPath);
  const metaPath = metaPathFor(outputPath);
  const metaFile = Bun.file(metaPath);
  const existing = (await list.exists()) ? parseWordList(await list.text()).map((w) => w.toUpperCase()) : [];

  const nextSet = new Set(words);
  const existingSet = new Set(existing);
  const added = words.filter((w) => !existingSet.has(w));
  const removed = existing.filter((w) => !nextSet.has(w));
  if (removed.length > MAX_REMOVED) throw new Error(`refresh would remove ${removed.length} past answers; refusing`);

  const nextMeta = JSON.stringify(meta, null, 2) + "\n";
  const wordsChanged = added.length > 0 || removed.length > 0;
  const metaChanged = !(await metaFile.exists()) || (await metaFile.text()) !== nextMeta;
  const gamesPath = gamesPathFor(outputPath);
  const nextGames = games.join("\n") + "\n";
  const gamesChanged = !(await Bun.file(gamesPath).exists()) || (await Bun.file(gamesPath).text()) !== nextGames;
  if (wordsChanged) await Bun.write(outputPath, words.join("\n") + "\n");
  if (gamesChanged) await Bun.write(gamesPath, nextGames);
  if (metaChanged) await Bun.write(metaPath, nextMeta);

  return { ...meta, total: words.length, added, removed, changed: wordsChanged || gamesChanged || metaChanged, outputPath };
}
