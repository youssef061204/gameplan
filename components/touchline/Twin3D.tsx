"use client";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { LiveEngine } from "@/lib/touchline/engine";
import type { Agent, GameFrame } from "@/lib/touchline/schema";
import type { Forecast, PassOption, PCGrid } from "@/lib/touchline/models";
import { decisionShot, type DecisionCamera } from "@/lib/decision/camera";
import { frameAtTime } from "@/lib/touchline/view";

export type CameraMode = "broadcast" | "tactical" | "free" | "follow" | "sideline" | "goal" | "pov" | "decision";
export type TwinOverlays = { control: boolean; trails: boolean; options: boolean; forecast: boolean; lines: boolean; labels: boolean };
export type TwinExtras = { pc: PCGrid | null; options: PassOption[]; forecasts: Forecast[]; ghosts?: { id: string; x: number; y: number }[] };

type Props = {
  engine: LiveEngine | null;
  version: number;
  getT: () => number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  overlays: TwinOverlays;
  camera: CameraMode;
  decisionCamera?: DecisionCamera;
  extras: React.MutableRefObject<TwinExtras>;
  className?: string;
};

const L = 105, W = 68;
const SKIN = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];

function pitchTexture() {
  const c = document.createElement("canvas");
  const S = 20; // px per metre
  const pad = 5;
  c.width = (L + pad * 2) * S; c.height = (W + pad * 2) * S;
  const g = c.getContext("2d")!;
  for (let i = 0; i < 24; i++) {
    g.fillStyle = i % 2 ? "#286747" : "#225d3e";
    g.fillRect((i * (L + pad * 2) * S) / 24, 0, ((L + pad * 2) * S) / 24 + 1, c.height);
  }
  // subtle grass noise
  const img = g.getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 10; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
  g.putImageData(img, 0, 0);
  g.strokeStyle = "rgba(255,255,255,0.9)";
  g.lineWidth = 0.12 * S;
  const X = (x: number) => (x + L / 2 + pad) * S, Y = (y: number) => (y + W / 2 + pad) * S;
  g.strokeRect(X(-L / 2), Y(-W / 2), L * S, W * S);
  g.beginPath(); g.moveTo(X(0), Y(-W / 2)); g.lineTo(X(0), Y(W / 2)); g.stroke();
  g.beginPath(); g.arc(X(0), Y(0), 9.15 * S, 0, Math.PI * 2); g.stroke();
  for (const s of [-1, 1]) {
    const gx = s * L / 2;
    g.strokeRect(Math.min(X(gx), X(gx - s * 16.5)), Y(-20.16), 16.5 * S, 40.32 * S);
    g.strokeRect(Math.min(X(gx), X(gx - s * 5.5)), Y(-9.16), 5.5 * S, 18.32 * S);
    g.beginPath(); g.arc(X(gx - s * 11), Y(0), 0.25 * S, 0, Math.PI * 2); g.fillStyle = "white"; g.fill();
    g.beginPath();
    const a0 = Math.acos(5.5 / 9.15);
    if (s < 0) g.arc(X(gx - s * 11), Y(0), 9.15 * S, -a0, a0); else g.arc(X(gx - s * 11), Y(0), 9.15 * S, Math.PI - a0, Math.PI + a0);
    g.stroke();
  }
  g.beginPath(); g.arc(X(0), Y(0), 0.25 * S, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function labelSprite(text: string, color: string) {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(6,8,12,0.72)";
  g.beginPath(); g.roundRect(14, 8, 100, 46, 14); g.fill();
  g.strokeStyle = color; g.lineWidth = 4; g.stroke();
  g.fillStyle = "#fff"; g.font = "bold 30px ui-sans-serif, system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 64, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(1.6, 0.8, 1);
  s.renderOrder = 10;
  return s;
}

type Limb = { joint: THREE.Object3D; hinge: THREE.Object3D };
type Avatar = { g: THREE.Group; legL: Limb; legR: Limb; armL: Limb; armR: Limb; ring: THREE.Mesh; label: THREE.Sprite; mats: THREE.MeshStandardMaterial[]; phase: number; heading: number; trail: THREE.Line; key: string };

function makeAvatar(a: Agent, kit: string, shorts: string, labelText: string, idx: number): Avatar {
  const g = new THREE.Group();
  const kitM = new THREE.MeshStandardMaterial({ color: kit, roughness: 0.6 });
  const shortM = new THREE.MeshStandardMaterial({ color: shorts, roughness: 0.7 });
  const skinM = new THREE.MeshStandardMaterial({ color: SKIN[idx % SKIN.length], roughness: 0.8 });
  const bootM = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.5, 4, 10), kitM);
  torso.position.y = 1.25; torso.castShadow = true;
  const hips = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.25, 10), shortM);
  hips.position.y = 0.92; hips.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), skinM);
  head.position.y = 1.73; head.castShadow = true;
  const segment = (radius: number, length: number, material: THREE.MeshStandardMaterial) => {
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length - 2 * radius, 3, 8), material);
    mesh.position.y = -length / 2;
    mesh.castShadow = true;
    return mesh;
  };
  const leg = (side: number): Limb => {
    const joint = new THREE.Object3D();
    joint.position.set(0, 0.88, side * 0.115);
    const hinge = new THREE.Object3D();
    hinge.position.y = -0.42;
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.12), bootM);
    boot.position.set(0.055, -0.41, 0);
    hinge.add(segment(.073, .41, kitM), boot);
    joint.add(segment(.099, .43, shortM), hinge);
    return { joint, hinge };
  };
  const arm = (side: number): Limb => {
    const joint = new THREE.Object3D();
    joint.position.set(0, 1.49, side * 0.25);
    joint.rotation.x = side * -.13;
    const hinge = new THREE.Object3D();
    hinge.position.y = -.29;
    hinge.add(segment(.047, .27, skinM));
    joint.add(segment(.065, .29, kitM), hinge);
    return { joint, hinge };
  };
  const legL = leg(-1), legR = leg(1), armL = arm(-1), armR = arm(1);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 32), new THREE.MeshBasicMaterial({ color: kit, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03;
  const label = labelSprite(labelText, kit);
  label.position.y = 2.35;
  const body = new THREE.Group();
  body.add(torso, hips, head, legL.joint, legR.joint, armL.joint, armR.joint);
  body.name = "body";
  g.add(body, ring, label);
  g.userData.id = a.id;
  torso.userData.id = a.id; head.userData.id = a.id; hips.userData.id = a.id;
  const trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: kit, transparent: true, opacity: 0.55 }));
  return { g, legL, legR, armL, armR, ring, label, mats: [kitM, shortM, skinM], phase: idx * 1.618 % (Math.PI * 2), heading: 0, trail, key: `${kit}|${labelText}` };
}

function setPoints(line: THREE.Line, pts: THREE.Vector3[]) {
  let position = line.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!position || position.count < pts.length) {
    line.geometry.dispose();
    line.geometry = new THREE.BufferGeometry();
    position = new THREE.BufferAttribute(new Float32Array(Math.max(16, pts.length * 2) * 3), 3).setUsage(THREE.DynamicDrawUsage);
    line.geometry.setAttribute("position", position);
    line.frustumCulled = false;
  }
  pts.forEach((p, i) => position.setXYZ(i, p.x, p.y, p.z));
  position.needsUpdate = true;
  line.geometry.setDrawRange(0, pts.length);
}

function crowd(scene: THREE.Scene) {
  const geo = new THREE.CylinderGeometry(0.20, 0.25, 0.52, 5);
  const mat = new THREE.MeshLambertMaterial();
  const N = 9000;
  const mesh = new THREE.InstancedMesh(geo, mat, N);
  const heads = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.12, 0), mat, N);
  const m = new THREE.Matrix4();
  const col = new THREE.Color();
  const palette = [0x683e3d, 0x334b68, 0x8a8c83, 0x232d2b, 0x73765f, 0x46514a, 0x514339];
  let k = 0;
  const place = (x: number, y: number, z: number, rotY: number) => {
    if (k >= N) return;
    m.makeRotationY(rotY);
    m.setPosition(x, y, z);
    mesh.setMatrixAt(k, m);
    col.setHex(palette[Math.floor(Math.random() * palette.length)]).multiplyScalar(0.55 + Math.random() * 0.5);
    mesh.setColorAt(k, col);
    m.setPosition(x, y + .36, z);
    heads.setMatrixAt(k, m);
    col.setHex([0x9b745d,0xad8c70,0x60483b,0x816048][k%4]);
    heads.setColorAt(k,col);
    k++;
  };
  for (let row = 0; row < 14; row++) {
    const off = 8 + row * 1.1, h = 1.4 + row * 0.75;
    for (let x = -L / 2 - 4; x <= L / 2 + 4; x += 0.75) {
      if (Math.abs(x % 15) > 1.1 && Math.random() < 0.87) place(x + Math.random() * 0.2, h, -(W / 2 + off), 0);
    }
    for (let z = -W / 2 - 2; z <= W / 2 + 2; z += 0.75) {
      if (Math.abs(z % 14) > 1.1 && Math.random() < 0.78) place(-(L / 2 + off), h, z + Math.random() * 0.2, Math.PI / 2);
      if (Math.random() < 0.7) place(L / 2 + off, h, z + Math.random() * 0.2, -Math.PI / 2);
    }
  }
  mesh.count = k; heads.count=k;
  scene.add(mesh,heads);
}

function stadium(scene: THREE.Scene) {
  const standM = new THREE.MeshStandardMaterial({ color: 0x1a2230, roughness: 0.9 });
  const tier = (w: number, d: number, x: number, z: number, rotY: number) => {
    for (let r = 0; r < 14; r++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(w, 0.75, 1.1), standM);
      const g = new THREE.Group();
      step.position.set(0, 0.75 + r * 0.75 - 0.4, -(d + r * 1.1));
      step.receiveShadow = true;
      g.add(step);
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      scene.add(g);
    }
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, 16, 1), standM);
    const g = new THREE.Group();
    back.position.set(0, 8, -(d + 15.5));
    g.add(back);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w, 0.4, 14), new THREE.MeshStandardMaterial({ color: 0x0e141d, roughness: 0.8 }));
    roof.position.set(0, 16.5, -(d + 9));
    g.add(roof);
    const structural = new THREE.MeshStandardMaterial({color:0x35413e,roughness:0.78});
    for (let x=-w/2+4;x<w/2;x+=15) {
      const column=new THREE.Mesh(new THREE.BoxGeometry(.35,16,.4),structural);
      column.position.set(x,8,-(d+15));g.add(column);
      const beam=new THREE.Mesh(new THREE.BoxGeometry(.24,.38,13),structural);
      beam.position.set(x,16.1,-(d+9));g.add(beam);
    }
    const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(w, 0.9, 0.1), new THREE.MeshBasicMaterial({ color: 0x0b2a1f }));
    ledStrip.position.set(0, 0.45, -(d - 1.5));
    g.add(ledStrip);
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    scene.add(g);
  };
  // the near (camera-gantry) side is left open so broadcast and sideline cameras see the whole pitch
  tier(L + 14, W / 2 + 8, 0, 0, 0);
  tier(W + 10, L / 2 + 8, 0, 0, Math.PI / 2);
  tier(W + 10, L / 2 + 8, 0, 0, -Math.PI / 2);
  // floodlight towers
  for (const [x, z] of [[-L / 2 - 14, -W / 2 - 14], [L / 2 + 14, -W / 2 - 14], [-L / 2 - 14, W / 2 + 14], [L / 2 + 14, W / 2 + 14]]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 34, 8), new THREE.MeshStandardMaterial({ color: 0x2b3442 }));
    pole.position.set(x, 17, z);
    scene.add(pole);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(5, 3, 0.4), new THREE.MeshBasicMaterial({ color: 0xfafaf0 }));
    panel.position.set(x, 35, z);
    panel.lookAt(0, 0, 0);
    scene.add(panel);
  }
  // goals
  const postM = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  const netM = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.18 });
  for (const s of [-1, 1]) {
    const gx = s * L / 2;
    for (const z of [-3.66, 3.66]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.44, 8), postM);
      p.position.set(gx, 1.22, z); p.castShadow = true;
      scene.add(p);
    }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 7.32, 8), postM);
    bar.rotation.x = Math.PI / 2; bar.position.set(gx, 2.44, 0);
    scene.add(bar);
    const net = new THREE.Mesh(new THREE.BoxGeometry(2, 2.44, 7.32, 6, 6, 18), netM);
    net.position.set(gx + s * 1, 1.22, 0);
    scene.add(net);
  }
}

export function Twin3D({ engine, version, getT, selected, onSelect, overlays, camera, decisionCamera, extras, className = "" }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef({ engine, getT, selected, overlays, camera, decisionCamera, onSelect });
  state.current = { engine, getT, selected, overlays, camera, decisionCamera, onSelect };
  void version;

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x101a1a);
    scene.fog = new THREE.Fog(0x101a1a, 100, 220);
    const cam = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 600);
    cam.position.set(0, 42, 62);
    const controls = new OrbitControls(cam, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;
    controls.minDistance = 4; controls.maxDistance = 220;

    scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x1a2a12, 0.75));
    const sun = new THREE.DirectionalLight(0xffe8c9, 2.6);
    sun.position.set(-45, 48, 32);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -65, right: 65, top: 45, bottom: -45, near: 10, far: 200 });
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x9ec5ff, 0.5);
    fill.position.set(40, 50, -30);
    scene.add(fill);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(L + 10, W + 10), new THREE.MeshStandardMaterial({ map: pitchTexture(), roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(L + 40, W + 40), new THREE.MeshStandardMaterial({ color: 0x1d4d24, roughness: 1 }));
    apron.rotation.x = -Math.PI / 2; apron.position.y = -0.02;
    scene.add(apron);
    stadium(scene);
    crowd(scene);

    // pitch-control overlay
    const pcData = new Uint8Array(32 * 21 * 4);
    const pcTex = new THREE.DataTexture(pcData, 32, 21, THREE.RGBAFormat);
    pcTex.magFilter = THREE.LinearFilter; pcTex.minFilter = THREE.LinearFilter;
    const pcMesh = new THREE.Mesh(new THREE.PlaneGeometry(L, W), new THREE.MeshBasicMaterial({ map: pcTex, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    pcMesh.rotation.x = -Math.PI / 2; pcMesh.position.y = 0.04;
    pcMesh.scale.y = -1; // texture row 0 = y -34 (the near touchline in screen terms)
    scene.add(pcMesh);

    // ball
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 16), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x333333, roughness: 0.4 }));
    ball.castShadow = true;
    scene.add(ball);
    const ballGlow = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 32), new THREE.MeshBasicMaterial({ color: 0xc6f432, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    ballGlow.rotation.x = -Math.PI / 2; ballGlow.position.y = 0.03;
    scene.add(ballGlow);
    const ballTrail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xc6f432, transparent: true, opacity: 0.8 }));
    scene.add(ballTrail);

    const overlayGroup = new THREE.Group();
    scene.add(overlayGroup);
    const avatars = new Map<string, Avatar>();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, cam);
      const hits = raycaster.intersectObjects([...avatars.values()].map((a) => a.g), true);
      const id = hits.find((h) => h.object.userData.id)?.object.userData.id ?? null;
      state.current.onSelect(id);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h, false);
      cam.aspect = w / Math.max(1, h);
      cam.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    let raf = 0;
    let lastMode: CameraMode | null = null;
    const camTarget = new THREE.Vector3();
    const camPos = new THREE.Vector3();
    let lastFrame = performance.now();
    let lastPlaybackTime: number | undefined;
    let lastPcKey: unknown = null;
    let shadowEngine: LiveEngine | null = null;
    let shadowFrame = -1;

    const kitFor = (a: Agent, eng: LiveEngine) => {
      const gk = eng.info.goalkeepers;
      if (a.team === "referee") return ["#111827", "#111827"];
      if (a.team === "unknown") return ["#9ca3af", "#4b5563"];
      if (gk && (gk.home === a.id || gk.away === a.id)) return [a.team === "home" ? "#facc15" : "#a3e635", "#1f2937"];
      return [eng.info.teams[a.team].color, a.team === "home" ? "#7f1d1d" : "#0c4a6e"];
    };

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const nowMs = performance.now();
      const dt = Math.min(0.1, (nowMs - lastFrame) / 1000);
      lastFrame = nowMs;
      const { engine: eng, getT: gt, selected: sel, overlays: ov, camera: mode } = state.current;
      if (document.hidden) return;
      const playbackTime = gt();
      const delta = lastPlaybackTime === undefined ? 0 : playbackTime - lastPlaybackTime;
      const movementTime = delta > 0 && delta < .35 ? delta : 0;
      lastPlaybackTime = playbackTime;
      const f: GameFrame | null = eng ? frameAtTime(eng, playbackTime) : null;
      const seen = new Set<string>();
      if (f && eng) {
        f.agents.forEach((a, idx) => {
          seen.add(a.id);
          const [kit, shorts] = kitFor(a, eng);
          const st = eng.stats.get(a.id);
          const text = st?.jersey != null ? String(st.jersey) : a.id;
          let av = avatars.get(a.id);
          if (av && av.key !== `${kit}|${text}`) { scene.remove(av.g); scene.remove(av.trail); avatars.delete(a.id); av = undefined; }
          if (!av) { av = makeAvatar(a, kit, shorts, text, idx); avatars.set(a.id, av); scene.add(av.g); scene.add(av.trail); }
          av.g.visible = true;
          av.g.position.set(a.x, 0, a.y);
          const sp = Math.hypot(a.vx, a.vy);
          if (sp > 0.6) {
            const target = Math.atan2(-a.vy, a.vx);
            let d = target - av.heading;
            while (d > Math.PI) d -= 2 * Math.PI;
            while (d < -Math.PI) d += 2 * Math.PI;
            av.heading += d * Math.min(1, dt * 6);
          }
          const body = av.g.getObjectByName("body")!;
          body.rotation.y = av.heading;
          av.phase += movementTime * sp * 1.8;
          const stride = Math.sin(av.phase);
          const amp = Math.min(.85, sp * .12);
          av.legL.joint.rotation.z = stride * amp;
          av.legR.joint.rotation.z = -stride * amp;
          av.legL.hinge.rotation.z = -.07 - Math.max(0, -stride) * amp;
          av.legR.hinge.rotation.z = -.07 - Math.max(0, stride) * amp;
          av.armL.joint.rotation.z = -stride * amp * .75;
          av.armR.joint.rotation.z = stride * amp * .75;
          av.armL.hinge.rotation.z = av.armR.hinge.rotation.z = .22 + amp * .48;
          body.rotation.z = -Math.min(.22, sp * .023);
          const isSel = a.id === sel;
          av.ring.scale.setScalar(isSel ? 1.6 : 1);
          (av.ring.material as THREE.MeshBasicMaterial).opacity = isSel ? 1 : 0.7;
          av.label.visible = ov.labels || isSel;
          const op = a.measured === false ? 0.4 : 1;
          av.mats.forEach((m) => { m.transparent = op < 1; m.opacity = op; });
          // trail
          if (ov.trails || isSel) {
            const h = eng.history(a.id, f.i, isSel ? 8 : 4, 2);
            setPoints(av.trail, h.map(([x, y]) => new THREE.Vector3(x, 0.06, y)));
            av.trail.visible = true;
          } else av.trail.visible = false;
        });
        for (const [id, av] of avatars) if (!seen.has(id)) { av.g.visible = false; av.trail.visible = false; }
        if (f.ball) {
          ball.visible = true; ballGlow.visible = true;
          ball.position.set(f.ball.x, 0.22, f.ball.y);
          ballGlow.position.x = f.ball.x; ballGlow.position.z = f.ball.y;
          (ball.material as THREE.MeshStandardMaterial).opacity = f.ball.measured ? 1 : 0.45;
          (ball.material as THREE.MeshStandardMaterial).transparent = !f.ball.measured;
          ball.rotation.x += f.ball.vx * dt; ball.rotation.z -= f.ball.vy * dt;
          setPoints(ballTrail, eng.ballHistory(f.i, 1.5).map(([x, y]) => new THREE.Vector3(x, 0.12, y)));
        } else { ball.visible = false; ballGlow.visible = false; }

        // overlays
        const ex = extras.current;
        pcMesh.visible = ov.control && !!ex.pc;
        if (ex.pc && ex.pc !== lastPcKey) {
          lastPcKey = ex.pc;
          const hc = new THREE.Color(eng.info.teams.home.color), ac = new THREE.Color(eng.info.teams.away.color);
          for (let k = 0; k < 32 * 21; k++) {
            const p = ex.pc.home[k];
            const c = p >= 0.5 ? hc : ac;
            const strength = Math.abs(p - 0.5) * 2;
            pcData[k * 4] = c.r * 255; pcData[k * 4 + 1] = c.g * 255; pcData[k * 4 + 2] = c.b * 255;
            pcData[k * 4 + 3] = 40 + strength * 120;
          }
          pcTex.needsUpdate = true;
        }
        overlayGroup.traverse((o) => { const m = o as THREE.Mesh; if (m !== (overlayGroup as unknown)) { m.geometry?.dispose?.(); (m.material as THREE.Material | undefined)?.dispose?.(); } });
        overlayGroup.clear();
        const holder = f.agents.find((a) => a.id === f.possession.playerId);
        if (ov.options && holder) {
          for (const o of ex.options.slice(0, 10)) {
            const col = new THREE.Color().setHSL(0.33 * o.p, 0.9, 0.55);
            const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(holder.x, 0.1, holder.y), new THREE.Vector3(o.x, 0.1, o.y)]);
            overlayGroup.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.35 + o.p * 0.6 })));
          }
        }
        if (ov.forecast) {
          for (const fc of ex.forecasts) {
            const isBall = fc.isBall;
            const team = isBall ? null : f.agents.find((a) => a.id === fc.id)?.team;
            const base = isBall ? new THREE.Color(0xc6f432) : new THREE.Color(team && team !== "unknown" && team !== "referee" ? eng.info.teams[team].color : "#ffffff");
            fc.modes.slice(0, 3).forEach((m, mi) => {
              const geo = new THREE.BufferGeometry().setFromPoints(m.path.map(([x, y]) => new THREE.Vector3(x, 0.08 + mi * 0.01, y)));
              overlayGroup.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: base, transparent: true, opacity: 0.25 + m.p * 0.7 })));
            });
            const end = fc.modes[0].path[14];
            const r = fc.r90?.[14] ?? 2;
            const ring = new THREE.Mesh(new THREE.RingGeometry(Math.max(0.1, r - 0.08), r, 40), new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
            ring.rotation.x = -Math.PI / 2; ring.position.set(end[0], 0.05, end[1]);
            overlayGroup.add(ring);
          }
        }
        if (ex.ghosts) {
          for (const gh of ex.ghosts) {
            const m = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1.8, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, wireframe: true }));
            m.position.set(gh.x, 0.9, gh.y);
            overlayGroup.add(m);
          }
        }
        if (ov.lines) {
          const sh = eng.shapes(f);
          for (const team of ["home", "away"] as const) {
            const s = sh[team];
            if (!s || s.lineHeight === null) continue;
            const dir = eng.attackDir(team, f.period);
            const x = (s.lineHeight - L / 2) * dir;
            const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, 0.07, -W / 2), new THREE.Vector3(x, 0.07, W / 2)]);
            overlayGroup.add(new THREE.Line(geo, new THREE.LineDashedMaterial({ color: eng.info.teams[team].color, dashSize: 1.2, gapSize: 0.8 })));
            (overlayGroup.children[overlayGroup.children.length - 1] as THREE.Line).computeLineDistances();
          }
        }
      }

      // cameras
      const selA = f && sel ? f.agents.find((a) => a.id === sel) : null;
      const bx = f?.ball?.x ?? 0, by = f?.ball?.y ?? 0;
      const modeChanged = mode !== lastMode;
      lastMode = mode;
      controls.enabled = mode === "free";
      if (mode !== "free") {
        let ok = true;
        if (mode === "broadcast") { camTarget.set(bx * 0.85, 0, by * 0.3); camPos.set(bx * 0.75, 26, W / 2 + 38); }
        else if (mode === "decision" && state.current.decisionCamera) {
          const shot = decisionShot(state.current.decisionCamera, playbackTime, f?.ball ?? null);
          camTarget.set(...shot.target);
          camPos.set(...shot.position);
        }
        else if (mode === "decision") {
          const direction = f?.possession.team && state.current.engine ? state.current.engine.attackDir(f.possession.team, f.period) : (bx >= 0 ? 1 : -1);
          const focusX = bx * .65 + direction * 48 * .35;
          camTarget.set(focusX, 0, by * .25); camPos.set(focusX - direction * 22, 25, by * .15 + W / 2 + 12);
        }
        else if (mode === "tactical") { camTarget.set(0, 0, 0); camPos.set(0, 105, 0.01); }
        else if (mode === "sideline") { camTarget.set(bx, 1, by * 0.6); camPos.set(bx * 0.6, 5, W / 2 + 10); }
        else if (mode === "goal") {
          const e2 = state.current.engine;
          const side = f && f.possession.team && e2 ? -e2.attackDir(f.possession.team, f.period) : -1;
          camTarget.set(bx * 0.4, 0, by * 0.4); camPos.set(side * (L / 2 + 16), 11, 0);
        } else if ((mode === "follow" || mode === "pov") && selA) {
          const h = avatars.get(selA.id)?.heading ?? 0;
          const fx = Math.cos(h), fz = -Math.sin(h);
          if (mode === "follow") { camTarget.set(selA.x + fx * 6, 1.2, selA.y + fz * 6); camPos.set(selA.x - fx * 9, 5, selA.y - fz * 9); }
          else { camTarget.set(selA.x + fx * 20, 1.4, selA.y + fz * 20); camPos.set(selA.x + fx * 0.3, 1.72, selA.y + fz * 0.3); }
        } else ok = false;
        if (ok) {
          const k = modeChanged ? 1 : Math.min(1, dt * 3);
          cam.position.lerp(camPos, k);
          controls.target.lerp(camTarget, k);
          cam.lookAt(controls.target);
        }
      } else if (modeChanged) {
        controls.target.set(0, 0, 0);
      }
      if (mode === "free") controls.update();
      // Tracking updates at source cadence. Reuse its shadow map for interpolated poses.
      if (eng !== shadowEngine || (f?.i ?? -1) !== shadowFrame) {
        renderer.shadowMap.needsUpdate = true;
        shadowEngine = eng;
        shadowFrame = f?.i ?? -1;
      }
      renderer.render(scene, cam);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      controls.dispose();
      renderer.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose?.();
      });
      el.removeChild(renderer.domElement);
    };
  }, [extras]);

  return <div ref={host} className={`relative h-full w-full overflow-hidden ${className}`} />;
}
