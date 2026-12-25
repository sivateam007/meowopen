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
  chrysler: { x: 470.8, z: 163.4, heading: Math.PI }
};

const { MISSIONS, missionProgress, createMissionSystem } = loadModule(source, {
  imports: { './city-config.js': { TELEPORT_LOCATIONS } }
});

const at = (key) => ({ x: TELEPORT_LOCATIONS[key].x, z: TELEPORT_LOCATIONS[key].z });

test('the mission list covers the required missions', () => {
  assert.equal(JSON.stringify(MISSIONS.map((m) => m.id)), JSON.stringify([
    'pizza-delivery', 'taxi-fares', 'package-delivery', 'street-race', 'sightseeing-tour', 'survival'
  ]));
});

test('waypoint missions count every visited stop', () => {
  const mission = MISSIONS[0];
  const one = missionProgress(mission, at('empire'), { visited: new Set(['empire']) });
  assert.equal(one.done, 1);
  assert.equal(one.total, 3);
  const all = missionProgress(mission, at('centralpark'), { visited: new Set(['empire', 'timessq', 'centralpark']) });
  assert.equal(all.done, 3);
  assert.equal(all.complete, true);
  assert.equal(all.label, '3/3');
});

test('car-only missions cannot count in other modes', () => {
  const mission = MISSIONS[1];
  const res = missionProgress(mission, at('bryant'), { mode: 'person' });
  assert.equal(res.done, 0);
  assert.equal(res.label, 'Car mode required');
});

test('package delivery needs both stops visited', () => {
  const mission = MISSIONS[2];
  const pickup = missionProgress(mission, at('empire'), { visited: new Set(['empire']) });
  assert.equal(pickup.done, 1);
  const both = missionProgress(mission, at('bryant'), { visited: new Set(['empire', 'bryant']) });
  assert.equal(both.done, 2);
  assert.equal(both.complete, true);
});

test('street race completes at the finish line', () => {
  const mission = MISSIONS[3];
  const before = missionProgress(mission, at('empire'), { mode: 'car' });
  assert.equal(before.done, 0);
  const finished = missionProgress(mission, at('bryant'), { mode: 'car' });
  assert.equal(finished.done, 1);
  assert.equal(finished.complete, true);
});

test('survival completes after its duration', () => {
  const mission = MISSIONS[5];
  const early = missionProgress(mission, null, { elapsed: 0, startedAt: 0 });
  assert.equal(early.done, 0);
  const late = missionProgress(mission, null, { elapsed: mission.duration, startedAt: 0 });
  assert.equal(late.done, 1);
  assert.equal(late.complete, true);
});

test('the mission system starts, tracks waypoints, and chains missions', () => {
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
  assert.equal(teleports.length, 1, 'the first stop is used as the arrival point');
  assert.ok(Math.abs(teleports[0][0] - 4) < 1e-6, 'arrives at the first stop');

  position = at('empire');
  system.update(0);
  position = at('timessq');
  system.update(0);
  position = at('centralpark');
  system.update(0);

  const completes = events.filter((e) => e.type === 'missionComplete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0].mission.id, 'pizza-delivery');
  assert.equal(completes[0].reward, 500);
  assert.equal(system.activeMissionId, 'taxi-fares', 'the next mission starts automatically');

  // taxi-fares requires car mode; the next stop is bryant.
  mode = 'car';
  position = at('bryant');
  system.update(0);
  const lastProgress = events.filter((e) => e.type === 'missionProgress').pop();
  assert.equal(lastProgress.mission.id, 'taxi-fares');
  assert.equal(lastProgress.done, 1);
  assert.equal(lastProgress.total, 3);
});
