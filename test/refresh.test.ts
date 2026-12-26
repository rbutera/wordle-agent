import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gameDate, gamesPathFor, londonDate, metaPathFor, parsePlayed, parsePublished, updatePastAnswers } from "../src/hurdle/refresh.ts";

// Made-up words; games 0..4 are 19 to 23 June 2021.
const WORDS = ["zzaaa", "ZZBBB", "ZZCCC", "ZZAAA", "ZZDDD"];
const source = (words: unknown[] = WORDS) => JSON.stringify({ played: Object.fromEntries(words.map((w, i) => [String(i), w])) });
const at = (iso: string) => new Date(iso);

describe("parsePlayed", () => {
  it("maps game numbers to dates", () => {
    expect(gameDate(0)).toBe("2021-06-19");
    expect(gameDate(1902)).toBe("2026-09-03");
  });

  it("sorts, uppercases and dedupes repeats", () => {
    expect(parsePlayed(source(), at("2021-07-01T12:00:00Z"))).toEqual({
      words: ["ZZAAA", "ZZBBB", "ZZCCC", "ZZDDD"],
      games: ["ZZAAA", "ZZBBB", "ZZCCC", "ZZAAA", "ZZDDD"],
      meta: { throughGame: 4, throughDate: "2021-06-23", count: 4 },
    });
  });

  it("drops today's and future answers", () => {
    const { words, games, meta } = parsePlayed(source(), at("2021-06-21T12:00:00Z"));
    expect(games).toEqual(["ZZAAA", "ZZBBB"]);
    expect(words).toEqual(["ZZAAA", "ZZBBB"]);
    expect(meta.throughDate).toBe("2021-06-20");
  });

  it("uses the London day, not the UTC day", () => {
    // 23:30 UTC on the 22nd is 00:30 BST on the 23rd: the 22nd has finished.
    expect(londonDate(at("2021-06-22T23:30:00Z"))).toBe("2021-06-23");
    expect(parsePlayed(source(), at("2021-06-22T22:59:00Z")).meta.throughDate).toBe("2021-06-21");
    expect(parsePlayed(source(), at("2021-06-22T23:30:00Z")).meta.throughDate).toBe("2021-06-22");
  });

  it("rejects bad sources without quoting a word", () => {
    const now = at("2021-07-01T12:00:00Z");
    expect(() => parsePlayed("<html>", now)).toThrow(/not valid JSON/);
    expect(() => parsePlayed("null", now)).toThrow(/no `played` map/);
    expect(() => parsePlayed(JSON.stringify({ played: {} }), now)).toThrow(/no finished games/);
    expect(() => parsePlayed(JSON.stringify({ played: { "0": "ZZAAA", "2": "ZZBBB" } }), now)).toThrow(/gaps/);
    expect(() => parsePlayed(source(["ZZAAA", "SECRETS"]), now)).toThrow(/^past-answers source: game 1 is not a five-letter word$/);
  });
});

describe("parsePublished", () => {
  const meta = JSON.stringify({ throughGame: 2, throughDate: "2021-06-21", count: 2 });
  const games = "ZZBBB\nZZAAA\nZZBBB\n";

  it("accepts a list that matches its meta file", () => {
    expect(parsePublished("ZZAAA\nZZBBB\n", games, meta, at("2021-06-22T12:00:00Z")).words).toEqual(["ZZAAA", "ZZBBB"]);
  });

  it("refuses an unfinished day, a wrong count and a wrong date", () => {
    expect(() => parsePublished("ZZAAA\nZZBBB\n", games, meta, at("2021-06-21T12:00:00Z"))).toThrow(/not finished/);
    expect(() => parsePublished("ZZAAA\n", games, meta, at("2021-06-22T12:00:00Z"))).toThrow(/meta says 2/);
    expect(() => parsePublished("ZZAAA\nZZBBB\n", games, meta.replace("06-21", "06-20"), at("2021-06-22T12:00:00Z"))).toThrow(/bad meta/);
    expect(() => parsePublished("ZZAAA\nZZBBB\n", games + "ZZCCC\n", meta, at("2021-06-22T12:00:00Z"))).toThrow(/games file does not match/);
  });
});

describe("updatePastAnswers", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const serve = (body: string, status = 200) => {
    globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch;
  };
  const target = () => path.join(mkdtempSync(path.join(tmpdir(), "wa-refresh-")), "past-answers.txt");
  const now = at("2021-06-23T12:00:00Z");

  it("writes finished answers and moves the meta file on even when the answer is a repeat", async () => {
    const out = target();
    serve(source());
    const first = await updatePastAnswers(out, "source", at("2021-06-22T12:00:00Z"));
    expect(first).toMatchObject({ changed: true, total: 3, throughDate: "2021-06-21" });
    const second = await updatePastAnswers(out, "source", now); // game 3 repeats game 0
    expect(second).toMatchObject({ changed: true, added: [], removed: [], throughDate: "2021-06-22" });
    expect(readFileSync(out, "utf8")).toBe("ZZAAA\nZZBBB\nZZCCC\n");
    expect(readFileSync(gamesPathFor(out), "utf8")).toBe("ZZAAA\nZZBBB\nZZCCC\nZZAAA\n");
    expect(JSON.parse(readFileSync(metaPathFor(out), "utf8")).throughGame).toBe(3);
    expect((await updatePastAnswers(out, "source", now)).changed).toBe(false);
  });

  it("leaves the list alone when the fetch fails or the list would shrink", async () => {
    const out = target();
    const old = "AAAAA\nBBBBB\nCCCCC\nDDDDD\nEEEEE\nFFFFF\n";
    writeFileSync(out, old);
    serve("no", 403);
    await expect(updatePastAnswers(out, "source", now)).rejects.toThrow(/HTTP 403/);
    serve(source());
    await expect(updatePastAnswers(out, "source", now)).rejects.toThrow(/would remove 6/);
    expect(readFileSync(out, "utf8")).toBe(old);
  });
});
