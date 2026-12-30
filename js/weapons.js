// Weapon pickups: the player collects pistols by walking over their points. The weapon is
// then equipped (shown in the HUD status); shooting needs the pedestrian system's query API,
// which does not exist yet.

import { TELEPORT_LOCATIONS } from './city-config.js';

// Pistol pickup points (city landmark corners).
export const WEAPON_PICKUPS = ['empire', 'bryant', 'henge', 'ammunation'];
// Health/armor pickups.
export const HEALTH_PICKUPS = ['timessq', 'grandcentral', 'flatiron'];

// Collect every uncollected pickup the player is within `radius` of.
// Returns the first pickup key reached, or null.
export function collectWeaponPickup(collected, position, radius = 1.5) {
  for (const key of WEAPON_PICKUPS) {
    if (collected.has(key)) continue;
    const p = TELEPORT_LOCATIONS[key];
    if (Math.hypot(position.x - p.x, position.z - p.z) <= radius) {
      collected.add(key);
      return key;
    }
  }
  return null;
}

export function collectHealthPickup(collected, position, radius = 1.5) {
  for (const key of HEALTH_PICKUPS) {
    if (collected.has(key)) continue;
    const p = TELEPORT_LOCATIONS[key];
    if (Math.hypot(position.x - p.x, position.z - p.z) <= radius) {
      collected.add(key);
      return key;
    }
  }
  return null;
}
