import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { TimeGearsSoundEngine } from '../audio/SoundEngine';
import { BR_RATCHET_PROFILE_360 } from '../data/ratchetProfile';

interface TimeGearsViewportProps {
  rpm: number;
  soundEngine: TimeGearsSoundEngine;
}

interface BellParticle {
  mesh: THREE.Object3D;
  x: number;
  y: number;
  vx: number;
  vy: number;
  zBase: number;
}

/**
 * Generates a subtle tileable micro-grain bump texture for bead-blasted satin
 * plastic / frosted acrylic or brushed metal surfaces.
 */
function createMicroGrainTexture(
  size: number,
  mode: 'satin' | 'brushed'
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  if (mode === 'satin') {
    for (let i = 0; i < data.length; i += 4) {
      const v = 116 + Math.floor(Math.random() * 24);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  } else {
    // Fine horizontal brushed-metal streaks
    for (let y = 0; y < size; y++) {
      const rowBase = 110 + Math.floor(Math.random() * 36);
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const v = Math.max(0, Math.min(255, rowBase + Math.floor((Math.random() - 0.5) * 14)));
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(mode === 'satin' ? 6 : 4, mode === 'satin' ? 6 : 4);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates an ultra-soft neutral radial contact-occlusion texture tucked directly
 * under the baseplate (no harsh directional gear shadows on the ground).
 */
function createSoftBaseOcclusionTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 122);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.14)');
  grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.06)');
  grad.addColorStop(0.78, 'rgba(0, 0, 0, 0.015)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-contrast monochrome studio reflection dome (KeyShot-style):
 * darker studio walls + crisp bright softbox strips + deep black negative-fill
 * cards so silky white polymer, frosted acrylic, glass, and chrome develop rich
 * photographic gradients and sharp specular highlights.
 */
function createMonochromeStudioEnvironment(
  renderer: THREE.WebGLRenderer
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x5c5c5e);

  const addPanel = (
    color: number,
    intensity: number,
    size: [number, number],
    pos: [number, number, number],
    lookAt: [number, number, number] = [0, 0, 0]
  ) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size[0], size[1]), mat);
    mesh.position.set(...pos);
    mesh.lookAt(...lookAt);
    envScene.add(mesh);
  };

  // Sharp bright overhead studio softbox strip (silky specular sheen on top rims & drum)
  addPanel(0xffffff, 4.2, [8.5, 2.8], [-1.2, 6.2, 1.8]);
  // Upper-left raking key diffuser (matches reference photograph light sweep)
  addPanel(0xffffff, 3.6, [4.6, 5.2], [-5.8, 3.0, 3.2]);
  // Crisp right-back edge rim strip (sculpts gear teeth & frosted bevels)
  addPanel(0xfafafa, 3.0, [2.6, 7.5], [6.0, 1.8, -2.5]);
  // Clean back crown strip
  addPanel(0xffffff, 2.6, [7.5, 2.2], [0, 3.2, -6.2]);

  // Deep black negative-fill baffles (essential for realistic metallic & glossy depth!)
  addPanel(0x060607, 1.0, [3.8, 8.0], [3.6, 0.2, 4.4]);
  addPanel(0x0a0a0c, 1.0, [3.2, 8.0], [-4.2, -0.5, -3.4]);
  addPanel(0x121214, 1.0, [9.5, 3.5], [0, -5.2, 0]);

  const envRT = pmrem.fromScene(envScene, 0.03);
  envScene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  pmrem.dispose();
  return envRT;
}

export const TimeGearsViewport: React.FC<TimeGearsViewportProps> = ({
  rpm,
  soundEngine,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  const rpmRef = useRef(rpm);
  rpmRef.current = rpm;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xffffff);

    const width = container.clientWidth || 740;
    const height = container.clientHeight || 760;

    // Compute camera distance that always fits full width & height of sculpture cleanly
    const computeFitDist = (w: number, h: number) => {
      const aspect = Math.max(0.45, w / Math.max(1, h));
      const tanHalfV = Math.tan(THREE.MathUtils.degToRad(30 / 2));
      const distV = 0.22 / tanHalfV;
      const distH = 0.205 / (tanHalfV * aspect);
      return Math.max(distV, distH);
    };

    const camera = new THREE.PerspectiveCamera(30, width / height, 0.01, 20);
    camera.position.set(0, 0.19, computeFitDist(width, height));

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96;
    // Enable crisp high-res SELF-SHADOWS on the sculpture only (no ground shadow catcher!)
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // High-contrast monochrome KeyShot-style studio reflection dome
    const envRT = createMonochromeStudioEnvironment(renderer);
    scene.environment = envRT.texture;

    // Procedural micro-textures for satin polymer, frosted polycarbonate, and brushed metal
    const satinBump = createMicroGrainTexture(256, 'satin');
    const brushedBump = createMicroGrainTexture(256, 'brushed');
    const baseAoTex = createSoftBaseOcclusionTexture();

    // ==================== SCULPTURAL MONOCHROME STUDIO LIGHTING ====================
    // Low hemisphere ambient fill so recessed cavities, gear roots & shadow sides hold real 3D depth
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x48484c, 0.28);
    scene.add(hemiLight);

    // Primary raking upper-left key light with tight-frustum self-shadowing (zero ground shadow!)
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(-0.95, 1.35, 0.65);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.4;
    keyLight.shadow.camera.far = 3.2;
    const sBox = 0.25; // Tight 0.50m frustum -> ~0.24mm per shadow texel!
    keyLight.shadow.camera.left = -sBox;
    keyLight.shadow.camera.right = sBox;
    keyLight.shadow.camera.top = sBox;
    keyLight.shadow.camera.bottom = -sBox;
    keyLight.target.position.set(0, 0.19, 0);
    keyLight.shadow.bias = -0.00025;
    keyLight.shadow.normalBias = 0.0018;
    keyLight.shadow.radius = 5;
    scene.add(keyLight);
    scene.add(keyLight.target);

    // Nearby physical studio softbox spotlight creates natural light-to-shadow gradient across flat planes
    const softboxSpot = new THREE.SpotLight(0xffffff, 2.4, 2.2, Math.PI * 0.32, 0.85, 1.6);
    softboxSpot.position.set(-0.42, 0.62, 0.52);
    softboxSpot.target.position.set(0.02, 0.18, 0);
    scene.add(softboxSpot);
    scene.add(softboxSpot.target);

    // Crisp right-back grazing rim light (carves luminous edge highlights on teeth & bevels)
    const rimLight = new THREE.DirectionalLight(0xfcfbfa, 1.3);
    rimLight.position.set(1.25, 0.85, -0.85);
    scene.add(rimLight);

    // Restrained right-front fill so the shadow side keeps rich modeling without going flat
    const fillLight = new THREE.DirectionalLight(0xf2f2f2, 0.26);
    fillLight.position.set(1.1, 0.2, 0.85);
    scene.add(fillLight);

    // Gentle under-bounce to keep lower gear teeth readable
    const bounceLight = new THREE.DirectionalLight(0xeaeaea, 0.24);
    bounceLight.position.set(0, -1.0, 0.4);
    scene.add(bounceLight);

    // Subtle soft ambient-occlusion contact halo directly under the rectangular baseplate only
    const baseHalo = new THREE.Mesh(
      new THREE.PlaneGeometry(0.24, 0.15),
      new THREE.MeshBasicMaterial({
        map: baseAoTex,
        transparent: true,
        depthWrite: false,
      })
    );
    baseHalo.rotation.x = -Math.PI / 2;
    baseHalo.position.set(0, 0.0005, -0.012);
    scene.add(baseHalo);

    // Pure horizontal 360° Z-axis turntable orbit (Three.js vertical axis = Y)
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.19, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.enableZoom = false;
    controls.enablePan = false;
    controls.minPolarAngle = Math.PI / 2;
    controls.maxPolarAngle = Math.PI / 2;
    controls.rotateSpeed = 0.85;
    controls.update();

    // Rigged kinetic assemblies
    let centerGear: THREE.Object3D | null = null;
    let tlGear: THREE.Object3D | null = null;
    let trGear: THREE.Object3D | null = null;
    let trPendulum: THREE.Object3D | null = null;
    let blGear: THREE.Object3D | null = null;
    let brGear: THREE.Object3D | null = null;
    let blBall: THREE.Object3D | null = null;
    let brStriker: THREE.Object3D | null = null;
    let trPlate: THREE.Object3D | null = null;
    const bellParticles: BellParticle[] = [];

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    let disposed = false;

    gltfLoader.load(
      '/models/time_gears.glb',
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;

        // ==================== HIGH-DEPTH MONOCHROME PBR MATERIALS ====================
        // Silky semi-gloss porcelain-white ABS/polymer (bright lit sheen + sculpted shadowed valleys)
        const matWhite = new THREE.MeshPhysicalMaterial({
          color: 0xf0f0ee,
          roughness: 0.24,
          metalness: 0.02,
          bumpMap: satinBump,
          bumpScale: 0.00018,
          clearcoat: 0.72,
          clearcoatRoughness: 0.14,
          envMapIntensity: 1.15,
        });

        // Airy light-smoke frosted polycarbonate X-frame with crisp bevel sheen
        const matFrosted = new THREE.MeshPhysicalMaterial({
          color: 0xb2b3b6,
          roughness: 0.34,
          metalness: 0.0,
          transmission: 0.62,
          thickness: 0.022,
          ior: 1.49,
          attenuationColor: new THREE.Color(0x88898b),
          attenuationDistance: 0.085,
          transparent: true,
          opacity: 0.72,
          bumpMap: satinBump,
          bumpScale: 0.00024,
          clearcoat: 0.24,
          clearcoatRoughness: 0.28,
          envMapIntensity: 1.28,
        });

        // Crystal-clear optical glass with crisp studio softbox reflection streaks
        const matGlass = new THREE.MeshPhysicalMaterial({
          color: 0xf4f4f4,
          roughness: 0.04,
          metalness: 0.0,
          transmission: 0.92,
          thickness: 0.009,
          ior: 1.52,
          attenuationColor: new THREE.Color(0xd2d3d5),
          attenuationDistance: 0.22,
          transparent: true,
          opacity: 0.32,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          envMapIntensity: 1.85,
          depthWrite: false,
        });

        // Machined dark brushed stainless steel (bearings, motor, striking plate, spring wire)
        const matMetal = new THREE.MeshStandardMaterial({
          color: 0x6b6d71,
          roughness: 0.2,
          metalness: 0.96,
          bumpMap: brushedBump,
          bumpScale: 0.00055,
          envMapIntensity: 1.8,
        });

        // Mirror-polished surgical chrome ball bearings (12 stirring balls, tube ball, ratchet bells)
        const matChrome = new THREE.MeshStandardMaterial({
          color: 0xe6e6e6,
          roughness: 0.05,
          metalness: 1.0,
          envMapIntensity: 2.15,
        });

        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            const origName = (obj.material as THREE.Material)?.name || '';

            if (origName.includes('Frosted')) {
              obj.material = matFrosted;
              obj.castShadow = false;
              obj.receiveShadow = true;
              obj.renderOrder = 2;
            } else if (origName.includes('Glass')) {
              obj.material = matGlass;
              obj.castShadow = false;
              obj.receiveShadow = false;
              obj.renderOrder = 3;
            } else if (origName.includes('Chrome')) {
              obj.material = matChrome;
              obj.castShadow = true;
              obj.receiveShadow = true;
            } else if (origName.includes('BrushedMetal')) {
              obj.material = matMetal;
              obj.castShadow = true;
              obj.receiveShadow = true;
            } else {
              obj.material = matWhite;
              obj.castShadow = true;
              obj.receiveShadow = true;
            }
          }
        });

        scene.add(root);

        centerGear = root.getObjectByName('CenterGear') || null;
        tlGear = root.getObjectByName('TL_GearGroup') || null;
        trGear = root.getObjectByName('TR_GearGroup') || null;
        trPendulum = root.getObjectByName('TR_PendulumPivot') || null;
        blGear = root.getObjectByName('BL_GearGroup') || null;
        brGear = root.getObjectByName('BR_GearGroup') || null;
        blBall = root.getObjectByName('BL_TubeBall') || null;
        brStriker = root.getObjectByName('BR_BellStrikerPivot') || null;
        trPlate = root.getObjectByName('TR_MetalPlate') || null;

        for (let i = 1; i <= 12; i++) {
          const b = root.getObjectByName(`TL_Bell_${String(i).padStart(2, '0')}`);
          if (b) {
            bellParticles.push({
              mesh: b,
              x: b.position.x,
              y: b.position.y,
              vx: 0,
              vy: 0,
              zBase: b.position.z,
            });
          }
        }

        setLoaded(true);
      },
      undefined,
      (err) => {
        console.error('GLB Load Error:', err);
      }
    );

    // Kinematic state
    let centerAngle = 0;
    let cornerAngle = 0;
    let smoothSpeed = 0;
    const GEAR_RATIO = 36 / 64;

    // Top-Right hinged striker pendulum (Newtonian gravity + arm stop + hard metal plate collision)
    const REST_REL_ANGLE = 2.475; // +141.8 deg exact folded rest angle against arm (发声1.232)
    const L1 = 0.04672; // TR shaft -> outer hinge pin
    const L2 = 0.0246;  // outer hinge pin -> metal ring center
    // Exact angled metal plate (物件_45) segment relative to TR shaft
    const PLATE_AX = 0.0066;
    const PLATE_AY = -0.0773;
    const PLATE_BX = 0.0158;
    const PLATE_BY = -0.0608;
    const PLATE_MIN_DIST = 0.0098;
    let pendPhi = REST_REL_ANGLE;
    let pendOmega = 0;
    let plateHitCooldown = 0;
    let plateVibration = 0;

    let ballX = 0.074;
    let ballVel = 0;
    const TUBE_HALF = 0.074;
    let lastHitSide: -1 | 0 | 1 = 1;

    // Exact 360-degree Blender CAD flush-contact angle of 物件_12 on 9-tooth 物件_16
    let brAngle = BR_RATCHET_PROFILE_360[0];
    let brOmega = 0;
    let brHitCooldown = 0;

    // Exact 3 curved stirring-blade polylines extracted from 物件_52 (meters relative to TL shaft)
    const TL_BLADES: [number, number][][] = [
      [
        [0.0089, 0.0031],
        [0.0209, 0.0117],
        [0.0356, 0.0198],
        [0.0481, 0.0259],
        [0.0636, 0.0307],
        [0.0755, 0.0315],
      ],
      [
        [-0.0108, 0.0045],
        [-0.0207, 0.0118],
        [-0.0351, 0.0205],
        [-0.0474, 0.0292],
        [-0.0585, 0.0393],
        [-0.0668, 0.0492],
      ],
      [
        [0.0, -0.0098],
        [-0.0001, -0.0245],
        [-0.0004, -0.0402],
        [-0.0014, -0.0551],
        [-0.005, -0.0708],
        [-0.0092, -0.0808],
      ],
    ];
    const DRUM_R = 0.0846;
    const HUB_R = 0.0092;
    const BALL_R = 0.0041;
    const BLADE_HALF_T = 0.0018;
    const BLADE_MIN_DIST = BALL_R + BLADE_HALF_T;

    const clock = new THREE.Clock();
    let rafId = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);

      const targetRpm = rpmRef.current;
      smoothSpeed += (targetRpm - smoothSpeed) * Math.min(1, dt * 6);
      soundEngine.updateMotion(smoothSpeed);

      const omegaCenter = smoothSpeed > 0.02 ? (smoothSpeed / 60) * Math.PI * 2 : 0;
      const omegaCorner = omegaCenter * GEAR_RATIO;

      if (smoothSpeed > 0.02) {
        const dCenter = omegaCenter * dt;
        const dCorner = omegaCorner * dt;

        centerAngle += dCenter;
        cornerAngle += dCorner;

        if (centerGear) centerGear.rotation.z = centerAngle;
        if (tlGear) tlGear.rotation.z = -cornerAngle;
        if (trGear) trGear.rotation.z = -cornerAngle;
        if (blGear) blGear.rotation.z = -cornerAngle;
        if (brGear) brGear.rotation.z = -cornerAngle;

        // Bottom-Left: Rolling Tube (2x / rev, crisp gravity slide inside glass tube)
        const tubeGravityAccel = 6.2 * Math.sin(cornerAngle);
        ballVel += tubeGravityAccel * dt;
        ballVel *= 0.992;
        ballX += ballVel * dt;

        if (ballX >= TUBE_HALF) {
          ballX = TUBE_HALF;
          const impact = Math.abs(ballVel);
          if (lastHitSide !== 1 && impact > 0.08) {
            lastHitSide = 1;
            soundEngine.triggerRollingTube(impact);
          }
          ballVel = -ballVel * 0.22;
        } else if (ballX <= -TUBE_HALF) {
          ballX = -TUBE_HALF;
          const impact = Math.abs(ballVel);
          if (lastHitSide !== -1 && impact > 0.08) {
            lastHitSide = -1;
            soundEngine.triggerRollingTube(impact);
          }
          ballVel = -ballVel * 0.22;
        } else if (Math.abs(ballX) < TUBE_HALF * 0.4) {
          lastHitSide = 0;
        }
        soundEngine.updateTubeRoll(Math.abs(ballVel));
        if (blBall) {
          blBall.position.x = ballX;
        }
      } else {
        soundEngine.updateTubeRoll(0);
      }

      // Bottom-Right Ratcheted Bells: exact 360-deg CAD flush-contact lift + crisp gravity drop onto valley
      brHitCooldown = Math.max(0, brHitCooldown - dt);
      {
        const BR_SUBSTEPS = 8;
        const brDt = dt / BR_SUBSTEPS;

        const degFloat = (((cornerAngle * 180) / Math.PI) % 360 + 360) % 360;
        const i0 = Math.floor(degFloat) % 360;
        const i1 = (i0 + 1) % 360;
        const frac = degFloat - Math.floor(degFloat);
        const v0 = BR_RATCHET_PROFILE_360[i0];
        const v1 = BR_RATCHET_PROFILE_360[i1];
        // Do not smear across sharp cliff drop at tooth tip
        const floorAngle = v0 - v1 > 0.06 ? v1 : v0 * (1 - frac) + v1 * frac;

        for (let s = 0; s < BR_SUBSTEPS; s++) {
          // Brisk real gravity pulls the wire & 3 bells directly down onto the ratchet surface
          brOmega += (-185 - 7.0 * brOmega) * brDt;
          brAngle += brOmega * brDt;

          // Flush non-penetrating surface contact against the exact star ratchet contour
          if (brAngle < floorAngle) {
            const impact = -brOmega;
            brAngle = floorAngle;
            if (impact > 2.0) {
              brOmega = Math.min(3.8, impact * 0.24);
              if (brHitCooldown <= 0) {
                brHitCooldown = 0.075;
                soundEngine.triggerRatchetBell(impact);
              }
            } else {
              brOmega = Math.max(0, brOmega);
            }
          }
        }
        if (brStriker) {
          brStriker.rotation.z = brAngle;
        }
      }

      // Top-Left Stirring Bells: 12-substep true Earth-gravity rigid-body collision with the 3 curved blades
      if (bellParticles.length > 0) {
        const BALL_SUBSTEPS = 12;
        const bDt = dt / BALL_SUBSTEPS;
        const cosT = Math.cos(-cornerAngle);
        const sinT = Math.sin(-cornerAngle);

        const rotBlades = TL_BLADES.map((pts) =>
          pts.map(([bx, by]): [number, number] => [
            bx * cosT - by * sinT,
            bx * sinT + by * cosT,
          ])
        );

        const minBallSep = BALL_R * 2.02;
        const minBallSepSq = minBallSep * minBallSep;
        let maxStirImpact = 0;
        let stirWasBlade = false;

        for (let sub = 0; sub < BALL_SUBSTEPS; sub++) {
          if (maxStirImpact > 0.14) {
          soundEngine.triggerStirringCollision(maxStirImpact, stirWasBlade);
        }

        for (let i = 0; i < bellParticles.length; i++) {
            const p = bellParticles[i];
            p.vy -= 9.81 * bDt;
            p.vx *= 0.9994;
            p.vy *= 0.9994;
            p.x += p.vx * bDt;
            p.y += p.vy * bDt;

            for (let b = 0; b < rotBlades.length; b++) {
              const blade = rotBlades[b];
              for (let k = 0; k < blade.length - 1; k++) {
                const ax = blade[k][0];
                const ay = blade[k][1];
                const bx = blade[k + 1][0];
                const by = blade[k + 1][1];
                const abx = bx - ax;
                const aby = by - ay;
                const abLenSq = abx * abx + aby * aby;
                let t = abLenSq > 1e-10 ? ((p.x - ax) * abx + (p.y - ay) * aby) / abLenSq : 0;
                t = t < 0 ? 0 : t > 1 ? 1 : t;
                const cx = ax + t * abx;
                const cy = ay + t * aby;
                const dx = p.x - cx;
                const dy = p.y - cy;
                const dSq = dx * dx + dy * dy;

                if (dSq < BLADE_MIN_DIST * BLADE_MIN_DIST) {
                  let dist = Math.sqrt(dSq);
                  let nx: number;
                  let ny: number;
                  if (dist > 1e-7) {
                    nx = dx / dist;
                    ny = dy / dist;
                  } else {
                    const segLen = Math.sqrt(abLenSq) || 1;
                    nx = aby / segLen;
                    ny = -abx / segLen;
                    dist = 0;
                  }

                  const pen = BLADE_MIN_DIST - dist;
                  p.x += nx * pen;
                  p.y += ny * pen;

                  const vbx = omegaCorner * cy;
                  const vby = -omegaCorner * cx;
                  const rvx = p.vx - vbx;
                  const rvy = p.vy - vby;
                  const rvn = rvx * nx + rvy * ny;

                  if (rvn < 0) {
                    const hitSpeed = -rvn;
                    if (hitSpeed > 0.14 && hitSpeed > maxStirImpact) {
                      maxStirImpact = hitSpeed;
                      stirWasBlade = true;
                    }
                    const restitution = 0.28;
                    p.vx -= (1 + restitution) * rvn * nx;
                    p.vy -= (1 + restitution) * rvn * ny;

                    const tx = -ny;
                    const ty = nx;
                    const rvt = rvx * tx + rvy * ty;
                    p.vx -= rvt * 0.045 * tx;
                    p.vy -= rvt * 0.045 * ty;
                  }
                }
              }
            }

            const rDist = Math.hypot(p.x, p.y);
            const maxR = DRUM_R - BALL_R;
            if (rDist > maxR) {
              const nx = p.x / rDist;
              const ny = p.y / rDist;
              p.x = nx * maxR;
              p.y = ny * maxR;
              const vn = p.vx * nx + p.vy * ny;
              if (vn > 0) {
                if (vn > 0.16 && vn > maxStirImpact) {
                  maxStirImpact = vn;
                }
                p.vx -= 1.26 * vn * nx;
                p.vy -= 1.26 * vn * ny;
              }
            } else if (rDist < HUB_R + BALL_R && rDist > 1e-6) {
              const nx = p.x / rDist;
              const ny = p.y / rDist;
              p.x = nx * (HUB_R + BALL_R);
              p.y = ny * (HUB_R + BALL_R);
              const vn = p.vx * nx + p.vy * ny;
              if (vn < 0) {
                p.vx -= 1.22 * vn * nx;
                p.vy -= 1.22 * vn * ny;
              }
            }
          }

          if (maxStirImpact > 0.14) {
          soundEngine.triggerStirringCollision(maxStirImpact, stirWasBlade);
        }

        for (let i = 0; i < bellParticles.length; i++) {
            for (let j = i + 1; j < bellParticles.length; j++) {
              const a = bellParticles[i];
              const b = bellParticles[j];
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const dSq = dx * dx + dy * dy;
              if (dSq < minBallSepSq && dSq > 1e-9) {
                const dist = Math.sqrt(dSq);
                const nx = dx / dist;
                const ny = dy / dist;
                const push = (minBallSep - dist) * 0.5;
                a.x -= nx * push;
                a.y -= ny * push;
                b.x += nx * push;
                b.y += ny * push;

                const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
                if (rvn < 0) {
                  const hitSpeed = -rvn;
                  if (hitSpeed > 0.15 && hitSpeed > maxStirImpact) {
                    maxStirImpact = hitSpeed;
                  }
                  const imp = 0.66 * rvn;
                  a.vx += imp * nx;
                  a.vy += imp * ny;
                  b.vx -= imp * nx;
                  b.vy -= imp * ny;
                }
              }
            }
          }
        }

        if (maxStirImpact > 0.14) {
          soundEngine.triggerStirringCollision(maxStirImpact, stirWasBlade);
        }

        for (let i = 0; i < bellParticles.length; i++) {
          bellParticles[i].mesh.position.set(
            bellParticles[i].x,
            bellParticles[i].y,
            bellParticles[i].zBase
          );
        }
      }

      // Top-Right Striking Plate: 12-substep Newtonian gravity + hard non-penetrating plate collision
      plateHitCooldown = Math.max(0, plateHitCooldown - dt);
      const armWorldAngle = -cornerAngle;
      const SUBSTEPS = 12;
      const subDt = dt / SUBSTEPS;

      const plateABx = PLATE_BX - PLATE_AX;
      const plateABy = PLATE_BY - PLATE_AY;
      const plateABLenSq = plateABx * plateABx + plateABy * plateABy;
      const ringDistToPlate = (hx: number, hy: number, phi: number) => {
        const rx = hx + L2 * Math.cos(phi);
        const ry = hy + L2 * Math.sin(phi);
        let t = ((rx - PLATE_AX) * plateABx + (ry - PLATE_AY) * plateABy) / plateABLenSq;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = PLATE_AX + t * plateABx;
        const cy = PLATE_AY + t * plateABy;
        return Math.hypot(rx - cx, ry - cy);
      };

      for (let s = 0; s < SUBSTEPS; s++) {
        const alpha = -280 * Math.cos(pendPhi) - 3.0 * pendOmega;
        pendOmega += alpha * subDt;
        pendPhi += pendOmega * subDt;

        const rel = pendPhi - armWorldAngle;
        if (rel > REST_REL_ANGLE) {
          pendPhi = armWorldAngle + REST_REL_ANGLE;
          if (pendOmega > -omegaCorner) {
            pendOmega = -omegaCorner;
          }
        }

        const hx = L1 * Math.cos(armWorldAngle);
        const hy = L1 * Math.sin(armWorldAngle);
        let dist = ringDistToPlate(hx, hy, pendPhi);

        if (dist < PLATE_MIN_DIST) {
          const dPlus = ringDistToPlate(hx, hy, pendPhi + 0.04);
          const dMinus = ringDistToPlate(hx, hy, pendPhi - 0.04);
          const pushSign = dPlus >= dMinus ? 1 : -1;

          for (let iter = 0; iter < 6 && dist < PLATE_MIN_DIST; iter++) {
            const stepRad = Math.min(0.18, (PLATE_MIN_DIST - dist) / L2 + 0.012);
            pendPhi += pushSign * stepRad;
            dist = ringDistToPlate(hx, hy, pendPhi);
          }

          if (pendPhi - armWorldAngle > REST_REL_ANGLE) {
            pendPhi = armWorldAngle + REST_REL_ANGLE;
          }

          if (pendOmega * pushSign < 0) {
            const impactSpeed = Math.abs(pendOmega);
            if (impactSpeed > 2.2 && plateHitCooldown <= 0) {
              pendOmega = pushSign * Math.min(6.0, impactSpeed * 0.38);
              plateVibration = 1.0;
              plateHitCooldown = 0.55;
              soundEngine.triggerStrikingPlate(impactSpeed);
            } else {
              pendOmega = 0;
            }
          }
        }
      }

      if (trPendulum) {
        trPendulum.rotation.z = pendPhi - armWorldAngle - REST_REL_ANGLE;
      }

      if (plateVibration > 0.005) {
        plateVibration *= Math.pow(0.06, dt);
        if (trPlate) {
          trPlate.rotation.z = Math.sin(performance.now() * 0.11) * 0.14 * plateVibration;
        }
      } else if (trPlate) {
        trPlate.rotation.z = 0;
      }

      controls.update();
      renderer.render(scene, camera);
    };

    animate();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          const dir = camera.position.clone().sub(controls.target).normalize();
          camera.position.copy(controls.target).addScaledVector(dir, computeFitDist(w, h));
          controls.update();
          renderer.setSize(w, h);
        }
      }
    });
    ro.observe(container);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      dracoLoader.dispose();
      satinBump.dispose();
      brushedBump.dispose();
      baseAoTex.dispose();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [soundEngine]);

  return (
    <div className="s8-viewport" ref={containerRef} aria-label="Interactive 3D Time Gears model">
      {!loaded && (
        <div className="s8-loader">
          <img src="/images/renders/front.png" alt="Time Gears" />
        </div>
      )}
    </div>
  );
};
