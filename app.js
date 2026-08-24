import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ==========================================
// 1. STATE & CONSTANTS DEFINITION
// ==========================================

const STATE = {
  activeScenario: 'A', // 'A', 'B', 'C', 'D'
  feedMode: 'INTERNAL', // 'INTERNAL' or 'SERIAL'
  isPlaying: true,
  simTime: 0,          // 0 to 12 seconds
  maxSimTime: 12,
  lastFrameTime: 0,
  
  // Watchdog telemetry variables
  mcuPulseTicks: 1042,
  lastPulseReceived: 0, // Date.now() timestamp
  watchdogState: 'OK', // 'OK' or 'TIMEOUT'
  
  // 3D telemetry positions & speeds
  plane: {
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    heading: 0,
    trajectory: [] // 5 seconds path coordinates
  },
  truck: {
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    heading: 0,
    trajectory: [] // 5 seconds path coordinates
  },
  
  // Calculated CPA Proximity metrics
  distance: 0,
  cpa: {
    d_cpa: 0,
    t_cpa: 0
  },
  riskLevel: 'SAFE' // 'SAFE', 'WARNING', 'CRITICAL', 'BREACH', 'DEGRADED'
};

// Colors mapping matching Tailwind theme config
const COLORS = {
  cyan: 0x00f0ff,
  green: 0x10b981,
  red: 0xef4444,
  amber: 0xf59e0b,
  purple: 0x8b5cf6, // Purple color added
  darkBlue: 0x0b0f19,
  slate: 0x64748b,
  black: 0x020617
};

// Geofence active region dimensions (Runway hold-short entrance zone)
const GEOFENCE = {
  minX: -30,
  maxX: 30,
  minZ: -20,
  maxZ: 20,
  minY: 0,
  maxY: 12
};

// ==========================================
// 2. AUDIO SYNTHESIS ENGINE (Web Audio API)
// ==========================================

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.isMuted = false;
    
    // Looping sound nodes
    this.sirenOsc = null;
    this.sirenGain = null;
    this.sirenLfo = null;
    
    // Heartbeat ticker
    this.lastHeartbeatTime = 0;
    this.heartbeatInterval = 1500; // ms
  }

  init() {
    if (this.ctx) return;
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      console.log("Audio Context initialized successfully.");
    } catch (e) {
      console.warn("Web Audio API not supported in this browser:", e);
    }
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    if (this.isMuted) {
      this.stopSiren();
    } else if (STATE.riskLevel === 'CRITICAL' || STATE.riskLevel === 'BREACH') {
      this.startSiren();
    }
    return this.isMuted;
  }

  playClick() {
    if (this.isMuted || !this.ctx) return;
    this.init();
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(800, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(100, this.ctx.currentTime + 0.05);
    
    gain.gain.setValueAtTime(0.08, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.05);
    
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 0.06);
  }

  playHeartbeat() {
    if (this.isMuted || !this.ctx) return;
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1200, this.ctx.currentTime);
    
    gain.gain.setValueAtTime(0.03, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.08);
    
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 0.1);
  }

  playWatchdogError() {
    if (this.isMuted || !this.ctx) return;
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(130, this.ctx.currentTime);
    osc.frequency.setValueAtTime(100, this.ctx.currentTime + 0.15);
    
    gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.3);
    
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 0.35);
  }

  startSiren() {
    if (this.isMuted || !this.ctx || this.sirenOsc) return;
    this.init();
    
    this.sirenOsc = this.ctx.createOscillator();
    this.sirenGain = this.ctx.createGain();
    
    this.sirenOsc.type = 'sine';
    this.sirenOsc.frequency.setValueAtTime(600, this.ctx.currentTime);
    
    this.sirenLfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    
    this.sirenLfo.frequency.setValueAtTime(4, this.ctx.currentTime);
    lfoGain.gain.setValueAtTime(250, this.ctx.currentTime);
    
    this.sirenLfo.connect(lfoGain);
    lfoGain.connect(this.sirenOsc.frequency);
    
    this.sirenGain.gain.setValueAtTime(0.08, this.ctx.currentTime);
    
    this.sirenOsc.connect(this.sirenGain);
    this.sirenGain.connect(this.ctx.destination);
    
    this.sirenOsc.start();
    this.sirenLfo.start();
  }

  stopSiren() {
    if (this.sirenOsc) {
      try {
        this.sirenOsc.stop();
        this.sirenLfo.stop();
      } catch (e) {}
      this.sirenOsc = null;
      this.sirenLfo = null;
      this.sirenGain = null;
    }
  }

  update(now) {
    if (now - this.lastHeartbeatTime > this.heartbeatInterval) {
      if (STATE.riskLevel === 'CRITICAL' || STATE.riskLevel === 'BREACH') {
        this.heartbeatInterval = 300;
        this.playHeartbeat();
      } else if (STATE.riskLevel === 'WARNING') {
        this.heartbeatInterval = 700;
        this.playHeartbeat();
      } else if (STATE.riskLevel === 'DEGRADED') {
        this.heartbeatInterval = 2000;
      } else {
        this.heartbeatInterval = 1500;
        this.playHeartbeat();
      }
      this.lastHeartbeatTime = now;
    }

    if (STATE.riskLevel === 'CRITICAL' || STATE.riskLevel === 'BREACH') {
      this.startSiren();
    } else {
      this.stopSiren();
    }
  }
}

const Audio = new SoundEngine();

// ==========================================
// 3. THREE.JS VIEWPORT & 3D LAYOUT CREATION
// ==========================================

const canvasContainer = document.getElementById('canvas-container');
const canvas = document.getElementById('webgl-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070c);
scene.fog = new THREE.FogExp2(0x05070c, 0.0025);

const camera = new THREE.PerspectiveCamera(45, canvasContainer.clientWidth / canvasContainer.clientHeight, 1, 1500);
camera.position.set(-200, 110, 240);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.maxPolarAngle = Math.PI / 2 - 0.05;
controls.minDistance = 20;
controls.maxDistance = 900;

// Lighting Setup
const ambientLight = new THREE.AmbientLight(0x0f172a, 2.0);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0x00f0ff, 2.5);
dirLight.position.set(50, 150, 50);
scene.add(dirLight);

// ==========================================
// 4. RUNWAY MARKINGS PROCEDURAL RENDERING
// ==========================================

const runwayLightsGroup = new THREE.Group();
scene.add(runwayLightsGroup);

function createRunwayLight(x, z, color) {
  const lightGeo = new THREE.SphereGeometry(0.4, 8, 8);
  const lightMat = new THREE.MeshBasicMaterial({ color });
  const mesh = new THREE.Mesh(lightGeo, lightMat);
  mesh.position.set(x, 0.05, z);
  runwayLightsGroup.add(mesh);
}

// Ground Runways mesh
const mainRunwayGeo = new THREE.PlaneGeometry(35, 1000);
const mainRunwayMat = new THREE.MeshBasicMaterial({ 
  color: 0x080d1a, 
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.95
});
const mainRunwayMesh = new THREE.Mesh(mainRunwayGeo, mainRunwayMat);
mainRunwayMesh.rotation.x = Math.PI / 2;
mainRunwayMesh.position.y = -0.05;
scene.add(mainRunwayMesh);

const taxiwayGeo = new THREE.PlaneGeometry(1000, 25);
const taxiwayMat = new THREE.MeshBasicMaterial({ 
  color: 0x060a14, 
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.9
});
const taxiwayMesh = new THREE.Mesh(taxiwayGeo, taxiwayMat);
taxiwayMesh.rotation.x = Math.PI / 2;
taxiwayMesh.position.y = -0.06;
scene.add(taxiwayMesh);

// Function to draw painted markings on runway
function drawRunwayPaint() {
  const paintGroup = new THREE.Group();
  scene.add(paintGroup);

  const whiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const cyanMat = new THREE.MeshBasicMaterial({ color: COLORS.cyan, side: THREE.DoubleSide });
  
  // Centerline dashed stripes along runway (Z goes -500 to +500)
  for (let z = -480; z <= 480; z += 40) {
    if (Math.abs(z) > 20) { // Keep intersection clear
      const dashGeo = new THREE.PlaneGeometry(0.8, 16);
      const dash = new THREE.Mesh(dashGeo, whiteMat);
      dash.rotation.x = Math.PI / 2;
      dash.position.set(0, 0.01, z);
      paintGroup.add(dash);
    }
  }

  // Threshold lines stripes (parallel vertical bars) at runway ends (e.g. Z = -450m and Z = +450m)
  const zEnds = [-450, 450];
  zEnds.forEach(zVal => {
    // Draw 8 threshold bars side by side
    for (let i = -6; i <= 6; i += 1.7) {
      const barGeo = new THREE.PlaneGeometry(0.6, 20);
      const bar = new THREE.Mesh(barGeo, whiteMat);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(i, 0.01, zVal);
      paintGroup.add(bar);
    }
  });

  // Hold-short boundary lines across crossing taxiway (solid/dashed yellow)
  // Drawn at X = -30m and X = +30m (just outside active zone)
  const xLimits = [-30, 30];
  xLimits.forEach(xVal => {
    // Main solid backing line
    const lineGeo = new THREE.PlaneGeometry(0.8, 25);
    const line = new THREE.Mesh(lineGeo, cyanMat);
    line.rotation.x = Math.PI / 2;
    line.rotation.z = Math.PI / 2;
    line.position.set(xVal, 0.02, 0);
    paintGroup.add(line);
  });
}
drawRunwayPaint();

// Edge lights
for (let z = -500; z <= 500; z += 40) {
  if (Math.abs(z) > 15) {
    createRunwayLight(-17.6, z, COLORS.green);
    createRunwayLight(17.6, z, COLORS.green);
  }
}
for (let x = -500; x <= 500; x += 40) {
  if (Math.abs(x) > 20) {
    createRunwayLight(x, -12.6, 0x0077ff);
    createRunwayLight(x, 12.6, 0x0077ff);
  }
}

// Concentric grid loops
const gridHelper = new THREE.GridHelper(1000, 80, COLORS.cyan, 0x111e2e);
gridHelper.position.y = -0.08;
gridHelper.material.opacity = 0.08;
gridHelper.material.transparent = true;
scene.add(gridHelper);

// Active geofence boundary outline (Red Bounding Box)
// X = [-30, 30], Z = [-20, 20], Y = [0, 12]
const geofenceGeo = new THREE.BoxGeometry(60, 12, 40);
const geofenceEdges = new THREE.EdgesGeometry(geofenceGeo);
const geofenceLineMat = new THREE.LineBasicMaterial({ color: COLORS.red, linewidth: 2 });
const geofenceWireframe = new THREE.LineSegments(geofenceEdges, geofenceLineMat);
geofenceWireframe.position.set(0, 6, 0);
scene.add(geofenceWireframe);

const geofenceFaceMat = new THREE.MeshBasicMaterial({
  color: COLORS.red,
  transparent: true,
  opacity: 0.04,
  side: THREE.DoubleSide
});
const geofenceFaceMesh = new THREE.Mesh(geofenceGeo, geofenceFaceMat);
geofenceFaceMesh.position.set(0, 6, 0);
scene.add(geofenceFaceMesh);

// ==========================================
// 5. PROCEDURAL DETAILED WIREFRAME MODELS
// ==========================================

// Floating text billboarding tag generator
function createTextSprite(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(0, 0, 0, 0)';
  ctx.fillRect(0, 0, 512, 128);
  
  // Tactical frame backing
  ctx.fillStyle = 'rgba(11, 15, 25, 0.85)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  
  // Round rect drawing
  ctx.beginPath();
  const x=10, y=10, w=492, h=108, r=16;
  ctx.moveTo(x+r, y);
  ctx.lineTo(x+w-r, y);
  ctx.quadraticCurveTo(x+w, y, x+w, y+r);
  ctx.lineTo(x+w, y+h-r);
  ctx.quadraticCurveTo(x+w, y+h, x+w-r, y+h);
  ctx.lineTo(x+r, y+h);
  ctx.quadraticCurveTo(x, y+h, x, y+h-r);
  ctx.lineTo(x, y+r);
  ctx.quadraticCurveTo(x, y, x+r, y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  
  // Text format
  ctx.font = 'bold 28px "JetBrains Mono", monospace';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 64);
  
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(24, 6, 1);
  return sprite;
}

// Cyan Wireframe Jet Mesh
function buildJetMesh() {
  const group = new THREE.Group();
  const wireMat = new THREE.MeshBasicMaterial({ 
    color: COLORS.cyan, 
    wireframe: true 
  });
  
  // Fuselage body (Hexagonal cone)
  const fuselageGeo = new THREE.ConeGeometry(1.6, 11, 6);
  fuselageGeo.rotateX(Math.PI / 2);
  const fuselage = new THREE.Mesh(fuselageGeo, wireMat);
  group.add(fuselage);
  
  // Wing panels
  const wingGeo = new THREE.BoxGeometry(14, 0.2, 3);
  wingGeo.translate(0, 0, -1.5);
  const wing = new THREE.Mesh(wingGeo, wireMat);
  group.add(wing);
  
  // Tail fin
  const tailGeo = new THREE.BoxGeometry(0.2, 3.5, 2.2);
  tailGeo.translate(0, 1.75, -4);
  const tail = new THREE.Mesh(tailGeo, wireMat);
  group.add(tail);

  // Red/green wing navigation markers
  const ptLeft = new THREE.Mesh(new THREE.SphereGeometry(0.25, 4, 4), new THREE.MeshBasicMaterial({ color: COLORS.red }));
  ptLeft.position.set(-7, 0, -1.5);
  group.add(ptLeft);
  
  const ptRight = new THREE.Mesh(new THREE.SphereGeometry(0.25, 4, 4), new THREE.MeshBasicMaterial({ color: COLORS.green }));
  ptRight.position.set(7, 0, -1.5);
  group.add(ptRight);

  return group;
}

// Amber Wireframe Truck Mesh
function buildTruckMesh() {
  const group = new THREE.Group();
  const wireMat = new THREE.MeshBasicMaterial({ 
    color: COLORS.amber, 
    wireframe: true 
  });
  
  // Primary fire truck body chassis
  const bodyGeo = new THREE.BoxGeometry(3.5, 1.8, 8);
  const body = new THREE.Mesh(bodyGeo, wireMat);
  body.position.y = 1.1;
  group.add(body);
  
  // Cabin windshield
  const cabGeo = new THREE.BoxGeometry(3.2, 1.4, 3.2);
  const cab = new THREE.Mesh(cabGeo, wireMat);
  cab.position.set(0, 2.7, 1.8);
  group.add(cab);
  
  // Wireframe wheels
  const wheelGeo = new THREE.CylinderGeometry(0.9, 0.9, 0.8, 6);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheelMat = new THREE.MeshBasicMaterial({ color: COLORS.slate, wireframe: true });
  
  const w1 = new THREE.Mesh(wheelGeo, wheelMat);
  w1.position.set(-1.8, 0.9, 2.5);
  group.add(w1);
  
  const w2 = w1.clone();
  w2.position.x = 1.8;
  group.add(w2);
  
  const w3 = w1.clone();
  w3.position.z = -2.5;
  group.add(w3);
  
  const w4 = w2.clone();
  w4.position.z = -2.5;
  group.add(w4);
  
  // Red warning dome beacon light
  const beaconGeo = new THREE.SphereGeometry(0.3, 8, 8);
  const beaconMat = new THREE.MeshBasicMaterial({ color: COLORS.red });
  const beacon = new THREE.Mesh(beaconGeo, beaconMat);
  beacon.position.set(0, 3.5, 1.8);
  group.add(beacon);
  
  const sirenLight = new THREE.PointLight(COLORS.red, 4, 15);
  sirenLight.position.copy(beacon.position);
  group.add(sirenLight);
  group.userData.sirenLight = sirenLight;

  return group;
}

// Bounding box geometries used to flash red on critical CPA warning
const pBboxGeo = new THREE.BoxGeometry(16, 4.5, 13);
const pBboxMat = new THREE.LineBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0 });
const planeBbox = new THREE.LineSegments(new THREE.EdgesGeometry(pBboxGeo), pBboxMat);
scene.add(planeBbox);

const tBboxGeo = new THREE.BoxGeometry(4.5, 4.5, 9);
const tBboxMat = new THREE.LineBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0 });
const truckBbox = new THREE.LineSegments(new THREE.EdgesGeometry(tBboxGeo), tBboxMat);
scene.add(truckBbox);

// Instantiate models
const planeMesh = buildJetMesh();
scene.add(planeMesh);

const truckMesh = buildTruckMesh();
scene.add(truckMesh);

// Add 3D text billboards
const planeLabel = createTextSprite("AIRCRAFT ID: VT-AXB", "#00f0ff");
planeLabel.position.y = 8.5;
planeMesh.add(planeLabel);

const truckLabel = createTextSprite("VEHICLE ID: R-01", "#f59e0b");
truckLabel.position.y = 7.0;
truckMesh.add(truckLabel);

// Telemetry lines
const proxLineGeo = new THREE.BufferGeometry();
const proxLineMat = new THREE.LineBasicMaterial({ color: COLORS.green, linewidth: 3, transparent: true, opacity: 0.8 });
const proximityLine = new THREE.Line(proxLineGeo, proxLineMat);
scene.add(proximityLine);

const planeTrajGeo = new THREE.BufferGeometry();
const planeTrajMat = new THREE.LineBasicMaterial({ color: COLORS.cyan, linewidth: 2.5, transparent: true, opacity: 0.7 });
const planeTrajectoryLine = new THREE.Line(planeTrajGeo, planeTrajMat);
scene.add(planeTrajectoryLine);

const truckTrajGeo = new THREE.BufferGeometry();
const truckTrajMat = new THREE.LineBasicMaterial({ color: 0xfacc15, linewidth: 2.5, transparent: true, opacity: 0.7 });
const truckTrajectoryLine = new THREE.Line(truckTrajGeo, truckTrajMat);
scene.add(truckTrajectoryLine);

// ==========================================
// 6. SCENARIO PHYSICS ENGINE
// ==========================================

function updateSimulationPositions(t) {
  if (STATE.feedMode === 'SERIAL') return;
  if (STATE.activeScenario === 'D') {
    // Freeze all object movements
    STATE.plane.vel.set(0, 0, 0);
    STATE.truck.vel.set(0, 0, 0);
    return;
  }
  
  const p = STATE.plane;
  const tr = STATE.truck;
  
  switch (STATE.activeScenario) {
    case 'A': // Nominal Motion (Plane taxis 30 kts, Truck holds short stationary)
      // 30 knots is approx 15.4 m/s. Starts Z = 150m, moves South
      p.pos.set(0, 0, 150 - 15.4 * t);
      p.vel.set(0, 0, -15.4);
      p.heading = 180;
      
      // Truck holds short stationary at X=-150m, Y=-150m (ground plane, maps to Z in 3D)
      tr.pos.set(-150, 0, -150);
      tr.vel.set(0, 0, 0);
      tr.heading = 45;
      break;
      
    case 'B': // Collision Course (Plane 95 kts, Truck 45 km/h)
      // 95 kts = approx 49.0 m/s. Starts Z = 180m, crosses center Z=0 at t = 3.67s
      p.pos.set(0, 0, 180 - 49.0 * t);
      p.vel.set(0, 0, -49.0);
      p.heading = 180;
      
      // 45 km/h = approx 12.5 m/s. Starts X = -46m, crosses center X=0 at t = 3.67s
      tr.pos.set(-46 + 12.5 * t, 0, 0);
      tr.vel.set(12.5, 0, 0);
      tr.heading = 90;
      break;
      
    case 'C': // Geofence Breach (Stopped truck in active zone, plane approaches)
      // Truck drives East at 15 m/s. Starts X = -70m.
      // Crosses hold limit (-30m) at t = 2.67s. Stops at X = -10m at t = 4.0s.
      if (t < 4.0) {
        tr.pos.set(-70 + 15 * t, 0, 0);
        tr.vel.set(15, 0, 0);
        tr.heading = 90;
      } else {
        tr.pos.set(-10, 0, 0); // Stops dead inside geofence boundary!
        tr.vel.set(0, 0, 0);
        tr.heading = 90;
      }
      
      // Plane approaches from 800m away at 50 m/s
      p.pos.set(0, 0, 800 - 50.0 * t);
      p.vel.set(0, 0, -50.0);
      p.heading = 180;
      break;
  }
  
  // Future projected trajectory vector lines (5 seconds)
  p.trajectory = [
    p.pos.clone(),
    p.pos.clone().addScaledVector(p.vel, 5)
  ];
  tr.trajectory = [
    tr.pos.clone(),
    tr.pos.clone().addScaledVector(tr.vel, 5)
  ];
}

// CPA calculation formula
function calculateCPA(pos1, vel1, pos2, vel2) {
  const w0_x = pos1.x - pos2.x;
  const w0_y = pos1.y - pos2.y;
  const w0_z = pos1.z - pos2.z;
  
  const v_x = vel1.x - vel2.x;
  const v_y = vel1.y - vel2.y;
  const v_z = vel1.z - vel2.z;
  
  const v_sq = v_x*v_x + v_y*v_y + v_z*v_z;
  
  if (v_sq < 0.0001) {
    const dist = Math.sqrt(w0_x*w0_x + w0_y*w0_y + w0_z*w0_z);
    return { t_cpa: 0, d_cpa: dist };
  }
  
  const dot = w0_x*v_x + w0_y*v_y + w0_z*v_z;
  const t_cpa = -dot / v_sq;
  
  let d_cpa;
  if (t_cpa < 0) {
    d_cpa = Math.sqrt(w0_x*w0_x + w0_y*w0_y + w0_z*w0_z);
    return { t_cpa: 0, d_cpa: d_cpa };
  } else {
    const min_x = w0_x + v_x * t_cpa;
    const min_y = w0_y + v_y * t_cpa;
    const min_z = w0_z + v_z * t_cpa;
    d_cpa = Math.sqrt(min_x*min_x + min_y*min_y + min_z*min_z);
    return { t_cpa, d_cpa };
  }
}

function isInsideGeofence(pos) {
  return pos.x >= GEOFENCE.minX && pos.x <= GEOFENCE.maxX &&
         pos.z >= GEOFENCE.minZ && pos.z <= GEOFENCE.maxZ &&
         pos.y >= GEOFENCE.minY && pos.y <= GEOFENCE.maxY;
}

// ==========================================
// 7. WEB SERIAL TELEMETRY HANDLER
// ==========================================

let serialPort = null;
let serialReader = null;
let serialKeepReading = false;
let virtualSerialInterval = null;

const feedToggle = document.getElementById('feed-toggle');
const serialControls = document.getElementById('serial-controls');
const feedBadge = document.getElementById('feed-badge');
const baudSelect = document.getElementById('baud-select');
const serialConnectBtn = document.getElementById('serial-connect-btn');
const terminalFeed = document.getElementById('terminal-feed');
const baudIndicator = document.getElementById('baud-indicator');
const simSerialBox = document.getElementById('sim-serial-box');

feedToggle.addEventListener('change', (e) => {
  Audio.playClick();
  if (e.target.checked) {
    STATE.feedMode = 'SERIAL';
    feedBadge.textContent = "LIVE SERIAL";
    feedBadge.className = "text-[10px] text-cyanAccent bg-cyanAccent/10 border border-cyanAccent/20 px-1.5 py-0.5 rounded";
    serialControls.classList.remove('opacity-40', 'pointer-events-none');
    simSerialBox.classList.remove('hidden');
    appendTerminalLog("Feed mode set to SERIAL input.");
    appendTerminalLog("Click CONNECT PORT to select device at 115200 baud.");
    STATE.lastPulseReceived = Date.now();
  } else {
    disconnectSerial();
    stopEmulatedSerial();
    STATE.feedMode = 'INTERNAL';
    feedBadge.textContent = "INTERNAL SIM";
    feedBadge.className = "text-[10px] text-clearGreen bg-clearGreen/10 border border-clearGreen/20 px-1.5 py-0.5 rounded";
    serialControls.classList.add('opacity-40', 'pointer-events-none');
    simSerialBox.classList.add('hidden');
    appendTerminalLog("Feed mode set to INTERNAL simulator loop.");
    STATE.watchdogState = 'OK';
  }
});

function appendTerminalLog(msg) {
  const time = new Date().toLocaleTimeString();
  const div = document.createElement('div');
  div.innerHTML = `<span class="text-slate-600">[${time}]</span> <span class="text-slate-300">${msg}</span>`;
  terminalFeed.appendChild(div);
  terminalFeed.scrollTop = terminalFeed.scrollHeight;
}

serialConnectBtn.addEventListener('click', async () => {
  Audio.playClick();
  if (serialPort) {
    disconnectSerial();
  } else {
    await connectSerial();
  }
});

async function connectSerial() {
  if (!('serial' in navigator)) {
    alert("Web Serial API is not supported in this browser. Please use Chrome, Edge, or Opera. You can still use the virtual emulated serial console below!");
    return;
  }
  
  try {
    const baudRate = parseInt(baudSelect.value);
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate });
    
    serialKeepReading = true;
    serialConnectBtn.textContent = "DISCONNECT";
    serialConnectBtn.className = "w-full bg-hazardRed/10 border border-hazardRed/30 hover:bg-hazardRed/20 text-hazardRed py-1.5 px-3 rounded font-bold transition-all flex items-center justify-center space-x-1";
    baudIndicator.textContent = `CONNECTED @ ${baudRate} BAUD`;
    baudIndicator.className = "text-[8px] text-cyanAccent";
    
    appendTerminalLog(`Successfully connected to serial device at ${baudRate} baud.`);
    
    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = serialPort.readable.pipeTo(textDecoder.writable);
    const inputStream = textDecoder.readable;
    serialReader = inputStream.getReader();
    
    readSerialStream();
  } catch (err) {
    console.error("Serial Connection failed:", err);
    appendTerminalLog(`ERROR: Connection failed. ${err.message}`);
    disconnectSerial();
  }
}

async function readSerialStream() {
  let buffer = "";
  try {
    while (serialKeepReading && serialPort && serialPort.readable) {
      const { value, done } = await serialReader.read();
      if (done) break;
      if (value) {
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const cleanLine = line.trim();
          if (cleanLine) {
            parseAndProcessSerialData(cleanLine);
          }
        }
      }
    }
  } catch (err) {
    console.error("Serial stream read error:", err);
    appendTerminalLog(`STREAM ERROR: ${err.message}`);
  }
}

function disconnectSerial() {
  serialKeepReading = false;
  if (serialReader) {
    try {
      serialReader.cancel();
      serialReader.releaseLock();
    } catch (e) {}
    serialReader = null;
  }
  if (serialPort) {
    try {
      serialPort.close();
    } catch (e) {}
    serialPort = null;
  }
  
  serialConnectBtn.textContent = "CONNECT PORT";
  serialConnectBtn.className = "w-full bg-cyanAccent/10 border border-cyanAccent/30 hover:bg-cyanAccent/20 text-cyanAccent py-1.5 px-3 rounded font-bold transition-all flex items-center justify-center space-x-1";
  baudIndicator.textContent = "DISCONNECTED";
  baudIndicator.className = "text-[8px] text-slate-600";
  appendTerminalLog("Serial port closed.");
}

function parseAndProcessSerialData(dataString) {
  appendTerminalLog(`RX&gt; ${dataString}`);
  STATE.lastPulseReceived = Date.now();
  STATE.mcuPulseTicks++;
  document.getElementById('mcu-pulse-ticks').textContent = STATE.mcuPulseTicks;
  
  try {
    let packet = null;
    if (dataString.startsWith('{')) {
      packet = JSON.parse(dataString);
    }
    if (packet) {
      const obj = packet.type === 'plane' ? STATE.plane : STATE.truck;
      obj.pos.set(packet.x || 0, packet.y || 0, packet.z || 0);
      obj.vel.set(packet.vx || 0, packet.vy || 0, packet.vz || 0);
      
      if (obj.vel.lengthSq() > 0.01) {
        const angle = Math.atan2(obj.vel.x, obj.vel.z);
        let deg = Math.round(angle * (180 / Math.PI));
        if (deg < 0) deg += 360;
        obj.heading = deg;
      }
      
      obj.trajectory = [
        obj.pos.clone(),
        obj.pos.clone().addScaledVector(obj.vel, 5)
      ];
    }
  } catch (e) {
    appendTerminalLog(`PARSE ERR: Could not decode JSON packet.`);
  }
}

// Emulator console controls
document.getElementById('sim-serial-nominal').addEventListener('click', () => {
  Audio.playClick();
  startEmulatedSerial('nominal');
});
document.getElementById('sim-serial-incursion').addEventListener('click', () => {
  Audio.playClick();
  startEmulatedSerial('incursion');
});
document.getElementById('sim-serial-clear').addEventListener('click', () => {
  Audio.playClick();
  stopEmulatedSerial();
});

function stopEmulatedSerial() {
  if (virtualSerialInterval) {
    clearInterval(virtualSerialInterval);
    virtualSerialInterval = null;
  }
  appendTerminalLog("Telemetry emulator stopped.");
}

function startEmulatedSerial(mode) {
  stopEmulatedSerial();
  appendTerminalLog(`Starting virtual ESP32 device stream [${mode.toUpperCase()} MODE] @ 2.0Hz...`);
  
  let ticks = 0;
  virtualSerialInterval = setInterval(() => {
    ticks++;
    const t = (ticks % 100) / 10;
    let planePacket, truckPacket;
    
    if (mode === 'nominal') {
      planePacket = {
        type: "plane",
        x: 0,
        y: 0,
        z: parseFloat((150 - 15.4 * t).toFixed(2)),
        vx: 0,
        vy: 0,
        vz: -15.4
      };
      truckPacket = {
        type: "truck",
        x: -150,
        y: 0,
        z: -150,
        vx: 0,
        vy: 0,
        vz: 0
      };
    } else {
      planePacket = {
        type: "plane",
        x: 0,
        y: 0,
        z: parseFloat((180 - 49.0 * t).toFixed(2)),
        vx: 0,
        vy: 0,
        vz: -49.0
      };
      truckPacket = {
        type: "truck",
        x: parseFloat((-46 + 12.5 * t).toFixed(2)),
        y: 0,
        z: 0,
        vx: 12.5,
        vy: 0,
        vz: 0
      };
    }
    
    parseAndProcessSerialData(JSON.stringify(planePacket));
    setTimeout(() => {
      parseAndProcessSerialData(JSON.stringify(truckPacket));
    }, 250);
    
  }, 500);
}

// ==========================================
// 8. HUD & UI RENDER INTEGRATION
// ==========================================

const hudClock = document.getElementById('hud-clock');
const scrollingTicker = document.getElementById('scrolling-ticker');

const valDistance = document.getElementById('val-distance');
const valCpaDist = document.getElementById('val-cpa-dist');
const valCpaTime = document.getElementById('val-cpa-time');
const valRisk = document.getElementById('val-risk');
const statusCard = document.getElementById('status-card');
const statusText = document.getElementById('status-text');
const statusDescription = document.getElementById('status-description');
const alarmStrobe = document.getElementById('alarm-strobe');

// Coordinates boxes
const pX = document.getElementById('plane-pos-x');
const pY = document.getElementById('plane-pos-y');
const pZ = document.getElementById('plane-pos-z');
const pVx = document.getElementById('plane-vel-x');
const pVy = document.getElementById('plane-vel-y');
const pHeading = document.getElementById('plane-heading');

const tX = document.getElementById('truck-pos-x');
const tY = document.getElementById('truck-pos-y');
const tZ = document.getElementById('truck-pos-z');
const tVx = document.getElementById('truck-vel-x');
const tVy = document.getElementById('truck-vel-y');
const tHeading = document.getElementById('truck-heading');

const alertBanner = document.getElementById('hud-alert-banner');
const geofenceBanner = document.getElementById('hud-geofence-banner');

const watchdogPulse = document.getElementById('watchdog-pulse');
const watchdogMissed = document.getElementById('watchdog-missed');

function updateDashboardUI(cpaData, pInGeofence, truckInActiveBbox) {
  const d = STATE.distance;
  const p = STATE.plane;
  const tr = STATE.truck;
  
  // Format coordinate values
  pX.textContent = p.pos.x.toFixed(1);
  pY.textContent = p.pos.z.toFixed(1); // Z is the Y plane axis
  pZ.textContent = p.pos.y.toFixed(1);
  pVx.textContent = Math.abs(p.vel.z).toFixed(1); // report absolute scalar values
  pVy.textContent = Math.abs(p.vel.x).toFixed(1);
  pHeading.textContent = `${p.heading}°`;
  
  tX.textContent = tr.pos.x.toFixed(1);
  tY.textContent = tr.pos.z.toFixed(1);
  tZ.textContent = tr.pos.y.toFixed(1);
  tVx.textContent = Math.abs(tr.vel.x).toFixed(1);
  tVy.textContent = Math.abs(tr.vel.z).toFixed(1);
  tHeading.textContent = `${tr.heading}°`;
  
  valDistance.textContent = `${d.toFixed(1)} m`;
  valCpaDist.textContent = `${cpaData.d_cpa.toFixed(1)} m`;
  valCpaTime.textContent = cpaData.t_cpa > 0.01 ? `${cpaData.t_cpa.toFixed(1)}s` : '--';
  
  let status = 'NOMINAL';
  let desc = 'ALL VECTORS CLEAR OF ACTIVE RUNWAYS';
  let cardClass = 'border-clearGreen shadow-glow-green';
  let textClass = 'text-clearGreen glow-text-green';
  let badgeClass = 'text-clearGreen bg-clearGreen/10 border-clearGreen/20';
  let strobeClass = '';
  
  if (STATE.watchdogState === 'TIMEOUT') {
    status = 'SYSTEM DEGRADED';
    desc = 'HARDWARE FALLBACK // telemetry timeout watchdog active';
    cardClass = 'border-warnAmber shadow-glow-purple hud-card-purple-amber';
    textClass = 'text-purple-400 glow-text-purple-amber';
    badgeClass = 'text-purple-400 bg-purple-500/10 border-purple-500/20';
    strobeClass = 'active-degraded';
    STATE.riskLevel = 'DEGRADED';
  } else if (STATE.activeScenario === 'C' && truckInActiveBbox) {
    status = 'GEOFENCE BREACH';
    desc = 'STATIONARY HAZARD INSIDE ACTIVE ZONE';
    cardClass = 'border-hazardRed shadow-glow-red hud-card-red';
    textClass = 'text-hazardRed glow-text-red';
    badgeClass = 'text-hazardRed bg-hazardRed/10 border-hazardRed/20';
    strobeClass = 'active-geofence';
    STATE.riskLevel = 'BREACH';
  } else if (cpaData.d_cpa < 30 && cpaData.t_cpa < 5) {
    status = 'CONFLICT WARNING';
    desc = 'CPA BREACH // Collision trajectory detected';
    cardClass = 'border-hazardRed shadow-glow-red hud-card-red';
    textClass = 'text-hazardRed glow-text-red';
    badgeClass = 'text-hazardRed bg-hazardRed/10 border-hazardRed/20';
    strobeClass = 'active-critical';
    STATE.riskLevel = 'CRITICAL';
  } else if (d < 100 || cpaData.d_cpa < 55) {
    status = 'TRAFFIC WARNING';
    desc = 'PROXIMITY THRESHOLD REACHED; MONITOR TRAJECTORY';
    cardClass = 'border-warnAmber shadow-glow-amber hud-card-amber';
    textClass = 'text-warnAmber glow-text-amber';
    badgeClass = 'text-warnAmber bg-warnAmber/10 border-warnAmber/20';
    STATE.riskLevel = 'WARNING';
  } else {
    STATE.riskLevel = 'SAFE';
  }
  
  statusCard.className = `glass-panel p-4 flex flex-col items-center justify-center border-l-4 ${cardClass} text-center transition-all duration-300`;
  statusText.textContent = status;
  statusText.className = `text-2xl font-black tracking-tighter ${textClass} mt-1 uppercase`;
  statusDescription.textContent = desc;
  
  valRisk.textContent = status;
  valRisk.className = `text-xs font-bold tracking-tight uppercase px-2 py-0.5 rounded w-max border ${badgeClass} mt-1`;
  
  alarmStrobe.className = `pointer-events-none absolute inset-0 z-30 transition-all duration-75 ${strobeClass}`;
  
  // Show banners
  if (STATE.riskLevel === 'CRITICAL') {
    alertBanner.classList.remove('hidden');
    geofenceBanner.classList.add('hidden');
  } else if (STATE.riskLevel === 'BREACH') {
    geofenceBanner.classList.remove('hidden');
    alertBanner.classList.add('hidden');
  } else {
    alertBanner.classList.add('hidden');
    geofenceBanner.classList.add('hidden');
  }

  // Adjust model wireframe bounding box glows
  if (STATE.riskLevel === 'CRITICAL') {
    planeBbox.material.opacity = 0.5 + Math.sin(performance.now() * 0.015) * 0.5;
    truckBbox.material.opacity = 0.5 + Math.sin(performance.now() * 0.015) * 0.5;
  } else {
    planeBbox.material.opacity = 0;
    truckBbox.material.opacity = 0;
  }
}

function render(now) {
  if (!STATE.lastFrameTime) STATE.lastFrameTime = now;
  let delta = (now - STATE.lastFrameTime) / 1000;
  STATE.lastFrameTime = now;
  
  if (delta > 0.1) delta = 0.1;
  
  const timeStr = new Date().toLocaleTimeString('en-US', { hour12: false });
  const ms = String(Math.floor(performance.now() % 1000)).padStart(3, '0');
  hudClock.textContent = `${timeStr}.${ms}`;
  
  // Watchdog Keepalive handling
  if (STATE.feedMode === 'SERIAL') {
    const msSinceLastPulse = Date.now() - STATE.lastPulseReceived;
    if (msSinceLastPulse > 500) {
      if (STATE.watchdogState === 'OK') {
        STATE.watchdogState = 'TIMEOUT';
        Audio.playWatchdogError();
        appendTerminalLog("WATCHDOG: HEARTBEAT LOST (500ms Timeout)");
      }
      watchdogPulse.classList.add('hidden');
      watchdogMissed.classList.remove('hidden');
      watchdogMissed.textContent = "HEARTBEAT LOST (500ms Timeout)";
    } else {
      if (STATE.watchdogState === 'TIMEOUT') {
        STATE.watchdogState = 'OK';
        appendTerminalLog("Telemetry recovered successfully.");
      }
      watchdogPulse.classList.remove('hidden');
      watchdogMissed.classList.add('hidden');
      watchdogPulse.textContent = `OK (${msSinceLastPulse}ms)`;
    }
  } else {
    if (STATE.activeScenario === 'D') {
      STATE.watchdogState = 'TIMEOUT';
      watchdogPulse.classList.add('hidden');
      watchdogMissed.classList.remove('hidden');
      watchdogMissed.textContent = "HEARTBEAT LOST (500ms Timeout)";
    } else {
      STATE.watchdogState = 'OK';
      watchdogPulse.classList.remove('hidden');
      watchdogMissed.classList.add('hidden');
      if (Math.floor(STATE.simTime * 2) % 2 === 0) {
        watchdogPulse.textContent = "OK (500ms OK)";
      }
    }
  }
  
  Audio.update(now);
  
  if (STATE.isPlaying && STATE.feedMode === 'INTERNAL' && STATE.activeScenario !== 'D') {
    STATE.simTime += delta;
    if (STATE.simTime > STATE.maxSimTime) {
      STATE.simTime = 0;
    }
    const progressPct = Math.min(100, Math.round((STATE.simTime / STATE.maxSimTime) * 100));
    document.getElementById('sim-progress-pct').textContent = `${progressPct}%`;
  }
  
  updateSimulationPositions(STATE.simTime);
  
  // Set positions
  planeMesh.position.copy(STATE.plane.pos);
  planeMesh.rotation.y = -(STATE.plane.heading * Math.PI / 180);
  planeBbox.position.copy(STATE.plane.pos);
  planeBbox.rotation.y = planeMesh.rotation.y;
  
  truckMesh.position.copy(STATE.truck.pos);
  truckMesh.rotation.y = -(STATE.truck.heading * Math.PI / 180);
  truckBbox.position.copy(STATE.truck.pos);
  truckBbox.rotation.y = truckMesh.rotation.y;
  
  if (truckMesh.userData.sirenLight) {
    const flashFreq = STATE.riskLevel === 'CRITICAL' || STATE.riskLevel === 'BREACH' ? 18 : 3;
    truckMesh.userData.sirenLight.intensity = Math.sin(now * 0.0015 * Math.PI * flashFreq) > 0 ? 6 : 0;
  }
  
  STATE.distance = STATE.plane.pos.distanceTo(STATE.truck.pos);
  const cpaData = calculateCPA(
    STATE.plane.pos, STATE.plane.vel,
    STATE.truck.pos, STATE.truck.vel
  );
  STATE.cpa = cpaData;
  
  // Geofence active intersection boundaries check
  const planeInGeofence = isInsideGeofence(STATE.plane.pos);
  const truckInGeofence = isInsideGeofence(STATE.truck.pos);
  
  updateDashboardUI(cpaData, planeInGeofence, truckInGeofence);
  
  // Update prox connecting lines
  const positions = new Float32Array([
    STATE.plane.pos.x, STATE.plane.pos.y + 1, STATE.plane.pos.z,
    STATE.truck.pos.x, STATE.truck.pos.y + 1, STATE.truck.pos.z
  ]);
  proximityLine.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  proximityLine.geometry.computeBoundingBox();
  proximityLine.geometry.computeBoundingSphere();
  
  if (STATE.riskLevel === 'CRITICAL' || STATE.riskLevel === 'BREACH') {
    proximityLine.material.color.setHex(COLORS.red);
    proximityLine.material.opacity = Math.sin(now * 0.015) > 0 ? 0.95 : 0.05;
  } else if (STATE.riskLevel === 'WARNING') {
    proximityLine.material.color.setHex(COLORS.amber);
    proximityLine.material.opacity = 0.8;
  } else {
    proximityLine.material.color.setHex(COLORS.green);
    proximityLine.material.opacity = 0.35;
  }
  
  // Future projected vectors
  if (STATE.plane.trajectory.length === 2) {
    const pTrajPos = new Float32Array([
      STATE.plane.trajectory[0].x, STATE.plane.trajectory[0].y + 0.1, STATE.plane.trajectory[0].z,
      STATE.plane.trajectory[1].x, STATE.plane.trajectory[1].y + 0.1, STATE.plane.trajectory[1].z
    ]);
    planeTrajectoryLine.geometry.setAttribute('position', new THREE.BufferAttribute(pTrajPos, 3));
  }
  if (STATE.truck.trajectory.length === 2) {
    const tTrajPos = new Float32Array([
      STATE.truck.trajectory[0].x, STATE.truck.trajectory[0].y + 0.1, STATE.truck.trajectory[0].z,
      STATE.truck.trajectory[1].x, STATE.truck.trajectory[1].y + 0.1, STATE.truck.trajectory[1].z
    ]);
    truckTrajectoryLine.geometry.setAttribute('position', new THREE.BufferAttribute(tTrajPos, 3));
  }
  
  const fencePulseSpeed = STATE.riskLevel === 'BREACH' || STATE.riskLevel === 'CRITICAL' ? 12 : 3;
  geofenceFaceMat.opacity = 0.03 + Math.abs(Math.sin(now * 0.001 * fencePulseSpeed)) * 0.08;
  if (STATE.riskLevel === 'BREACH' || STATE.riskLevel === 'CRITICAL') {
    geofenceLineMat.color.setHex(COLORS.red);
    geofenceFaceMat.color.setHex(COLORS.red);
  } else {
    geofenceLineMat.color.setHex(0xef4444);
    geofenceFaceMat.color.setHex(0xef4444);
  }
  
  updateCustomCameraView();
  resizeRendererToDisplaySize();
  controls.update();
  renderer.render(scene, camera);
  
  requestAnimationFrame(render);
}

requestAnimationFrame(render);

// ==========================================
// 9. CONTROLS INTERFACE & BINDINGS
// ==========================================

const playPauseBtn = document.getElementById('sim-play-pause-btn');
const playPauseText = document.getElementById('play-pause-text');

playPauseBtn.addEventListener('click', () => {
  Audio.playClick();
  STATE.isPlaying = !STATE.isPlaying;
  playPauseText.textContent = STATE.isPlaying ? "PAUSE" : "PLAY";
  appendTerminalLog(`Simulation loop ${STATE.isPlaying ? 'resumed' : 'paused'}.`);
});

let currentCameraMode = 'ORBIT';

const camResetBtn = document.getElementById('cam-reset-btn');
const camTopBtn = document.getElementById('cam-top-btn');
const camChaseBtn = document.getElementById('cam-chase-btn');

function resetActiveCameraButtons() {
  camResetBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-slate-500';
  camTopBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-slate-500';
  camChaseBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-slate-500';
}

camResetBtn.addEventListener('click', () => {
  Audio.playClick();
  currentCameraMode = 'ORBIT';
  resetActiveCameraButtons();
  camResetBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-cyanAccent';
  controls.enabled = true;
  camera.position.set(-200, 110, 240);
  controls.target.set(0, 0, 0);
  appendTerminalLog("Orbit View perspective camera restored.");
});

camTopBtn.addEventListener('click', () => {
  Audio.playClick();
  currentCameraMode = 'TOPDOWN';
  resetActiveCameraButtons();
  camTopBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-cyanAccent';
  controls.enabled = false;
  camera.position.set(0, 320, 0.1);
  camera.lookAt(0, 0, 0);
  appendTerminalLog("ATC 2D overhead camera layout active.");
});

camChaseBtn.addEventListener('click', () => {
  Audio.playClick();
  currentCameraMode = 'CHASE';
  resetActiveCameraButtons();
  camChaseBtn.querySelector('span:first-child').className = 'w-1.5 h-1.5 rounded-full bg-cyanAccent';
  controls.enabled = false;
  appendTerminalLog("Jet follow chase camera mode active.");
});

function updateCustomCameraView() {
  if (currentCameraMode === 'CHASE') {
    const pPos = STATE.plane.pos;
    const pVel = STATE.plane.vel;
    
    let direction = new THREE.Vector3(0, 0, 1);
    if (pVel.lengthSq() > 0.01) {
      direction.copy(pVel).normalize();
    }
    
    const camOffset = direction.clone().multiplyScalar(-65);
    camOffset.y += 20;
    
    camera.position.copy(pPos).add(camOffset);
    camera.lookAt(pPos.x, pPos.y + 4, pPos.z);
  }
}

const scenarioBtns = {
  'A': document.getElementById('scenario-a-btn'),
  'B': document.getElementById('scenario-b-btn'),
  'C': document.getElementById('scenario-c-btn'),
  'D': document.getElementById('scenario-d-btn')
};

function selectScenario(scenCode) {
  Audio.playClick();
  STATE.activeScenario = scenCode;
  STATE.simTime = 0;
  
  Object.keys(scenarioBtns).forEach(k => {
    scenarioBtns[k].classList.remove('active', 'border-cyanAccent/50', 'bg-cyanAccent/5');
    scenarioBtns[k].classList.add('border-slate-700/50', 'bg-slate-800/20');
    scenarioBtns[k].querySelector('.indicator-dot').className = 'indicator-dot w-2 h-2 rounded-full bg-slate-600';
  });
  
  const btn = scenarioBtns[scenCode];
  btn.classList.add('active', 'border-cyanAccent/50', 'bg-cyanAccent/5');
  btn.classList.remove('border-slate-700/50', 'bg-slate-800/20');
  
  if (scenCode === 'A') {
    btn.querySelector('.indicator-dot').className = 'indicator-dot w-2 h-2 rounded-full bg-clearGreen shadow-glow-green';
    scrollingTicker.textContent = "SYSTEM NOMINAL // Runway intersections clear of aircraft and vehicles.";
  } else if (scenCode === 'B') {
    btn.querySelector('.indicator-dot').className = 'indicator-dot w-2 h-2 rounded-full bg-hazardRed shadow-glow-red';
    scrollingTicker.textContent = "CPA CONFLICT ALERT // Jet VT-AXB and Fire Truck R-01 crossing path collision conflict.";
  } else if (scenCode === 'C') {
    btn.querySelector('.indicator-dot').className = 'indicator-dot w-2 h-2 rounded-full bg-hazardRed shadow-glow-red';
    scrollingTicker.textContent = "DYNAMIC GEOFENCE BREACH // Stationary fire truck inside active zone while aircraft approaches.";
  } else if (scenCode === 'D') {
    btn.querySelector('.indicator-dot').className = 'indicator-dot w-2 h-2 rounded-full bg-purple-500 shadow-glow-purple';
    scrollingTicker.textContent = "SYSTEM DEGRADED // Watchdog heartbeat timeout triggered hardware fallback state.";
  }
  
  appendTerminalLog(`Active simulator state: Scenario ${scenCode} selected.`);
}

Object.keys(scenarioBtns).forEach(k => {
  scenarioBtns[k].addEventListener('click', () => selectScenario(k));
});

// Audio controls
const audioToggleBtn = document.getElementById('audio-toggle-btn');
const audioIcon = document.getElementById('audio-icon');
const audioStatusTxt = document.getElementById('audio-status-txt');

audioToggleBtn.addEventListener('click', () => {
  Audio.init();
  const isMuted = Audio.toggleMute();
  if (isMuted) {
    audioIcon.textContent = "🔇";
    audioStatusTxt.textContent = "AUDIO: OFF";
  } else {
    Audio.playClick();
    audioIcon.textContent = "🔊";
    audioStatusTxt.textContent = "AUDIO: ON";
  }
});

// Handle window resizing to container dimensions
window.addEventListener('resize', () => {
  resizeRendererToDisplaySize();
});
function resizeRendererToDisplaySize() {
  const width = canvasContainer.clientWidth;
  const height = canvasContainer.clientHeight;
  const needResize = canvas.width !== width || canvas.height !== height;
  if (needResize) {
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
}
resizeRendererToDisplaySize();
