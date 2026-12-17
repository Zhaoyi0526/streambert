const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseMediaPath,
  matchEntry,
  episodeMatches,
  canDirectPlay,
} = require("../src/ipc/mediaLibrary");

test("parses movie folders, years and tmdb tags", () => {
  assert.deepEqual(
    pick(parseMediaPath("Movies/The Matrix (1999)/The.Matrix.1999.1080p.BluRay.x264.mkv")),
    { kind: "movie", title: "The Matrix", year: 1999, tmdbId: null },
  );
  assert.deepEqual(
    pick(parseMediaPath("Movies/Inception (2010) [tmdbid-27205]/movie.mkv")),
    { kind: "movie", title: "Inception", year: 2010, tmdbId: 27205 },
  );
});

test("parses episodes without mistaking resolution for a range", () => {
  const ep = parseMediaPath("TV/Breaking Bad (2008)/Season 1/Breaking.Bad.S01E02.720p.mkv");
  assert.equal(ep.kind, "episode");
  assert.equal(ep.title, "Breaking Bad");
  assert.equal(ep.season, 1);
  assert.equal(ep.episode, 2);
  assert.equal(ep.episodeEnd, null);

  const multi = parseMediaPath("TV/Friends/Season 01/S01E01-E02.mkv");
  assert.equal(multi.title, "Friends");
  assert.equal(multi.episodeEnd, 2);
  assert.ok(episodeMatches(multi, 1, 2));

  const cjk = parseMediaPath("TV/奔跑吧/Season 3/奔跑吧 S03E05.mp4");
  assert.equal(cjk.title, "奔跑吧");
  assert.equal(cjk.season, 3);
});

test("matches by tmdb id first, then title (incl. alternative titles) + year", () => {
  const entries = [
    { key: "a", tmdbId: 603, title: "Matrix" },
    { key: "b", tmdbId: null, title: "Parasite", year: 2019 },
    { key: "c", tmdbId: null, title: "Parasite", year: 1982 },
  ];
  assert.equal(matchEntry(entries, { tmdbId: 603, title: "黑客帝国" }).key, "a");
  assert.equal(
    matchEntry(entries, { tmdbId: 1, title: "寄生虫", altTitles: ["Parasite"], year: 2019 }).key,
    "b",
  );
  assert.equal(matchEntry(entries, { tmdbId: 1, title: "寄生虫", year: 2019 }), null);
});

test("direct play only for browser-friendly containers and codecs", () => {
  assert.ok(canDirectPlay({ container: "mp4", videoCodec: "h264", audioCodec: "aac" }));
  assert.ok(!canDirectPlay({ container: "mkv", videoCodec: "h264", audioCodec: "aac" }));
  assert.ok(!canDirectPlay({ container: "mp4", videoCodec: "hevc", audioCodec: "aac" }));
  assert.ok(!canDirectPlay({ container: "mp4", videoCodec: "h264", audioCodec: "dts" }));
});

function pick({ kind, title, year, tmdbId }) {
  return { kind, title, year, tmdbId };
}
