// Mission system: ordered pickup/delivery routes, timed races and a repeatable campaign.
// Progress is evaluated every frame from the active player's position; the HUD, map and toasts
// are driven by the onEvent callbacks. Complete the campaign to advance to the next level.

import { TELEPORT_LOCATIONS } from './city-config.js';

// A stop counts once the player is this close to its point (generous: teleports/collisions can nudge a few metres).
const STOP_RADIUS = 20;

const MODE_LABELS = { person: 'Walk', car: 'Car', cyclist: 'Moto', helicopter: 'Helicopter' };

const point = (key) => {
  const p = TELEPORT_LOCATIONS[key];
  if (!p) return null;
  return { x: p.x, z: p.z, heading: p.heading };
};

// Street-level pizza counters around Manhattan. The customer destinations come from the same
// teleport network, so every pickup and drop-off is on a clear, reachable street corner.
export const PIZZA_CORNERS = [
  { key: 'flatiron', name: 'Flatiron Pizza Corner' },
  { key: 'timessq', name: 'Theater District Pizza Corner' },
  { key: 'bryant', name: 'Bryant Park Pizza Corner' },
  { key: 'owtc', name: 'Downtown Pizza Corner' }
];

const DESTINATION_NAMES = {
  empire: 'Empire State Building',
  timessq: 'Times Square',
  bryant: 'Bryant Park',
  grandcentral: 'Grand Central Terminal',
  henge: 'Manhattanhenge',
  flatiron: 'Flatiron Building',
  centralpark: 'Central Park',
  chrysler: 'Chrysler Building',
  owtc: 'One World Trade Center',
  ammunation: 'Ammu-Nation',
  pizzacorner: 'Pizza Corner',
  depot: '24/7 Depot',
  hospital: 'Midtown Hospital',
  precinct: 'Midtown Precinct'
};

const DELIVERY_SPOTS = ['empire', 'timessq', 'bryant', 'grandcentral', 'owtc', 'flatiron'];

// GTA-style fare queue: every job has its own pickup and destination. Keeping the jobs fixed per
// route also guarantees a clean passenger hand-off at every drop-off.
export const TAXI_FARES = [
  { pickup: 'timessq', dropoff: 'bryant' },
  { pickup: 'grandcentral', dropoff: 'empire' },
  { pickup: 'chrysler', dropoff: 'henge' },
  { pickup: 'bryant', dropoff: 'timessq' },
  { pickup: 'empire', dropoff: 'flatiron' }
];

export const MISSIONS = [
  {
    id: 'pizza-delivery',
    name: 'Pizza Delivery',
    type: 'delivery',
    requiresMode: null,
    deliveries: 5,
    reward: 900,
    description: 'Pick up the pizzas, then run five hot drop-offs before they go cold.'
  },
  {
    id: 'taxi-fares',
    name: 'Taxi Driver',
    type: 'taxi',
    requiresMode: 'car',
    vehicle: 'taxi',
    fareJobs: TAXI_FARES,
    reward: 1500,
    description: 'Work five fares: collect each passenger, then drive them to their destination.'
  },
  {
    id: 'package-delivery',
    name: 'Package Delivery',
    type: 'point2point',
    stops: ['empire', 'bryant'],
    reward: 600,
    description: 'Collect the package and take it to Bryant Park.'
  },
  {
    id: 'street-race',
    name: 'Street Race',
    type: 'race',
    start: 'empire',
    finish: 'bryant',
    duration: 90,
    requiresMode: 'car',
    reward: 1000,
    description: 'Reach Bryant Park in under 90 seconds.'
  },
  {
    id: 'sightseeing-tour',
    name: 'Sightseeing Tour',
    type: 'waypoints',
    stops: ['empire', 'timessq', 'chrysler', 'grandcentral'],
    reward: 700,
    description: 'Show a visitor the classic Midtown skyline.'
  },
  {
    id: 'bike-courier',
    name: 'Moto Courier',
    type: 'waypoints',
    requiresMode: 'cyclist',
    stops: ['flatiron', 'bryant', 'timessq'],
    reward: 650,
    description: 'Thread the city lanes on the motorbike for three fast pickups.'
  },
  {
    id: 'survival',
    name: 'Survival',
    type: 'duration',
    duration: 90,
    reward: 400,
    description: 'Keep moving and survive the city for 90 seconds.'
  },
  {
    id: 'sky-tour',
    name: 'Sky Tour',
    type: 'waypoints',
    requiresMode: 'helicopter',
    stops: ['centralpark', 'chrysler', 'owtc'],
    reward: 1200,
    description: 'Photograph the city from above, then land at the next three landmarks.'
  },
  {
    id: 'ammu-nation-run',
    name: 'Ammu-Nation Run',
    type: 'delivery',
    requiresMode: null,
    pickupKey: 'ammunation',
    pickupName: 'Ammu-Nation',
    pickupLabel: 'Collect the ammo crate from Ammu-Nation',
    deliveries: 4,
    spots: ['henge', 'empire', 'chrysler', 'grandcentral'],
    cargo: 'ammo crate',
    pickupId: 'ammu-pickup',
    dropoffId: 'ammu-dropoff',
    reward: 1250,
    description: 'Collect an ammo crate from Ammu-Nation, then deliver it to four locked-down buyers.'
  },
  {
    id: 'ammunation-order',
    name: 'Ammu-Nation Order',
    type: 'delivery',
    requiresMode: null,
    pickupKey: 'ammunation',
    pickupName: 'Ammu-Nation',
    pickupLabel: 'Collect the sealed weapons case from Ammu-Nation',
    deliveries: 5,
    spots: ['precinct', 'chrysler', 'empire', 'henge', 'owtc', 'hospital'],
    cargo: 'weapons case',
    pickupId: 'gunshop-pickup',
    dropoffId: 'gunshop-dropoff',
    reward: 1950,
    rewardWeapon: true,
    description: 'Move a sealed weapons case across Manhattan and arm yourself at Ammu-Nation.'
  },
  {
    id: 'pizza-corner-rush',
    name: 'Pizza Corner Rush',
    type: 'delivery',
    requiresMode: null,
    pickupKey: 'pizzacorner',
    pickupName: 'Pizza Corner',
    pickupLabel: 'Grab the hot slices from Pizza Corner',
    deliveries: 4,
    spots: ['flatiron', 'bryant', 'timessq', 'empire'],
    cargo: 'pizza box',
    pickupId: 'corner-pickup',
    dropoffId: 'corner-dropoff',
    reward: 950,
    description: 'Race four rush-hour pizza orders out of the new Pizza Corner.'
  },
  {
    id: 'depot-supply-run',
    name: '24/7 Supply Run',
    type: 'delivery',
    requiresMode: null,
    pickupKey: 'depot',
    pickupName: '24/7 Depot',
    pickupLabel: 'Load the supply crates at the 24/7 Depot',
    deliveries: 5,
    spots: ['owtc', 'centralpark', 'bryant', 'chrysler', 'flatiron'],
    cargo: 'supply crate',
    pickupId: 'depot-pickup',
    dropoffId: 'depot-dropoff',
    reward: 1450,
    description: 'Keep the city stocked: five supply drops from the 24/7 Depot.'
  },
  {
    id: 'vigilante-patrol',
    name: 'Vigilante Patrol',
    type: 'waypoints',
    requiresMode: 'car',
    stops: ['precinct', 'empire', 'timessq', 'bryant', 'owtc'],
    reward: 1600,
    description: 'Roll out from the precinct and answer five emergency calls across Manhattan.'
  },
  {
    id: 'paramedic-rescue',
    name: 'Paramedic Rescue',
    type: 'waypoints',
    requiresMode: 'car',
    vehicle: 'ambulance',
    stops: ['hospital', 'grandcentral', 'centralpark', 'owtc'],
    reward: 1350,
    description: 'Pick up the emergency team and race four patients to Midtown Hospital.'
  },
  {
    id: 'ambulance-service',
    name: 'Ambulance Service',
    type: 'waypoints',
    requiresMode: 'car',
    vehicle: 'ambulance',
    stops: ['hospital', 'timessq', 'empire', 'chrysler', 'centralpark', 'owtc'],
    reward: 2200,
    description: 'Run the FDNY ambulance on a six-call emergency shift across Manhattan.'
  },
  {
    id: 'firefighter-service',
    name: 'Firefighter Service',
    type: 'waypoints',
    requiresMode: 'car',
    vehicle: 'firetruck',
    stops: ['precinct', 'chrysler', 'bryant', 'henge', 'owtc'],
    reward: 2300,
    description: 'Roll out the FDNY engine and answer five fire calls before the block heats up.'
  },
  {
    id: 'bus-driver',
    name: 'MTA Bus Driver',
    type: 'waypoints',
    requiresMode: 'car',
    vehicle: 'bus',
    stops: ['bryant', 'timessq', 'grandcentral', 'centralpark', 'flatiron', 'owtc'],
    reward: 2100,
    description: 'Pick up the blue city bus and work the cross-town route past six stops.'
  },
  {
    id: 'limo-service',
    name: 'Limo Service',
    type: 'taxi',
    requiresMode: 'car',
    vehicle: 'limo',
    fareJobs: TAXI_FARES,
    reward: 2400,
    description: 'Chauffeur five VIP fares in the stretch limousine.'
  }
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

const stopLabel = (kind, name) => {
  if (kind === 'pickup') return `Pick up at ${name}`;
  if (kind === 'dropoff') return `Deliver to ${name}`;
  if (kind === 'finish') return 'Reach the finish line';
  return `Reach ${name}`;
};

// Materialise the ordered stops for a mission. Pizza pickup rotates through the four corners
// with the campaign level, and the customer list rotates as well so levels feel different.
export function buildMissionRoute(mission, level = 1) {
  if (!mission) return [];
  if (mission.type === 'delivery') {
    // Classic pizzas rotate through the counters, while named side jobs can pick their own store and
    // destination list. Keeping the same route shape means every existing delivery/HUD rule works.
    const usesPizzaRotation = !mission.pickupKey;
    const corner = usesPizzaRotation
      ? PIZZA_CORNERS[(Math.max(1, level) - 1) % PIZZA_CORNERS.length]
      : { key: mission.pickupKey, name: mission.pickupName || DESTINATION_NAMES[mission.pickupKey] || mission.pickupKey };
    const sourceSpots = mission.spots || DELIVERY_SPOTS;
    const pickupKey = corner.key;
    const pending = sourceSpots.filter((key) => key !== pickupKey);
    const shift = usesPizzaRotation ? (Math.max(0, level - 1)) % Math.max(1, pending.length) : 0;
    const shifted = pending.slice(shift).concat(pending);
    const route = [{
      id: mission.pickupId || 'pizza-pickup',
      key: pickupKey,
      name: corner.name,
      kind: 'pickup',
      label: mission.pickupLabel || 'Pick up the pizza order'
    }];
    const count = Math.max(1, mission.deliveries ?? 5);
    const cargoPrefix = mission.cargo || 'Delivery';
    let added = 0;
    for (let i = 0; added < count && i < shifted.length; i++) {
      const key = shifted[i];
      if (key === pickupKey) continue;
      added++;
      const name = DESTINATION_NAMES[key] || key;
      route.push({
        id: `${mission.dropoffId || 'pizza-dropoff'}-${added}`,
        key,
        name,
        kind: 'dropoff',
        job: added,
        jobTotal: count,
        label: `${cargoPrefix} ${added}/${count} · Deliver to ${name}`
      });
    }
    return route;
  }
  if (mission.type === 'taxi') {
    const jobs = mission.fareJobs || [];
    const total = jobs.length;
    const route = [];
    jobs.forEach((job, index) => {
      const fare = index + 1;
      for (const [kind, key] of [['pickup', job.pickup], ['dropoff', job.dropoff]]) {
        const name = DESTINATION_NAMES[key] || key;
        route.push({
          id: `taxi-fare-${fare}-${kind}`,
          key,
          name,
          kind,
          fare,
          fareTotal: total,
          label: kind === 'pickup'
            ? `Fare ${fare}/${total} · Pick up the passenger at ${name}`
            : `Fare ${fare}/${total} · Take the passenger to ${name}`
        });
      }
    });
    return route;
  }
  if (mission.type === 'waypoints' || mission.type === 'point2point') {
    return mission.stops.map((key, index) => {
      const name = DESTINATION_NAMES[key] || key;
      const kind = mission.type === 'point2point'
        ? (index === 0 ? 'pickup' : 'dropoff')
        : 'stop';
      return { key, name, kind, label: stopLabel(kind, name) };
    });
  }
  if (mission.type === 'race') {
    const name = DESTINATION_NAMES[mission.finish] || mission.finish;
    return [{ key: mission.finish, name, kind: 'finish', label: stopLabel('finish', name) }];
  }
  return [];
}

// Pure progress for a mission. `state` is the active player's position ({x, z}) or null when
// there is none; `ctx` carries { elapsed, startedAt, mode, visited, level, route }.
// Ordered routes only count the current target, so stops cannot be visited out of order.
export function missionProgress(mission, state, ctx = {}) {
  if (mission.requiresMode && ctx.mode !== mission.requiresMode) {
    const label = `${MODE_LABELS[mission.requiresMode] || mission.requiresMode} mode required`;
    return { total: 1, done: 0, complete: false, label };
  }
  switch (mission.type) {
    case 'delivery':
    case 'taxi': {
      const route = ctx.route || buildMissionRoute(mission, ctx.level || 1);
      const visited = ctx.visited || new Set();
      const isDone = (stop) => visited.has(stop.id) || visited.has(stop.key);
      const firstOpen = route.findIndex((stop) => !isDone(stop));
      const done = firstOpen < 0 ? route.length : firstOpen;
      const target = firstOpen < 0 ? null : route[firstOpen];
      return {
        total: route.length,
        done,
        complete: done >= route.length,
        label: target ? target.label : `${done}/${route.length}`,
        target: target || null
      };
    }
    case 'waypoints':
    case 'point2point': {
      const total = mission.stops.length;
      const done = ctx.visited ? ctx.visited.size : 0;
      return { total, done, complete: done >= total, label: `${done}/${total}` };
    }
    case 'race': {
      const finished = state && dist(state, point(mission.finish)) <= STOP_RADIUS;
      const timedOut = Number.isFinite(mission.duration) && ctx.elapsed != null
        && ctx.elapsed - (ctx.startedAt ?? 0) > mission.duration;
      if (finished) return { total: 1, done: 1, complete: true, label: 'Finished' };
      if (timedOut) return { total: 1, done: 0, complete: false, failed: true, label: 'Time expired' };
      return { total: 1, done: 0, complete: false, label: 'Reach the finish line' };
    }
    case 'duration': {
      const elapsed = ctx.elapsed ?? 0;
      const done = elapsed - (ctx.startedAt ?? 0) >= mission.duration ? 1 : 0;
      return { total: 1, done, complete: done >= 1, label: done ? 'Survived' : 'Survive...' };
    }
  }
  return { total: 0, done: 0, complete: false, label: 'Unknown mission type' };
}

export function createMissionSystem({ controllerManager, onEvent, initialLevel = 1 }) {
  let activeId = null;
  let activeRoute = [];
  let startedAt = 0;
  let lastSignature = null;
  let visited = new Set();
  let level = Math.max(1, Number.isFinite(initialLevel) ? Math.floor(initialLevel) : 1);
  const events = (...args) => onEvent?.(...args);

  const mission = (id) => MISSIONS.find((m) => m.id === id);
  // Route ids keep repeated landmarks distinct (a cab may revisit Grand Central for a new fare).
  const isVisited = (stop, set = visited) => set.has(stop.id) || set.has(stop.key);

  function playerState() {
    const ent = controllerManager && controllerManager.getActiveEntity ? controllerManager.getActiveEntity() : null;
    if (!ent || !ent.position) return null;
    return { x: ent.position.x, z: ent.position.z };
  }

  function firstPoint(m) {
    const route = buildMissionRoute(m, level);
    if (route.length) return point(route[0].key);
    if (m.start) return point(m.start);
    return null;
  }

  function routeFor(m) {
    return buildMissionRoute(m, level);
  }

  function start(id, elapsed, options = {}) {
    const m = mission(id);
    if (!m || activeId) return false;
    const first = firstPoint(m);
    if (options.teleport === true && first && controllerManager && controllerManager.teleportActiveTo) {
      controllerManager.teleportActiveTo(first.x, first.z, first.heading ?? 0);
    }
    activeId = id;
    activeRoute = routeFor(m);
    startedAt = elapsed ?? 0;
    lastSignature = null;
    visited = new Set();
    events('missionStart', { mission: m, level, route: activeRoute, description: m.description });
    return true;
  }

  function stop() {
    activeId = null;
    activeRoute = [];
    lastSignature = null;
  }

  function rewardFor(m) {
    return Math.round(m.reward * (1 + 0.12 * (level - 1)));
  }

  function update(elapsed) {
    if (!activeId) return;
    const m = mission(activeId);
    if (!m) {
      stop();
      return;
    }
    const state = playerState();
    const ctx = {
      elapsed,
      startedAt,
      mode: controllerManager?.activeMode,
      visited,
      level,
      route: activeRoute
    };

    // Ordered delivery routes only count the current stop. Legacy waypoint missions also
    // advance one stop at a time, which makes the guide route unambiguous. A mode-specific
    // mission cannot be progressed from the wrong vehicle.
    const modeReady = !m.requiresMode || controllerManager?.activeMode === m.requiresMode;
    if (modeReady && state && activeRoute.length && m.type !== 'race') {
      const target = activeRoute.find((stop) => !isVisited(stop));
      const targetPoint = target ? point(target.key) : null;
      if (target && targetPoint && dist(state, targetPoint) <= STOP_RADIUS) {
        visited.add(target.id || target.key);
        events('missionStop', { mission: m, level, stop: target });
      }
    }

    const progress = missionProgress(m, state, ctx);
    const signature = `${progress.done}/${progress.total}:${progress.label}:${progress.failed ? 'failed' : ''}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      events('missionProgress', { mission: m, level, ...progress });
    }
    if (progress.failed) {
      const failedId = activeId;
      events('missionFailed', { mission: m, level, reward: 0 });
      stop();
      start(failedId, elapsed);
      return;
    }
    if (progress.complete) {
      const completedId = activeId;
      const completed = mission(completedId);
      const reward = rewardFor(completed);
      const index = MISSIONS.findIndex((x) => x.id === completedId);
      const isLast = index === MISSIONS.length - 1;
      events('missionComplete', { mission: completed, reward, level });
      stop();
      if (isLast) {
        level += 1;
        events('missionLevelUp', { level });
        start(MISSIONS[0].id, elapsed);
      } else {
        const next = MISSIONS[index + 1];
        start(next.id, elapsed);
      }
    }
  }

  function getTargetPoint() {
    if (activeId && activeRoute.length) {
      const stop = activeRoute.find((item) => !isVisited(item));
      if (!stop) return null;
      const p = point(stop.key);
      if (!p) return null;
      return { ...p, ...stop };
    }
    const m = activeId ? mission(activeId) : null;
    if (!m) return null;
    if (m.type === 'race') {
      const p = point(m.finish);
      return p ? { ...p, label: m.name, kind: 'finish' } : null;
    }
    return null;
  }

  // GTA-style GPS: one leg at a time. The radar follows the current fare/cargo target instead of
  // pre-drawing the whole future list, then reroutes the instant that stop is completed.
  function getRoutePoints() {
    if (!activeId) return [];
    const target = getTargetPoint();
    return target ? [target] : [];
  }

  return {
    start,
    stop,
    update,
    getTargetPoint,
    getRoutePoints,
    get activeMissionId() {
      return activeId;
    },
    get campaignLevel() {
      return level;
    },
    get level() {
      return level;
    }
  };
}
