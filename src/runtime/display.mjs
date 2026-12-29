import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Only query display geometry. AppKit's first screen is the menu-bar display,
// even when a different display currently owns the focused window.
const listScreens = `
  ObjC.import("AppKit");
  const screens = $.NSScreen.screens;
  JSON.stringify(Array.from({ length: screens.count }, (_, i) => {
    const screen = screens.objectAtIndex(i);
    return i === 0 ? screen.frame : screen.visibleFrame;
  }));
`;

/** @typedef {{origin: {x: number, y: number}, size: {width: number, height: number}}} Rect */
/** @typedef {{left: number, top: number, width: number, height: number}} WorkArea */

/**
 * @param {Rect[]} screens Full primary frame followed by secondary work areas.
 * @returns {WorkArea | null}
 */
export function appKitWorkArea(screens) {
  const primary = screens[0]?.size;
  if (!(primary?.height > 0 && primary.width > 0)) return null;
  for (const { origin, size } of screens.slice(1)) {
    // AppKit already reports logical points. Flip Y about the top of the
    // primary screen and round inward so the frame clears the Dock and menu.
    const left = Math.ceil(origin.x);
    const top = Math.ceil(primary.height - origin.y - size.height);
    const right = Math.floor(origin.x + size.width);
    const bottom = Math.floor(primary.height - origin.y);
    if (![left, top, right, bottom].every(Number.isSafeInteger) || right <= left || bottom <= top) continue;
    if (left < primary.width && right > 0 && top < primary.height && bottom > 0) continue;
    return { left, top, width: right - left, height: bottom - top };
  }
  return null;
}

/** @returns {Promise<WorkArea | null>} */
export async function secondaryDisplay() {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-l", "JavaScript", "-e", listScreens],
      { timeout: 1500, maxBuffer: 16384 });
    return appKitWorkArea(JSON.parse(stdout));
  } catch {
    // Placement is optional. Restricted hosts can still manually move the window.
    return null;
  }
}
