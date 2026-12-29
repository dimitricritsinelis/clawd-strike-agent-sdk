import test from "node:test";
import assert from "node:assert/strict";
import { parsePlayOptions } from "../play.mjs";

test("the lobby command accepts the selected origin, ID and optional coaching settings", () => {
  const values = parsePlayOptions(["--url", "http://localhost:5174", "--session", "1-2-3", "--headless", "--name", "Scout7"]);
  assert.equal(values.url, "http://localhost:5174/");
  assert.equal(values.session, "1-2-3");
  assert.equal(values.headless, true);
  assert.equal(values.name, "Scout7");
  const coaching = parsePlayOptions(["--url", "http://localhost:5174", "--coach", "--policy", "my-agent.mjs"]);
  assert.equal(coaching.coach, true);
  assert.equal(coaching.policy, "my-agent.mjs");
  const fresh = () => parsePlayOptions(["--url", "https://game.example/"]).session;
  assert.notEqual(fresh(), fresh());
  assert.ok(parsePlayOptions(["--help"]).help);
});

test("fail before setup for a missing game, private URL data, invalid callsign or unsafe session key", () => {
  assert.throws(() => parsePlayOptions([]), /--url/);
  for (const url of ["file:///tmp/game", "https://u:p@game.example", "https://game.example/path", "https://game.example/?x=1", "http://game.example/#x"]) {
    assert.throws(() => parsePlayOptions(["--url", url]), /origin/);
  }
  for (const id of ["", "../elsewhere", "one/two", "a".repeat(65)]) {
    assert.throws(() => parsePlayOptions(["--url", "http://localhost", "--session", id]), /--session/);
  }
  assert.throws(() => parsePlayOptions(["--url", "http://localhost", "--name", "..."]), /callsign/);
});

test("stopping is scoped to an explicit game and session", () => {
  assert.throws(() => parsePlayOptions(["--stop","--url","http://localhost"]), /--session/);
  assert.ok(parsePlayOptions(["--url","http://localhost","--session","coached","--stop"]).stop);
});
