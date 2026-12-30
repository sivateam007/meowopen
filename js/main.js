import * as THREE from 'three/webgpu';
import { pass, mrt, output, normalView, positionView, metalness, roughness, specularColorBlended, vec2, vec4, smoothstep } from 'three/tsl';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import { createPostProcessing } from './post-processing.js';
import { COARSE_POINTER, LOW_GPU, RENDER_SCALE, USE_SSR, USE_GTAO, SHADOW_TILE } from './perf-tier.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { getLocationLabel, isTypingInField, ROADS, NYC_LANDMARKS, TELEPORT_LOCATIONS } from './city-config.js';
import { buildCityGrid } from './city-grid.js';
import { buildBoroughs } from './boroughs.js';
import { buildLandmarks } from './landmarks.js';
import { buildCityBlocks } from './buildings.js';
import { buildStreetDetails } from './street-details.js';
import { createTrafficSystem, createHighwayTraffic } from './traffic.js';
import { buildRoadPaint } from './road-paint.js';
import { ThirdPersonControllerManager } from './controllers.js';
import { TouchControls } from './touch-controls.js';
import { GamepadControls } from './gamepad-controls.js';
import { CameraSystem, CAMERA_PRESETS } from './cameras.js';
import { LightingSystem } from './lighting.js';
import { NYCMapSystem } from './nyc-map.js';
import { setupSceneCulling, updateSceneCulling } from './scene-culling.js';
import { CityAudioSystem } from './audio-system.js';
import { createMissionSystem, MISSIONS } from './mission-system.js';
import { createWantedSystem } from './wanted-system.js';
import { collectWeaponPickup, collectHealthPickup } from './weapons.js';

// Application setup, shader warm-up and frame loop.

async function initApp() {
  const container = document.getElementById('canvas-container');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingStatus = document.getElementById('loading-status');
  const loadingFill = document.getElementById('loading-progress');

  // One progress bar for the whole start-up. Each stage fills a share of it sized after its typical duration (the
  // "[init]" timings logged below, on an M1 MacBook Air; `data` is fetching the code and data before this runs, which
  // the stylesheet animates). The fill glides through a stage as a compositor transition, so it keeps moving while the
  // stage's synchronous work blocks the main thread, at the pace the earlier stages ran at on this machine.
  const STAGE_MS = {
    data: 1800, renderer: 50, lighting: 60, cityGrid: 1800, boroughs: 560, landmarks: 200, blocks: 2100,
    streetDetails: 2200, traffic: 860, roadPaint: 170, controllers: 50, culling: 730, ui: 50, postFX: 60,
    compile: 3900, warmup: 1950, gpu: 300
  };
  const stageNames = Object.keys(STAGE_MS);
  const totalStageMs = stageNames.reduce((sum, name) => sum + STAGE_MS[name], 0);
  const loadingStartedAt = performance.now();
  let loadingStage = { from: 0, to: STAGE_MS.data / totalStageMs };

  const setLoadingProgress = (p, seconds = 0.3) => {
    if (!loadingFill) return;
    loadingFill.style.animation = 'none';
    loadingFill.style.transition = `transform ${seconds}s ${seconds > 0.3 ? 'linear' : 'ease'}`;
    loadingFill.style.transform = `scaleX(${Math.min(1, Math.max(0, p))})`;
  };
  // Progress through the current stage, for stages that can measure it
  const setStageProgress = (f) => setLoadingProgress(loadingStage.from + (loadingStage.to - loadingStage.from) * f);

  function beginLoadingStage(message, name, glide = true) {
    if (loadingStatus) loadingStatus.textContent = message;
    const index = stageNames.indexOf(name);
    const before = stageNames.slice(0, index).reduce((sum, n) => sum + STAGE_MS[n], 0);
    loadingStage = { from: before / totalStageMs, to: (before + STAGE_MS[name]) / totalStageMs };
    if (!glide) return setLoadingProgress(loadingStage.from);
    const ranMs = before - STAGE_MS.data;
    const pace = ranMs >= 1000 ? Math.min(4, Math.max(0.5, (performance.now() - loadingStartedAt) / ranMs)) : 1;
    setLoadingProgress(loadingStage.to, (STAGE_MS[name] * pace) / 1000);
  }

  async function showLoadingStage(message, name, glide) {
    beginLoadingStage(message, name, glide);
    if (document.hidden) return;
    // Let the label paint before synchronous work. The timeout also lets hidden tabs keep loading.
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        setTimeout(resolve, 0);
      });
    });
  }

  await showLoadingStage('Initializing graphics...', 'renderer');

  // 1. Initialize Three.js WebGPURenderer with 32-bit float reversedDepthBuffer.
  // Firefox WebGL2 incurs a heavy renderbufferStorageMultisample + blitFramebuffer stall
  // on multisampled floating-point MRT post-processing render targets, so disable MSAA on Firefox.
  const isFirefox = typeof navigator !== 'undefined' && /Firefox\//.test(navigator.userAgent);
  // MSAA on a phone's tiling GPU means every MRT attachment lives multisampled and gets
  // resolved after each pass — measurable bandwidth on a device that is already bandwidth
  // bound. COARSE_POINTER is the same signal touch-controls.js uses for touch UI.
  const renderer = new THREE.WebGPURenderer({
    antialias: !isFirefox && !COARSE_POINTER,
    powerPreference: 'high-performance',
    reversedDepthBuffer: true
  });
  renderer.setPixelRatio(1.0);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.lighting = new ClusteredLighting(256, 32, 28, 48);
  container.appendChild(renderer.domElement);

  // Start-up phase timings (logged once as "[init] ...") to keep load-time regressions traceable
  let initTimings = [];
  let initMark = performance.now();
  const markInit = (label) => {
    const now = performance.now();
    initTimings.push(`${label} ${Math.round(now - initMark)}ms`);
    initMark = now;
  };

  await renderer.init();
  // WebGPU only: on the WebGL2 fallback the city runs at a fraction of the frame rate and its people, whose poses are
  // read from a storage buffer, are not drawn
  if (!renderer.backend.isWebGPUBackend) {
    renderer.dispose();
    renderer.domElement.remove();
    if (loadingFill) loadingFill.parentElement.style.visibility = 'hidden';
    if (loadingStatus) loadingStatus.textContent = 'Meow City needs WebGPU, which this browser does not have. Try a recent Chrome, Edge or Safari.';
    return;
  }
  markInit('renderer');

  // 2. Scene, atmosphere and lighting
  await showLoadingStage('Creating sky and environment lighting...', 'lighting');
  const scene = new THREE.Scene();
  const lightingSystem = new LightingSystem(scene, renderer);
  markInit('lighting');

  // 3. Build Manhattan Geography, Iconic Landmarks, Blocks, Street Details & Traffic
  await showLoadingStage('Building streets, parks and waterfronts...', 'cityGrid');
  const cityGrid = buildCityGrid(scene);
  markInit('cityGrid');
  await showLoadingStage('Building bridges and surrounding boroughs...', 'boroughs');
  const boroughs = buildBoroughs(scene, { sidewalks: cityGrid.sidewalks });
  markInit('boroughs');
  await showLoadingStage('Building landmarks...', 'landmarks');
  const { colliders: landmarkColliders } = buildLandmarks(scene);
  markInit('landmarks');
  await showLoadingStage('Generating building footprints and facades...', 'blocks');
  const cityBlocks = buildCityBlocks(scene, landmarkColliders);
  markInit('blocks');
  const allColliders = [...landmarkColliders, ...cityBlocks.colliders, ...boroughs.colliders, ...(cityGrid.colliders || [])];

  await showLoadingStage('Placing trees, streetlights and street furniture...', 'streetDetails');
  const streetDetails = buildStreetDetails(scene, allColliders);
  markInit('streetDetails');
  await showLoadingStage('Creating traffic and pedestrian routes...', 'traffic');
  // Buildings turned along non-grid streets have oriented colliders whose world bounds reach past their lots: they stay
  // inside the property line anyway, so the road network (lanes & sidewalks) doesn't need them.
  // Elevated building sections that clear even a bus don't obstruct ground traffic.
  const trafficSystem = createTrafficSystem(scene, cityGrid.sidewalks, [
    ...cityGrid.footprints,
    ...streetDetails.footprints,
    ...allColliders.filter((c) => !c.obb && (c.minY ?? 0) < 3.5)
  ], streetDetails.signalIntersections);
  markInit('traffic');
  const highwayTraffic = createHighwayTraffic(scene, cityGrid.highwayLanes);
  await showLoadingStage('Adding road markings...', 'roadPaint');
  buildRoadPaint(scene, trafficSystem.network, cityGrid.roadPaint);
  markInit('roadPaint');

  // 4. Initialize Third-Person Controllers (Person, Car, Cyclist, Helicopter) & Multi-Camera System
  await showLoadingStage('Preparing player, vehicles and controls...', 'controllers');
  const controllerManager = new ThirdPersonControllerManager(scene, allColliders);
  // People knocked down land on the same ground as the player and bounce off the same buildings & street furniture
  trafficSystem.setWorld({
    ground: (x, z) => controllerManager.getGroundHeight(x, z, 'person'),
    colliders: (x, z, r) => controllerManager.nearColliders(x, z, r),
    contact: (c, x, y, z, r, out) => controllerManager.sphereContact(c, x, y, z, r, out)
  });
  // A traffic vehicle that plows into the player hurts them: armor absorbs the first hits,
  // then health drains until the player respawns at the spawn.
  // Hitting a pedestrian busts the player (wanted level up).
  let lastPlayerHitAt = 0;
  trafficSystem.setCollisionListener((event) => {
    const playerEntities = [controllerManager.entities.person, controllerManager.entities.car, controllerManager.entities.cyclist];
    const playerHit = playerEntities.includes(event.a) || playerEntities.includes(event.b);
    if (playerHit && event.kind === 'pedestrian') wantedSystem.bust();
    if (event.speed < 6 || performance.now() - lastPlayerHitAt < 500) return;
    if (!playerHit) return;
    lastPlayerHitAt = performance.now();
    controllerManager.takeDamage(Math.min(20, Math.max(5, Math.round(event.speed * 2))));
  });
  // Return only the active body to where it was saved; the other three are re-synced around it on the
  // next mode switch (switchMode hands the position over), so a stale save can never strand them apart.
  try {
    const saved = JSON.parse(localStorage.getItem('nyc-player-state'));
    if (saved?.version === 1) {
      controllerManager.setVehicle(saved.vehicle);
      if (saved.bike) controllerManager.setBike(saved.bike);
      const mode = Object.hasOwn(controllerManager.entities, saved.activeMode) ? saved.activeMode : 'car';
      controllerManager.setMode(mode);
      const p = saved.entities?.[mode];
      if (p && [p.x, p.y, p.z, p.heading].every(Number.isFinite)) {
        controllerManager.teleportActiveTo(p.x, p.z, p.heading, p.y);
      }
    }
  } catch { /* Missing or unavailable storage does not prevent playing. */ }

  function savePlayerState() {
    try {
      const entities = Object.fromEntries(Object.entries(controllerManager.entities).map(([mode, entity]) => [mode, {
        x: entity.position.x, y: entity.position.y, z: entity.position.z, heading: entity.heading
      }]));
      localStorage.setItem('nyc-player-state', JSON.stringify({
        version: 1,
        activeMode: controllerManager.activeMode,
        vehicle: controllerManager.entities.car?.kind ?? 'taxi',
        bike: controllerManager.entities.cyclist?.kind ?? 'city',
        entities
      }));
    } catch { /* Storage may be disabled or full. */ }
  }

  const cameraSystem = new CameraSystem(renderer.domElement, controllerManager);
  const touchControls = new TouchControls(controllerManager);
  const soundButton = document.getElementById('btn-sound');
  const audioSystem = new CityAudioSystem({ controllerManager, trafficSystem, highwayTraffic, streetDetails }, {
    onStateChange: updateSoundButton
  });
  function updateSoundButton() {
    if (!soundButton) return;
    soundButton.disabled = !audioSystem.supported;
    soundButton.setAttribute('aria-pressed', String(audioSystem.enabled));
    soundButton.setAttribute('aria-label', audioSystem.enabled ? 'Mute sound' : 'Enable sound');
    soundButton.title = audioSystem.supported ? `${audioSystem.enabled ? 'Mute' : 'Enable'} sound [N]` : 'Web Audio is unavailable';
    soundButton.querySelector('use').setAttribute('href', audioSystem.enabled ? '#i-sound' : '#i-sound-off');
  }
  soundButton?.addEventListener('click', () => audioSystem.setEnabled(!audioSystem.enabled));
  updateSoundButton();
  // pagehide also covers navigation away on mobile; preserve the context across back-forward cache restores.
  window.addEventListener('pagehide', (event) => {
    savePlayerState();
    if (!event.persisted) audioSystem.dispose();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) savePlayerState(); });
  markInit('controllers');

  // Island-wide static geometry: chunk & distance-cull the small props, shadow stand-ins for the big casters
  // (scene-culling.js)
  await showLoadingStage('Preparing scene visibility and shadows...', 'culling');
  const cullingRoots = ['ManhattanCityGrid', 'ManhattanCityBlocks', 'ManhattanStreetDetails', 'ManhattanLandmarks', 'Boroughs', 'RoadMarkings']
    .map((name) => scene.getObjectByName(name))
    .filter(Boolean);
  setupSceneCulling(scene, cullingRoots, lightingSystem.sunLight.shadow);

  // Initialize static world matrices once, including the chunks and shadow proxies created above.
  // Crowd, tree and building-detail animation changes instance/pose buffers, not Object3D transforms.
  const dynamicRoots = [
    trafficSystem.group,
    highwayTraffic.group,
    scene.getObjectByName('StoreClusteredLights'),
    scene.getObjectByName('StreetClusteredLights'),
    ...Object.values(controllerManager.entities).map((entity) => entity.mesh),
    controllerManager.entities.cyclist.helmet
  ];
  scene.updateMatrixWorld(true);
  scene.matrixWorldAutoUpdate = false;
  markInit('culling');

  // 5. TSL RenderPipeline with FSR 1 upscaling, Screen Space Reflections (SSRNode), Bloom & Filmic Toning
  //    SSR traces the glossy surfaces with metalness (the ones the materials make mirror their surroundings) and fades
  //    out with distance, so it spends its rays on visible reflections.
  await showLoadingStage('Setting up visual effects, map and interface...', 'ui');
  const scenePass = pass(scene, cameraSystem.camera);
  // The multisampled colour attachments (output, normal, ssrRough, specular) only need resolving, never storing:
  // discarding them spares the GPU writing 4 x 4 samples per pixel to memory every frame (transient, memoryless
  // attachments where the browser supports them). The multisampled depth stays stored: SSR reads it.
  scenePass.renderTarget.storeMultisampledColorBuffer = false;
  const ssrFade = smoothstep(360.0, 180.0, positionView.z.negate());
  const maxSSRRoughness = 0.75;
  const sceneMRT = mrt({
    output: output,
    normal: normalView,
    // Where SSR reflects (fading out with distance) and the roughness that blurs it
    ssrRough: vec2(metalness.greaterThan(0).and(roughness.lessThan(maxSSRRoughness)).select(ssrFade, 0), roughness),
    // The material's reflectance at normal incidence (F0): SSR weights its reflections with the same specular albedo
    // the material gives its environment reflection (tinted on metals, rising to a mirror at grazing angles)
    specular: specularColorBlended
  });
  // Transparent decals blend into these by their alpha, so the surface underneath keeps its own
  sceneMRT.setBlendMode('normal', new THREE.BlendMode(THREE.MaterialBlending));
  sceneMRT.setBlendMode('ssrRough', new THREE.BlendMode(THREE.MaterialBlending));
  sceneMRT.setBlendMode('specular', new THREE.BlendMode(THREE.MaterialBlending));
  scenePass.setMRT(sceneMRT);
  // 8 bits are plenty for these, which keeps the attachments at 24 bytes a sample
  scenePass.getTexture('ssrRough').type = THREE.UnsignedByteType;
  scenePass.getTexture('specular').type = THREE.UnsignedByteType;
  // The scene renders below native resolution (RENDER_SCALE from perf-tier.js: 0.5 on the budget
  // tier, 0.75 on desktop) and FidelityFX Super Resolution 1 reconstructs the full resolution,
  // which cuts the GPU frame time by about a third.
  scenePass.setResolutionScale(RENDER_SCALE);

  const scenePassColor = scenePass.getTextureNode('output');
  const scenePassDepth = scenePass.getTextureNode('depth');
  const scenePassNormal = scenePass.getTextureNode('normal');
  const scenePassSSRRough = scenePass.getTextureNode('ssrRough');

  // SSR and GTAO are ray-marched / multi-tap fullscreen passes over the scene's depth and normals,
  // and the denoise filter reads those buffers a third time. On a budget GPU (Adreno 6xx, Mali-G)
  // those three passes are most of the frame - SSR alone was the difference between 60 fps on a
  // desktop and 2-10 fps on a phone. The budget tier skips all three and feeds the compositor
  // neutral values instead: no reflections, no contact darkening, everything else untouched.
  let reflections = vec4(0);
  let occlusion = vec4(1);
  if (USE_SSR) {
    const ssrPass = ssr(scenePassColor, scenePassDepth, scenePassNormal, {
      metalnessNode: scenePassSSRRough.r, // only skips the pixels SSR doesn't reflect on, since F0 comes from specularNode
      roughnessNode: scenePassSSRRough.g,
      specularNode: scenePass.getTextureNode('specular'),
      camera: cameraSystem.camera
    });
    // Reflections at the scene's own resolution, which keeps them sharp (about 3 ms more than half of it on an M1)
    ssrPass.resolutionScale = RENDER_SCALE;
    ssrPass.blurQuality = 1;
    ssrPass.maxDistance.value = 42;
    ssrPass.thickness.value = 0.85;
    // Fewer coarse steps, then refine detected hits to keep reflection edges precise.
    ssrPass.quality.value = 0.25;
    ssrPass.binaryRefine = true;
    ssrPass.intensity.value = 0.50;
    ssrPass.screenEdgeFadeBlack = true;

    // Roughness mip blur must not spread reflections back onto matte or nonreflective surfaces; distant ones fade out.
    const reflectionMask = scenePassSSRRough.r.mul(smoothstep(maxSSRRoughness, 0.55, scenePassSSRRough.g));
    reflections = ssrPass.mul(reflectionMask);
  }
  if (USE_GTAO) {
    // Ground Truth Ambient Occlusion from the same depth and normals: contact shading under cars and people and along
    // the foot of every wall. Without a depth pre-pass it can only darken the lit image, so it stays short-range.
    const aoPass = ao(scenePassDepth, scenePassNormal, cameraSystem.camera);
    aoPass.resolutionScale = 0.5 * RENDER_SCALE; // half of the scene's resolution: no sharper at more, and the cost doubles
    aoPass.radius.value = 2.0;
    // Edge-aware filter for GTAO's per-pixel noise pattern (no TRAA to resolve it over time)
    occlusion = denoise(aoPass.getTextureNode(), { depth: scenePassDepth, normal: scenePassNormal, camera: cameraSystem.camera });
  }
  const sceneColor = fsr1(scenePassColor).getTextureNode();
  const colorGrade = createPostProcessing(renderer, sceneColor, reflections, occlusion.r);
  const renderPipeline = new THREE.RenderPipeline(renderer, colorGrade.outputNode);

  // 6. Wire UI Controls (Strictly using safe DOM APIs: textContent, classList, addEventListener)
  const modeButtons = document.querySelectorAll('[data-mode]');
  const cameraButtons = document.querySelectorAll('[data-camera]');
  const timeButtons = document.querySelectorAll('[data-time]');
  const teleportButtons = document.querySelectorAll('[data-teleport]');
  const hudToggleBtn = document.getElementById('btn-toggle-hud');
  const modeSwitch = document.getElementById('mode-switch');
  touchControls.onAvailabilityChange = placeModeIndicator;

  const elFps = document.getElementById('hud-fps');
  const elBreakdown = document.getElementById('hud-breakdown');
  // Frame-time breakdown state: cpuMs is the smoothed wall time of a whole loop iteration, gpuMs the
  // smoothed time the queue stayed busy behind it (sampled via onSubmittedWorkDone, read every 250ms).
  let cpuMs = 0;
  let gpuMs = 0;
  const elMode = document.getElementById('hud-active-mode');
  const elCamera = document.getElementById('hud-active-camera');
  const elSpeed = document.getElementById('hud-speed');
  const elSpeedMeter = document.getElementById('hud-speed-meter');
  const elAltitude = document.getElementById('hud-altitude');
  const elLocation = document.getElementById('hud-location');
  const elControlsHint = document.getElementById('hud-controls-hint');
  const gamepadControls = new GamepadControls(controllerManager, cameraSystem, {
    onCycleMode: (step) => {
      const modes = ['person', 'car', 'cyclist', 'helicopter'];
      selectMode(modes[(modes.indexOf(controllerManager.activeMode) + step + modes.length) % modes.length]);
    },
    onCycleCamera: cycleCamera,
    onToggleMap: () => mapSystem.toggleFullMap(!mapSystem.isFullMapOpen),
    onCloseMap: () => mapSystem.toggleFullMap(false)
  });

  // Keyboard guide for each mode: [keys, action]
  const controlHints = {
    person: [[['W', 'S'], 'Walk / Run'], [['A', 'D'], 'Turn'], [['Space'], 'Jump'], [['F'], 'Shoot'], [['Drag'], 'Orbit']],
    car: [[['W', 'S'], 'Drive / Reverse'], [['A', 'D'], 'Steer'], [['B'], 'Horn'], [['G'], 'Change Car'], [['F'], 'Shoot'], [['Drag'], 'Orbit']],
    cyclist: [[['W', 'S'], 'Throttle / Brake'], [['Space'], 'Brake'], [['A', 'D'], 'Lean & Turn'], [['F'], 'Shoot'], [['Drag'], 'Orbit']],
    helicopter: [[['W', 'S'], 'Pitch'], [['A', 'D'], 'Yaw'], [['Space', 'E'], 'Ascend'], [['Q', 'C'], 'Descend']]
  };
  // Top speeds in mph (controllers.js caps them at 8.2, 36, 19 & 52 m/s): full scale of the speed meter
  const topSpeedMph = { person: 18, car: 81, cyclist: 43, helicopter: 116 };

  function renderControlHints(mode) {
    if (!elControlsHint) return;
    const items = (controlHints[mode] || []).map(([keys, action]) => {
      const item = document.createElement('span');
      item.className = 'hint';
      for (const key of keys) {
        const kbd = document.createElement('kbd');
        kbd.textContent = key;
        item.appendChild(kbd);
      }
      const label = document.createElement('span');
      label.className = 'hint-label';
      label.textContent = action;
      item.appendChild(label);
      return item;
    });
    elControlsHint.replaceChildren(...items);
  }

  // The taxi-yellow pill under the selected mode glides from button to button
  function placeModeIndicator() {
    const active = modeSwitch ? modeSwitch.querySelector('.mode-btn.active') : null;
    if (!active) return;
    modeSwitch.style.setProperty('--ind-x', `${active.offsetLeft}px`);
    modeSwitch.style.setProperty('--ind-w', `${active.offsetWidth}px`);
  }

  // Put the player into a traffic car lifted from the street. Works for any traffic body type: the
  // player car mesh, paint, camera and HUD all follow the stolen vehicle.
  function adoptStolenVehicle(stolen) {
    const own = controllerManager.entities.car;
    if (stolen.bodyType && own?.kind !== stolen.bodyType) controllerManager.setVehicle(stolen.bodyType);
    const c = controllerManager.entities.car;
    c.position.x = stolen.x; c.position.z = stolen.z; c.heading = stolen.yaw;
    c.prevX = stolen.x; c.prevZ = stolen.z;
    c.speed = 0; c.vx = 0; c.vz = 0; c.angularVel = 0; c.steerAngle = 0; c.wheelSpin = 0;
    c.mesh.position.copy(c.position); c.mesh.rotation.y = c.heading;
    controllerManager.setMode('car');
    document.body.dataset.mode = 'car';
    touchControls.setMode('car');
    gamepadControls.reset();
    modeButtons.forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-mode') === 'car'));
    placeModeIndicator();
    if (elMode) elMode.textContent = c.label;
    renderControlHints('car');
    syncVehicleButtons();
    syncVehicleActionButton();
    if (stolen.isPolice) wantedSystem.bust();
    showMissionToast(`Stole a ${stolen.bodyType || 'vehicle'}!`);
    if (cameraSystem.getActivePreset().category !== 'follow') selectCamera('chase', false);
  }

  function selectMode(mode, { steal = true } = {}) {
    // On foot + pressing Drive: steal a nearby traffic car if closer than your own car.
    if (steal && mode === 'car' && controllerManager.activeMode === 'person') {
      const p = controllerManager.entities.person?.position;
      const own = controllerManager.entities.car;
      const dOwn = (p && own?.position) ? Math.hypot(own.position.x - p.x, own.position.z - p.z) : Infinity;
      const stolen = (dOwn > 5) ? trafficSystem.stealNearest(p?.x ?? 0, p?.z ?? 0, 4) : null;
      if (stolen) {
        adoptStolenVehicle(stolen);
        return;
      }
    }
    controllerManager.switchMode(mode);
    touchControls.setMode(controllerManager.activeMode);
    gamepadControls.reset();
    modeButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    });
    document.body.dataset.mode = mode;
    placeModeIndicator();
    const ent = controllerManager.getActiveEntity();
    if (elMode) elMode.textContent = ent.label;
    renderControlHints(mode);
    syncVehicleActionButton();

    // If currently on a static scenic camera, switch to 3rd-Person Chase so user sees their selected character/vehicle
    const currentCam = cameraSystem.getActivePreset();
    if (currentCam.category !== 'follow') {
      selectCamera('chase', false);
    }
  }

  function selectCamera(camId, snap = false) {
    cameraSystem.setCameraPreset(camId, snap);
    cameraButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-camera') === camId);
    });
    const preset = cameraSystem.getActivePreset();
    if (elCamera) elCamera.textContent = preset.name;
  }

  // Steps through CAMERA_PRESETS (V / Shift+V, and the arrows either side of the camera name)
  function cycleCamera(step) {
    const n = CAMERA_PRESETS.length;
    const idx = CAMERA_PRESETS.findIndex((p) => p.id === cameraSystem.activePresetId);
    selectCamera(CAMERA_PRESETS[(idx + step + n) % n].id, true);
  }

  // Changes of time of day blend over a couple of seconds (`instant` for the first one)
  const TIME_TRANSITION = 2;
  function selectTime(timeId, instant = false) {
    if (instant) {
      lightingSystem.applyPreset(timeId);
      colorGrade.applyPreset(lightingSystem.activePresetId);
    } else if (timeId !== lightingSystem.activePresetId) {
      lightingSystem.transitionTo(timeId, TIME_TRANSITION);
      colorGrade.transitionTo(lightingSystem.activePresetId, TIME_TRANSITION);
    }
    timeButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-time') === timeId);
    });
  }

  // Popovers (native [popover]: light dismiss & Esc for free) open against the control that toggles them: data-anchor
  // names the element they sit above / below, data-align the one whose right edge they line up with
  const popovers = document.querySelectorAll('.popover[popover]');
  const supportsPopover = typeof HTMLElement.prototype.togglePopover === 'function';
  function closePopovers() {
    if (!supportsPopover) return;
    popovers.forEach((pop) => {
      if (pop.matches(':popover-open')) pop.hidePopover();
    });
  }
  popovers.forEach((pop) => {
    const invoker = document.querySelector(`[popovertarget="${pop.id}"]`);
    pop.addEventListener('beforetoggle', (e) => {
      const open = e.newState === 'open';
      if (invoker) invoker.classList.toggle('is-open', open);
      if (!open) return;
      const anchor = document.getElementById(pop.dataset.anchor) || invoker;
      const align = document.getElementById(pop.dataset.align) || invoker;
      if (!anchor || !align) return;
      const r = anchor.getBoundingClientRect();
      const spaceAbove = Math.max(0, r.top - 20);
      const spaceBelow = Math.max(0, window.innerHeight - r.bottom - 20);
      let above = pop.dataset.side === 'above';
      // The camera control moves to the top on touch screens; open toward the available space.
      if ((above ? spaceAbove : spaceBelow) < 160) above = spaceAbove > spaceBelow;
      if (pop.dataset.alignSide === 'left') {
        pop.style.left = `${Math.max(8, r.left)}px`;
        pop.style.right = 'auto';
      } else {
        pop.style.left = 'auto';
        pop.style.right = `${Math.max(8, window.innerWidth - align.getBoundingClientRect().right)}px`;
      }
      if (above) {
        pop.style.top = 'auto';
        pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
        pop.style.maxHeight = `${spaceAbove}px`;
      } else {
        pop.style.bottom = 'auto';
        pop.style.top = `${r.bottom + 8}px`;
        pop.style.maxHeight = `${spaceBelow}px`;
      }
    });
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectMode(btn.getAttribute('data-mode'));
    });
  });

  cameraButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectCamera(btn.getAttribute('data-camera'), true);
      closePopovers();
    });
  });

  const camPrevBtn = document.getElementById('cam-prev');
  const camNextBtn = document.getElementById('cam-next');
  if (camPrevBtn) camPrevBtn.addEventListener('click', () => cycleCamera(-1));
  if (camNextBtn) camNextBtn.addEventListener('click', () => cycleCamera(1));

  timeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectTime(btn.getAttribute('data-time'));
    });
  });

  // A mouse click mustn't leave the focus on a HUD button, or Space (jump / ascend) and Enter would press it again
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (btn && e.detail > 0) btn.blur();
  });

  // Where you are: the place's name over its street corner, drawn as a pair of NYC street-name signs
  const roadNames = new Set(ROADS.map((r) => r.name));
  const placeNames = new Set(NYC_LANDMARKS.map((l) => l.name));
  let locationText = '';
  function renderLocation(label) {
    if (!elLocation || label === locationText) return;
    locationText = label;
    let place = '';
    let streets = label;
    const split = label.indexOf(' · ');
    if (split >= 0) {
      place = label.slice(0, split);
      streets = label.slice(split + 3);
    } else if (placeNames.has(label) || (!label.includes(' & ') && !roadNames.has(label))) {
      place = label;
      streets = '';
    }
    const nodes = [];
    if (place) {
      const el = document.createElement('div');
      el.className = 'location-place';
      el.textContent = place;
      nodes.push(el);
    }
    if (streets) {
      const row = document.createElement('div');
      row.className = 'location-signs';
      if (streets.startsWith('near ')) {
        streets = streets.slice(5);
        const near = document.createElement('span');
        near.className = 'location-near';
        near.textContent = 'near';
        row.appendChild(near);
      }
      for (const name of streets.split(' & ')) {
        const sign = document.createElement('span');
        sign.className = 'street-sign';
        sign.textContent = name;
        row.appendChild(sign);
      }
      nodes.push(row);
    }
    elLocation.replaceChildren(...nodes);
  }

  function teleportTo(x, z, heading = Math.PI) {
    const destination = controllerManager.teleportActiveTo(x, z, heading);
    touchControls.reset();
    gamepadControls.reset();
    cameraSystem.resetForTeleport();
    selectCamera('chase', true);
    mapSystem.waypoint = {
      x: destination.x,
      z: destination.z,
      name: getLocationLabel(destination.x, destination.z)
    };
    return destination;
  }

  const mapSystem = new NYCMapSystem({
    controllerManager,
    cameraSystem,
    allBlocks: cityBlocks.allBlocks,
    onToggle: (open) => {
      controllerManager.resetInput();
      touchControls.setEnabled(!open);
      gamepadControls.setEnabled(!open);
      const mapHint = document.getElementById('fullmap-hover-info');
      if (open && touchControls.available && mapHint) {
        mapHint.textContent = 'Tap to teleport · Drag to pan · Use + / − to zoom';
      }
    },
    onTeleport: teleportTo
  });

  teleportButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-teleport');
      const loc = TELEPORT_LOCATIONS[key];
      if (loc) {
        teleportTo(loc.x, loc.z, loc.heading);
      }
      closePopovers();
    });
  });

  const openMapBtn = document.getElementById('btn-open-map');
  if (openMapBtn) openMapBtn.addEventListener('click', () => mapSystem.toggleFullMap(true));

  const vehicleButtons = document.querySelectorAll('[data-vehicle]');
  const bikeButtons = document.querySelectorAll('[data-bike]');
  const vehicleActionBtn = document.getElementById('btn-vehicle-action');
  const vehicleActionLabel = document.getElementById('vehicle-action-label');

  // GTA-style parked motorcycles can be stolen on foot too. Traffic supplies the moving cars; these
  // street-parked two-wheelers fill the gap in the theft system and give the bike classes a real world home.
  const BIKE_THEFT_SPOTS = [
    { key: 'timessq', style: 'racing', label: 'NRG-500 Racing Bike', color: 0xe21d2f },
    { key: 'bryant', style: 'sanchez', label: 'Sanchez Dirt Bike', color: 0xf0b91b },
    { key: 'flatiron', style: 'cruiser', label: 'Freeway Cruiser', color: 0x20242c },
    { key: 'owtc', style: 'scooter', label: 'Faggio Scooter', color: 0xe9e3cd },
    { key: 'chrysler', style: 'courier', label: 'Courier Motorbike', color: 0x1fa76b }
  ];
  const parkedBikes = [];

  function createParkedBikeModel(color) {
    const root = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.25 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x131519, roughness: 0.9 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xdce5ef, roughness: 0.2, metalness: 0.8 });
    const wheel = new THREE.TorusGeometry(0.34, 0.075, 10, 22);
    wheel.rotateY(Math.PI * 0.5);
    for (const z of [-0.62, 0.62]) {
      const tyre = new THREE.Mesh(wheel, tireMat);
      tyre.position.z = z;
      tyre.position.y = 0.38;
      tyre.castShadow = true;
      root.add(tyre);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.025, 8, 20), chromeMat);
      rim.rotation.y = Math.PI * 0.5;
      rim.position.set(0, 0.38, z);
      root.add(rim);
    }
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.24, 1.05), frameMat);
    body.position.set(0, 0.67, 0);
    body.castShadow = true;
    root.add(body);
    const tank = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.25, 0.38), frameMat);
    tank.position.set(0, 0.88, 0.14);
    tank.castShadow = true;
    root.add(tank);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.11, 0.52), tireMat);
    seat.position.set(0, 0.9, -0.38);
    root.add(seat);
    const bars = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.68, 8), chromeMat);
    bars.rotation.z = Math.PI * 0.5;
    bars.position.set(0, 1.06, 0.48);
    root.add(bars);
    const marker = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.035, 8, 32), new THREE.MeshBasicMaterial({ color: 0x58b9ff }));
    marker.rotation.x = -Math.PI * 0.5;
    marker.position.y = 0.04;
    root.add(marker);
    return root;
  }

  for (const spot of BIKE_THEFT_SPOTS) {
    const loc = TELEPORT_LOCATIONS[spot.key];
    if (!loc) continue;
    const heading = loc.heading ?? 0;
    const mesh = createParkedBikeModel(spot.color);
    const x = loc.x + Math.cos(heading) * 2.8;
    const z = loc.z - Math.sin(heading) * 2.8;
    mesh.position.set(x, 0.1, z);
    mesh.rotation.y = heading + 0.35;
    mesh.name = `ParkedBike:${spot.style}`;
    scene.add(mesh);
    parkedBikes.push({ ...spot, x, z, heading, mesh, stolen: false });
  }

  function stealNearestBike(x, z, range = 18) {
    let nearest = null;
    let best = range * range;
    for (const bike of parkedBikes) {
      if (bike.stolen) continue;
      const d = (bike.x - x) ** 2 + (bike.z - z) ** 2;
      if (d < best) {
        best = d;
        nearest = bike;
      }
    }
    return nearest;
  }

  function adoptParkedBike(bike) {
    bike.stolen = true;
    scene.remove(bike.mesh);
    if (!controllerManager.setBike(bike.style)) {
      const fallback = controllerManager.entities.cyclist;
      if (fallback) fallback.kind = bike.style;
    }
    const c = controllerManager.entities.cyclist;
    c.position.x = bike.x;
    c.position.z = bike.z;
    c.heading = bike.heading;
    c.prevX = bike.x;
    c.prevZ = bike.z;
    c.speed = 0;
    c.leanAngle = 0;
    controllerManager.setMode('cyclist');
    controllerManager.teleportActiveTo(bike.x, bike.z, bike.heading);
    document.body.dataset.mode = 'cyclist';
    touchControls.setMode('cyclist');
    gamepadControls.reset();
    modeButtons.forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-mode') === 'cyclist'));
    placeModeIndicator();
    if (elMode) elMode.textContent = c.label;
    renderControlHints('cyclist');
    syncVehicleButtons();
    syncVehicleActionButton();
    showMissionToast(`Stole the ${bike.label}!`);
    if (cameraSystem.getActivePreset().category !== 'follow') selectCamera('chase', false);
  }

  function syncVehicleActionButton() {
    if (!vehicleActionBtn || !vehicleActionLabel) return;
    const mode = controllerManager.activeMode;
    const label = mode === 'person'
      ? 'Steal vehicle'
      : mode === 'cyclist'
        ? 'Get off moto'
        : mode === 'helicopter'
          ? 'Exit aircraft'
          : 'Get out';
    vehicleActionLabel.textContent = label;
    vehicleActionBtn.title = mode === 'person'
      ? 'Steal a nearby car, bus, or motorbike [E]'
      : 'Get out and continue on foot [E]';
  }
  function syncVehicleButtons() {
    const kind = controllerManager.entities.car?.kind;
    vehicleButtons.forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-vehicle') === kind));
    const bikeKind = controllerManager.entities.cyclist?.kind;
    bikeButtons.forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-bike') === bikeKind));
  }
  if (vehicleActionBtn) {
    vehicleActionBtn.addEventListener('click', () => {
      if (controllerManager.activeMode !== 'person') {
        selectMode('person');
        return;
      }
      const p = controllerManager.entities.person?.position;
      const px = p?.x ?? 0;
      const pz = p?.z ?? 0;
      const stolenCar = trafficSystem.stealNearest(px, pz, 18);
      const stolenBike = stealNearestBike(px, pz, 18);
      if (stolenBike) {
        const carDistance = stolenCar ? Math.hypot(stolenCar.x - px, stolenCar.z - pz) : Infinity;
        const bikeDistance = Math.hypot(stolenBike.x - px, stolenBike.z - pz);
        if (bikeDistance <= carDistance) {
          adoptParkedBike(stolenBike);
          return;
        }
      }
      if (stolenCar) adoptStolenVehicle(stolenCar);
      else showMissionToast('No car, bus, or motorbike nearby — walk closer.');
    });
  }
  vehicleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (controllerManager.setVehicle(btn.getAttribute('data-vehicle'))) {
        if (controllerManager.activeMode !== 'car') {
          // Do not steal a traffic car here: the user explicitly chose this body.
          selectMode('car', { steal: false });
        } else if (elMode) {
          elMode.textContent = controllerManager.getActiveEntity().label;
        }
        syncVehicleButtons();
        savePlayerState();
      }
      closePopovers();
    });
  });
  bikeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (controllerManager.setBike(btn.getAttribute('data-bike'))) {
        if (controllerManager.activeMode !== 'cyclist') selectMode('cyclist');
        else if (elMode) elMode.textContent = controllerManager.getActiveEntity().label;
        syncVehicleButtons();
        savePlayerState();
      }
      closePopovers();
    });
  });
  syncVehicleButtons();

  // Mission status line & toasts, driven by the mission system's events.
  const elMission = document.getElementById('hud-mission');
  const missionProgressFill = document.getElementById('hud-mission-progress-fill');
  function renderMissionStatus(text) {
    if (elMission) elMission.replaceChildren(text ? [text] : []);
  }
  function renderMissionProgress(done, total) {
    if (!missionProgressFill) return;
    const fraction = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
    missionProgressFill.style.width = `${(fraction * 100).toFixed(1)}%`;
  }
  function showMissionToast(text) {
    let host = document.getElementById('mission-toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'mission-toasts';
      host.className = 'mission-toasts';
      document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = 'mission-toast';
    el.textContent = text;
    host.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }
  let missionStatus = 'Missions: none';
  let initialMissionLevel = 1;
  try {
    const savedLevel = Number(localStorage.getItem('nyc-mission-level'));
    if (Number.isFinite(savedLevel) && savedLevel >= 1) initialMissionLevel = Math.floor(savedLevel);
  } catch { /* Mission level still starts at 1 when storage is unavailable. */ }
  const missionButtons = new Map();
  const stopMissionBtn = document.getElementById('btn-stop-mission');
  function syncMissionBoard() {
    missionButtons.forEach((button, id) => {
      const active = id === missionSystem.activeMissionId;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    if (stopMissionBtn) stopMissionBtn.disabled = !missionSystem.activeMissionId;
  }
  const missionSystem = createMissionSystem({
    controllerManager,
    initialLevel: initialMissionLevel,
    onEvent: (type, event) => {
      if (type === 'missionStart') {
        renderMissionProgress(0, 1);
        showMissionToast(`Lv ${event.level} · Mission: ${event.mission.name}`);
        missionStatus = `Lv ${event.level} · ${event.mission.name} — go!`;
      } else if (type === 'missionProgress') {
        renderMissionProgress(event.done, event.total);
        missionStatus = `Lv ${event.level} · ${event.mission.name} — ${event.label}`;
      } else if (type === 'missionStop') {
        const stop = event.stop;
        if (event.mission.type === 'taxi') {
          showMissionToast(stop.kind === 'pickup'
            ? `Passenger aboard — fare ${stop.fare}/${stop.fareTotal}`
            : `Passenger dropped off — $${Math.round(event.mission.reward / event.mission.fareJobs.length / 100)} tip`);
        } else if (stop.kind === 'pickup') {
          showMissionToast(`${event.mission.name}: order collected`);
        } else if (stop.kind === 'dropoff') {
          showMissionToast(`${event.mission.name}: ${stop.job}/${stop.jobTotal} delivered`);
        }
      } else if (type === 'missionComplete') {
        renderMissionProgress(1, 1);
        showMissionToast(`Mission complete: ${event.mission.name}! Reward: $${(event.reward / 100).toFixed(2)}`);
        if (event.mission.rewardWeapon) {
          armed = true;
          showMissionToast('Ammu-Nation bonus: pistol equipped — press F to fire');
        }
        missionStatus = 'Missions: none';
      } else if (type === 'missionLevelUp') {
        showMissionToast(`Level ${event.level} unlocked!`);
        try { localStorage.setItem('nyc-mission-level', String(event.level)); } catch { /* Storage is optional. */ }
      } else if (type === 'missionFailed') {
        renderMissionProgress(0, 1);
        showMissionToast('Mission failed — restarting');
      }
      renderMissionStatus(missionStatus);
      syncMissionBoard();
    }
  });
  function stopMission() {
    if (!missionSystem.activeMissionId) {
      showMissionToast('No active mission to stop.');
      return;
    }
    missionSystem.stop();
    renderMissionProgress(0, 1);
    missionStatus = 'Missions: none';
    renderMissionStatus(missionStatus);
    showMissionToast('Mission stopped — you are free to roam.');
    syncMissionBoard();
    closePopovers();
  }
  if (stopMissionBtn) stopMissionBtn.addEventListener('click', stopMission);
  const modeNames = { car: 'Car', cyclist: 'Moto', helicopter: 'Helicopter' };
  function startMission(mission) {
    if (!mission) return;
    if (mission.vehicle && controllerManager.setVehicle(mission.vehicle)) {
      syncVehicleButtons();
      savePlayerState();
    }
    if (mission.requiresMode) selectMode(mission.requiresMode, { steal: false });
    missionSystem.stop();
    missionSystem.start(mission.id, elapsed);
    closePopovers();
  }
  const missionList = document.getElementById('mission-list');
  if (missionList) {
    for (const mission of MISSIONS) {
      const button = document.createElement('button');
      button.className = 'pop-item mission-item';
      button.type = 'button';
      button.dataset.mission = mission.id;
      button.setAttribute('aria-pressed', 'false');
      const name = document.createElement('span');
      name.className = 'pop-name';
      name.textContent = mission.name;
      const detail = document.createElement('span');
      detail.className = 'pop-sub';
      detail.textContent = mission.requiresMode
        ? `${modeNames[mission.requiresMode] || mission.requiresMode} · ${mission.description}`
        : mission.description;
      button.append(name, detail);
      button.addEventListener('click', () => startMission(mission));
      missionList.appendChild(button);
      missionButtons.set(mission.id, button);
    }
  }
  // One-tap shortcuts keep the two headline jobs visible without opening the board.
  document.querySelectorAll('[data-quick-mission]').forEach((button) => {
    button.addEventListener('click', () => {
      startMission(MISSIONS.find((mission) => mission.id === button.dataset.quickMission));
    });
  });
  // GTA-style mission props: a pulsing roadside beacon for the current leg, a passenger waiting at
  // every taxi pickup, and a visibly seated fare while that passenger is being driven.
  function createMissionActors() {
    const box = (w, h, d, material, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      return mesh;
    };
    const sphere = (radius, material, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 8), material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      return mesh;
    };
    const skin = new THREE.MeshStandardMaterial({ color: 0xc98b63, roughness: 0.85 });
    const jacket = new THREE.MeshStandardMaterial({ color: 0x2457b8, roughness: 0.9 });
    const trousers = new THREE.MeshStandardMaterial({ color: 0x202633, roughness: 0.95 });
    const shoes = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.8 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x24170e, roughness: 1 });

    const waiting = new THREE.Group();
    waiting.name = 'TaxiFareWaiting';
    waiting.add(box(0.42, 0.52, 0.24, jacket, 0, 1.18, 0));
    waiting.add(box(0.145, 0.72, 0.16, trousers, -0.11, 0.52, 0));
    waiting.add(box(0.145, 0.72, 0.16, trousers, 0.11, 0.52, 0));
    waiting.add(box(0.16, 0.09, 0.26, shoes, -0.11, 0.14, 0.04));
    waiting.add(box(0.16, 0.09, 0.26, shoes, 0.11, 0.14, 0.04));
    waiting.add(box(0.11, 0.45, 0.13, jacket, -0.28, 1.13, 0));
    waiting.add(box(0.11, 0.45, 0.13, jacket, 0.28, 1.13, 0));
    waiting.add(sphere(0.165, skin, 0, 1.62, 0));
    waiting.add(sphere(0.17, hair, 0, 1.67, -0.03));
    waiting.add(box(0.33, 0.08, 0.25, hair, 0, 1.76, -0.02));
    waiting.visible = false;
    scene.add(waiting);

    // Seated fare in the rear of the cab. Positioned behind the driver so it reads through the
    // rear and side glass while the player is in the taxi's special camera.
    const seated = new THREE.Group();
    seated.name = 'TaxiFareOnBoard';
    seated.add(box(0.4, 0.44, 0.22, jacket, 0, 0.3, 0));
    seated.add(box(0.11, 0.36, 0.12, jacket, -0.245, 0.28, 0.12));
    seated.add(box(0.11, 0.36, 0.12, jacket, 0.245, 0.28, 0.12));
    seated.add(sphere(0.15, skin, 0, 0.66, 0));
    seated.add(sphere(0.155, hair, 0, 0.7, -0.025));
    seated.position.set(0.34, 0.72, -0.58);
    seated.visible = false;

    const marker = new THREE.Group();
    marker.name = 'MissionLegMarker';
    const ringMaterial = new THREE.MeshBasicMaterial({ color: 0xffcc33, transparent: true, opacity: 0.9, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.12, 8, 48), ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    marker.add(ring);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(3.15, 40),
      new THREE.MeshBasicMaterial({ color: 0xffcc33, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.03;
    marker.add(disc);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(2.1, 2.8, 22, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffcc33, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide })
    );
    beam.position.y = 11;
    marker.add(beam);
    const pointer = new THREE.Mesh(
      new THREE.ConeGeometry(0.7, 1.5, 4),
      new THREE.MeshBasicMaterial({ color: 0xffe066 })
    );
    pointer.rotation.x = Math.PI;
    pointer.position.y = 6.5;
    marker.add(pointer);
    marker.visible = false;
    scene.add(marker);

    return { waiting, seated, marker, ring, pointer, ringMaterial, beam: beam.material, discMaterial: disc.material };
  }
  const missionActors = createMissionActors();

  function updateMissionActors(elapsed) {
    const id = missionSystem.activeMissionId;
    const target = id ? missionSystem.getTargetPoint() : null;
    const taxi = id === 'taxi-fares';
    const mode = controllerManager.activeMode;

    if (!target) {
      missionActors.marker.visible = false;
      missionActors.waiting.visible = false;
      missionActors.seated.visible = false;
      return;
    }

    // Amber for a collection, green for the delivery/drop-off leg.
    const pickingUp = target.kind === 'pickup';
    const color = pickingUp ? 0xffcc33 : 0x35e0a1;
    for (const material of [missionActors.ringMaterial, missionActors.beam, missionActors.discMaterial]) {
      if (material.color) material.color.setHex(color);
    }
    missionActors.marker.visible = true;
    const markerY = target.y ?? 0.2;
    missionActors.marker.position.set(target.x, markerY, target.z);
    missionActors.marker.rotation.y = elapsed * 0.45;
    missionActors.ring.scale.setScalar(1 + Math.sin(elapsed * 3.4) * 0.055);
    missionActors.pointer.position.y = 6.5 + Math.sin(elapsed * 2.6) * 0.5;
    missionActors.marker.updateMatrixWorld(true);

    const waitingAtPickup = taxi && target.kind === 'pickup';
    missionActors.waiting.visible = waitingAtPickup;
    if (waitingAtPickup) {
      const ent = controllerManager.getActiveEntity();
      const face = ent?.position ? Math.atan2(ent.position.x - target.x, ent.position.z - target.z) : Math.PI;
      missionActors.waiting.position.set(target.x + 1.6, markerY, target.z + 1.2);
      missionActors.waiting.rotation.y = face;
      missionActors.waiting.updateMatrixWorld(true);
    }

    const fareAboard = taxi && target.kind === 'dropoff';
    missionActors.seated.visible = fareAboard && mode === 'car';
    if (fareAboard) {
      const car = controllerManager.getActiveEntity();
      if (car?.mesh && missionActors.seated.parent !== car.mesh) car.mesh.add(missionActors.seated);
      missionActors.seated.updateMatrixWorld(true);
    }
  }

  // Start the first mission without teleporting so the player keeps their current/restored position.
  missionSystem.start('pizza-delivery', 0, { teleport: false });
  mapSystem.missionSystem = missionSystem;

  // Wanted system: busts when the player hits a pedestrian; decays after a while.
  const wantedSystem = createWantedSystem({
    onEvent: (type, event) => {
      if (type === 'wanted') {
        showMissionToast(`Wanted level ${event.level}!`);
      } else if (type === 'wantedCleared') {
        showMissionToast('Wanted level cleared');
      }
    }
  });

  // Weapon/health pickups.
  const weaponCollected = new Set();
  const healthCollected = new Set();
  let armed = false;
  let lastShotAt = 0;
  function checkWeaponPickups() {
    const ent = controllerManager.getActiveEntity();
    if (!ent || !ent.position) return null;
    return collectWeaponPickup(weaponCollected, { x: ent.position.x, z: ent.position.z });
  }
  function checkHealthPickups() {
    const ent = controllerManager.getActiveEntity();
    if (!ent || !ent.position) return null;
    return collectHealthPickup(healthCollected, { x: ent.position.x, z: ent.position.z });
  }
  function shoot() {
    if (!armed) {
      showMissionToast('No weapon — find a pistol pickup');
      return false;
    }
    const now = performance.now();
    if (now - lastShotAt < 350) return false;
    lastShotAt = now;
    const ent = controllerManager.getActiveEntity();
    if (!ent || !ent.position) return false;
    const hit = trafficSystem.shootNearest(ent.position.x, ent.position.z, 32);
    if (hit) {
      showMissionToast('Hit!');
      wantedSystem.bust();
    } else {
      showMissionToast('No target');
    }
    return hit;
  }

  if (hudToggleBtn) {
    hudToggleBtn.addEventListener('click', () => {
      document.body.classList.toggle('hud-minimized');
      const isMin = document.body.classList.contains('hud-minimized');
      hudToggleBtn.setAttribute('aria-pressed', String(isMin));
      hudToggleBtn.setAttribute('aria-label', isMin ? 'Show HUD' : 'Hide HUD');
      hudToggleBtn.title = isMin ? 'Show the HUD [H]' : 'Clean view: hide the HUD [H]';
      if (isMin) closePopovers();
    });
  }

  // Global keyboard shortcuts for modes (1-4), cameras (V / 5-0), and HUD (H)
  window.addEventListener('keydown', (e) => {
    if (isTypingInField(e)) return;
    switch (e.code) {
      case 'Digit1':
        selectMode('person');
        break;
      case 'Digit2':
        selectMode('car');
        break;
      case 'Digit3':
        selectMode('cyclist');
        break;
      case 'Digit4':
        selectMode('helicopter');
        break;
      case 'Digit5':
        selectCamera('chase', true);
        break;
      case 'Digit6':
        selectCamera('action', true);
        break;
      case 'Digit7':
        selectCamera('pov', true);
        break;
      case 'Digit8':
        selectCamera('fifthAve', true);
        break;
      case 'Digit9':
        selectCamera('timesSquare', true);
        break;
      case 'Digit0':
        selectCamera('chryslerGCT', true);
        break;
      case 'KeyV':
        cycleCamera(e.shiftKey ? -1 : 1);
        break;
      case 'KeyH':
        if (hudToggleBtn) hudToggleBtn.click();
        break;
      case 'KeyN':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) audioSystem.setEnabled(!audioSystem.enabled);
        break;
      case 'KeyB':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen) audioSystem.honk(controllerManager.getActiveEntity());
        break;
      case 'KeyG':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen) document.getElementById('btn-vehicle')?.click();
        break;
      case 'KeyF':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen) shoot();
        break;
      case 'KeyE':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen && controllerManager.activeMode !== 'helicopter') {
          vehicleActionBtn?.click();
        }
        break;
      case 'KeyX':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen) stopMission();
        break;
    }
  });

  window.addEventListener('resize', () => {
    cameraSystem.onResize(window.innerWidth, window.innerHeight);
    renderer.setSize(window.innerWidth, window.innerHeight);
    placeModeIndicator();
    if (mapSystem.isFullMapOpen) {
      mapSystem.resizeFullCanvas();
      mapSystem.renderFullMap();
    }
  });

  // Initialize the UI and chase camera around the restored player, or the default taxi on a first visit.
  selectMode(controllerManager.activeMode);
  selectCamera('chase', true);
  selectTime('golden', true);
  // the web fonts change the buttons' widths once they arrive
  if (document.fonts) document.fonts.ready.then(placeModeIndicator);
  markInit('ui');

  // Compile shaders behind the loading screen. Overlapping compileAsync() jobs keep compilation moving
  // while individual jobs yield to the browser.
  const COMPILE_POOL = 16;
  const nextTask = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((resolve) => setTimeout(resolve, 0)));
  async function precompileShaders() {
    await showLoadingStage('Preparing reflections and bloom...', 'postFX');
    // An empty frame first: it sets up the post-processing chain, which configures the scene pass's render target
    // (MSAA samples, depth format), so the pipelines compiled below are the very ones the scene pass asks for
    scene.visible = false;
    renderPipeline.render();
    scene.visible = true;
    markInit('postFX');

    // Every visible object with frustum culling off (like the warm-up frame, see the loop). Plain meshes that share
    // a material share its shader, so one job compiles them in turn (the first build serves the rest); every
    // instanced mesh gets a build of its own unless its chunks share a pipeline
    const culled = [];
    const jobs = [];
    const jobByMaterial = new Map();
    const pipelines = new Set();
    scene.traverseVisible((o) => {
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
      if (!o.isMesh && !o.isLine && !o.isPoints && !o.isSprite) return;
      // Use the first visible chunk: the original representative may be in an inactive tree cell. Shadow stand-ins
      // only draw in the shadow maps (the warm-up frame compiles those).
      if (o.userData.shadowProxy) return;
      const pipeline = o.userData.sharesPipelineWith || o;
      if (pipelines.has(pipeline)) return;
      pipelines.add(pipeline);
      if (o.isInstancedMesh || Array.isArray(o.material)) {
        jobs.push([o]);
        return;
      }
      let job = jobByMaterial.get(o.material);
      if (!job) {
        job = [];
        jobByMaterial.set(o.material, job);
        jobs.push(job);
      }
      job.push(o);
    });

    await showLoadingStage(`Compiling scene shaders... 0 / ${jobs.length} batches`, 'compile', false);
    renderer.setRenderTarget(scenePass.renderTarget);
    renderer.setMRT(sceneMRT);
    const compile = async (object) => {
      // Each compile starts in a task of its own: compileAsync() keeps one precompilation state on the renderer,
      // which must not be mid-step for two of them in the same microtask checkpoint
      await nextTask();
      try {
        await renderer.compileAsync(object, cameraSystem.camera, scene);
      } catch (e) {
        console.warn('[compile]', e); // the warm-up frame compiles it instead
      }
    };
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        for (const object of job) await compile(object);
        done++;
        if (loadingStatus) loadingStatus.textContent = `Compiling scene shaders... ${done} / ${jobs.length} batches`;
        setStageProgress(done / jobs.length);
      }
    };
    await Promise.all(Array.from({ length: COMPILE_POOL }, worker));
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    for (const o of culled) o.frustumCulled = true;
  }

  await precompileShaders();
  markInit('compile');
  await showLoadingStage('Preparing shadows and the first frame...', 'warmup');

  // 6. Animation Loop
  let lastTime = performance.now();
  let elapsed = 0;
  let frameCount = 0;
  let fpsTimer = 0;
  let nextPlayerSave = 0;
  let warmedUp = false; // see the first frame below

  if (elFps) elFps.textContent = '60';

  renderer.setAnimationLoop((now) => {
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
    elapsed += dt;

    // Update 3rd-person controllers, camera, signals, traffic & vehicle collisions, building LODs, and dynamic shadow focus
    gamepadControls.update(dt);
    controllerManager.update(dt, elapsed, cameraSystem.initialized ? cameraSystem.currentPos : null);
    missionSystem.update(elapsed);
    updateMissionActors(elapsed);
    wantedSystem.update(elapsed);
    const weaponPickup = checkWeaponPickups();
    if (weaponPickup) {
      armed = true;
      showMissionToast('Picked up a pistol — press F to shoot');
    }
    const healthPickup = checkHealthPickups();
    if (healthPickup) {
      controllerManager.stats.health = Math.min(controllerManager.stats.maxHealth, controllerManager.stats.health + 40);
      controllerManager.stats.armor = Math.min(100, (controllerManager.stats.armor || 0) + 25);
      showMissionToast('Health pickup (+40 HP / +25 armor)');
    }
    // Simple police consequence: when wanted, a nearby NYPD cruiser can bust the player.
    if (wantedSystem.wanted > 0) {
      const ent = controllerManager.getActiveEntity();
      if (ent?.position) {
        for (const c of trafficSystem.cars) {
          if (!c || !c.isPolice || !Number.isFinite(c.x)) continue;
          const dx = c.x - ent.position.x;
          const dz = c.z - ent.position.z;
          if (dx * dx + dz * dz < 12 * 12) {
            showMissionToast('Busted by NYPD!');
            wantedSystem.clear();
            controllerManager.respawn();
            break;
          }
        }
      }
    }
    cameraSystem.update(dt, elapsed);
    streetDetails.signalClock.value = elapsed;
    trafficSystem.update(
      dt,
      elapsed,
      cameraSystem.currentPos,
      controllerManager.getActiveEntity(),
      controllerManager.activeMode,
      cameraSystem.camera
    );
    highwayTraffic.update(dt, cameraSystem.camera, controllerManager.getActiveEntity(), controllerManager.activeMode);
    if (!document.hidden && now >= nextPlayerSave) {
      savePlayerState();
      nextPlayerSave = now + 5000;
    }
    if (boroughs.update) boroughs.update(elapsed); // Roosevelt Island Tramway cabins
    cityBlocks.update(cameraSystem.currentPos.x, cameraSystem.currentPos.z);
    if (cityBlocks.updateLights) cityBlocks.updateLights(cameraSystem.camera);
    if (streetDetails.update) streetDetails.update(cameraSystem.camera);
    lightingSystem.update(cameraSystem.currentPos);
    colorGrade.update();
    mapSystem.update();
    audioSystem.update(dt, elapsed, cameraSystem.camera, lightingSystem.activePresetId === 'midnight');
    if (warmedUp) updateSceneCulling(cameraSystem.camera.position); // the warm-up frame draws every chunk
    // Traffic collisions can move the player after controller updates; finalize moving hierarchies here.
    for (const root of dynamicRoots) root.updateMatrixWorld();
    // Vehicle/bike selections build a replacement entity after the startup matrix cache was created.
    // Update the active car and bike (including its separate rider helmet) so every new selection is visible.
    controllerManager.entities.car?.mesh.updateMatrixWorld();
    controllerManager.entities.cyclist?.mesh.updateMatrixWorld();
    controllerManager.entities.cyclist?.helmet?.updateMatrixWorld();

    // Render frame via TSL RenderPipeline (SSR + Bloom)
    if (!warmedUp) {
      // First frame = pipeline warm-up behind the loading screen, for what precompileShaders() can't reach (the shadow
      // map passes): with frustum culling off, every visible material's pipelines compile now instead of stalling the
      // first time the camera turns towards it (one chunk / shadow stand-in per shared pipeline is enough)
      const culled = [];
      const pipelines = new Set();
      scene.traverseVisible((o) => {
        const pipeline = o.userData.sharesPipelineWith || o;
        if (pipelines.has(pipeline)) return;
        pipelines.add(pipeline);
        if (o.frustumCulled) {
          culled.push(o);
          o.frustumCulled = false;
        }
      });
      renderPipeline.render();
      for (const o of culled) o.frustumCulled = true;
      markInit('warmup');
    }
    renderPipeline.render();
    if (!warmedUp) {
      warmedUp = true;
      markInit('firstFrame');
      // The loading screen stays up until the GPU has got through the first frame (and the pipelines its warm-up
      // compiled), i.e. until the city is actually on screen
      const device = renderer.backend.device;
      beginLoadingStage('Waiting for graphics to finish the first frame...', 'gpu');
      Promise.resolve(device && device.queue.onSubmittedWorkDone()).catch(() => {}).then(() => {
        markInit('gpu');
        console.log(`[init] ${initTimings.join(', ')}`);
        initTimings = null;
        setLoadingProgress(1);
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
        audioSystem.ready = true;
      });
    }

    // Telemetry uses wall time, not the clamped simulation step, so slow frames and high-refresh displays report
    // their actual frame rate (updates DOM every 250ms).
    frameCount++;
    fpsTimer += Math.max(0, rawDt);
    if (fpsTimer >= 0.25) {
      const currentFps = Math.round(frameCount / fpsTimer);
      frameCount = 0;
      fpsTimer = 0;

      const activeEnt = controllerManager.getActiveEntity();
      const mode = controllerManager.activeMode;
      const mph = Math.round(Math.abs(activeEnt.speed) * 2.237);
      const altFt = Math.max(0, Math.round(activeEnt.position.y * 3.281));

      if (elFps) {
        elFps.textContent = String(currentFps);
        elFps.className = currentFps >= 50 ? 'fps-ok' : currentFps >= 30 ? 'fps-warn' : 'fps-bad';
      }
      // Frame-time breakdown. A single fps number cannot say whether a slow frame is spent on the
      // simulation the CPU submits or on the passes the GPU draws, and the two need opposite fixes:
      // GPU >> CPU means fewer passes / smaller targets, CPU ~= GPU means less simulation per frame.
      // CPU is the smoothed wall time of one whole loop iteration; GPU is how long the queue stayed
      // busy behind it, sampled every ~15 frames and only read back on this 250ms HUD tick.
      cpuMs = cpuMs === 0 ? rawDt * 1000 : cpuMs * 0.7 + rawDt * 1000 * 0.3;
      if (elBreakdown) {
        if (gpuMs > 0) {
          elBreakdown.textContent = `cpu ${cpuMs.toFixed(1)} / gpu ${gpuMs.toFixed(1)} ms`;
        } else {
          elBreakdown.textContent = `cpu ${cpuMs.toFixed(1)} ms`;
        }
      }
      if (renderer.backend && renderer.backend.device) {
        const queue = renderer.backend.device.queue;
        const t0 = performance.now();
        Promise.resolve(queue.onSubmittedWorkDone()).then(() => {
          const busy = performance.now() - t0;
          gpuMs = gpuMs === 0 ? busy : gpuMs * 0.7 + busy * 0.3;
        }).catch(() => {});
      }
      if (elSpeed) elSpeed.textContent = String(mph);
      if (elSpeedMeter) elSpeedMeter.style.transform = `scaleX(${Math.min(1, mph / (topSpeedMph[mode] || 80))})`;
      if (elAltitude) elAltitude.textContent = altFt.toLocaleString('en-US');
      // The street corner of the player on the follow cameras, of the camera itself on the scenic ones
      const where = cameraSystem.getActivePreset().category === 'follow' ? activeEnt.position : cameraSystem.currentPos;
      renderLocation(getLocationLabel(where.x, where.z));
    }
  });
}

initApp();
