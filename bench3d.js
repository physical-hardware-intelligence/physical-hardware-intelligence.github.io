/* ============================================================
   Φ · THE BENCH — the club's two machines, live.

   Geometry: the official MuJoCo Menagerie models (unitree_go2,
   trs_so_arm100), exported by the club to assets/robots/*.json|bin.
   Nothing here is drawn by hand.

   The interaction follows each robot's real control surface:
   · the arm takes a target for its gripper, and inverse kinematics
     turns that into one angle per joint, as LeRobot does;
   · the Go2 Air takes body commands only (go there, sit, stay; its
     joint-level API is EDU-only). It walks with planted feet: each
     foot stays put on the floor until its turn to step.

   If WebGL or any asset fails, the still pictures underneath stay.
   ============================================================ */
import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

const stage = document.getElementById("benchStage");
if (stage) boot().catch(err => { console.warn("bench: staying on the stills", err); });

async function boot() {
  const probe = document.createElement("canvas");
  if (!(probe.getContext("webgl2") || probe.getContext("webgl"))) return;

  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const capDog = document.getElementById("cap-go2"), capArm = document.getElementById("cap-so101");
  const note = document.getElementById("benchNote");
  const cmds = Array.from(document.querySelectorAll("#dogCmds button"));

  /* ---------- renderer, scene, light ---------- */
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = "bench-gl";
  canvas.setAttribute("aria-hidden", "true");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(19, 2, 0.05, 40);

  // warm studio: a soft sky from above, a warm bounce from the floor, one key
  scene.add(new THREE.HemisphereLight(0xfffaf3, 0xcfc5b6, 0.82));
  const key = new THREE.DirectionalLight(0xfff4e6, 2.35);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.012;
  Object.assign(key.shadow.camera, { left: -1.5, right: 1.5, top: 1.5, bottom: -1.5, near: 0.1, far: 8 });
  scene.add(key, key.target);

  // work in MuJoCo's frame (x forward, y left, z up) inside this group
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  scene.add(root);

  // the floor only shows the shadows; the page's own paper shows through
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8),
    new THREE.ShadowMaterial({ color: 0x2b2118, opacity: 0.2 }));
  floor.receiveShadow = true;
  root.add(floor);

  /* ---------- load both robots ---------- */
  const PALETTE = {        // Menagerie colours -> the machines as they look on our bench
    go2:   (c) => c[0] < 0.05 ? 0x1f1e1c : c[2] > c[0] + 0.05 ? 0x9c9c9a : c[0] > 0.97 ? 0xe9e9e6 : 0xd2d2cf,
    so101: (c) => c[0] < 0.2 ? 0x262523 : 0xeeede9,
  };
  const [go2, arm] = await Promise.all([loadRobot("go2"), loadRobot("so101")]);
  root.add(go2.root, arm.root);

  // true scale, just nearer the viewer. On a portrait screen the arm stands in
  // closer beside the dog, so the camera does not have to back far away.
  const ARM_WIDE = new THREE.Vector3(0.36, 0.2, 0), ARM_NARROW = new THREE.Vector3(0.3, 0.0, 0);
  const ARM_AT = ARM_WIDE.clone();
  arm.root.position.copy(ARM_AT);
  arm.root.rotation.z = -0.35;

  stage.appendChild(canvas);

  /* ---------- kinematics helpers ---------- */
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
  function setQ(j, v) {
    j.q = Math.min(j.range[1], Math.max(j.range[0], v));
    j.pivot.quaternion.setFromAxisAngle(j.axis, j.q);
  }
  function solve3(A, b) {
    const m = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < 3; c++) {
      let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
      [m[c], m[p]] = [m[p], m[c]];
      const d = m[c][c] || 1e-12;
      for (let r = 0; r < 3; r++) if (r !== c) { const f = m[r][c] / d; for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k]; }
    }
    return [m[0][3] / (m[0][0] || 1e-12), m[1][3] / (m[1][1] || 1e-12), m[2][3] / (m[2][2] || 1e-12)];
  }
  // damped least squares, Jacobian by finite differences on the real chain
  function ik(chainTop, joints, eff, target, iters, lambda, rest, restW) {
    const J = joints.map(() => [0, 0, 0]);
    for (let it = 0; it < iters; it++) {
      chainTop.updateMatrixWorld(true);
      eff.node.content.localToWorld(v1.copy(eff.local));
      const e = v3.subVectors(target, v1);
      if (e.lengthSq() < 1e-9) break;
      joints.forEach((j, k) => {
        const q = j.q; setQ(j, q + 1e-3); chainTop.updateMatrixWorld(true);
        eff.node.content.localToWorld(v2.copy(eff.local));
        J[k][0] = (v2.x - v1.x) * 1e3; J[k][1] = (v2.y - v1.y) * 1e3; J[k][2] = (v2.z - v1.z) * 1e3;
        setQ(j, q);
      });
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        let s = r === c ? lambda * lambda : 0;
        for (const col of J) s += col[r] * col[c];
        A[r][c] = s;
      }
      const y = solve3(A, [e.x, e.y, e.z]);
      joints.forEach((j, k) => {
        let dq = J[k][0] * y[0] + J[k][1] * y[1] + J[k][2] * y[2];
        if (rest) dq += restW * (rest[k] - j.q);
        setQ(j, j.q + Math.max(-0.25, Math.min(0.25, dq)));
      });
    }
    chainTop.updateMatrixWorld(true);
  }
  const toWorld = (x, y, z, out = new THREE.Vector3()) => root.localToWorld(out.set(x, y, z));
  const toRoot = (w, out = new THREE.Vector3()) => root.worldToLocal(out.copy(w));
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const ease = (s) => s * s * (3 - 2 * s);

  /* ---------- the arm ---------- */
  const A = {
    j: ["Rotation", "Pitch", "Elbow", "Wrist_Pitch"].map(n => arm.joint(n)),
    roll: arm.joint("Wrist_Roll"), jaw: arm.joint("Jaw"),
    eff: { node: arm.nodes[arm.meta.tcp.body], local: new THREE.Vector3().fromArray(arm.meta.tcp.pos) },
    target: new THREE.Vector3(), goal: new THREE.Vector3(),
    dragging: false, released: -1e9, dragPlane: new THREE.Plane(), t: 0,
  };
  [0, -1.9, 1.7, 0.9].forEach((q, k) => setQ(A.j[k], q));
  setQ(A.roll, 0); setQ(A.jaw, 0.4);
  const ARM_REST = [0, -1.9, 1.7, 0.9];
  function armIdle(t, out) {
    // a slow figure of eight in front of the arm, the way a held arm settles
    const lx = 0.19 + 0.035 * Math.sin(t * 0.42), ly = -0.05 + 0.07 * Math.sin(t * 0.27), lz = 0.21 + 0.035 * Math.sin(t * 0.61);
    return arm.root.localToWorld(out.set(lx, ly, lz));
  }
  armIdle(0, A.goal); A.target.copy(A.goal);

  /* ---------- the dog ---------- */
  const LEGS = ["FL", "FR", "RL", "RR"];
  const NOMINAL = go2.meta.feet.map(f => new THREE.Vector2(f.home[0], f.home[1]));
  const FOOT_Z = 0.022;
  const D = {
    base: go2.nodes.find(n => n.name === "base"),
    legs: LEGS.map((L, k) => ({
      joints: ["hip", "thigh", "calf"].map(p => go2.joint(`${L}_${p}_joint`)),
      top: go2.nodes.find(n => n.name === `${L}_hip`).group,
      eff: { node: go2.nodes[go2.meta.feet[k].body], local: new THREE.Vector3().fromArray(go2.meta.feet[k].pos) },
      P: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(),
      swing: false, s: 0, dur: 0.21,
    })),
    x: -0.18, y: -0.48, yaw: 0.55, v: 0, w: 0,
    z: 0.29, pitch: 0, roll: 0, lookYaw: 0, lookPitch: 0,
    mode: reduce ? "stay" : "explore", goal: null, nextWander: 1.6, phase: 0, gait: false,
    sit: 0, sitGoal: 0, queue: [],
  };
  D.legs.forEach(l => { setQ(l.joints[0], 0); setQ(l.joints[1], 0.9); setQ(l.joints[2], -1.8); });
  const R2 = (x, y, yaw) => [Math.cos(yaw) * x - Math.sin(yaw) * y, Math.sin(yaw) * x + Math.cos(yaw) * y];
  function nominalWorld(k, x = D.x, y = D.y, yaw = D.yaw, sit = D.sit) {
    const n = NOMINAL[k];
    // sitting tucks the hind feet forward, under the hips
    const tuck = k >= 2 ? 0.075 * sit : 0;
    const [dx, dy] = R2(n.x + tuck, n.y, yaw);
    return new THREE.Vector3(x + dx, y + dy, FOOT_Z);
  }
  D.legs.forEach((l, k) => l.P.copy(nominalWorld(k)));

  const REGION = { x0: -0.42, x1: 0.06, y0: -0.78, y1: -0.18 };   // reset per screen in layout()
  function clampGoal(p) {
    const g = new THREE.Vector2(clamp(p.x, REGION.x0, REGION.x1), clamp(p.y, REGION.y0, REGION.y1));
    const a = new THREE.Vector2(ARM_AT.x, ARM_AT.y), d = g.clone().sub(a);
    if (d.length() < 0.42) g.copy(a.add(d.setLength(0.42)));          // walk round the arm, not through it
    return g;
  }

  function startStep(l, k, to, dur) {
    l.from.copy(l.P); l.to.copy(to); l.s = 0; l.swing = true; l.dur = dur;
  }

  function updateDog(dt, t, cursor) {
    // --- decide where to go ---
    if (D.mode === "explore" && !D.goal && D.sit < 0.02 && !reduce) {
      D.nextWander -= dt;
      if (D.nextWander <= 0) {
        const a = Math.random() * Math.PI * 2, r = 0.22 + Math.random() * 0.35;
        D.goal = clampGoal({ x: D.x + Math.cos(a) * r, y: D.y + Math.sin(a) * r });
        D.nextWander = 2.2 + Math.random() * 3.8;
      }
    }
    let vT = 0, wT = 0;
    if (D.goal && D.sit < 0.02) {
      const dx = D.goal.x - D.x, dy = D.goal.y - D.y, dist = Math.hypot(dx, dy);
      const err = wrap(Math.atan2(dy, dx) - D.yaw);
      const vmax = D.mode === "explore" ? 0.24 : 0.42;
      if (dist < 0.035) D.goal = null;
      else {
        wT = clamp(2.6 * err, -1.7, 1.7);
        vT = Math.abs(err) < 0.75 ? clamp(1.3 * dist, 0.06, vmax) * Math.cos(err) : 0.02;
      }
    }
    D.v += (vT - D.v) * Math.min(1, dt * 5);
    D.w += (wT - D.w) * Math.min(1, dt * 6);
    D.x += Math.cos(D.yaw) * D.v * dt; D.y += Math.sin(D.yaw) * D.v * dt; D.yaw = wrap(D.yaw + D.w * dt);

    // --- sit and stand are a body move plus two hind steps ---
    D.sit += (D.sitGoal - D.sit) * Math.min(1, dt * 2.4);

    // --- legs: trot while moving or while any foot is out of place ---
    const off = D.legs.map((l, k) => l.P.distanceTo(nominalWorld(k)));
    const moving = Math.abs(D.v) > 0.015 || Math.abs(D.w) > 0.08;
    const messy = off.some(o => o > 0.03);
    if (!D.gait && (moving || messy)) { D.gait = true; D.phase = 0; }
    if (D.gait) {
      const T = 0.44, before = D.phase;
      D.phase += dt / T;
      const pair = (p) => (p % 1) < 0.5 ? [0, 3] : [1, 2];         // FL+RR, then FR+RL
      if (Math.floor(before * 2) !== Math.floor(D.phase * 2) || before === 0) {
        if (!moving && !messy) { D.gait = false; }
        else {
          // land where the hip will be half a step from now (Raibert's rule)
          const ahead = T / 2;
          const px = D.x + Math.cos(D.yaw) * D.v * ahead, py = D.y + Math.sin(D.yaw) * D.v * ahead, pyaw = D.yaw + D.w * ahead;
          for (const k of pair(D.phase)) {
            const to = nominalWorld(k, px, py, pyaw);
            to.x += Math.cos(D.yaw) * D.v * T / 4; to.y += Math.sin(D.yaw) * D.v * T / 4;
            if (to.distanceTo(D.legs[k].P) > 0.008) startStep(D.legs[k], k, to, T / 2);
          }
        }
      }
    } else if (D.sit > 0.02 || D.sitGoal > 0) {
      // the hind feet step in (or back out) one at a time when sitting
      [2, 3].forEach((k, i) => {
        const l = D.legs[k], want = nominalWorld(k);
        if (!l.swing && l.P.distanceTo(want) > 0.02 && !D.legs[2 + (1 - i)].swing) startStep(l, k, want, 0.32);
      });
    }
    D.legs.forEach(l => {
      if (!l.swing) return;
      l.s = Math.min(1, l.s + dt / l.dur);
      const s = ease(l.s);
      l.P.lerpVectors(l.from, l.to, s);
      l.P.z = FOOT_Z + 0.055 * Math.sin(Math.PI * l.s) * Math.min(1, l.from.distanceTo(l.to) / 0.04 + 0.35);
      if (l.s >= 1) { l.swing = false; l.P.copy(l.to); }
    });

    // --- the body: breathes when still, bobs when trotting, watches you ---
    const breathe = reduce ? 0 : 0.004 * Math.sin(t * 1.7);
    const bob = D.gait ? 0.007 * Math.cos(D.phase * Math.PI * 4) : 0;
    let lookY = 0, lookP = 0;
    if (cursor && !moving && D.sit < 0.5 && !reduce) {
      const e = wrap(Math.atan2(cursor.y - D.y, cursor.x - D.x) - D.yaw);
      lookY = clamp(e, -0.6, 0.6) * 0.32;
      lookP = clamp((Math.hypot(cursor.x - D.x, cursor.y - D.y) - 0.6) * 0.15, -0.08, 0.06);
    }
    D.lookYaw += (lookY - D.lookYaw) * Math.min(1, dt * 3);
    D.lookPitch += (lookP - D.lookPitch) * Math.min(1, dt * 3);
    const zStand = 0.292 + breathe + bob, zSit = 0.215 + breathe * 0.6;
    D.z = zStand + (zSit - zStand) * D.sit;
    D.pitch = -0.42 * D.sit + D.lookPitch + (D.gait ? 0.012 * Math.sin(D.phase * Math.PI * 4) : 0);
    const bx = -0.045 * D.sit;
    const [ox, oy] = R2(bx, 0, D.yaw);
    D.base.group.position.set(D.x + ox, D.y + oy, D.z);
    D.base.group.quaternion.setFromEuler(new THREE.Euler(D.roll, D.pitch, D.yaw + D.lookYaw, "ZYX"));
    go2.root.updateMatrixWorld(true);

    // --- legs reach for their feet ---
    D.legs.forEach(l => {
      ik(l.top, l.joints, l.eff, root.localToWorld(v3.copy(l.P)).clone(), reduce ? 6 : 3, 0.012, [0, null, null], 0);
    });
  }

  function updateArm(dt, t) {
    A.t += dt;
    if (!A.dragging) {
      const since = t - A.released;
      const idle = armIdle(reduce ? 0 : A.t, v2);
      const blend = since < 2.2 ? 0 : ease(Math.min(1, (since - 2.2) / 1.6));
      A.goal.lerp(idle, blend * Math.min(1, dt * 3) + (since > 3.8 ? Math.min(1, dt * 2) : 0));
    }
    A.target.lerp(A.goal, Math.min(1, dt * (A.dragging ? 18 : 6)));
    ik(arm.root, A.j, A.eff, A.target, 4, 0.02, ARM_REST, 0.015);
    const jawWant = A.dragging ? 0.95 : 0.35 + (reduce ? 0 : 0.3 * Math.sin(A.t * 0.9));
    setQ(A.jaw, A.jaw.q + (jawWant - A.jaw.q) * Math.min(1, dt * 4));
  }

  /* ---------- camera and layout ---------- */
  // three's world is (x, z, -y) of MuJoCo's, so this sits between the dog's
  // patch of floor (y around -0.5) and the arm (y = 0.36)
  const look = new THREE.Vector3(0.06, 0.27, 0.12);
  const VIEW = new THREE.Vector3(2.2, 0.62, 1.36);              // front-right, low: you stand at the robots' level
  function layout() {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    canvas.style.width = w + "px"; canvas.style.height = h + "px";
    camera.aspect = w / h;
    // narrow screens: the arm moves in beside the dog, and the camera steps back a little
    const narrow = camera.aspect < 1.15;
    ARM_AT.copy(narrow ? ARM_NARROW : ARM_WIDE); arm.root.position.copy(ARM_AT);
    // a phone frame is small: keep the dog where the camera can see all of it
    Object.assign(REGION, narrow ? { x0: -0.26, x1: 0.02, y0: -0.56, y1: -0.3 } : { x0: -0.42, x1: 0.06, y0: -0.78, y1: -0.18 });
    look.y = narrow ? 0.2 : 0.27;
    if (typeof D !== "undefined") { const g = clampGoal({ x: D.x, y: D.y }); if (g.x !== D.x || g.y !== D.y) D.goal = g; }
    scene.updateMatrixWorld(true);       // first call happens before any render
    // Fit, don't guess: step back until everywhere the dog may stand (plus its
    // body length around it) and the whole arm project inside the frame.
    // the Go2 is ~0.70 m long and ~0.40 m tall at the lidar: 0.31 m covers half a body in any heading
    const R = 0.31, pts = [];
    for (const x of [REGION.x0 - R, REGION.x1 + R]) for (const y of [REGION.y0 - R, REGION.y1 + R])
      for (const z of [0, 0.4]) pts.push(toWorld(x, y, z));
    for (const z of [0, 0.5]) pts.push(toWorld(ARM_AT.x, ARM_AT.y, z), toWorld(ARM_AT.x + 0.3, ARM_AT.y, z));
    const ndcp = new THREE.Vector3();
    let back = 0.3;
    for (; back < 4; back += 0.02) {
      camera.position.copy(look).addScaledVector(VIEW, back);
      camera.lookAt(look); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      if (pts.every(p => { ndcp.copy(p).project(camera); return Math.abs(ndcp.x) < 0.94 && ndcp.y < 0.9 && ndcp.y > -0.97; })) break;
    }
    key.position.set(look.x + 0.9, 2.7, look.z + 0.7);
    key.target.position.copy(look);
  }
  layout();
  new ResizeObserver(layout).observe(stage);

  /* ---------- pointer: drag the arm, send the dog, tap to open ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let cursor = null, press = null, hover = null;
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  };
  const hitWhat = () => {
    const h = ray.intersectObjects([...arm.meshes, ...go2.meshes], false)[0];
    return h ? h.object.userData.robot : null;
  };
  const floorPoint = () => {
    const p = ray.ray.intersectPlane(floorPlane, new THREE.Vector3());
    return p ? toRoot(p) : null;
  };
  function setHover(what) {
    if (what === hover) return;
    hover = what;
    [go2, arm].forEach(r => r.mats.forEach(m => m.emissive.setHex(r.name === what ? 0x1a120a : 0x000000)));
    capDog && capDog.classList.toggle("is-hot", what === "go2");
    capArm && capArm.classList.toggle("is-hot", what === "so101");
    canvas.style.cursor = what === "so101" ? "grab" : what === "go2" ? "pointer" : "crosshair";
  }
  function sendDog(p) {
    if (!p) return;
    D.goal = clampGoal(p);
    if (D.sitGoal) { D.sitGoal = 0; }
    setMode(D.mode === "explore" ? "stay" : D.mode, true);
  }

  canvas.addEventListener("pointermove", (e) => {
    at(e);
    const fp = floorPoint(); if (fp) cursor = fp;
    if (press) {
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6;
      if (moved) press.moved = true;
      if (press.what === "so101" && press.moved) {
        A.dragging = true;
        const p = ray.ray.intersectPlane(A.dragPlane, v1);
        if (p) {
          const local = arm.root.worldToLocal(v2.copy(p));
          const r = Math.hypot(local.x, local.y, local.z - 0.12);
          if (r > 0.36) { const s = 0.36 / r; local.x *= s; local.y *= s; local.z = 0.12 + (local.z - 0.12) * s; }
          local.z = Math.max(0.035, local.z);
          A.goal.copy(arm.root.localToWorld(local));
        }
        canvas.style.cursor = "grabbing";
      } else if ((press.what === "go2" || press.what === "floor") && press.moved && fp) {
        sendDog(fp);
      }
      if (press.moved && e.cancelable && e.pointerType !== "mouse") e.preventDefault();
    } else if (e.pointerType === "mouse") {
      setHover(hitWhat());
    }
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    at(e);
    const what = hitWhat() || "floor";
    press = { x: e.clientX, y: e.clientY, what, moved: false };
    if (what === "so101") {
      A.eff.node.content.localToWorld(v1.copy(A.eff.local));
      A.dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(v2).negate(), v1);
    }
    if (what !== "floor" || e.pointerType === "mouse") { try { canvas.setPointerCapture(e.pointerId); } catch (_) {} }
  });
  const release = (e) => {
    if (!press) return;
    if (!press.moved) {
      if (press.what === "go2" && capDog) location.href = capDog.href;
      else if (press.what === "so101" && capArm) location.href = capArm.href;
      else if (press.what === "floor") { at(e); sendDog(floorPoint()); }
    }
    if (A.dragging) A.released = clock.elapsedTime;
    A.dragging = false; press = null;
    if (e.pointerType === "mouse") setHover(hitWhat());
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", () => { if (A.dragging) A.released = clock.elapsedTime; A.dragging = false; press = null; });
  canvas.addEventListener("pointerleave", () => { cursor = null; if (!press) setHover(null); });

  /* ---------- the dog's commands ---------- */
  const SAY = {
    explore: "Exploring. It picks its own spots, the way DimOS's exploration mode does.",
    sit: "Sitting. Hind feet step in, then the body comes down.",
    stay: "Staying. Click anywhere on the floor and it will walk there.",
  };
  function setMode(m, quiet) {
    D.mode = m;
    if (m === "sit") { D.goal = null; D.sitGoal = 1; } else { D.sitGoal = 0; }
    if (m === "explore") D.nextWander = 0.6;
    if (m === "stay" && !quiet) D.goal = null;
    cmds.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.cmd === m)));
    if (note && !quiet) note.textContent = SAY[m];
  }
  cmds.forEach(b => b.addEventListener("click", () => setMode(b.dataset.cmd)));
  setMode(D.mode, true);

  /* ---------- captions ride under their robots ---------- */
  const placed = {};
  const place = (el, wp) => {
    if (!el) return;
    const p = wp.clone().project(camera);
    let x = (p.x * 0.5 + 0.5) * stage.clientWidth, y = (-p.y * 0.5 + 0.5) * stage.clientHeight + 18;
    const half = el.offsetWidth / 2 + 6;
    x = clamp(x, half, stage.clientWidth - half);
    // if the other caption is already there, sit just below it instead
    const o = placed[el.id === "cap-go2" ? "cap-so101" : "cap-go2"];
    if (o && Math.abs(o.x - x) < (half + o.half) && Math.abs(o.y - y) < 34) y = o.y + 36;
    y = Math.min(y, stage.clientHeight - el.offsetHeight - 4);
    placed[el.id] = { x, y, half };
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translateX(-50%)`;
  };

  /* ---------- loop: only while the bench is on screen ---------- */
  const clock = new THREE.Clock();
  let visible = true, running = false;
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) start(); }, { threshold: 0.01 }).observe(stage);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) start(); });
  function frame() {
    if (!visible || document.hidden) { running = false; return; }
    const dt = Math.min(clock.getDelta(), 1 / 20), t = clock.elapsedTime;
    updateDog(dt, t, cursor);
    updateArm(dt, t);
    renderer.render(scene, camera);
    place(capDog, toWorld(D.x, D.y, 0));
    place(capArm, toWorld(ARM_AT.x, ARM_AT.y, 0));
    requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; clock.getDelta(); requestAnimationFrame(frame); }

  // settle a few frames before revealing, so nobody sees the legs snap into place
  for (let i = 0; i < 40; i++) { updateDog(1 / 60, i / 60, null); updateArm(1 / 60, i / 60); }
  renderer.render(scene, camera);
  stage.classList.add("is-live");
  start();

  /* ---------- loader ---------- */
  async function loadRobot(name) {
    const [meta, buf] = await Promise.all([
      fetch(`assets/robots/${name}.json`).then(r => { if (!r.ok) throw new Error(name + ".json " + r.status); return r.json(); }),
      fetch(`assets/robots/${name}.bin`).then(r => { if (!r.ok) throw new Error(name + ".bin " + r.status); return r.arrayBuffer(); }),
    ]);
    const geos = meta.meshes.map(mh => {
      const q = new Int16Array(buf, mh.v[0], mh.v[1] * 3), pos = new Float32Array(mh.v[1] * 3);
      for (let i = 0; i < mh.v[1]; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = (q[i * 3 + k] + 32767) * mh.scale[k] + mh.lo[k];
      const idx = mh.wide ? new Uint32Array(buf, mh.i[0], mh.i[1]) : new Uint16Array(buf, mh.i[0], mh.i[1]);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      return toCreasedNormals(g, Math.PI / 5);              // CAD edges stay crisp
    });
    const mats = new Map(), meshes = [];
    const mat = (rgba) => {
      const hex = PALETTE[name](rgba);
      if (!mats.has(hex)) mats.set(hex, new THREE.MeshStandardMaterial({
        color: hex, roughness: hex < 0x404040 ? 0.48 : 0.5, metalness: 0.0, side: THREE.DoubleSide, emissive: 0x000000 }));
      return mats.get(hex);
    };
    const nodes = meta.bodies.map((b) => {
      const group = new THREE.Group();
      group.position.fromArray(b.pos);
      group.quaternion.set(b.quat[1], b.quat[2], b.quat[3], b.quat[0]);
      let content = group, joint = null;
      if (b.joint && b.joint.type === "hinge") {
        const pivot = new THREE.Group(), inner = new THREE.Group();
        pivot.position.fromArray(b.joint.anchor);
        inner.position.set(-b.joint.anchor[0], -b.joint.anchor[1], -b.joint.anchor[2]);
        group.add(pivot); pivot.add(inner); content = inner;
        joint = { name: b.joint.name, pivot, axis: new THREE.Vector3().fromArray(b.joint.axis).normalize(), range: b.joint.range, q: 0 };
      }
      return { name: b.name, group, content, joint };
    });
    meta.bodies.forEach((b, i) => { if (i > 0) nodes[b.parent].content.add(nodes[i].group); });
    meta.geoms.forEach(gm => {
      const m = new THREE.Mesh(geos[gm.mesh], mat(gm.rgba));
      m.position.fromArray(gm.pos);
      m.quaternion.set(gm.quat[1], gm.quat[2], gm.quat[3], gm.quat[0]);
      m.castShadow = true;
      m.userData.robot = name;
      nodes[gm.body].content.add(m); meshes.push(m);
    });
    const byName = new Map(nodes.filter(n => n.joint).map(n => [n.joint.name, n.joint]));
    return { name, meta, nodes, meshes, mats: [...mats.values()], root: nodes[0].group,
             joint: (n) => { const j = byName.get(n); if (!j) throw new Error("no joint " + n); return j; } };
  }
}
