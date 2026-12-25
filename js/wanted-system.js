// Wanted system: a simple wanted level for the player. Hitting a pedestrian (or another
// "crime") raises the level; it decays back to zero DELTA seconds after the last bust.
// The level is reported through onEvent('wanted', { level }) and
// onEvent('wantedCleared', { level: 0 }).

// Seconds without a new bust before the wanted level decays to zero.
const DECAY_SECONDS = 20;

export function createWantedSystem({ onEvent }) {
  let wanted = 0;
  let since = 0;
  let lastElapsed = 0;

  function maybeDecay(elapsed) {
    if (wanted > 0 && elapsed - since >= DECAY_SECONDS) {
      wanted = 0;
      onEvent('wantedCleared', { level: 0 });
    }
  }

  function bust() {
    if (wanted >= 5) return;
    wanted += 1;
    since = lastElapsed;
    onEvent('wanted', { level: wanted });
  }

  function clear() {
    if (wanted === 0) return;
    wanted = 0;
    onEvent('wantedCleared', { level: 0 });
  }

  return {
    get wanted() {
      return wanted;
    },
    bust,
    clear,
    update(elapsed) {
      lastElapsed = elapsed;
      maybeDecay(elapsed);
    }
  };
}
