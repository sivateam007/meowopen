const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const source = readFileSync(join(__dirname, '../js/mission-system.js'), 'utf8');

const TELEPORT_LOCATIONS = {
  empire: { x: 4, z: 477, heading: 0 },
  timessq: { x: -581.2, z: -324.1, heading: 0 },
  centralpark: { x: -306.7, z: -1204.3, heading: Math.PI },
  bryant: { x: -306.7, z: 84.5, heading: Math.PI / 2 },
  grandcentral: { x: 303, z: 163.4, heading: Math.PI },
  henge: { x: 233.1, z: 636.9, heading: -Math.PI / 2 },
  chrysler: { x: 470.8, z: 163.4, heading: Math.PI },
  flatiron: { x: 4, z: 1742, heading: 0 },
  owtc: { x: 4, z: 5850, heading: 0 },
  ammunation: { x: -581, z: 636, heading: 0 },
  pizzacorner: { x: -770, z: 477, heading: Math.PI },
  depot: { x: -950, z: 163, heading: 0 },
  hospital: { x: -1120, z: 636, heading: Math.PI },
  precinct: { x: -306, z: 600, heading: Math.PI }
};

const { MISSIONS, PIZZA_CORNERS, buildMissionRoute, missionProgress, createMissionSystem } = loadModule(source, {
  imports: { './city-config.js': { TELEPORT_LOCATIONS } }
});

const at = (key) => ({ x: TELEPORT_LOCATIONS[key].x, z: TELEPORT_LOCATIONS[key].z });

test('the campaign includes pizza, courier, survival and sky missions', () => {
  assert.equal(JSON.stringify(MISSIONS.map((m) => m.id)), JSON.stringify([
    'pizza-delivery', 'taxi-fares', 'package-delivery', 'street-race',
    'sightseeing-tour', 'bike-courier', 'survival', 'sky-tour',
    'ammu-nation-run', 'ammunation-order', 'pizza-corner-rush', 'depot-supply-run',
    'vigilante-patrol', 'paramedic-rescue', 'ambulance-service', 'firefighter-service',
    'bus-driver', 'limo-service'
  ]));
  assert.ok(MISSIONS.some((m) => m.type === 'delivery'));
  assert.ok(MISSIONS.some((m) => m.type === 'delivery' && m.deliveries >= 3));
  assert.ok(MISSIONS.some((m) => m.requiresMode === 'cyclist'));
  assert.ok(MISSIONS.some((m) => m.requiresMode === 'helicopter'));
});

test('pizza missions rotate through multiple corners and include several drop-offs', () => {
  assert.ok(PIZZA_CORNERS.length >= 4);
  const first = buildMissionRoute(MISSIONS[0], 1);
  const second = buildMissionRoute(MISSIONS[0], 2);
  assert.equal(first[0].kind, 'pickup');
  assert.equal(first.filter((s) => s.kind === 'dropoff').length, 5);
  assert.notEqual(first[0].key, second[0].key, 'a new campaign level starts at another pizza counter');
  assert.equal(first.length, 6);
});

test('taxi driver runs five passenger jobs with a pickup and drop-off each', () => {
  const taxi = MISSIONS.find((mission) => mission.id === 'taxi-fares');
  const route = buildMissionRoute(taxi, 1);
  assert.equal(taxi.type, 'taxi');
  assert.equal(route.length, 10);
  assert.equal(route.filter((stop) => stop.kind === 'pickup').length, 5);
  assert.equal(route.filter((stop) => stop.kind === 'dropoff').length, 5);
  assert.match(route[0].label, /Fare 1\/5 · Pick up the passenger/);
  assert.match(route[1].label, /Fare 1\/5 · Take the passenger/);
  assert.equal(new Set(route.map((stop) => stop.id)).size, 10, 'revisited landmarks still have unique stops');
});

test('ordered delivery progress reports the current pickup or drop-off', () => {
  const mission = MISSIONS[0];
  const route = buildMissionRoute(mission, 1);
  const start = missionProgress(mission, at(route[0].key), { visited: new Set() });
  assert.equal(start.done, 0);
  assert.equal(start.target.key, route[0].key);
  assert.match(start.label, /Pick up/);

  const afterPickup = missionProgress(mission, at(route[1].key), { visited: new Set([route[0].key]) });
  assert.equal(afterPickup.done, 1);
  assert.equal(afterPickup.target.kind, 'dropoff');
  assert.match(afterPickup.label, /Deliver to/);
});

test('animated missions cannot count in the wrong mode', () => {
  const mission = MISSIONS[1];
  const res = missionProgress(mission, at('bryant'), { mode: 'person' });
  assert.equal(res.done, 0);
  assert.equal(res.label, 'Car mode required');
  assert.equal(missionProgress(mission, at('bryant'), { mode: 'car' }).done, 0);
});

test('package delivery needs both stops visited', () => {
  const mission = MISSIONS[2];
  const pickup = missionProgress(mission, at('empire'), { visited: new Set(['empire']) });
  assert.equal(pickup.done, 1);
  const both = missionProgress(mission, at('bryant'), { visited: new Set(['empire', 'bryant']) });
  assert.equal(both.done, 2);
  assert.equal(both.complete, true);
});

test('street race completes at the finish line and expires after its timer', () => {
  const mission = MISSIONS[3];
  const before = missionProgress(mission, at('empire'), { mode: 'car' });
  assert.equal(before.done, 0);
  const finished = missionProgress(mission, at('bryant'), { mode: 'car' });
  assert.equal(finished.complete, true);
  const expired = missionProgress(mission, at('empire'), {
    mode: 'car', elapsed: mission.duration + 1, startedAt: 0
  });
  assert.equal(expired.failed, true);
  assert.equal(expired.label, 'Time expired');
});

test('survival completes after its duration', () => {
  const mission = MISSIONS[6];
  const early = missionProgress(mission, null, { elapsed: 0, startedAt: 0 });
  assert.equal(early.done, 0);
  const late = missionProgress(mission, null, { elapsed: mission.duration, startedAt: 0 });
  assert.equal(late.done, 1);
  assert.equal(late.complete, true);
});

test('the mission system starts, tracks the ordered route and chains missions', () => {
  const events = [];
  const teleports = [];
  let mode = 'person';
  let position = { x: 0, z: 0 };
  const controllerManager = {
    get activeMode() { return mode; },
    getActiveEntity: () => ({ position }),
    teleportActiveTo: (x, z, heading) => { teleports.push([x, z, heading]); }
  };
  const system = createMissionSystem({
    controllerManager,
    onEvent: (type, event) => events.push({ type, ...event })
  });

  system.start('pizza-delivery', 0);
  assert.equal(events[events.length - 1].type, 'missionStart');
  assert.equal(teleports.length, 0, 'the player drives to the first stop instead of being teleported onto it');

  const route = buildMissionRoute(MISSIONS[0], 1);
  for (const stop of route) {
    position = at(stop.key);
    system.update(0);
  }

  const completes = events.filter((e) => e.type === 'missionComplete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0].mission.id, 'pizza-delivery');
  assert.equal(completes[0].reward, 900);
  assert.equal(system.activeMissionId, 'taxi-fares', 'the next mission starts automatically');

  // taxi-fares requires car mode and begins at the first fare's pickup.
  mode = 'car';
  const taxiRoute = buildMissionRoute(MISSIONS.find((mission) => mission.id === 'taxi-fares'), 1);
  position = at(taxiRoute[0].key);
  system.update(0);
  const lastProgress = events.filter((e) => e.type === 'missionProgress').pop();
  assert.equal(lastProgress.mission.id, 'taxi-fares');
  assert.equal(lastProgress.done, 1);
  assert.equal(lastProgress.total, 10);
  assert.equal(system.getRoutePoints().length, 1, 'the guide follows only the current fare leg');
  assert.equal(system.getRoutePoints()[0].kind, 'dropoff');
});

test('completing the whole campaign raises the experienced-route level', () => {
  const events = [];
  let mode = 'person';
  let position = { x: 0, z: 0 };
  let elapsed = 0;
  const controllerManager = {
    get activeMode() { return mode; },
    getActiveEntity: () => ({ position }),
    teleportActiveTo: () => {}
  };
  const system = createMissionSystem({
    controllerManager,
    onEvent: (type, event) => events.push({ type, ...event })
  });
  system.start('pizza-delivery', 0);

  for (let guard = 0; guard < MISSIONS.length + 2 && system.campaignLevel === 1; guard++) {
    const mission = MISSIONS.find((m) => m.id === system.activeMissionId);
    if (!mission) break;
    if (mission.requiresMode) mode = mission.requiresMode;
    if (mission.type === 'duration') {
      elapsed += mission.duration + 0.1;
      system.update(elapsed);
      continue;
    }
    position = at(mission.type === 'race' ? mission.finish : buildMissionRoute(mission, 1)[0].key);
    // Walk the ordered route so each stop is counted in sequence.
    const route = buildMissionRoute(mission, 1);
    for (const stop of route) {
      position = at(stop.key);
      system.update(elapsed);
    }
  }

  assert.equal(system.campaignLevel, 2);
  assert.ok(events.some((e) => e.type === 'missionLevelUp' && e.level === 2));
  assert.equal(system.activeMissionId, 'pizza-delivery', 'the next level starts the campaign again');
});

test('GTA-style side jobs use their own Ammu-Nation, Pizza Corner and depot pickups', () => {
  const ammu = MISSIONS.find((mission) => mission.id === 'ammu-nation-run');
  const pizzaCorner = MISSIONS.find((mission) => mission.id === 'pizza-corner-rush');
  const depot = MISSIONS.find((mission) => mission.id === 'depot-supply-run');
  assert.equal(ammu.type, 'delivery');
  assert.equal(pizzaCorner.type, 'delivery');
  assert.equal(depot.type, 'delivery');

  const ammuRoute = buildMissionRoute(ammu, 1);
  assert.equal(ammuRoute[0].key, 'ammunation');
  assert.equal(ammuRoute[0].kind, 'pickup');
  assert.match(ammuRoute[0].label, /Ammu-Nation/);
  assert.equal(ammuRoute.filter((stop) => stop.kind === 'dropoff').length, 4);
  assert.match(ammuRoute[1].label, /ammo crate 1\/4/);

  const cornerRoute = buildMissionRoute(pizzaCorner, 1);
  assert.equal(cornerRoute[0].key, 'pizzacorner');
  assert.equal(cornerRoute.filter((stop) => stop.kind === 'dropoff').length, 4);

  const depotRoute = buildMissionRoute(depot, 1);
  assert.equal(depotRoute[0].key, 'depot');
  assert.equal(depotRoute.filter((stop) => stop.kind === 'dropoff').length, 5);
  assert.equal(new Set(depotRoute.map((stop) => stop.id)).size, 6);
});

test('emergency, bus and limo side jobs bring in the new service vehicles', () => {
  const ambulance = MISSIONS.find((mission) => mission.id === 'ambulance-service');
  const fire = MISSIONS.find((mission) => mission.id === 'firefighter-service');
  const bus = MISSIONS.find((mission) => mission.id === 'bus-driver');
  const limo = MISSIONS.find((mission) => mission.id === 'limo-service');
  const gun = MISSIONS.find((mission) => mission.id === 'ammunation-order');

  assert.equal(ambulance.vehicle, 'ambulance');
  assert.equal(ambulance.requiresMode, 'car');
  assert.equal(fire.vehicle, 'firetruck');
  assert.equal(bus.vehicle, 'bus');
  assert.equal(limo.vehicle, 'limo');
  assert.equal(limo.type, 'taxi');
  assert.equal(gun.rewardWeapon, true);
  assert.equal(buildMissionRoute(gun, 1)[0].key, 'ammunation');
  assert.equal(buildMissionRoute(ambulance, 1).length, ambulance.stops.length);
});

test('stopping a mission clears its route and allows a fresh job to start', () => {
  const events = [];
  const controllerManager = {
    activeMode: 'car',
    getActiveEntity: () => ({ position: { x: 0, z: 0 } }),
    teleportActiveTo: () => {}
  };
  const system = createMissionSystem({ controllerManager, onEvent: (type, event) => events.push({ type, ...event }) });
  assert.equal(system.start('taxi-fares', 0), true);
  assert.equal(system.activeMissionId, 'taxi-fares');
  assert.equal(system.getRoutePoints().length, 1);
  system.stop();
  assert.equal(system.activeMissionId, null);
  assert.equal(system.getRoutePoints().length, 0);
  assert.equal(system.start('ammu-nation-run', 0), true);
  assert.equal(system.activeMissionId, 'ammu-nation-run');
});
