const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const source = readFileSync(join(__dirname, '../js/weapons.js'), 'utf8');

const TELEPORT_LOCATIONS = {
  empire: { x: 4, z: 477, heading: 0 },
  bryant: { x: -306.7, z: 84.5, heading: Math.PI / 2 },
  henge: { x: 233.1, z: 636.9, heading: -Math.PI / 2 },
  ammunation: { x: -581, z: 636, heading: 0 },
  timessq: { x: -581.2, z: -324.1, heading: 0 },
  grandcentral: { x: 303, z: 163.4, heading: Math.PI },
  flatiron: { x: 4, z: 1352.7, heading: 0 }
};

const { WEAPON_PICKUPS, HEALTH_PICKUPS, collectWeaponPickup, collectHealthPickup } = loadModule(source, {
  imports: { './city-config.js': { TELEPORT_LOCATIONS } }
});

test('weapon pickups include the three landmark pistol points and Ammu-Nation', () => {
  assert.equal(JSON.stringify(WEAPON_PICKUPS), JSON.stringify(['empire', 'bryant', 'henge', 'ammunation']));
});

test('collecting walks over a pickup point collects it', () => {
  const collected = new Set();
  const at = (key) => ({ x: TELEPORT_LOCATIONS[key].x, z: TELEPORT_LOCATIONS[key].z });
  assert.equal(collectWeaponPickup(collected, at('empire')), 'empire');
  assert.ok(collected.has('empire'), 'the pickup point is marked collected');
  assert.equal(collectWeaponPickup(collected, at('bryant')), 'bryant');
  assert.equal(collectWeaponPickup(collected, at('henge')), 'henge');
  assert.equal(collectWeaponPickup(collected, at('ammunation')), 'ammunation');
  assert.equal(collectWeaponPickup(collected, at('ammunation')), null, 'collected pickups are skipped');
  assert.equal(collectWeaponPickup(collected, at('henge')), null, 'collected pickups are skipped');
  assert.equal(collectWeaponPickup(collected, { x: 0, z: 0 }), null, 'points without a pickup collect nothing');
});

test('health pickups restore by walking over a health point', () => {
  const collected = new Set();
  const at = (key) => ({ x: TELEPORT_LOCATIONS[key].x, z: TELEPORT_LOCATIONS[key].z });
  assert.equal(collectHealthPickup(collected, at('timessq')), 'timessq');
  assert.equal(collectHealthPickup(collected, at('grandcentral')), 'grandcentral');
  assert.equal(collectHealthPickup(collected, at('flatiron')), 'flatiron');
  assert.equal(collectHealthPickup(collected, at('flatiron')), null);
});
