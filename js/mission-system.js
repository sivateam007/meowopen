// Mission system: the city's active missions. Each mission is a set of stop points the player
// reaches (a mission completes when every stop is visited), a race between two points with a
// time limit, a point-to-point delivery, or a plain survival duration. Progress is evaluated
// every frame from the active player's position; the HUD and toasts are driven by the
// onEvent callbacks.

import { TELEPORT_LOCATIONS } from './city-config.js';

// A stop counts once the player is this close to its point (generous: teleports/collisions can nudge a few metres).
const STOP_RADIUS = 20;

const point = (key) => {
  const p = TELEPORT_LOCATIONS[key];
  return { x: p.x, z: p.z, heading: p.heading };
};

export const MISSIONS = [
  {
    id: 'pizza-delivery',
    name: 'Pizza Delivery',
    type: 'waypoints',
    requiresMode: null,
    stops: ['empire', 'timessq', 'centralpark'],
    reward: 500
  },
  {
    id: 'taxi-fares',
    name: 'Taxi Fares',
    type: 'waypoints',
    requiresMode: 'car',
    stops: ['bryant', 'grandcentral', 'henge'],
    reward: 800
  },
  {
    id: 'package-delivery',
    name: 'Package Delivery',
    type: 'point2point',
    stops: ['empire', 'bryant'],
    reward: 600
  },
  {
    id: 'street-race',
    name: 'Street Race',
    type: 'race',
    start: 'empire',
    finish: 'bryant',
    duration: 90,
    requiresMode: 'car',
    reward: 1000
  },
  {
    id: 'sightseeing-tour',
    name: 'Sightseeing Tour',
    type: 'waypoints',
    stops: ['empire', 'timessq', 'chrysler', 'grandcentral'],
    reward: 700
  },
  {
    id: 'survival',
    name: 'Survival',
    type: 'duration',
    duration: 90,
    reward: 400
  }
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Pure progress for a mission. `state` is the active player's position ({x, z}) or null when
// there is none; `ctx` carries { elapsed, startedAt, mode }. `requiresMode` missions cannot
// count while another mode is active.
export function missionProgress(mission, state, ctx = {}) {
  if (mission.requiresMode && ctx.mode !== mission.requiresMode) {
    return { total: 1, done: 0, complete: false, label: 'Car mode required' };
  }
  switch (mission.type) {
    case 'waypoints': {
      const total = mission.stops.length;
      const done = (ctx.visited ? ctx.visited.size : 0);
      return { total, done, complete: done >= total, label: `${done}/${total}` };
    }
    case 'point2point': {
      const total = 2;
      const done = (ctx.visited ? ctx.visited.size : 0);
      return { total, done, complete: done >= total, label: `${done}/${total}` };
    }
    case 'race': {
      if (!state) return { total: 1, done: 0, complete: false, label: 'Reach the finish line' };
      const done = dist(state, point(mission.finish)) <= STOP_RADIUS ? 1 : 0;
      return { total: 1, done, complete: done >= 1, label: done ? 'Finished' : 'Reach the finish line' };
    }
    case 'duration': {
      const elapsed = ctx.elapsed ?? 0;
      const done = elapsed - (ctx.startedAt ?? 0) >= mission.duration ? 1 : 0;
      return { total: 1, done, complete: done >= 1, label: done ? 'Survived' : 'Survive...' };
    }
  }
  return { total: 0, done: 0, complete: false, label: 'Unknown mission type' };
}

export function createMissionSystem({ controllerManager, onEvent }) {
  let activeId = null;
  let startedAt = 0;
  let lastSignature = null;
  let visited = new Set();

  const mission = (id) => MISSIONS.find((m) => m.id === id);

  function playerState() {
    const ent = controllerManager && controllerManager.getActiveEntity ? controllerManager.getActiveEntity() : null;
    if (!ent || !ent.position) return null;
    return { x: ent.position.x, z: ent.position.z };
  }

  function firstPoint(m) {
    if (m.stops && m.stops.length) return point(m.stops[0]);
    if (m.start) return point(m.start);
    return null;
  }

  function start(id, elapsed, options = {}) {
    const m = mission(id);
    if (!m || activeId) return false;
    const first = firstPoint(m);
    if (options.teleport !== false && first && controllerManager && controllerManager.teleportActiveTo) {
      controllerManager.teleportActiveTo(first.x, first.z, first.heading ?? 0);
    }
    activeId = id;
    startedAt = elapsed ?? 0;
    lastSignature = null;
    visited = new Set();
    onEvent('missionStart', { mission: m });
    return true;
  }

  function stop() {
    activeId = null;
    lastSignature = null;
  }

  function update(elapsed) {
    if (!activeId) return;
    const m = mission(activeId);
    if (!m) {
      stop();
      return;
    }
    const state = playerState();
    if (state && m.stops) {
      for (const key of m.stops) {
        if (dist(state, point(key)) <= STOP_RADIUS) visited.add(key);
      }
    }
    const progress = missionProgress(m, state, { elapsed, startedAt, mode: controllerManager?.activeMode, visited });
    const signature = `${progress.done}/${progress.total}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      onEvent('missionProgress', { mission: m, ...progress });
    }
    if (progress.complete) {
      onEvent('missionComplete', { mission: m, reward: m.reward });
      const index = MISSIONS.findIndex((x) => x.id === activeId);
      const next = MISSIONS[index + 1];
      stop();
      if (next) start(next.id, elapsed);
    }
  }

  function getTargetPoint() {
    const m = activeId ? mission(activeId) : null;
    if (!m) return null;
    if (m.type === 'waypoints' || m.type === 'point2point') {
      for (const key of m.stops) {
        if (!visited.has(key)) return { ...point(key), label: m.name };
      }
      return null;
    }
    if (m.type === 'race') return { ...point(m.finish), label: m.name };
    return null;
  }

  return {
    start,
    stop,
    update,
    getTargetPoint,
    get activeMissionId() {
      return activeId;
    }
  };
}
