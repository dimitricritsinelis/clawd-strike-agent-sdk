import test from "node:test";
import assert from "node:assert/strict";
import { appKitWorkArea } from "../src/runtime/display.mjs";

const rect = (x, y, width, height) => ({ origin: { x, y }, size: { width, height } });
const primary = rect(0, 0, 1512, 982);

test("secondary work areas preserve left, right, above and below display arrangements", () => {
  for (const [area, left, top] of [
    [rect(1512, 0, 1920, 1056), 1512, -74],
    [rect(-1920, -98, 1920, 1056), -1920, 24],
    [rect(0, 982, 1920, 1056), 0, -1056],
    [rect(0, -1080, 1920, 1056), 0, 1006],
  ]) {
    assert.deepEqual(appKitWorkArea([primary, area]), { left, top, width: 1920, height: 1056 });
  }
});

test("single, mirrored or unusable displays fall back without moving the window", () => {
  assert.equal(appKitWorkArea([]), null);
  assert.equal(appKitWorkArea([primary]), null);
  const unavailable = [primary, rect(0, 0, 1512, 949), rect(1512, 0, 0, 700), rect(NaN, 0, 800, 700)];
  assert.equal(appKitWorkArea(unavailable), null);
  assert.deepEqual(appKitWorkArea([...unavailable, rect(1512.5, 52.5, 1199.5, 905.5)]),
    { left: 1513, top: 24, width: 1199, height: 905 });
});
