import * as THREE from 'three/webgpu';
import {
  ISLAND_BOUNDS,
  CENTRAL_PARK_BOUNDS,
  getIslandBoundsAtZ,
  isTypingInField,
  blockAt,
  streetZ
} from './city-config.js';
import { cityUniforms, createCarPaintMaterial, createContactShadowMaterial } from './tsl-materials.js';
import {
  BODY_SPECS,
  buildCarGeometry,
  buildCarSidePatch,
  buildSteerableWheelGeo,
  carTipZ,
  createCarWheelMaterial,
  createLoftedCarMaterial
} from './cars.js';
import {
  buildHelicopterBodyGeometry,
  buildHelicopterMainRotorGeometry,
  buildHelicopterTailRotorGeometry,
  createLoftedHelicopterMaterial,
  createRotorDisc,
  MAIN_ROTOR,
  TAIL_ROTOR
} from './helicopter.js';
import { PersonCrowd, PersonRig } from './pedestrians.js';
import { HEADLIGHTS, createVehicleHeadlight, placeVehicleHeadlight, headlightBeamScale } from './vehicle-lights.js';
import { bryantParkLawn } from './landmarks.js';
import { polygonContact } from './building-collision.js';

// Player models, animation and movement for walking, driving, cycling and flying.

// Spawn on 5th Ave at 37th St, facing south down the avenue toward the Empire State Building (34th St)
const SPAWN_Z = streetZ(37);
const groundCollider = { type: 'ground' };

const CAR_DRIVE = {
  speed: 36, reverseSpeed: 10.5, acceleration: 4.5,
  powerSpeed: 14.5, // Above 52 km/h, engine power limits acceleration.
  rolling: 0.18, drag: 0.0012, coast: 0.6, brake: 9,
  wheelbase: 2.76, grip: 9.5, cornering: 10.5 // Wheelbase (m), tire and steering acceleration limits (m/s²).
};
const BICYCLE_DRIVE = {
  speed: 19, reverseSpeed: 4.5, acceleration: 6.5,
  powerSpeed: 10.5, // Above 38 km/h, rider power limits acceleration.
  rolling: 0.1, drag: 0.004, coast: 0.45, brake: 10.5
};

// Player car picker: the drivable BODY_SPECS bodies with their factory paint and HUD names.
// The taxi keeps its medallion yellow; the private cars get plausible NYC street colours.
const VEHICLE_PAINT = {
  sedan: 0x274156,
  suv: 0x14171b,
  taxi: 0xffbe14,
  pickup: 0x7a2e22,
  van: 0xd9dee4,
  minivan: 0x2e6b52,
  sports: 0xd9232f,
  muscle: 0x11161d,
  limo: 0x090b0e,
  police: 0xf2f5f9,
  bus: 0x0b6fb8,
  ambulance: 0xf5f7fa,
  firetruck: 0xd51c27
};
const VEHICLE_LABEL = {
  sedan: 'City Sedan',
  suv: 'Street SUV',
  taxi: 'NYC Yellow Taxi',
  pickup: 'Pickup Truck',
  van: 'Delivery Van',
  minivan: 'Family Minivan',
  sports: 'Banshee Sports Coupe',
  muscle: 'Sabre Muscle Car',
  limo: 'Stretch Limousine',
  police: 'NYPD Patrol Car',
  bus: 'MTA City Bus',
  ambulance: 'FDNY Ambulance',
  firetruck: 'FDNY Fire Engine'
};
// The bike mode uses the same road-tested bicycle physics; the frame colour distinguishes
// the selectable City and Courier bikes without adding another drive controller.
const BIKE_STYLES = {
  city: { label: 'NYC Motorbike', color: 0x0078e8, accent: 0xe8f2ff, body: 'road' },
  courier: { label: 'Courier Motorbike', color: 0x1fa76b, accent: 0xffd33d, body: 'road' },
  racing: { label: 'NRG-500 Racing Bike', color: 0xe21d2f, accent: 0xf7f7f7, body: 'sport' },
  sanchez: { label: 'Sanchez Dirt Bike', color: 0xf0b91b, accent: 0x17191d, body: 'dirt' },
  cruiser: { label: 'Freeway Cruiser', color: 0x20242c, accent: 0x9ba4b0, body: 'cruiser' },
  scooter: { label: 'Faggio Scooter', color: 0xe9e3cd, accent: 0x2c8fbf, body: 'scooter' },
  bati: { label: 'Bati 801RR Superbike', color: 0x1d55c7, accent: 0xff3d2e, body: 'sport' },
  akuma: { label: 'Akuma Streetfighter', color: 0x25272d, accent: 0x9ddc1b, body: 'street' },
  pcj: { label: 'PCJ-600 Street Bike', color: 0xcbd2dc, accent: 0x1f4fa3, body: 'road' },
  hexer: { label: 'Hexer Chopper', color: 0x721f1b, accent: 0xe7bd78, body: 'cruiser' }
};

function driveSpeed(speed, throttle, dt, drive) {
  // Turning can project tiny sideways motion back into speed after braking to zero.
  // Treat a crawl as stopped when changing direction, so this cannot hold the brakes forever.
  if (speed * throttle < 0 && Math.abs(speed) < 0.05) speed = 0;
  const braking = speed * throttle < 0;
  const magnitude = Math.abs(speed);
  // Extra resistance on release gives a stronger slowdown while coasting.
  const deceleration = drive.rolling + (!throttle ? drive.coast : braking ? Math.abs(throttle) * drive.brake : 0);
  // Constant rolling resistance and quadratic air drag, without crossing zero or large-dt instability.
  const coasting = Math.max(0, magnitude - deceleration * dt) / (1 + drive.drag * magnitude * dt);
  if (!throttle || braking) return Math.sign(speed) * coasting;

  const limit = throttle < 0 ? drive.reverseSpeed : drive.speed;
  let acceleration = drive.acceleration;
  if (drive.powerSpeed) acceleration *= drive.powerSpeed / Math.max(drive.powerSpeed, magnitude);
  // Collision momentum above the powered limit decays naturally instead of being clamped.
  return Math.sign(throttle) * Math.min(Math.max(limit, coasting), coasting + Math.abs(throttle) * acceleration * dt);
}

// Walking surface for the player's pedestrian (its rig samples it around its feet)
const personGround = (controllers, x, z) => controllers.getGroundHeight(x, z, 'person');

function collisionBody(mode, radius, heading, margin = 0) {
  const car = mode === 'car';
  const sin = Math.sin(heading), cos = Math.cos(heading);
  const hx = 0.86 + margin, hz = 2.18 + margin;
  return {
    car, sin, cos, hx, hz, radius: radius + margin,
    extX: car ? Math.abs(cos) * hx + Math.abs(sin) * hz : radius + margin,
    extZ: car ? Math.abs(sin) * hx + Math.abs(cos) * hz : radius + margin,
    bottom: mode === 'helicopter' ? -0.25 : 0,
    top: mode === 'helicopter' ? 3.2 : car ? 1.8 : 1.9
  };
}

// Movement and teleports share exact footprint checks after rejecting distant bounds.
// Walking/cycling/flying use circles; cars use oriented rectangles.
function buildingContact(c, x, y, z, body, contact) {
  if (y + body.bottom >= c.maxY || y + body.top <= (c.minY ?? 0)) return false;
  if (x + body.extX <= c.minX || x - body.extX >= c.maxX || z + body.extZ <= c.minZ || z - body.extZ >= c.maxZ) return false;
  if (c.polygon) return polygonContact(c.polygon, x, z, body, contact);
  const o = c.obb;
  const cs = o ? o.cs : 1, sn = o ? o.sn : 0;
  const hx = o ? o.hx : (c.maxX - c.minX) * 0.5;
  const hz = o ? o.hz : (c.maxZ - c.minZ) * 0.5;
  const dx = x - (o ? o.cx : (c.minX + c.maxX) * 0.5);
  const dz = z - (o ? o.cz : (c.minZ + c.maxZ) * 0.5);
  const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
  let nx = 0, nz = 0, depth = Infinity;
  if (body.car) {
    const ls = body.sin * cs - body.cos * sn, lc = body.sin * sn + body.cos * cs;
    for (let axis = 0; axis < 4; axis++) {
      const ax = axis === 0 ? 1 : axis === 1 ? 0 : axis === 2 ? lc : ls;
      const az = axis === 0 ? 0 : axis === 1 ? 1 : axis === 2 ? -ls : lc;
      const distance = lx * ax + lz * az;
      const overlap = hx * Math.abs(ax) + hz * Math.abs(az)
        + body.hx * Math.abs(ax * lc - az * ls) + body.hz * Math.abs(ax * ls + az * lc) - Math.abs(distance);
      if (overlap <= 0) return false;
      if (overlap < depth) {
        depth = overlap;
        const sign = distance <= 0 ? -1 : 1;
        nx = ax * sign; nz = az * sign;
      }
    }
  } else {
    const qx = lx - Math.max(-hx, Math.min(hx, lx));
    const qz = lz - Math.max(-hz, Math.min(hz, lz));
    const distance = Math.hypot(qx, qz);
    if (distance >= body.radius) return false;
    if (distance > 0) {
      nx = qx / distance; nz = qz / distance;
      depth = body.radius - distance;
    } else if (hx - Math.abs(lx) <= hz - Math.abs(lz)) {
      nx = lx <= 0 ? -1 : 1;
      depth = hx - Math.abs(lx) + body.radius;
    } else {
      nz = lz <= 0 ? -1 : 1;
      depth = hz - Math.abs(lz) + body.radius;
    }
  }
  if (contact) {
    contact.nx = nx * cs + nz * sn;
    contact.nz = -nx * sn + nz * cs;
    contact.depth = depth;
  }
  return true;
}

function createTaxiDoorDecalTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffbe14';
  ctx.fillRect(0, 0, 256, 128);
  // Black T&LC circle emblem
  ctx.fillStyle = '#111317';
  ctx.beginPath();
  ctx.arc(58, 64, 42, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffbe14';
  ctx.font = '900 32px Inter, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('T', 58, 66);
  // NYC TAXI typography & Fare Rate
  ctx.fillStyle = '#111317';
  ctx.textAlign = 'left';
  ctx.font = '900 26px Inter, Arial, sans-serif';
  ctx.fillText('NYC TAXI', 112, 42);
  ctx.font = '700 15px JetBrains Mono, monospace';
  ctx.fillText('7Y48 · MEDALLION', 112, 68);
  ctx.font = '600 13px Inter, Arial, sans-serif';
  ctx.fillText('$3.00 INITIAL FARE', 112, 90);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // The decals are mostly seen at grazing angles from the chase camera
  tex.anisotropy = 16;
  return tex;
}

function createNYLicensePlateTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffb81c';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#0d2244';
  ctx.fillRect(6, 6, 244, 24);
  ctx.fillStyle = '#ffb81c';
  ctx.font = '800 15px Inter, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('NEW YORK', 128, 23);
  ctx.fillStyle = '#0d2244';
  ctx.font = '900 48px JetBrains Mono, monospace';
  ctx.fillText('7Y48', 128, 82); // the cab's medallion number: a digit, a letter & two digits
  ctx.font = '700 13px Inter, Arial, sans-serif';
  ctx.fillText('NYC T&LC', 128, 114);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  return tex;
}

class ThirdPersonControllerManager {
  constructor(scene, colliders = []) {
    this.scene = scene;
    this.colliders = colliders;
    this._colliderCells = null; // built on first use, see nearColliders()
    this.activeMode = 'car'; // 'person' | 'car' | 'cyclist' | 'helicopter'
    // Survival: the player's health/armor and respawn point (the taxi spawn).
    this.stats = { health: 100, armor: 0, maxHealth: 100 };
    this.spawn = { x: 3.6, z: SPAWN_Z + 12, heading: 0 };

    this.keys = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false
    };

    this.entities = {
      person: this.createPersonEntity(),
      car: this.createCarEntity(),
      cyclist: this.createCyclistEntity(),
      helicopter: this.createHelicopterEntity()
    };

    Object.values(this.entities).forEach((ent) => {
      if (ent.mesh) {
        ent.mesh.traverse((child) => {
          if (
            child.isMesh &&
            !child.material?.isMeshBasicNodeMaterial &&
            child.material?.type !== 'MeshBasicNodeMaterial' &&
            !child.material?.transparent
          ) {
            child.castShadow = true;
            child.receiveShadow = true;
          }
        });
      }
    });

    this.bindKeyboard();
  }

  setCollisionListener(listener) {
    this._collisionListener = typeof listener === 'function' ? listener : null;
    this._collisionEvent ??= { a: null, b: null, kind: '', x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, speed: 0 };
  }

  // Reuse one synchronous event; consumers must copy retained fields. Normal points from b toward a.
  reportCollision(a, b, kind, x, y, z, nx, ny, nz, speed) {
    if (!this._collisionListener || speed <= 0.5) return;
    const event = this._collisionEvent;
    event.a = a; event.b = b; event.kind = kind;
    event.x = x; event.y = y; event.z = z;
    event.nx = nx; event.ny = ny; event.nz = nz; event.speed = speed;
    this._collisionListener(event);
  }

  bindKeyboard() {
    const bindings = {
      forward: ['KeyW', 'ArrowUp'],
      backward: ['KeyS', 'ArrowDown'],
      left: ['KeyA', 'ArrowLeft'],
      right: ['KeyD', 'ArrowRight'],
      up: ['Space', 'KeyE'],
      down: ['KeyQ', 'KeyC']
    };
    const actionsByCode = new Map(Object.entries(bindings).flatMap(([action, codes]) => codes.map((code) => [code, action])));
    this._pressedCodes = new Set();
    this._keyboardKeys = {};
    this._touchKeys = {};
    this._gamepadKeys = {};

    const onKey = (e, isDown) => {
      const action = actionsByCode.get(e.code);
      if (!action || (isDown && isTypingInField(e))) return;
      if (isDown) this._pressedCodes.add(e.code);
      else this._pressedCodes.delete(e.code);
      // Releasing one binding must not cancel another key held for the same action.
      this._keyboardKeys[action] = bindings[action].some((code) => this._pressedCodes.has(code));
      this._blendInput(action);
    };

    window.addEventListener('keydown', (e) => onKey(e, true));
    window.addEventListener('keyup', (e) => onKey(e, false));
    window.addEventListener('blur', () => this.resetInput());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.resetInput();
    });
  }

  _blendInput(action) {
    const keyboard = this._keyboardKeys[action] || false;
    const touch = this._touchKeys[action] || false;
    const gamepad = this._gamepadKeys[action] || false;
    const strength = Math.max(keyboard, touch, gamepad);
    // Preserve digital button values while allowing either analog source to be strongest.
    this.keys[action] = keyboard === true || touch === true || gamepad === true ? true : strength || false;
  }

  _setAnalogInput(source, action, value) {
    if (!Object.hasOwn(this.keys, action)) return;
    const strength = Number(value);
    source[action] = typeof value === 'boolean' ? value : Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0;
    this._blendInput(action);
  }

  setTouchInput(action, value) {
    this._setAnalogInput(this._touchKeys, action, value);
  }

  setGamepadInput(action, value) {
    this._setAnalogInput(this._gamepadKeys, action, value);
  }

  clearTouchInput() {
    this._touchKeys = {};
    for (const action of Object.keys(this.keys)) this._blendInput(action);
  }

  clearGamepadInput() {
    this._gamepadKeys = {};
    for (const action of Object.keys(this.keys)) this._blendInput(action);
  }

  resetInput() {
    this._pressedCodes.clear();
    this._keyboardKeys = {};
    this._touchKeys = {};
    this._gamepadKeys = {};
    for (const action of Object.keys(this.keys)) this.keys[action] = false;
  }

  setMode(mode) {
    if (!this.entities[mode]) return;
    this.activeMode = mode;
    const active = this.entities[mode];
    if (active.mesh) active.mesh.visible = true;
    if (active.helmet) active.helmet.visible = true;
    if (mode === 'person') active._charHidden = false;
    else if (mode === 'cyclist') {
      active._riderHidden = false;
      active._posedX = NaN;
    }
    const car = this.entities.car;
    if (mode !== 'car' && car?.carState) car.carState.value.x = car.carState.value.w = 0;
  }

  // GTA-style handover between the four player bodies: the newly selected body starts where the previous
  // one stood — stepping out to the driver's side, or a vehicle arriving where you are — so the camera
  // never flies across the map to a body that wandered off on its own (the "Walk shows the man anywhere"
  // bug). findTeleportPosition keeps the arrival clear of buildings and of the other three bodies.
  switchMode(mode) {
    if (!this.entities[mode] || mode === this.activeMode) return;
    const prev = this.getActiveEntity();
    const from = { x: prev.position.x, z: prev.position.z, heading: prev.heading };
    this.setMode(mode);
    let x = from.x;
    let z = from.z;
    if (mode === 'person' || mode === 'cyclist') {
      // Step out beside the driver's door instead of landing inside the vehicle's footprint.
      const h = Number.isFinite(from.heading) ? from.heading : 0;
      x += Math.cos(h) * 1.3;
      z -= Math.sin(h) * 1.3;
    }
    // A helicopter arriving overhead hovers at a fixed low altitude; everything else meets the ground.
    this.teleportActiveTo(x, z, from.heading, mode === 'helicopter' ? 92 : null);
  }

  getActiveEntity() {
    return this.entities[this.activeMode];
  }

  // Survival: damage the player. Armor absorbs the first hits; once health reaches zero the
  // player respawns at the spawn with fresh health/armor.
  takeDamage(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const s = this.stats;
    let remaining = amount;
    if (s.armor > 0) {
      const absorbed = Math.min(s.armor, remaining);
      s.armor -= absorbed;
      remaining -= absorbed;
    }
    s.health -= remaining;
    if (s.health <= 0) this.respawn();
  }

  respawn() {
    this.stats.health = this.stats.maxHealth;
    this.stats.armor = 0;
    const spawn = this.spawn;
    if (spawn) this.teleportActiveTo(spawn.x, spawn.z, spawn.heading);
  }

  // Swap the player's car for another BODY_SPECS body without moving it: the rebuilt entity takes
  // over position, heading and driving state so the camera, HUD and save/restore keep working, the
  // old mesh leaves the scene and its per-entity resources are disposed (the shared cached body &
  // wheel materials in cars.js survive — traffic and any later swap still use them).
  setVehicle(kind) {
    const prev = this.entities.car;
    if (!prev || !BODY_SPECS[kind] || prev.kind === kind) return false;
    const next = this.createCarEntity(kind);
    next.position.copy(prev.position);
    next.heading = prev.heading;
    next.prevX = prev.prevX;
    next.prevZ = prev.prevZ;
    for (const field of ['speed', 'vx', 'vz', 'angularVel', 'pitchVel', 'rollVel', 'heaveY', 'heaveVel', 'steerAngle', 'wheelSpin']) {
      next[field] = Number.isFinite(prev[field]) ? prev[field] : 0;
    }
    next.lastCollisionSpark = prev.lastCollisionSpark ?? null;
    next.mesh.position.copy(prev.position);
    next.mesh.rotation.y = prev.heading;
    next.mesh.visible = prev.mesh.visible;
    next.chassisPivot.rotation.copy(prev.chassisPivot.rotation);
    next.chassisPivot.position.copy(prev.chassisPivot.position);
    this.scene.remove(prev.mesh);
    if (prev.disposeResources) prev.disposeResources();
    this.entities.car = next;
    return true;
  }

  // Swap the selectable bicycle frame while keeping the rider exactly where they were.
  // The rider and helmet are separate scene objects, so they must be removed with the old frame.
  setBike(kind = 'city') {
    const prev = this.entities.cyclist;
    if (!prev || !BIKE_STYLES[kind] || prev.kind === kind) return false;
    const next = this.createCyclistEntity(kind);
    next.position.copy(prev.position);
    next.heading = prev.heading;
    next.speed = Number.isFinite(prev.speed) ? prev.speed : 0;
    next.leanAngle = Number.isFinite(prev.leanAngle) ? prev.leanAngle : 0;
    next.pedalPhase = Number.isFinite(prev.pedalPhase) ? prev.pedalPhase : 0;
    next._brakeHold = Number.isFinite(prev._brakeHold) ? prev._brakeHold : 0;
    next.mesh.position.copy(prev.position);
    next.mesh.rotation.y = prev.heading;
    next.mesh.visible = prev.mesh.visible;
    this.scene.remove(prev.mesh);
    for (const mesh of prev.riderCrowd.meshes) this.scene.remove(mesh);
    this.scene.remove(prev.helmet);
    this.entities.cyclist = next;
    return true;
  }

  teleportActiveTo(x, z, heading = Math.PI, savedAltitude = null) {
    const ent = this.getActiveEntity();
    this.resetInput();
    if (!Number.isFinite(heading)) heading = ent.heading;
    const heli = this.activeMode === 'helicopter';
    const altitude = heli ? Math.max(0.25, Math.min(380, savedAltitude ?? Math.max(92, ent.position.y))) : 0;
    const destination = this.findTeleportPosition(x, z, heading, altitude);
    if (destination) {
      ent.position.x = destination.x;
      ent.position.z = destination.z;
      ent.heading = heading;
      ent.position.y = heli ? altitude : this.getGroundHeight(destination.x, destination.z, this.activeMode);
    }
    ent.speed = 0;
    if (this.activeMode === 'person') {
      ent.verticalVel = 0;
      ent.jumping = false;
      ent.jumpPrep = 0;
      ent.prevX = ent.position.x;
      ent.prevZ = ent.position.z;
      if (ent.shadow) {
        ent.shadow.position.y = 0.02;
        ent.shadow.scale.set(1, 1, 1);
      }
      ent._charHidden = false;
      if (ent.mesh) ent.mesh.visible = true;
      ent.rig.reset(ent.position.x, ent.position.z, ent.heading, personGround, this);
      ent.crowd.begin();
      ent.crowd.add(ent.rig, 0);
      ent.crowd.end();
    } else if (this.activeMode === 'car') {
      ent.prevX = ent.position.x;
      ent.prevZ = ent.position.z;
      ent.vx = ent.vz = ent.angularVel = ent.steerAngle = 0;
      ent.pitchVel = ent.rollVel = ent.heaveY = ent.heaveVel = 0;
      ent.chassisPivot.rotation.x = ent.chassisPivot.rotation.z = 0;
      ent.chassisPivot.position.y = 0;
      ent.lastCollisionSpark = null;
      for (const wheel of ent.wheels) if (wheel.isFront) wheel.steerPivot.rotation.y = 0;
      if (ent.carState) ent.carState.value.x = ent.carState.value.w = 0;
    } else if (this.activeMode === 'cyclist') {
      ent.leanAngle = ent.leanPivot.rotation.z = 0;
      ent._brakeHold = 0;
      ent._riderHidden = false;
      ent._posedX = NaN;
      if (ent.helmet) ent.helmet.visible = true;
    } else if (heli) {
      ent.verticalSpeed = ent.pitchAngle = ent.rollAngle = 0;
      ent.tiltPivot.rotation.x = ent.tiltPivot.rotation.z = 0;
      ent.tiltPivot.position.y = 0;
    }
    ent.mesh.position.copy(ent.position);
    ent.mesh.rotation.y = ent.heading;
    return { x: ent.position.x, z: ent.position.z };
  }

  // Find a fully clear arrival before moving the player. Sequential collision pushes can leave a player trapped
  // between overlapping buildings, so test whole candidate footprints instead; retain the old position if none fits.
  findTeleportPosition(x, z, heading, altitude) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const heli = this.activeMode === 'helicopter';
    const radius = heli ? 4.5 : this.activeMode === 'person' ? 0.48 : 0.65;
    const sinH = Math.sin(heading), cosH = Math.cos(heading);
    const shape = collisionBody(this.activeMode, radius, heading, 0.1);
    const reach = Math.max(shape.extX, shape.extZ);
    const margin = heli ? 6000 : 0;
    const entity = this.getActiveEntity();
    // Conservative body cylinders, including the taxi's corners, bicycle wheels and helicopter tail/rotor.
    const body = { person: [0.48, 1.9], car: [2.4, 1.9], cyclist: [1.0, 1.9], helicopter: [6.2, 3.2] };
    const others = Object.values(this.entities).filter(e => e !== entity).map(e => ({
      x: e.position.x, z: e.position.z, radius: body[e.type][0],
      bottom: e.position.y - (e.type === 'helicopter' ? 0.7 : 0), top: e.position.y + body[e.type][1]
    }));
    const cameraBack = Math.cos(0.09) * entity.chaseDistance;
    const cameraUp = entity.chaseHeight + Math.sin(0.09) * entity.chaseDistance * 0.85;
    const clampPoint = (px, pz) => {
      pz = Math.max(ISLAND_BOUNDS.minZ + (heli ? -6000 : 30), Math.min(ISLAND_BOUNDS.maxZ + margin, pz));
      px = Math.max(ISLAND_BOUNDS.minX - margin, Math.min(ISLAND_BOUNDS.maxX + margin, px));
      if (!heli && getIslandBoundsAtZ) {
        const shore = getIslandBoundsAtZ(pz);
        const west = shore.westX + 8, east = shore.eastX - 8;
        if (west > east) return null;
        px = Math.max(west, Math.min(east, px));
      }
      return { x: px, z: pz };
    };
    const clear = (p) => {
      if (!p) return false;
      const baseY = heli ? altitude : this.getGroundHeight(p.x, p.z, this.activeMode);
      // Keep other player models out of both the arrival and its default chase view. A corridor also prevents a
      // parked car between camera and character from hiding the character even when the camera itself is outside it.
      const viewTop = baseY + Math.max(body[entity.type][1], cameraUp);
      for (const other of others) {
        if (other.bottom > viewTop + 0.3 || other.top < baseY - (heli ? 0.7 : 0) - 0.3) continue;
        const dx = other.x - p.x, dz = other.z - p.z;
        const back = Math.max(0, Math.min(cameraBack, -dx * sinH - dz * cosH));
        if (Math.hypot(dx + sinH * back, dz + cosH * back) < other.radius + Math.max(body[entity.type][0], 0.5) + 0.1) return false;
      }
      for (const c of this.nearColliders(p.x, p.z, reach)) {
        if (buildingContact(c, p.x, baseY, p.z, shape)) return false;
      }
      return true;
    };
    const origin = clampPoint(x, z);
    if (clear(origin)) return origin;
    // Four-metre rings cover nearby streets and courtyards, with bounded work even for a click inside a large block.
    const cx = origin ? origin.x : Math.max(ISLAND_BOUNDS.minX, Math.min(ISLAND_BOUNDS.maxX, x));
    const cz = origin ? origin.z : Math.max(ISLAND_BOUNDS.minZ + 30, Math.min(ISLAND_BOUNDS.maxZ, z));
    for (let distance = 4; distance <= 256; distance += 4) {
      for (let i = 0; i < 32; i++) {
        const angle = i * Math.PI / 16;
        const p = clampPoint(cx + Math.cos(angle) * distance, cz + Math.sin(angle) * distance);
        if (clear(p)) return p;
      }
    }
    return null;
  }

  // =========================================================================
  // 1. PERSON (SKINNED NYC PEDESTRIAN WITH PLANTED-FOOTSTEP IK GAIT, see pedestrians.js)
  // =========================================================================
  createPersonEntity() {
    const root = new THREE.Group();
    root.name = 'PlayerPerson';

    // One skinned person, posed in world space every frame by its rig (walk, run, turn, jump)
    const crowd = new PersonCrowd(1, { farDistance: Infinity });
    crowd.meshes.forEach((m) => this.scene.add(m));
    const rig = new PersonRig({ seed: 4.2, scale: 1.0, girth: 1.02, hair: 0.18, armSwing: 1.0 });

    // Soft Under-Foot Contact Shadow (AO)
    const shadowGeo = new THREE.PlaneGeometry(0.95, 0.95);
    shadowGeo.rotateX(-Math.PI * 0.5);
    const pedShadow = new THREE.Mesh(shadowGeo, createContactShadowMaterial());
    pedShadow.position.y = 0.02;
    pedShadow.renderOrder = 998;
    root.add(pedShadow);

    this.scene.add(root);

    return {
      type: 'person',
      label: 'Pedestrian',
      mesh: root,
      shadow: pedShadow,
      crowd,
      rig,
      position: new THREE.Vector3(-11.6, ISLAND_BOUNDS.sidewalkHeight, SPAWN_Z + 12),
      prevX: -11.6,
      prevZ: SPAWN_Z + 12,
      heading: 0,
      speed: 0,
      verticalVel: 0,
      jumping: false,
      jumpPrep: 0,
      cameraTargetOffset: new THREE.Vector3(0, 1.55, 0),
      chaseDistance: 4.3,
      chaseHeight: 1.95
    };
  }

  // =========================================================================
  // 2. CAR (3D LOFTED SCULPTED BODY — any BODY_SPECS body, taxi by default)
  // =========================================================================
  createCarEntity(kind = 'taxi') {
    const spec = BODY_SPECS[kind] ?? BODY_SPECS.taxi;
    const root = new THREE.Group();
    root.name = 'PlayerCar';

    const chassisPivot = new THREE.Group();
    root.add(chassisPivot);

    const taxiLoftMat = createLoftedCarMaterial(spec, VEHICLE_PAINT[spec.name] ?? 0xffbe14);

    // Per-entity GPU resources, released if the player swaps cars. The lofted body & wheel
    // materials come from the shared caches in cars.js (traffic uses them too) and must survive.
    const freshGeos = [];
    const freshMats = [];
    const freshTexs = [];

    // 1. 3D Lofted Body + Curved Windscreens + Crowned Roof + Side Mirrors (+ Roof Sign on the taxi)
    const carBodyGeo = buildCarGeometry(spec, false);
    freshGeos.push(carBodyGeo);
    const carBodyMesh = new THREE.Mesh(carBodyGeo, taxiLoftMat);
    carBodyMesh.castShadow = true;
    carBodyMesh.receiveShadow = true;
    chassisPivot.add(carBodyMesh);

    // 2. Authentic NYC Taxi Side Door T&LC Medallion & Fare Tariff Emblem Decals, hugging the curved
    //    front doors — only the medallion cab wears them; private cars keep plain door panels.
    if (spec.name === 'taxi') {
      const doorDecalTex = createTaxiDoorDecalTexture();
      freshTexs.push(doorDecalTex);
      const doorDecalMat = new THREE.MeshStandardNodeMaterial({
        map: doorDecalTex,
        roughness: 0.24,
        metalness: 0.34,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      freshMats.push(doorDecalMat);
      const doorMid = (spec.doors[0] + spec.doors[1]) / 2;
      for (const side of [-1, 1]) {
        const decalGeo = buildCarSidePatch(spec, side, doorMid - 0.36, doorMid + 0.36, 0.53, 0.81, 0.003);
        freshGeos.push(decalGeo);
        const decal = new THREE.Mesh(decalGeo, doorDecalMat);
        chassisPivot.add(decal);
      }
    }

    // 2b. Fleet-only liveries and roof equipment. Keeping these in the shared player-car builder means a
    // stolen bus, a mission ambulance and a selected fire engine all arrive as proper GTA-style vehicles.
    const patchMat = (color, roughness = 0.3, metalness = 0.25) => {
      const mat = new THREE.MeshStandardNodeMaterial({
        color,
        roughness,
        metalness,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      freshMats.push(mat);
      return mat;
    };
    const addSidePatch = (side, z0, z1, y0, y1, material, offset = 0.012) => {
      const geo = buildCarSidePatch(spec, side, z0, z1, y0, y1, offset);
      freshGeos.push(geo);
      const mesh = new THREE.Mesh(geo, material);
      chassisPivot.add(mesh);
      return mesh;
    };
    const addLightbar = (y, z, width = 1.02) => {
      const baseMat = new THREE.MeshStandardNodeMaterial({ color: 0x161a20, roughness: 0.35, metalness: 0.35 });
      const redMat = new THREE.MeshBasicNodeMaterial({ color: 0xff1f2d });
      const blueMat = new THREE.MeshBasicNodeMaterial({ color: 0x2e8cff });
      freshMats.push(baseMat, redMat, blueMat);
      const base = new THREE.Mesh(new THREE.BoxGeometry(width, 0.055, 0.2), baseMat);
      base.position.set(0, y, z);
      chassisPivot.add(base);
      const half = width * 0.24;
      for (const [x, mat] of [[-half, redMat], [half, blueMat]]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(half * 1.65, 0.105, 0.23), mat);
        lamp.position.set(x, y + 0.045, z);
        chassisPivot.add(lamp);
      }
    };
    const addLadder = (zRear, zFront, y) => {
      const railMat = patchMat(0xd6dde5, 0.24, 0.75);
      for (const x of [-0.42, 0.42]) {
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, Math.abs(zFront - zRear), 10), railMat);
        rail.rotation.x = Math.PI * 0.5;
        rail.position.set(x, y, (zFront + zRear) / 2);
        chassisPivot.add(rail);
      }
      const rungs = 12;
      for (let i = 0; i < rungs; i++) {
        const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.84, 8), railMat);
        rung.rotation.z = Math.PI * 0.5;
        rung.position.set(0, y, zRear + ((zFront - zRear) * (i + 0.5)) / rungs);
        chassisPivot.add(rung);
      }
    };

    if (spec.name === 'bus') {
      const glassMat = patchMat(0x122235, 0.08, 0.45);
      const stripeMat = patchMat(0xe7edf3, 0.32, 0.2);
      for (const side of [-1, 1]) {
        for (let z = -7.2; z <= 0.0; z += 1.52) {
          addSidePatch(side, z - 0.6, z + 0.6, 1.6, 2.13, glassMat);
        }
        addSidePatch(side, -7.7, 0.95, 0.94, 1.15, stripeMat, 0.01);
        addSidePatch(side, -1.2, -0.35, 1.3, 2.35, glassMat, 0.013);
      }
      const signMat = patchMat(0x090c11, 0.28, 0.1);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.23, 0.045), signMat);
      sign.position.set(0, 2.64, 1.87);
      chassisPivot.add(sign);
      const signBar = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.1, 0.01), patchMat(0xffb22e, 0.35, 0.2));
      signBar.position.set(0, 2.64, 1.895);
      chassisPivot.add(signBar);
    }

    if (spec.name === 'ambulance') {
      const redMat = patchMat(0xd51c27, 0.36, 0.15);
      const crossMat = patchMat(0xffffff, 0.3, 0.15);
      for (const side of [-1, 1]) {
        addSidePatch(side, 0.72, -3.08, 0.5, 0.72, redMat, 0.01);
        const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.08, 0.28), crossMat);
        crossH.position.set(side * 0.99, 0.92, -0.9);
        chassisPivot.add(crossH);
        const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.26, 0.08), crossMat);
        crossV.position.set(side * 0.991, 0.92, -0.9);
        chassisPivot.add(crossV);
      }
      addLightbar(2.12, 1.32, 0.86);
    }

    if (spec.name === 'firetruck') {
      const goldMat = patchMat(0xf2c94c, 0.36, 0.25);
      for (const side of [-1, 1]) addSidePatch(side, 0.7, -5.3, 0.64, 0.86, goldMat, 0.01);
      addLightbar(2.12, 1.35, 0.92);
      addLadder(-5.3, -1.1, 2.22);
    }

    if (spec.name === 'police') addLightbar(1.48, -0.08, 0.96);

    // 3. High-Detail NY Empire Gold License Plates on the raked bumpers, tilted to follow the fascias
    const nyPlateTex = createNYLicensePlateTexture();
    freshTexs.push(nyPlateTex);
    const nyPlateMat = new THREE.MeshStandardNodeMaterial({ map: nyPlateTex, roughness: 0.28 });
    freshMats.push(nyPlateMat);
    for (const front of [true, false]) {
      const y = spec.plates[front ? 0 : 1];
      const plateGeo = new THREE.BoxGeometry(0.32, 0.14, 0.008);
      freshGeos.push(plateGeo);
      const plate = new THREE.Mesh(plateGeo, nyPlateMat);
      plate.position.set(0, y, carTipZ(spec, y, front) + (front ? 0.003 : -0.003));
      plate.rotation.x = Math.atan((carTipZ(spec, y + 0.07, front) - carTipZ(spec, y - 0.07, front)) / 0.14);
      chassisPivot.add(plate);
    }

    // 3b. Brake, reverse & turn lights are lit by the taxi material from its carState uniform (see updateCar)
    const carState = taxiLoftMat.userData.carState;

    // 4. Steerable & Spinning 3D LatheGeometry Tyres + Recessed 5-Spoke Alloy Wheels
    const leftWheelGeo = buildSteerableWheelGeo(spec, -1);
    const rightWheelGeo = buildSteerableWheelGeo(spec, 1);
    freshGeos.push(leftWheelGeo, rightWheelGeo);
    const taxiWheelMat = createCarWheelMaterial({ wheelRadius: spec.wheelRadius });

    const wheels = [];
    const frontZ = spec.wheelZFront ?? spec.wheelZ;
    const rearZ = spec.wheelZRear ?? -spec.wheelZ;
    const wheelCoords = [
      { side: -1, z: frontZ, isFront: true },
      { side: 1, z: frontZ, isFront: true },
      { side: -1, z: rearZ, isFront: false },
      { side: 1, z: rearZ, isFront: false }
    ];
    for (const wc of wheelCoords) {
      const steerPivot = new THREE.Group();
      steerPivot.position.set(wc.side * spec.wheelX, spec.wheelRadius, wc.z);
      const tire = new THREE.Mesh(wc.side < 0 ? leftWheelGeo : rightWheelGeo, taxiWheelMat);
      tire.castShadow = true;
      tire.receiveShadow = true;
      steerPivot.add(tire);
      root.add(steerPivot);
      wheels.push({ steerPivot, tire, isFront: wc.isFront });
    }

    // 5. Ground contact shadow (sized to this body's footprint) and paired headlight spotlights
    // The taxi keeps its original contact-shadow footprint; the other bodies get one sized to them.
    const bodyLen = spec.zFront - spec.zRear + 0.5;
    const bodyWid = Math.max(...spec.halfWidth.map(([, w]) => w)) * 2 + 0.35;
    const carShadowGeo = new THREE.PlaneGeometry(spec.name === 'taxi' ? 2.22 : bodyWid, spec.name === 'taxi' ? 5.05 : bodyLen);
    carShadowGeo.rotateX(-Math.PI * 0.5);
    freshGeos.push(carShadowGeo);
    const carShadowMat = createContactShadowMaterial();
    freshMats.push(carShadowMat);
    const carShadow = new THREE.Mesh(carShadowGeo, carShadowMat);
    carShadow.position.set(0, 0.02, 0.0);
    carShadow.renderOrder = 998;
    root.add(carShadow);

    const headLights = [];
    for (const side of [-1, 1]) {
      const spot = createVehicleHeadlight();
      placeVehicleHeadlight(spot, spec, side);
      chassisPivot.add(spot, spot.target);
      headLights.push(spot);
    }

    this.scene.add(root);

    // Buses and fire engines need a wider chase camera. With the sedan's 5.5 m boom the camera would sit
    // inside the bus body, which is why the vehicle looked like a floating roof instead of a bus.
    const chaseForBody = {
      bus: { distance: 15.5, height: 5.4, targetY: 1.7 },
      firetruck: { distance: 12.5, height: 4.4, targetY: 1.35 },
      ambulance: { distance: 9.2, height: 3.2, targetY: 1.15 },
      limo: { distance: 9.2, height: 2.9, targetY: 1.0 }
    }[spec.name] || { distance: 5.5, height: 2.12, targetY: 0.96 };

    return {
      type: 'car',
      kind: spec.name,
      label: VEHICLE_LABEL[spec.name] ?? 'NYC Yellow Taxi',
      mesh: root,
      chassisPivot,
      carState,
      headLights,
      wheels,
      // Release only this entity's own GPU resources; the shared cached body & wheel materials stay.
      disposeResources() {
        for (const geo of freshGeos) geo.dispose();
        for (const tex of freshTexs) tex.dispose();
        for (const mat of freshMats) mat.dispose();
      },
      position: new THREE.Vector3(3.6, 0.0, SPAWN_Z + 12),
      prevX: 3.6,
      prevZ: SPAWN_Z + 12,
      heading: 0,
      speed: 0,
      vx: 0,
      vz: 0,
      angularVel: 0,
      pitchVel: 0,
      rollVel: 0,
      heaveY: 0,
      heaveVel: 0,
      lastCollisionSpark: null,
      steerAngle: 0,
      wheelSpin: 0,
      cameraTargetOffset: new THREE.Vector3(0, chaseForBody.targetY, 0),
      chaseDistance: chaseForBody.distance,
      chaseHeight: chaseForBody.height
    };
  }

  // =========================================================================
  // 3. CYCLIST (3D LOFTED RIDER + ROAD/CITI BICYCLE)
  // =========================================================================
  createCyclistEntity(kind = 'city') {
    const style = BIKE_STYLES[kind] || BIKE_STYLES.city;
    const root = new THREE.Group();
    root.name = 'PlayerCyclist';

    const leanPivot = new THREE.Group();
    root.add(leanPivot);

    const frameMat = createCarPaintMaterial(style.color);
    const tireMat = new THREE.MeshStandardNodeMaterial({
      color: 0x181a1e,
      roughness: 0.60
    });
    const chromeMat = new THREE.MeshStandardNodeMaterial({
      color: 0xe0e8f0,
      roughness: 0.16,
      metalness: 0.78
    });
    const engineMat = new THREE.MeshStandardNodeMaterial({
      color: 0x24282e,
      roughness: 0.42,
      metalness: 0.58
    });
    const shortsMat = new THREE.MeshStandardNodeMaterial({
      color: 0x1c2028,
      roughness: 0.55
    });
    const helmetMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf4f7fb,
      emissive: 0x181c22,
      roughness: 0.22,
      metalness: 0.25
    });
    const accentMat = new THREE.MeshStandardNodeMaterial({
      color: style.accent ?? 0xffffff,
      roughness: 0.3,
      metalness: 0.38
    });
    const brakeMat = new THREE.MeshStandardNodeMaterial({
      color: 0x9aa5b2,
      roughness: 0.22,
      metalness: 0.82
    });
    const screenMat = new THREE.MeshStandardNodeMaterial({
      color: 0x7fc8f4,
      roughness: 0.04,
      metalness: 0.1,
      transparent: true,
      opacity: 0.4,
      side: THREE.DoubleSide
    });
    const tailMat = new THREE.MeshBasicNodeMaterial({ color: 0xff2030 });
    const amberMat = new THREE.MeshBasicNodeMaterial({ color: 0xff9b1f });
    const plateMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf0eccb,
      emissive: 0x151208,
      roughness: 0.48
    });
    const bodyType = style.body || 'road';

    // Fat road tyres and thick rims read as a motorbike, not a pedal bicycle.
    const wheelTorusGeo = new THREE.TorusGeometry(0.34, 0.075, 12, 24);
    wheelTorusGeo.rotateY(Math.PI * 0.5);
    const rimTorusGeo = new THREE.TorusGeometry(0.29, 0.025, 8, 24);
    rimTorusGeo.rotateY(Math.PI * 0.5);
    const brakeDiscGeo = new THREE.CylinderGeometry(0.185, 0.185, 0.018, 20);
    brakeDiscGeo.rotateZ(Math.PI * 0.5);
    // Keep the wheels as named variables (the animation code spins these).
    const frontWheel = new THREE.Mesh(wheelTorusGeo, tireMat);
    frontWheel.add(new THREE.Mesh(rimTorusGeo, chromeMat));
    frontWheel.position.set(0, 0.38, 0.62);
    const frontDisc = new THREE.Mesh(brakeDiscGeo, brakeMat);
    frontDisc.position.set(0.07, 0, 0);
    frontWheel.add(frontDisc);
    leanPivot.add(frontWheel);

    const rearWheel = new THREE.Mesh(wheelTorusGeo, tireMat);
    rearWheel.add(new THREE.Mesh(rimTorusGeo, chromeMat));
    rearWheel.position.set(0, 0.38, -0.62);
    const rearDisc = new THREE.Mesh(brakeDiscGeo, brakeMat);
    rearDisc.position.set(0.07, 0, 0);
    rearWheel.add(rearDisc);
    leanPivot.add(rearWheel);

    // Curved mudguards give each machine a finished silhouette instead of an exposed wheel.
    const fenderGeo = new THREE.TorusGeometry(0.41, 0.045, 8, 16, Math.PI * 0.7);
    fenderGeo.rotateY(Math.PI * 0.5);
    for (const [wheel, z, tilt, material] of [
      [frontWheel, 0.62, 0.65, bodyType === 'dirt' ? accentMat : frameMat],
      [rearWheel, -0.62, 0.72, frameMat]
    ]) {
      const fender = new THREE.Mesh(fenderGeo, material);
      fender.rotation.x = tilt;
      fender.position.copy(wheel.position);
      leanPivot.add(fender);
    }

    // Rear red LED safety strobe on seatpost
    const tailLed = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), tailMat);
    tailLed.position.set(0, 0.76, -0.7);
    leanPivot.add(tailLed);

    // Fuel tank and engine block replace the old thin pedal-bike frame triangle.
    const tank = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.42, 8, 12), frameMat);
    tank.rotation.x = Math.PI * 0.5;
    tank.scale.set(1.0, 1.0, 0.72);
    tank.position.set(0, 0.86, 0.12);
    leanPivot.add(tank);

    const engine = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.32, 0.42), engineMat);
    engine.position.set(0, 0.52, 0.0);
    leanPivot.add(engine);

    for (const side of [-1, 1]) {
      const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.68, 10), chromeMat);
      exhaust.rotation.x = Math.PI * 0.5;
      exhaust.position.set(side * 0.20, 0.40, -0.30);
      leanPivot.add(exhaust);
      const peg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.19, 8), engineMat);
      peg.rotation.z = Math.PI * 0.5;
      peg.position.set(side * 0.23, 0.34, -0.02);
      leanPivot.add(peg);
    }

    const headlamp = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 10), chromeMat);
    headlamp.scale.set(1.0, 0.88, 0.45);
    headlamp.position.set(0, 0.92, 0.57);
    leanPivot.add(headlamp);

    const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.70, 10), frameMat);
    topTube.rotation.x = Math.PI * 0.46;
    topTube.position.set(0, 0.78, 0.04);
    leanPivot.add(topTube);

    const downTube = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.78, 10), frameMat);
    downTube.rotation.x = Math.PI * 0.28;
    downTube.position.set(0, 0.58, 0.16);
    leanPivot.add(downTube);

    const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.64, 10), frameMat);
    seatTube.rotation.x = -0.22;
    seatTube.position.set(0, 0.66, -0.22);
    leanPivot.add(seatTube);

    const saddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.16, 8, 10), shortsMat);
    saddle.rotation.x = Math.PI * 0.5;
    saddle.scale.set(1.15, 1.0, 0.55);
    saddle.position.set(0, 0.96, -0.28);
    leanPivot.add(saddle);

    // Twin telescopic forks and a triple clamp; the old single rod made the front end look like a toy.
    for (const side of [-1, 1]) {
      const forkTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.017, 0.72, 10), chromeMat);
      forkTube.rotation.x = -0.24;
      forkTube.position.set(side * 0.105, 0.68, 0.48);
      leanPivot.add(forkTube);
      const forkBoot = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.028, 0.24, 10), engineMat);
      forkBoot.rotation.x = -0.24;
      forkBoot.position.set(side * 0.105, 0.88, 0.435);
      leanPivot.add(forkBoot);
    }
    const tripleClamp = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.055, 0.11), engineMat);
    tripleClamp.position.set(0, 1.02, 0.4);
    leanPivot.add(tripleClamp);

    const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.48, 10), chromeMat);
    handlebar.rotation.z = Math.PI * 0.5;
    handlebar.position.set(0, 0.98, 0.40);
    leanPivot.add(handlebar);

    // Mirrors, indicators, registration plate and a proper swingarm finish the street-legal look.
    for (const side of [-1, 1]) {
      const mirrorStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.16, 8), engineMat);
      mirrorStem.rotation.z = Math.PI * 0.5;
      mirrorStem.position.set(side * 0.25, 0.99, 0.4);
      leanPivot.add(mirrorStem);
      const mirror = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), chromeMat);
      mirror.scale.set(1.1, 0.78, 0.25);
      mirror.position.set(side * 0.34, 1.01, 0.41);
      leanPivot.add(mirror);
      const frontSignal = new THREE.Mesh(new THREE.SphereGeometry(0.031, 8, 6), amberMat);
      frontSignal.position.set(side * 0.27, 0.8, 0.48);
      leanPivot.add(frontSignal);
      const rearSignal = new THREE.Mesh(new THREE.SphereGeometry(0.029, 8, 6), amberMat);
      rearSignal.position.set(side * 0.2, 0.68, -0.8);
      leanPivot.add(rearSignal);
    }
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.105, 0.014), plateMat);
    plate.position.set(0, 0.61, -0.91);
    plate.rotation.x = -0.16;
    leanPivot.add(plate);
    for (const side of [-1, 1]) {
      const swingarm = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.76, 8), engineMat);
      swingarm.rotation.x = Math.PI * 0.5;
      swingarm.position.set(side * 0.115, 0.4, -0.35);
      leanPivot.add(swingarm);
    }
    const chainGuard = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.085, 0.62), engineMat);
    chainGuard.position.set(-0.17, 0.41, -0.36);
    leanPivot.add(chainGuard);

    const isSport = bodyType === 'sport';
    const isDirt = bodyType === 'dirt';
    const isCruiser = bodyType === 'cruiser';
    const isScooter = bodyType === 'scooter';

    if (isSport) {
      const fairing = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 12), frameMat);
      fairing.scale.set(0.84, 0.72, 1.12);
      fairing.position.set(0, 0.73, 0.33);
      leanPivot.add(fairing);
      const bellyPan = new THREE.Mesh(new THREE.SphereGeometry(0.19, 14, 10), frameMat);
      bellyPan.scale.set(1.05, 0.48, 1.5);
      bellyPan.position.set(0, 0.44, 0.12);
      leanPivot.add(bellyPan);
      for (const side of [-1, 1]) {
        const flash = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.06, 0.46), accentMat);
        flash.position.set(side * 0.195, 0.72, 0.2);
        leanPivot.add(flash);
      }
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.22), screenMat);
      screen.position.set(0, 1.07, 0.5);
      screen.rotation.x = -0.45;
      leanPivot.add(screen);
    } else if (bodyType === 'road') {
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.16), screenMat);
      screen.position.set(0, 1.08, 0.48);
      screen.rotation.x = -0.42;
      leanPivot.add(screen);
    }

    if (isDirt) {
      const highFender = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 0.68), accentMat);
      highFender.position.set(0, 0.8, 0.63);
      highFender.rotation.x = 0.16;
      leanPivot.add(highFender);
      const numberBoard = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.19, 0.035), plateMat);
      numberBoard.position.set(0, 1.02, 0.48);
      numberBoard.rotation.x = -0.18;
      leanPivot.add(numberBoard);
      const cargoRack = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.035, 0.32), engineMat);
      cargoRack.position.set(0, 0.83, -0.62);
      leanPivot.add(cargoRack);
    }

    if (isCruiser) {
      const windscreen = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.3), screenMat);
      windscreen.position.set(0, 1.14, 0.37);
      windscreen.rotation.x = -0.35;
      leanPivot.add(windscreen);
      for (const side of [-1, 1]) {
        const saddlebag = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.27, 0.38), engineMat);
        saddlebag.position.set(side * 0.27, 0.57, -0.49);
        leanPivot.add(saddlebag);
        const leatherTrim = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.03, 0.39), accentMat);
        leatherTrim.position.set(side * 0.27, 0.7, -0.49);
        leanPivot.add(leatherTrim);
      }
    }

    if (isScooter) {
      tank.visible = false;
      topTube.visible = false;
      downTube.visible = false;
      seatTube.visible = false;
      saddle.scale.set(1.35, 1.05, 0.78);
      const legShield = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.72, 0.13), frameMat);
      legShield.position.set(0, 0.76, 0.43);
      legShield.rotation.x = 0.16;
      leanPivot.add(legShield);
      const floorboard = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.07, 0.7), frameMat);
      floorboard.position.set(0, 0.34, 0.13);
      leanPivot.add(floorboard);
      const rearPanel = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.36, 0.55), frameMat);
      rearPanel.position.set(0, 0.62, -0.45);
      leanPivot.add(rearPanel);
      const topCase = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.26, 0.32), engineMat);
      topCase.position.set(0, 0.91, -0.63);
      leanPivot.add(topCase);
      const boxStripe = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.17, 0.33), accentMat);
      boxStripe.position.set(0.172, 0.91, -0.63);
      leanPivot.add(boxStripe);
    }

    // Keep the pedal-crank objects for the shared bike entity API, but hide them on the motorbike.
    const bikeFrame = {
      seat: new THREE.Vector3(0, 1.0, -0.26),
      bars: new THREE.Vector3(0, 0.98, 0.4),
      gripHalf: 0.22,
      bracket: new THREE.Vector3(0, 0.34, -0.145),
      crankLength: 0.17,
      motor: true,
      footpeg: new THREE.Vector3(0, 0.32, 0.0)
    };
    const crankPivot = new THREE.Group();
    crankPivot.position.copy(bikeFrame.bracket);
    const crankGeo = new THREE.BoxGeometry(0.016, bikeFrame.crankLength, 0.03).translate(0, -bikeFrame.crankLength / 2, 0);
    const pedalGeo = new THREE.BoxGeometry(0.09, 0.018, 0.07);
    const pedals = [];
    for (const side of [1, -1]) {
      const arm = new THREE.Group();
      arm.rotation.x = side > 0 ? 0 : Math.PI;
      const crank = new THREE.Mesh(crankGeo, chromeMat);
      crank.position.x = side * 0.065;
      const pedal = new THREE.Mesh(pedalGeo, tireMat);
      pedal.position.set(side * 0.1, -bikeFrame.crankLength, 0);
      arm.add(crank, pedal);
      crankPivot.add(arm);
      pedals.push(pedal);
    }
    crankPivot.visible = false;
    leanPivot.add(crankPivot);

    // Skinned rider (see pedestrians.js), posed every frame with its hands on the grips and feet on the pedals; the
    // helmet rides on its head
    const riderCrowd = new PersonCrowd(1, { farDistance: Infinity });
    riderCrowd.meshes.forEach((m) => this.scene.add(m));
    const riderRig = new PersonRig({ seed: 12.8, scale: 1.0, girth: 0.97, hair: 0.1 });
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 12), helmetMat);
    helmet.scale.set(0.95, 0.68, 1.28);
    this.scene.add(helmet);

    const bikeShadowGeo = new THREE.PlaneGeometry(0.85, 2.25);
    bikeShadowGeo.rotateX(-Math.PI * 0.5);
    const bikeShadow = new THREE.Mesh(bikeShadowGeo, createContactShadowMaterial());
    bikeShadow.position.set(0, 0.02, 0.0);
    bikeShadow.renderOrder = 998;
    root.add(bikeShadow);

    const headLight = new THREE.SpotLight(0xf2f7ff, 0, 20, 0.34, 0.76, 1.25);
    headLight.position.set(0, 1.32, 0.62);
    headLight.target.position.set(0, 0.0, 7.6);
    leanPivot.add(headLight, headLight.target);

    this.scene.add(root);

    return {
      type: 'cyclist',
      kind,
      label: style.label,
      mesh: root,
      leanPivot,
      frontWheel,
      rearWheel,
      crankPivot,
      pedals,
      bikeFrame,
      riderCrowd,
      riderRig,
      helmet,
      headLight,
      position: new THREE.Vector3(5.2, 0.0, SPAWN_Z - 8),
      heading: 0,
      speed: 0,
      leanAngle: 0,
      pedalPhase: 0,
      cameraTargetOffset: new THREE.Vector3(0, 1.35, 0),
      chaseDistance: 4.8,
      chaseHeight: 2.05
    };
  }

  // =========================================================================
  // 4. HELICOPTER (3D LOFTED MANHATTAN SIGHTSEEING TWIN-TURBINE CHOPPER)
  // =========================================================================
  createHelicopterEntity() {
    const root = new THREE.Group();
    root.name = 'PlayerHelicopter';

    const tiltPivot = new THREE.Group();
    root.add(tiltPivot);

    const heliLoftMat = createLoftedHelicopterMaterial();

    // 1. 3D Lofted Monocoque Fuselage + Tailboom + Twin-Turbine Cowling + Swept Fin + Stabilizers + Tubular Skids
    const heliBodyGeo = buildHelicopterBodyGeometry();
    const heliBodyMesh = new THREE.Mesh(heliBodyGeo, heliLoftMat);
    heliBodyMesh.castShadow = true;
    heliBodyMesh.receiveShadow = true;
    tiltPivot.add(heliBodyMesh);

    // 2. 4-Blade Main Rotor with Swashplate, Hub Dome & Yellow Safety Blade Tips (the blades motion-blurred)
    const mainRotorPivot = new THREE.Group();
    mainRotorPivot.position.set(0, 2.66, -0.35);
    const mainRotorGeo = buildHelicopterMainRotorGeometry();
    const mainRotorMesh = new THREE.Mesh(mainRotorGeo, heliLoftMat);
    mainRotorMesh.castShadow = true;
    mainRotorPivot.add(mainRotorMesh);

    const mainRotorDisc = createRotorDisc(MAIN_ROTOR);
    mainRotorPivot.add(mainRotorDisc.mesh);
    tiltPivot.add(mainRotorPivot);

    // 3. 4-Blade Tail Rotor Assembly on Swept Vertical Fin
    const tailRotorPivot = new THREE.Group();
    tailRotorPivot.position.set(0.18, 2.02, -5.62);
    const tailRotorGeo = buildHelicopterTailRotorGeometry();
    const tailRotorMesh = new THREE.Mesh(tailRotorGeo, heliLoftMat);
    tailRotorPivot.add(tailRotorMesh);
    const tailRotorDisc = createRotorDisc(TAIL_ROTOR);
    tailRotorDisc.mesh.rotation.z = -Math.PI / 2; // the disc turns about its +y, the tail rotor about +x
    tailRotorPivot.add(tailRotorDisc.mesh);
    tiltPivot.add(tailRotorPivot);

    // 4. FAA Port (Red), Starboard (Green) & Anti-Collision Fin Beacon (Red) Navigation Strobes
    const navRed = new THREE.Mesh(
      new THREE.SphereGeometry(0.036, 8, 8),
      new THREE.MeshBasicNodeMaterial({ color: 0xff2b2b })
    );
    navRed.position.set(-1.09, 1.54, -4.35);
    const navGreen = new THREE.Mesh(
      new THREE.SphereGeometry(0.036, 8, 8),
      new THREE.MeshBasicNodeMaterial({ color: 0x22ff66 })
    );
    navGreen.position.set(1.09, 1.54, -4.35);
    const navTail = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 8, 8),
      new THREE.MeshBasicNodeMaterial({ color: 0xff3b2b })
    );
    navTail.position.set(0, 2.84, -6.04);
    tiltPivot.add(navRed, navGreen, navTail);

    this.scene.add(root);

    return {
      type: 'helicopter',
      label: 'Sightseeing Helicopter',
      mesh: root,
      tiltPivot,
      mainRotorPivot,
      tailRotorPivot,
      mainRotorDisc,
      tailRotorDisc,
      position: new THREE.Vector3(-110, 96, SPAWN_Z - 60),
      heading: 0.62,
      speed: 0,
      verticalSpeed: 0,
      pitchAngle: 0,
      rollAngle: 0,
      cameraTargetOffset: new THREE.Vector3(0, 1.55, 0),
      chaseDistance: 11.4,
      chaseHeight: 3.3
    };
  }

  // On a raised curb island (city-config.js BLOCKS: the real blocks, malls & plazas), not in a park
  isPointOnSidewalk(x, z) {
    const b = blockAt(x, z);
    return !!b && !(b.park > 0.6 && !b.median);
  }

  getGroundHeight(x, z, mode = 'person') {
    // Inside Central Park (5th Ave to Central Park West, 59th St to 110th St)
    const cp = CENTRAL_PARK_BOUNDS;
    if (x > cp.minX && x < cp.maxX && z > cp.minZ && z < cp.maxZ) {
      return 1.24;
    }
    // Inside Bryant Park's Great Lawn (west of the New York Public Library, 40th-42nd St)
    const lawn = bryantParkLawn;
    if (lawn && x > lawn.minX && x < lawn.maxX && z > lawn.minZ && z < lawn.maxZ) {
      return lawn.top;
    }
    if (mode === 'person') {
      return this.isPointOnSidewalk(x, z) ? ISLAND_BOUNDS.sidewalkHeight : 0.0;
    }
    return 0.0;
  }

  // Static colliders within `r` of (x, z), kept in their original order and indexed once into 48 m cells.
  nearColliders(x, z, r) {
    const CELL = 48;
    const key = (ix, iz) => (ix + 4096) * 8192 + (iz + 4096);
    if (!this._colliderCells) {
      this._colliderCells = new Map();
      this.colliders.forEach((c, i) => {
        c._order = i;
        for (let ix = Math.floor(c.minX / CELL); ix <= Math.floor(c.maxX / CELL); ix++) {
          for (let iz = Math.floor(c.minZ / CELL); iz <= Math.floor(c.maxZ / CELL); iz++) {
            const k = key(ix, iz);
            let list = this._colliderCells.get(k);
            if (!list) this._colliderCells.set(k, (list = []));
            list.push(c);
          }
        }
      });
      this._nearList = [];
      this._nearStamp = 0;
    }
    const out = this._nearList;
    out.length = 0;
    const stamp = ++this._nearStamp;
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++) {
      for (let iz = Math.floor((z - r) / CELL); iz <= Math.floor((z + r) / CELL); iz++) {
        const list = this._colliderCells.get(key(ix, iz));
        if (!list) continue;
        for (const c of list) {
          if (c._seen === stamp) continue;
          c._seen = stamp;
          out.push(c);
        }
      }
    }
    if (out.length > 1) out.sort((a, b) => a._order - b._order);
    return out;
  }

  // A ball of radius r at (x, y, z) against static collider c (from nearColliders): the push out of it in `out`
  // (nx, nz, depth). Ragdolls bounce off buildings & street furniture with it.
  sphereContact(c, x, y, z, r, out) {
    const body = this._sphereBody ??= { car: false, sin: 0, cos: 1, hx: 0, hz: 0, radius: 0, extX: 0, extZ: 0, bottom: 0, top: 0 };
    body.radius = body.extX = body.extZ = body.top = r;
    body.bottom = -r;
    return buildingContact(c, x, y, z, body, out);
  }

  resolveHorizontalCollision(pos, radius, carEntity = null, entity = carEntity) {
    // The detailed island (the helicopter may roam out over the harbour & the boroughs)
    const mode = entity?.type || this.activeMode;
    const heli = mode === 'helicopter';
    const m = heli ? 6000 : 0;
    pos.x = Math.max(ISLAND_BOUNDS.minX - m, Math.min(ISLAND_BOUNDS.maxX + m, pos.x));
    pos.z = Math.max(ISLAND_BOUNDS.minZ + (heli ? -6000 : 30), Math.min(ISLAND_BOUNDS.maxZ + m, pos.z));
    if (!heli && getIslandBoundsAtZ) {
      const shore = getIslandBoundsAtZ(pos.z);
      const minShoreX = shore.westX + 8.0;
      const maxShoreX = shore.eastX - 8.0;
      if (pos.x < minShoreX) {
        pos.x = minShoreX;
        if (carEntity && carEntity.speed) carEntity.speed *= 0.4;
      } else if (pos.x > maxShoreX) {
        pos.x = maxShoreX;
        if (carEntity && carEntity.speed) carEntity.speed *= 0.4;
      }
    }

    const body = collisionBody(mode, radius, carEntity ? carEntity.heading : 0);
    const { sin: sinH, cos: cosH, extX, extZ } = body;
    const contact = this._buildingContact ??= { nx: 0, nz: 0, depth: 0 };

    const reach = Math.max(extX, extZ) + 6;
    let gx = pos.x;
    let gz = pos.z;
    let near = this.nearColliders(gx, gz, reach);
    for (let i = 0; i < near.length; i++) {
      const c = near[i];
      if (buildingContact(c, pos.x, pos.y, pos.z, body, contact)) {
        const { nx, nz, depth } = contact;
        pos.x += nx * depth;
        pos.z += nz * depth;

        if (this._collisionListener && entity && entity.type !== 'person') {
          const sin = carEntity ? sinH : Math.sin(entity.heading);
          const cos = carEntity ? cosH : Math.cos(entity.heading);
          const approachSpeed = -((sin * entity.speed + (entity.vx || 0)) * nx + (cos * entity.speed + (entity.vz || 0)) * nz);
          const support = carEntity ? Math.abs(nx * cos - nz * sin) * 0.86 + Math.abs(nx * sin + nz * cos) * 2.18 : radius;
          this.reportCollision(entity, c, 'building', pos.x - nx * support, pos.y + (heli ? 1.1 : 0.56), pos.z - nz * support,
            nx, 0, nz, approachSpeed);
        }

        if (carEntity) {
          const totalVx = sinH * carEntity.speed + (carEntity.vx || 0);
          const totalVz = cosH * carEntity.speed + (carEntity.vz || 0);
          const vn = -(totalVx * nx + totalVz * nz);
          if (vn > 0.5) {
            const headOn = Math.abs(sinH * nx + cosH * nz);
            const sideDot = cosH * nx - sinH * nz;
            carEntity.vx = (carEntity.vx || 0) + nx * vn * 0.42;
            carEntity.vz = (carEntity.vz || 0) + nz * vn * 0.42;
            if (headOn > 0.72) {
              carEntity.speed = -carEntity.speed * 0.25;
            } else {
              carEntity.speed *= (1.0 - 0.62 * headOn);
              carEntity.angularVel = (carEntity.angularVel || 0) + sideDot * (sinH * nx + cosH * nz >= 0 ? -1 : 1) * Math.min(3.2, vn * 0.22);
            }
            carEntity.pitchVel = (carEntity.pitchVel || 0) + (sinH * nx + cosH * nz) * Math.min(14.0, vn) * 0.16;
            carEntity.rollVel = (carEntity.rollVel || 0) - sideDot * Math.min(14.0, vn) * 0.22;
            carEntity.heaveVel = (carEntity.heaveVel || 0) + Math.min(1.4, vn * 0.11);
            if (vn > 2.2) {
              carEntity.lastCollisionSpark = {
                x: pos.x - nx * extX * 0.92,
                y: 0.56,
                z: pos.z - nz * extZ * 0.92,
                nx,
                nz,
                speed: vn
              };
            }
          }
        }

        // A push that carried it far from where the candidates were gathered (dropped inside a building): gather
        // them again around where it is now, carrying on in the same order
        if (Math.abs(pos.x - gx) > 5 || Math.abs(pos.z - gz) > 5) {
          gx = pos.x;
          gz = pos.z;
          const order = c._order;
          near = this.nearColliders(gx, gz, reach);
          i = -1;
          while (i + 1 < near.length && near[i + 1]._order <= order) i++;
        }
      }
    }
  }

  // Pose the skinned characters once every entity has moved: the pedestrian's rig walks (or runs, turns, jumps) it to
  // where it now is, planting its feet on the ground; the cyclist sits on the bike, hands on the grips, feet on the
  // pedals, helmet on its head
  poseCharacters(dt, focusPos = null) {
    const focus = focusPos || this.getActiveEntity()?.position;
    const maxDistSq = 320 * 320;

    const p = this.entities.person;
    if (p) {
      const dx = focus ? p.position.x - focus.x : 0;
      const dz = focus ? p.position.z - focus.z : 0;
      if (this.activeMode === 'person' || dx * dx + dz * dz <= maxDistSq) {
        p._charHidden = false;
        if (p.mesh) p.mesh.visible = true;
        const groundY = this.getGroundHeight(p.position.x, p.position.z, 'person');
        const air = p.position.y - groundY;
        const jumpAir = p.jumping ? Math.max(0.006, air) : p.jumpPrep > 0 ? -(1 - p.jumpPrep / 0.085) : air > 0.3 ? air : 0;
        if (p.shadow) {
          p.shadow.position.y = groundY - p.position.y + 0.02;
          const sScale = Math.max(0.45, 1 - Math.max(0, jumpAir) * 0.35);
          p.shadow.scale.set(sScale, sScale, 1);
        }
        p.rig.update(dt, p.position.x, p.position.z, p.heading, personGround, this, jumpAir);
        p.crowd.begin();
        p.crowd.add(p.rig, 0);
        p.crowd.end();
      } else if (!p._charHidden) {
        p.rig.placed = false;
        p.crowd.begin();
        p.crowd.end();
        if (p.crowd.updates > 2) {
          if (p.mesh) p.mesh.visible = false;
          p._charHidden = true;
        }
      }
    }

    const b = this.entities.cyclist;
    if (b) {
      const dx = focus ? b.position.x - focus.x : 0;
      const dz = focus ? b.position.z - focus.z : 0;
      if (this.activeMode === 'cyclist' || dx * dx + dz * dz <= maxDistSq) {
        if (b.helmet) b.helmet.visible = true;
        const moved =
          this.activeMode === 'cyclist' ||
          b._riderHidden ||
          b._posedX !== b.position.x ||
          b._posedY !== b.position.y ||
          b._posedZ !== b.position.z ||
          b._posedH !== b.heading ||
          b._posedLean !== b.leanAngle ||
          b._posedPedal !== b.pedalPhase;
        b._riderHidden = false;
        if (moved) {
          b.riderRig.ride(b.leanPivot, b.pedalPhase, b.bikeFrame);
          b.riderCrowd.begin();
          b.riderCrowd.add(b.riderRig, 0);
          b.riderCrowd.end();
          b.helmet.quaternion.copy(b.riderRig.headQuaternion);
          b.helmet.position.set(0, 0.175, -0.012).applyQuaternion(b.helmet.quaternion).add(b.riderRig.headPosition);
          b._posedX = b.position.x;
          b._posedY = b.position.y;
          b._posedZ = b.position.z;
          b._posedH = b.heading;
          b._posedLean = b.leanAngle;
          b._posedPedal = b.pedalPhase;
        }
      } else if (!b._riderHidden) {
        b.riderCrowd.begin();
        b.riderCrowd.end();
        if (b.riderCrowd.updates > 2) {
          if (b.helmet) b.helmet.visible = false;
          b._riderHidden = true;
          b._posedX = NaN;
        }
      }
    }
  }

  update(dt, elapsed, focusPos = null) {
    const heli = this.entities.helicopter;
    heli.mainRotorPivot.rotation.y = (heli.mainRotorPivot.rotation.y + dt * MAIN_ROTOR.rate) % (Math.PI * 2);
    heli.tailRotorPivot.rotation.x = (heli.tailRotorPivot.rotation.x + dt * TAIL_ROTOR.rate) % (Math.PI * 2);
    // The blades blur over the angle they turn while a camera's shutter is open: half the frame (a 180° shutter)
    heli.mainRotorDisc.sweep.value = dt * 0.5 * MAIN_ROTOR.rate;
    heli.tailRotorDisc.sweep.value = dt * 0.5 * TAIL_ROTOR.rate;

    if (this.activeMode === 'person') {
      this.updatePerson(dt, elapsed);
    } else {
      // Keep the sidewalk pedestrian walking naturally on the ground when not actively controlled
      const p = this.entities.person;
      const walkSpeed = 1.48;
      p.prevX = p.position.x;
      p.prevZ = p.position.z;
      p.speed = walkSpeed;
      p.jumping = false;
      p.jumpPrep = 0;
      p.verticalVel = 0;
      p.position.x += Math.sin(p.heading) * walkSpeed * dt;
      p.position.z += Math.cos(p.heading) * walkSpeed * dt;
      this.resolveHorizontalCollision(p.position, 0.48, null, p);
      p.position.y = this.getGroundHeight(p.position.x, p.position.z, 'person');
      if (p.position.z < -340) p.heading = 0;
      else if (p.position.z > 340) p.heading = Math.PI;
    }

    if (this.activeMode === 'car') {
      this.updateCar(dt, elapsed);
    } else if (this.activeMode === 'cyclist') {
      this.updateCyclist(dt, elapsed);
    } else if (this.activeMode === 'helicopter') {
      this.updateHelicopter(dt, elapsed);
    }

    for (const key of Object.keys(this.entities)) {
      const e = this.entities[key];
      e.mesh.position.copy(e.position);
      e.mesh.rotation.y = e.heading;
    }

    // Modulate clustered vehicle & bike lights by time of day (off during Midday & Golden Hour; fade in at Dusk & Night)
    const glow = cityUniforms && cityUniforms.uInteriorGlow ? cityUniforms.uInteriorGlow.value : 0.48;
    const beamScale = headlightBeamScale(glow);
    const car = this.entities.car;
    if (car.headLights) {
      for (const spot of car.headLights) {
        // Accelerating does not change the headlamp output or range.
        spot.intensity = HEADLIGHTS.intensity * beamScale;
      }
    }
    const bike = this.entities.cyclist;
    if (bike.headLight) {
      const bikeActive = this.activeMode === 'cyclist';
      bike.headLight.intensity = bikeActive ? 115 * beamScale : 0;
    }

    this.poseCharacters(dt, focusPos);
  }

  updatePerson(dt) {
    if (dt <= 0) return;
    const p = this.entities.person;
    const maxSpeed = 8.2;
    const turnRate = 2.6;

    let targetSpeed = 0;
    if (this.keys.forward) targetSpeed = maxSpeed * this.keys.forward;
    else if (this.keys.backward) targetSpeed = -maxSpeed * 0.65 * this.keys.backward;

    if (this.keys.left) p.heading += turnRate * dt * this.keys.left;
    if (this.keys.right) p.heading -= turnRate * dt * this.keys.right;

    const accelerating = Math.abs(targetSpeed) > Math.abs(p.speed) && p.speed * targetSpeed >= 0;
    const acceleration = accelerating ? 5.5 * Math.abs(targetSpeed) / maxSpeed : 12;
    p.speed += Math.max(-acceleration * dt, Math.min(acceleration * dt, targetSpeed - p.speed));

    const prevX = p.position.x;
    const prevZ = p.position.z;
    p.prevX = prevX;
    p.prevZ = prevZ;
    const sinH = Math.sin(p.heading);
    const cosH = Math.cos(p.heading);
    const nextX = prevX + sinH * p.speed * dt;
    const nextZ = prevZ + cosH * p.speed * dt;
    p.position.x = nextX;
    p.position.z = nextZ;
    this.resolveHorizontalCollision(p.position, 0.48, null, p);

    // Prevent phantom speed buildup when blocked head-on by a building or shoreline boundary
    if (Math.abs(p.position.x - nextX) > 1e-6 || Math.abs(p.position.z - nextZ) > 1e-6) {
      const actualFwd = ((p.position.x - prevX) * sinH + (p.position.z - prevZ) * cosH) / dt;
      if (p.speed > 0 && actualFwd < p.speed) p.speed = Math.max(0, actualFwd);
      else if (p.speed < 0 && actualFwd > p.speed) p.speed = Math.min(0, actualFwd);
    }

    const groundY = this.getGroundHeight(p.position.x, p.position.z, 'person');
    const JumpLeadTime = 0.085;
    if (this.keys.up && p.position.y <= groundY + 0.02 && !p.jumping && !(p.jumpPrep > 0)) {
      p.jumpPrep = JumpLeadTime;
    }
    if (p.jumpPrep > 0) {
      p.jumpPrep = Math.max(0, p.jumpPrep - dt);
      p.position.y += (groundY - p.position.y) * (1 - Math.exp(-dt * 18));
      if (Math.abs(groundY - p.position.y) < 1e-3) p.position.y = groundY;
      if (p.jumpPrep === 0) {
        p.verticalVel = 5.2;
        p.jumping = true;
      }
    }
    if (p.jumping || p.position.y > groundY + 0.3) {
      if (p.position.y > groundY + 0.3) {
        p.jumping = true;
        p.jumpPrep = 0;
      }
      p.verticalVel -= 14.5 * dt;
      p.position.y += p.verticalVel * dt;
      if (p.position.y <= groundY) {
        p.position.y = groundY;
        p.verticalVel = 0;
        p.jumping = false;
      }
    } else if (!(p.jumpPrep > 0)) {
      // Stepping up or down ordinary 0.22 m curbs stays grounded so the IK footsteps carry the body smoothly
      p.position.y += (groundY - p.position.y) * (1 - Math.exp(-dt * 18));
      if (Math.abs(groundY - p.position.y) < 1e-3) p.position.y = groundY;
      p.verticalVel = 0;
      p.jumping = false;
    }
  }

  updateCar(dt) {
    if (dt <= 0) return;
    const c = this.entities.car;

    let throttle = 0;
    if (this.keys.forward) throttle = this.keys.forward;
    else if (this.keys.backward) throttle = -this.keys.backward;

    const braking = c.speed * throttle < 0;

    let steerInput = 0;
    if (this.keys.left) steerInput = this.keys.left;
    if (this.keys.right) steerInput = -this.keys.right;

    const prevX = c.position.x;
    const prevZ = c.position.z;
    c.prevX = prevX;
    c.prevZ = prevZ;
    // Short steps keep grip, impacts and suspension consistent at different display rates.
    const steps = Math.ceil(dt * 120);
    const step = dt / steps;
    const steerResponse = 1 - Math.exp(-10 * step);
    const yawResponse = 1 - Math.exp(-5 * step);
    const tireResponse = 1 - Math.exp(-4 * step);
    for (let i = 0; i < steps; i++) {
      const sin = Math.sin(c.heading), cos = Math.cos(c.heading);
      const vx = sin * c.speed + c.vx, vz = cos * c.speed + c.vz;
      const forward = vx * sin + vz * cos;
      const sideways = vx * cos - vz * sin;
      const speed = driveSpeed(forward, throttle, step, CAR_DRIVE);
      const acceleration = (speed - forward) / step;
      // Braking and cornering share tire grip; air resistance does not use it.
      const tireAcceleration = acceleration + CAR_DRIVE.drag * forward * Math.abs(forward);
      const grip = Math.sqrt(Math.max(0, CAR_DRIVE.grip ** 2 - tireAcceleration ** 2));
      // A handbrake slide preserves steering while reducing lateral grip; fade it out at low speed.
      const handbrake = forward * throttle < 0 ? Math.abs(throttle) * Math.min(1, Math.abs(forward) / 5) : 0;
      const lateralGrip = grip * (1 - 0.7 * handbrake);
      const steeringGrip = grip + (CAR_DRIVE.grip - grip) * handbrake;

      // Full lock at parking speeds, progressively less steering at road speeds.
      const turn = CAR_DRIVE.wheelbase * CAR_DRIVE.cornering;
      const maxSteer = Math.atan(turn / Math.max(speed * speed, turn / Math.tan(0.60)));
      c.steerAngle += (steerInput * maxSteer - c.steerAngle) * steerResponse;
      const yawLimit = steeringGrip / Math.max(2, Math.abs(speed));
      const targetYaw = Math.max(-yawLimit, Math.min(yawLimit, speed * Math.tan(c.steerAngle) / CAR_DRIVE.wheelbase));
      // Collision spin remains part of the yaw velocity; the tires gradually regain control.
      const yawStep = steeringGrip * 0.65 * step;
      c.angularVel += Math.max(-yawStep, Math.min(yawStep, (targetYaw - c.angularVel) * yawResponse));
      c.heading += c.angularVel * step;

      // Turning the chassis must not instantly rotate its momentum. Tires remove sideways slip
      // with a bounded force; longitudinal momentum, including impacts, stays in speed.
      const nextSin = Math.sin(c.heading), nextCos = Math.cos(c.heading);
      const worldX = sin * speed + cos * sideways;
      const worldZ = cos * speed - sin * sideways;
      c.speed = worldX * nextSin + worldZ * nextCos;
      const slip = worldX * nextCos - worldZ * nextSin;
      const correction = Math.max(-lateralGrip * step, Math.min(lateralGrip * step, -slip * tireResponse));
      c.vx = nextCos * (slip + correction);
      c.vz = -nextSin * (slip + correction);
      c.position.x += (nextSin * c.speed + c.vx) * step;
      c.position.z += (nextCos * c.speed + c.vz) * step;
      this.resolveHorizontalCollision(c.position, 1.35, c);

      const targetPitch = -Math.max(-1, Math.min(1, acceleration / CAR_DRIVE.acceleration)) * 0.026;
      const targetRoll = Math.max(-0.09, Math.min(0.09, correction / step * 0.012));
      c.pitchVel += ((targetPitch - c.chassisPivot.rotation.x) * 68 - c.pitchVel * 11.2) * step;
      c.rollVel += ((targetRoll - c.chassisPivot.rotation.z) * 68 - c.rollVel * 11.2) * step;
      c.chassisPivot.rotation.x = Math.max(-0.22, Math.min(0.22, c.chassisPivot.rotation.x + c.pitchVel * step));
      c.chassisPivot.rotation.z = Math.max(-0.26, Math.min(0.26, c.chassisPivot.rotation.z + c.rollVel * step));
      c.heaveVel += (-c.heaveY * 85 - c.heaveVel * 12) * step;
      c.heaveY = Math.max(-0.08, Math.min(0.14, c.heaveY + c.heaveVel * step));
    }
    c.position.y = this.getGroundHeight(c.position.x, c.position.z, 'car');
    c.chassisPivot.position.y = c.heaveY;

    if (c.carState) {
      c.carState.value.x = braking ? 1 : 0;
      c.carState.value.w = c.speed < -0.2 ? 1 : 0;
    }

    const forwardDist = (c.position.x - prevX) * Math.sin(c.heading) + (c.position.z - prevZ) * Math.cos(c.heading);
    const rawWheelStep = forwardDist / 0.35;
    const wheelStep = Math.sign(rawWheelStep) * Math.min(Math.abs(rawWheelStep), 0.48);
    c.wheelSpin = (c.wheelSpin + wheelStep) % (Math.PI * 2);
    for (const w of c.wheels) {
      w.tire.rotation.x = c.wheelSpin + (w.isFront ? 0.0 : 0.55);
      if (w.isFront) {
        w.steerPivot.rotation.y = c.steerAngle;
      }
    }
  }

  updateCyclist(dt) {
    if (dt <= 0) return;
    const b = this.entities.cyclist;

    const handbrake = b.speed > 0 ? +this.keys.up : 0;
    let throttle = 0;
    if (handbrake) throttle = -handbrake;
    else if (this.keys.forward) throttle = +this.keys.forward;
    else if (this.keys.backward) throttle = b.speed > 0 ? -this.keys.backward : -0.6 * this.keys.backward;

    // Pause briefly at zero after braking from forward travel so holding S stops cleanly before backing up
    if (b.speed > 0 && throttle < 0) {
      b.speed = driveSpeed(b.speed, throttle, dt, BICYCLE_DRIVE);
      if (b.speed < 0.05) {
        b.speed = 0;
        if (!handbrake) b._brakeHold = 0.25;
      }
    } else if (!handbrake && b._brakeHold > 0 && throttle < 0) {
      b._brakeHold = Math.max(0, b._brakeHold - dt);
      b.speed = 0;
    } else {
      b._brakeHold = 0;
      b.speed = driveSpeed(b.speed, throttle, dt, BICYCLE_DRIVE);
    }

    let turnInput = 0;
    if (this.keys.left) turnInput = this.keys.left;
    if (this.keys.right) turnInput = -this.keys.right;

    if (Math.abs(b.speed) > 0.15) {
      const dirSign = b.speed >= 0 ? 1 : -1;
      b.heading += turnInput * 2.15 * dirSign * dt;
    }

    const prevX = b.position.x;
    const prevZ = b.position.z;
    const sinH = Math.sin(b.heading);
    const cosH = Math.cos(b.heading);
    const nextX = prevX + sinH * b.speed * dt;
    const nextZ = prevZ + cosH * b.speed * dt;
    b.position.x = nextX;
    b.position.z = nextZ;
    this.resolveHorizontalCollision(b.position, 0.65, null, b);

    // Prevent phantom speed buildup when blocked head-on by a building or shoreline boundary
    if (Math.abs(b.position.x - nextX) > 1e-6 || Math.abs(b.position.z - nextZ) > 1e-6) {
      const actualFwd = ((b.position.x - prevX) * sinH + (b.position.z - prevZ) * cosH) / dt;
      if (b.speed > 0 && actualFwd < b.speed) b.speed = Math.max(0, actualFwd);
      else if (b.speed < 0 && actualFwd > b.speed) b.speed = Math.min(0, actualFwd);
    }
    b.position.y = this.getGroundHeight(b.position.x, b.position.z, 'cyclist');

    const targetLean = -turnInput * Math.min(1.0, Math.abs(b.speed) / 9.0) * 0.34;
    b.leanAngle += (targetLean - b.leanAngle) * Math.min(1, dt * 9);
    b.leanPivot.rotation.z = b.leanAngle;

    const wheelDelta = (b.speed / 0.35) * dt;
    b.frontWheel.rotation.x += wheelDelta;
    b.rearWheel.rotation.x += wheelDelta;

    // The cranks turn with the rear wheel through the gears while pedalling (~110 rpm at cruising speed) and
    // freewheel otherwise; the rider's feet follow the pedals (see poseCharacters)
    if (throttle > 0 && wheelDelta > 0) b.pedalPhase += wheelDelta / 3.2;
    b.crankPivot.rotation.x = b.pedalPhase;
    for (const pedal of b.pedals) pedal.rotation.x = -b.pedalPhase;
  }

  updateHelicopter(dt, elapsed) {
    const h = this.entities.helicopter;
    const maxHorizSpeed = 52.0;
    const maxVertSpeed = 16.0;

    let fwdInput = 0;
    if (this.keys.forward) fwdInput = this.keys.forward;
    else if (this.keys.backward) fwdInput = -this.keys.backward;

    let yawInput = 0;
    if (this.keys.left) yawInput = this.keys.left;
    if (this.keys.right) yawInput = -this.keys.right;

    let vertInput = 0;
    if (this.keys.up) vertInput = this.keys.up;
    else if (this.keys.down) vertInput = -this.keys.down;

    if (fwdInput !== 0) {
      h.speed += fwdInput * 24.0 * dt;
      h.speed = Math.max(-maxHorizSpeed * 0.6, Math.min(maxHorizSpeed, h.speed));
    } else {
      h.speed *= Math.max(0, 1 - dt * 1.8);
    }

    if (vertInput !== 0) {
      h.verticalSpeed += vertInput * 22.0 * dt;
      h.verticalSpeed = Math.max(-maxVertSpeed, Math.min(maxVertSpeed, h.verticalSpeed));
    } else {
      h.verticalSpeed *= Math.max(0, 1 - dt * 3.5);
    }

    h.heading += yawInput * 1.45 * dt;

    h.position.x += Math.sin(h.heading) * h.speed * dt;
    h.position.z += Math.cos(h.heading) * h.speed * dt;
    h.position.y += h.verticalSpeed * dt;

    if (h.position.y < 0.25) {
      this.reportCollision(h, groundCollider, 'ground', h.position.x, 0.25, h.position.z, 0, 1, 0, -h.verticalSpeed);
    }
    h.position.y = Math.max(0.25, Math.min(380, h.position.y));
    this.resolveHorizontalCollision(h.position, 4.5, null, h);

    const targetPitch = (h.speed / maxHorizSpeed) * 0.24;
    const targetRoll = -yawInput * 0.28;
    h.pitchAngle += (targetPitch - h.pitchAngle) * Math.min(1, dt * 5);
    h.rollAngle += (targetRoll - h.rollAngle) * Math.min(1, dt * 5);

    h.tiltPivot.rotation.x = h.pitchAngle;
    h.tiltPivot.rotation.z = h.rollAngle;
    h.tiltPivot.position.y = Math.sin(elapsed * 2.6) * 0.18;
  }
}

export { ThirdPersonControllerManager };
