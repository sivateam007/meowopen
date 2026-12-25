const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const source = readFileSync(join(__dirname, '../js/wanted-system.js'), 'utf8');
const { createWantedSystem } = loadModule(source, { imports: {} });

test('busting raises the wanted level and it decays after the delay', () => {
  const events = [];
  const system = createWantedSystem({ onEvent: (type, event) => events.push({ type, ...event }) });

  system.update(0);
  system.bust();
  system.bust();
  system.bust();
  assert.equal(system.wanted, 3, 'each bust adds one wanted level');
  assert.equal(events.filter((e) => e.type === 'wanted').length, 3);

  system.update(19);
  assert.equal(system.wanted, 3, 'the level holds before the decay delay');
  system.update(20);
  assert.equal(system.wanted, 0, 'the level decays after the delay');
  assert.equal(events[events.length - 1].type, 'wantedCleared');
  assert.equal(events[events.length - 1].level, 0);
});

test('the wanted level caps at five', () => {
  const system = createWantedSystem({ onEvent: () => {} });
  for (let i = 0; i < 8; i++) system.bust();
  assert.equal(system.wanted, 5, 'the level caps at five');
});
