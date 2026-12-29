// Editable baseline. This module is self-contained so accepted code can be saved and replayed.
export const DEFAULT_VISIBLE_TARGET_POLICY = Object.freeze({
  family: "visible-target",
  version: 3,
  aimToleranceDeg: 2,
  searchYawDegPerSecond: 75,
  strafeSpeed: 0.35,
  reloadThreshold: 5
});

export function createVisibleTargetController(policy = DEFAULT_VISIBLE_TARGET_POLICY, { stepMs = 125 } = {}) {
  const settings = { ...DEFAULT_VISIBLE_TARGET_POLICY, ...policy };
  for (const key of ["aimToleranceDeg", "searchYawDegPerSecond", "strafeSpeed", "reloadThreshold"]) {
    if (!Number.isFinite(settings[key]) || settings[key] < 0) throw new Error(`Invalid policy ${key}.`);
  }
  const bearings = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
  let elapsedMs, targetId, strafeSign, recoverUntil, escapeZ, lastDamageId;
  function resetEpisode() {
    elapsedMs = 0;
    targetId = null;
    lastDamageId = -1;
    strafeSign = 1;
    recoverUntil = 0;
    escapeZ = 0;
  }
  resetEpisode();
  return {
    family: settings.family,
    policy: settings,
    tactic: "Change direction when blocked",
    tracksTactic: true,
    resetEpisode,
    nextAction(observation, timing = {}) {
      const perception = observation?.perception;
      if (!perception || !Array.isArray(perception.visibleTargets) || typeof perception.movementBlocked !== "boolean"
        || perception.visibleTargets.some((target) => !target || typeof target.id !== "string"
          || !Number.isFinite(target.yawOffsetDeg) || !Number.isFinite(target.pitchOffsetDeg))) {
        throw Object.assign(new Error("Public game compatibility error: required perception.visibleTargets and movementBlocked are missing or invalid."), { code: "contract_mismatch" });
      }
      const deltaMs = Math.min(250, Math.max(0, timing.deltaMs ?? stepMs));
      const previousElapsedMs = elapsedMs;
      elapsedMs += deltaMs;
      const targets = perception.visibleTargets;
      // The caller is marked only while visible. Lost sight means lost lock.
      const target = targets.find(entry => entry.callingBackup === true)
        ?? targets.find((entry) => entry.id === targetId)
        ?? targets.reduce((best, entry) => !best || Math.hypot(entry.yawOffsetDeg, entry.pitchOffsetDeg)
          < Math.hypot(best.yawOffsetDeg, best.pitchOffsetDeg) ? entry : best, null);
      targetId = target?.id ?? null;
      // The HUD cue is relative to the view at impact. Use the newest cue
      // once, and only to turn and look when no target is in view.
      let searchTurn = settings.searchYawDegPerSecond * deltaMs / 1000;
      const events = observation.feedback?.recentEvents;
      if (Array.isArray(events)) {
        for (const event of events) {
          if (event?.type !== "damage-taken" || !Number.isInteger(event.id) || event.id <= lastDamageId) continue;
          lastDamageId = event.id;
          const index = bearings.indexOf(event.direction);
          if (index >= 0) searchTurn = (index > 4 ? index - 8 : index) * 45;
        }
      }
      // Collision can mean just one component was clipped. Try backing away,
      // then change direction if the backstep itself stays blocked. Never
      // extend one backstep forever against a wall. Keep tracking while moving.
      if (elapsedMs >= recoverUntil) {
        if (perception.movementBlocked) {
          // Mark the start of each escape, not every tick spent performing it.
          timing.markTactic?.();
          strafeSign *= -1;
          escapeZ = escapeZ < 0 ? 0.65 : -0.5;
          recoverUntil = elapsedMs + 500;
        } else {
          escapeZ = 0;
          if (Math.floor(elapsedMs / 2000) !== Math.floor(previousElapsedMs / 2000)) strafeSign *= -1;
        }
      }
      const ammo = observation.ammo ?? {};
      const reload = !ammo.reloading && ammo.reserve > 0
        && (ammo.mag === 0 || (!target && ammo.mag <= settings.reloadThreshold));
      const aligned = target && Math.hypot(target.yawOffsetDeg, target.pitchOffsetDeg) <= settings.aimToleranceDeg;
      return {
        moveX: strafeSign * Math.min(1, settings.strafeSpeed),
        moveZ: escapeZ || (target ? 0 : 0.25),
        lookYawDelta: target ? target.yawOffsetDeg : searchTurn,
        lookPitchDelta: target ? target.pitchOffsetDeg : 0,
        fire: Boolean(aligned && ammo.mag > 0 && !ammo.reloading && !reload),
        reload,
        jump: false,
        crouch: false
      };
    }
  };
}
