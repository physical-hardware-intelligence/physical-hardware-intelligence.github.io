/* ============================================================
   Φ · THE BENCH — the club's machines, live.

   Geometry: the official MuJoCo Menagerie models (unitree_go2,
   trs_so_arm100), exported by the club to assets/robots/*.json|bin.
   Nothing here is drawn by hand.

   The interaction follows each robot's real control surface:
   · each arm takes a target for its gripper, and inverse kinematics
     turns that into one angle per joint, as LeRobot does. Two of them
     fold a towel in half and open it out again, on a loop. The motion
     is scripted here, not a learned policy;
   · the Go2 Air takes body commands only (go there, sit, stay, hello;
     its joint-level API is EDU-only). It walks with planted feet: each
     foot stays put on the floor until its turn to step.

   If WebGL or any asset fails, the still pictures underneath stay.
   ============================================================ */
import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

// On the research page there is no hero bench: the stage is a fixed layer from
// the start, and the robot follows whichever project you are reading.
// ?still=<project> renders that project's robot once, for the phone stills
const STILL = document.body.dataset.stage === "research" && new URLSearchParams(location.search).get("still");
const PAGE = !!STILL || (document.body.dataset.stage === "research" && matchMedia("(min-width:901px)").matches);
const stage = document.getElementById("benchStage") || (PAGE ? document.createElement("div") : null);
const noStage = () => document.documentElement.classList.remove("has-stage");
if (stage) boot().catch(err => { noStage(); console.warn("bench: staying on the stills", err); });

async function boot() {
  const probe = document.createElement("canvas");
  if (!(probe.getContext("webgl2") || probe.getContext("webgl"))) { noStage(); return; }

  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const count = (name) => { if (window.phiCount) window.phiCount(name); };   // analytics.js; a no-op until it is switched on
  const capDog = document.getElementById("cap-go2"), capArm = document.getElementById("cap-so101");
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

  /* ---------- load the robots ---------- */
  const PALETTE = {        // Menagerie colours -> the machines as they look on our bench
    go2:   (c) => c[0] < 0.05 ? 0x1f1e1c : c[2] > c[0] + 0.05 ? 0x9c9c9a : c[0] > 0.97 ? 0xe9e9e6 : 0xd2d2cf,
    so101: (c) => c[0] < 0.2 ? 0x262523 : 0xeeede9,
  };
  const fetched = new Map();
  const [go2, armL, armR] = await Promise.all([loadRobot("go2"), loadRobot("so101"), loadRobot("so101")]);

  // the folding rig: two arms side by side facing a towel, as on our table.
  // Rig frame: +x runs from the arms towards the towel, z up.
  const rig = new THREE.Group();
  root.add(go2.root, rig);
  rig.add(armL.root, armR.root);
  const SEP = 0.2;                              // each arm's base sits SEP either side of the middle

  stage.appendChild(canvas);

  /* ---------- kinematics helpers ---------- */
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
  function setQ(j, v) {
    j.q = Math.min(j.range[1], Math.max(j.range[0], v));
    j.pivot.quaternion.setFromAxisAngle(j.axis, j.q);
  }
  function solveN(A, b) {               // Gaussian elimination with partial pivoting
    const n = b.length, m = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
      [m[c], m[p]] = [m[p], m[c]];
      const d = m[c][c] || 1e-12;
      for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c] / d; for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k]; }
    }
    return m.map((r, i) => r[n] / (r[i] || 1e-12));
  }
  // damped least squares, Jacobian by finite differences on the real chain.
  // pts: [[node, localPoint, worldTarget, weight], ...]
  const cur = [new THREE.Vector3(), new THREE.Vector3()], probeV = new THREE.Vector3();
  function ik(chainTop, joints, pts, iters, lambda, rest, restW) {
    const where = () => { chainTop.updateMatrixWorld(true); pts.forEach((p, i) => p[0].localToWorld(cur[i].copy(p[1]))); };
    for (let it = 0; it < iters; it++) {
      where();
      const e = [], J = joints.map(() => []);
      let err = 0;
      pts.forEach((p, i) => { const w = Math.sqrt(p[3]); const d = v3.subVectors(p[2], cur[i]); e.push(d.x * w, d.y * w, d.z * w); err += d.lengthSq(); });
      if (err < 1e-10) break;
      joints.forEach((j, k) => {
        const q = j.q; setQ(j, q + 1e-3); chainTop.updateMatrixWorld(true);
        pts.forEach((p, i) => {
          p[0].localToWorld(probeV.copy(p[1]));
          const w = Math.sqrt(p[3]) * 1e3;
          J[k].push((probeV.x - cur[i].x) * w, (probeV.y - cur[i].y) * w, (probeV.z - cur[i].z) * w);
        });
        setQ(j, q);
      });
      const H = joints.map((_, r) => joints.map((_, c) => {
        let s = r === c ? lambda * lambda : 0;
        for (let i = 0; i < e.length; i++) s += J[r][i] * J[c][i];
        return s;
      }));
      const g = joints.map((_, r) => { let s = 0; for (let i = 0; i < e.length; i++) s += J[r][i] * e[i]; return s; });
      const dq = solveN(H, g);
      joints.forEach((j, k) => {
        let d = dq[k];
        if (rest && rest[k] != null) d += restW * (rest[k] - j.q);
        setQ(j, j.q + Math.max(-0.25, Math.min(0.25, d)));
      });
    }
    chainTop.updateMatrixWorld(true);
  }
  const toWorld = (x, y, z, out = new THREE.Vector3()) => root.localToWorld(out.set(x, y, z));
  const toRoot = (w, out = new THREE.Vector3()) => root.worldToLocal(out.copy(w));
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const ease = (s) => s * s * (3 - 2 * s);

  /* ---------- the two arms ---------- */
  const ARM_REST = [0, -1.9, 1.7, 0.9];
  const JAW = { open: 0.8, shut: 0.02, rest: 0.3, drag: 0.95 };
  const AUX = 0.06;                     // a point 6 cm back up the gripper, to keep it pointing down
  const arms = [armL, armR].map((r, i) => {
    const side = i === 0 ? 1 : -1;
    const a = {
      r, side, i,
      j: ["Rotation", "Pitch", "Elbow", "Wrist_Pitch"].map(n => r.joint(n)),
      roll: r.joint("Wrist_Roll"), jaw: r.joint("Jaw"),
      hand: r.nodes[r.meta.tcp.body].content,
      tip: new THREE.Vector3().fromArray(r.meta.tcp.pos),
      goal: new THREE.Vector3(), target: new THREE.Vector3(), from: new THREE.Vector3(),
      jawGoal: 0.3, down: 1, dragging: false, plane: new THREE.Plane(),
    };
    a.aux = a.tip.clone().multiplyScalar(1 - AUX / a.tip.length());
    ARM_REST.forEach((q, k) => setQ(a.j[k], q)); setQ(a.roll, 0); setQ(a.jaw, JAW.rest);
    r.meshes.forEach(m => { m.userData.arm = i; });
    return a;
  });
  // which way does an arm face at rest? Turn each so it faces the towel (rig +x),
  // angled a touch inwards, the way a bimanual pair is usually set up.
  rig.updateMatrixWorld(true);
  arms.forEach(a => {
    a.hand.localToWorld(v1.copy(a.tip)); a.r.root.worldToLocal(v1);
    a.r.root.rotation.z = -Math.atan2(v1.y, v1.x) - a.side * 0.12;
    a.r.root.position.set(0, a.side * SEP, 0);
  });

  /* ---------- the towel ---------- */
  // Inextensible fold: the far half curls round a crease of radius r and lies
  // back over the near half. Both grippers hold the far corners, so the edge
  // between them stays straight and the cloth sags a little in between.
  const TOWEL = { L: 0.2, W: 0.24, cx: 0.2, r: 0.006, th: 0, om: 0, held: false, falling: false };
  const NS = 44, NW = 12;
  function clothAt(s, w, th, out) {
    const { r, L, W, cx } = TOWEL;
    let x = s, z = 0;
    if (s > 0) {
      const a = r * th;
      if (s <= a) { const ph = s / r; x = r * Math.sin(ph); z = r * (1 - Math.cos(ph)); }
      else { x = r * Math.sin(th) + (s - a) * Math.cos(th); z = r * (1 - Math.cos(th)) + (s - a) * Math.sin(th); }
      const f = Math.min(1, s / (L / 2)), q = 2 * w / W, env = Math.sin(th);
      z -= env * (0.006 * Math.sin(Math.PI * f) + 0.012 * f * f * (1 - q * q));
      if (z < 0) z = 0;
    }
    return out.set(cx + x, w, z + 0.0016);
  }
  const towelGeo = new THREE.BufferGeometry();
  {
    const n = (NS + 1) * (NW + 1), uv = new Float32Array(n * 2), idx = [];
    for (let i = 0; i <= NS; i++) for (let k = 0; k <= NW; k++) { const v = i * (NW + 1) + k; uv[v * 2] = i / NS; uv[v * 2 + 1] = k / NW; }
    for (let i = 0; i < NS; i++) for (let k = 0; k < NW; k++) {
      const a = i * (NW + 1) + k, b = a + NW + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    towelGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    towelGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    towelGeo.setIndex(idx);
  }
  function shapeTowel() {
    const P = towelGeo.attributes.position, { L, W } = TOWEL;
    for (let i = 0; i <= NS; i++) for (let k = 0; k <= NW; k++) {
      clothAt(-L / 2 + L * i / NS, -W / 2 + W * k / NW, TOWEL.th, v1);
      P.setXYZ(i * (NW + 1) + k, v1.x, v1.y, v1.z);
    }
    P.needsUpdate = true;
    towelGeo.computeVertexNormals();
    towelGeo.computeBoundingSphere();
  }
  const towel = new THREE.Mesh(towelGeo, new THREE.MeshStandardMaterial({
    map: towelTexture(), roughness: 0.93, metalness: 0, side: THREE.DoubleSide, emissive: 0x000000 }));
  towel.castShadow = towel.receiveShadow = true;
  towel.userData.robot = "so101";
  rig.add(towel);
  shapeTowel();

  /* ---------- Squint's task: a red cube, a bin ----------
     One arm picks the cube, drops it in the bin, takes it out again and
     sets it down somewhere new. Scripted here, as the towel is. */
  const CUBE = 0.035, BIN = { x: 0.15, y: SEP + 0.13, w: 0.11, h: 0.05, t: 0.004 };
  const cubeMat = new THREE.MeshStandardMaterial({ color: 0xb23a2e, roughness: 0.55, emissive: 0x000000 });
  const binMat = new THREE.MeshStandardMaterial({ color: 0xc4baa8, roughness: 0.8, side: THREE.DoubleSide, emissive: 0x000000 });
  const cube = new THREE.Mesh(new THREE.BoxGeometry(CUBE, CUBE, CUBE), cubeMat);
  const bin = new THREE.Group(), binParts = [];
  for (const [w, d, h, x, y, z] of [
    [BIN.w, BIN.w, BIN.t, 0, 0, BIN.t / 2],
    [BIN.t, BIN.w, BIN.h, -BIN.w / 2, 0, BIN.h / 2], [BIN.t, BIN.w, BIN.h, BIN.w / 2, 0, BIN.h / 2],
    [BIN.w, BIN.t, BIN.h, 0, -BIN.w / 2, BIN.h / 2], [BIN.w, BIN.t, BIN.h, 0, BIN.w / 2, BIN.h / 2]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, d, h), binMat);
    m.position.set(x, y, z); bin.add(m); binParts.push(m);
  }
  bin.position.set(BIN.x, BIN.y, 0);
  [cube, ...binParts].forEach(m => { m.castShadow = m.receiveShadow = true; m.visible = false; });
  rig.add(cube, bin);
  const SPOTS = [[0.21, SEP - 0.09], [0.25, SEP - 0.01], [0.19, SEP - 0.14], [0.23, SEP - 0.06]];
  const CB = { pos: new THREE.Vector3(SPOTS[0][0], SPOTS[0][1], CUBE / 2), vz: 0, held: false, spot: 0,
               steps: null, k: 0, u: 0, from: new THREE.Vector3(), waitUntil: 0 };
  cube.position.copy(CB.pos);
  const inBin = (p) => Math.abs(p.x - BIN.x) < BIN.w / 2 && Math.abs(p.y - BIN.y) < BIN.w / 2;
  const restZ = (p) => (inBin(p) ? BIN.t : 0) + CUBE / 2;
  const tcpAt = (p, dz = 0) => new THREE.Vector3(p.x, p.y, p.z + 0.004 + dz);
  function cubePlan() {
    const from = CB.pos.clone(), fromBin = inBin(from);
    let to;
    if (fromBin) { CB.spot = (CB.spot + 1) % SPOTS.length; to = new THREE.Vector3(SPOTS[CB.spot][0], SPOTS[CB.spot][1], CUBE / 2); }
    else to = new THREE.Vector3(BIN.x, BIN.y, BIN.h + 0.03);          // let go just above the rim
    const up = 0.13;
    return [
      { dur: 1.2, to: tcpAt(from, 0.08), jaw: JAW.open, arc: 0.02 },
      { dur: 0.8, to: tcpAt(from) },
      { dur: 0.4, jaw: 0.3, grip: true },
      { dur: 0.7, to: tcpAt(new THREE.Vector3(from.x, from.y, up)) },
      { dur: 1.3, to: tcpAt(new THREE.Vector3(to.x, to.y, up)), arc: 0.02 },
      { dur: 0.6, to: tcpAt(to) },
      { dur: 0.35, jaw: JAW.open, release: true },
      { dur: 0.6, to: tcpAt(to, 0.08) },
      { dur: 1.0, to: new THREE.Vector3(0.17, SEP - 0.04, 0.15), jaw: JAW.rest },
      { dur: fromBin ? 1.4 : 0.9 },
    ];
  }
  function runCube(dt, t) {
    const a = arms[0];
    if (!CB.held && CB.pos.z > restZ(CB.pos) + 1e-4) {             // let go: it drops
      CB.vz -= 9.8 * dt; CB.pos.z = Math.max(restZ(CB.pos), CB.pos.z + CB.vz * dt);
      if (CB.pos.z <= restZ(CB.pos)) CB.vz = 0;
    }
    if (a.dragging) { if (CB.held) { CB.held = false; CB.vz = 0; } CB.steps = null; CB.waitUntil = t + 1.6; }
    else if (!reduce && t >= CB.waitUntil) {
      if (!CB.steps) { CB.steps = cubePlan(); CB.k = 0; CB.u = 0; CB.from.copy(a.goal); }
      const st = CB.steps[CB.k];
      CB.u = Math.min(1, CB.u + dt / st.dur);
      if (st.to) { a.goal.lerpVectors(CB.from, st.to, ease(CB.u)); if (st.arc) a.goal.z += st.arc * Math.sin(Math.PI * CB.u); }
      if (st.jaw != null) a.jawGoal = st.jaw;
      if (st.grip && CB.u > 0.6) CB.held = true;
      if (st.release && CB.u > 0.2) CB.held = false;
      if (CB.u >= 1) { CB.k++; CB.u = 0; if (CB.k >= CB.steps.length) CB.steps = null; else CB.from.copy(a.goal); }
    }
    if (CB.held) { a.hand.localToWorld(v1.copy(a.tip)); rig.worldToLocal(v1); CB.pos.set(v1.x, v1.y, v1.z - 0.004); }
    cube.position.copy(CB.pos);
  }

  // where each gripper takes hold: the far corners, just inside the hem
  const lift = new THREE.Vector3();
  const grasp = (i, th, out) => clothAt(TOWEL.L / 2 - 0.006, arms[i].side * TOWEL.W / 2 * 0.86, th, out).add(lift.set(0, 0, 0.004));
  const above = (i, th, out) => grasp(i, th, out).add(lift.set(0, 0, 0.07));
  const home = (i, out) => out.set(0.16, arms[i].side * (SEP - 0.04), 0.12);

  /* ---------- the job: fold, look, unfold, look ---------- */
  function plan(kind) {
    const a = kind === "fold" ? 0 : Math.PI, b = Math.PI - a;
    return [
      { dur: 1.4, to: (i, o) => above(i, a, o), jaw: JAW.open, arc: 0.03 },
      { dur: 0.75, to: (i, o) => grasp(i, a, o) },
      { dur: 0.45, jaw: JAW.shut, grip: true },
      { dur: 3.4, fold: [a, b] },
      { dur: 0.4, jaw: JAW.open, release: true },
      { dur: 0.7, to: (i, o) => above(i, b, o) },
      { dur: 1.4, to: (i, o) => home(i, o), jaw: JAW.rest, arc: 0.02 },
      { dur: kind === "fold" ? 2.6 : 1.8 },
    ];
  }
  const job = { steps: null, k: 0, u: 0, paused: false, resumeAt: 0 };
  function beginStep() { arms.forEach(a => a.from.copy(a.goal)); }
  function runJob(dt, t) {
    if (TOWEL.falling) {                        // let go mid-fold: the cloth drops to whichever side is nearer
      const want = TOWEL.th > Math.PI / 2 ? Math.PI : 0, sg = Math.sign(want - TOWEL.th) || 1;
      TOWEL.om += sg * 9 * dt; TOWEL.th += TOWEL.om * dt;
      if ((want - TOWEL.th) * sg <= 0) { TOWEL.th = want; TOWEL.om = 0; TOWEL.falling = false; }
    }
    if (SV.view !== "squint" && (CB.held || CB.steps)) {   // left mid-task: set the cube down where it is
      CB.held = false; CB.steps = null; CB.pos.z = restZ(CB.pos); CB.vz = 0; cube.position.copy(CB.pos);
    }
    if (SV.view === "squint") {
      if (!job.paused) interrupt();
      job.resumeAt = t + 0.8;
      runCube(dt, t);
      return;
    }
    if (SV.view === "mimic" && MIMIC.at > 0 && t - MIMIC.at < 4 && !reduce) {
      if (!job.paused) interrupt();
      job.resumeAt = t + 0.8;
      const a = arms[0];
      if (!a.dragging) { a.goal.lerp(MIMIC.goal, Math.min(1, dt * 7)); a.jawGoal = MIMIC.down ? 0.04 : 0.75; }
      return;
    }
    if (SV.view === "solo" || SV.view === "mimic") {
      if (!job.paused) interrupt();
      job.resumeAt = t + 0.8;                   // the fold picks up again once both arms are back
      const a = arms[0];
      if (!a.dragging && !reduce) {
        v2.set(0.19 + 0.035 * Math.sin(t * 0.42), SEP - 0.05 + 0.06 * Math.sin(t * 0.27), 0.17 + 0.035 * Math.sin(t * 0.61));
        a.goal.lerp(v2, Math.min(1, dt * 1.5)); a.jawGoal = 0.35 + 0.3 * Math.sin(t * 0.9);
      }
      return;
    }
    if (reduce || arms.some(a => a.dragging)) return;
    if (job.paused) { if (t < job.resumeAt || TOWEL.falling) return; job.paused = false; job.steps = null; }
    if (!job.steps) { job.steps = plan(TOWEL.th > Math.PI / 2 ? "unfold" : "fold"); job.k = 0; job.u = 0; beginStep(); }
    const st = job.steps[job.k];
    job.u = Math.min(1, job.u + dt / st.dur);
    const e = ease(job.u);
    arms.forEach((a, i) => {
      if (st.to) {
        st.to(i, v2); a.goal.lerpVectors(a.from, v2, e);
        if (st.arc) a.goal.z += st.arc * Math.sin(Math.PI * job.u);
      }
      if (st.jaw != null) a.jawGoal = st.jaw;
    });
    if (st.grip && job.u > 0.6) TOWEL.held = true;
    if (st.fold) {
      TOWEL.th = st.fold[0] + (st.fold[1] - st.fold[0]) * e;
      arms.forEach((a, i) => grasp(i, TOWEL.th, a.goal));
    }
    if (st.release && job.u > 0.3) TOWEL.held = false;
    if (job.u >= 1) { job.k++; job.u = 0; if (job.k >= job.steps.length) job.steps = null; else beginStep(); }
  }
  // robo_mimic drives the arm with your hand; here the hand is your pointer
  const MIMIC = { goal: new THREE.Vector3(0.18, SEP - 0.04, 0.16), at: -1, down: false };
  function interrupt() {
    job.paused = true; job.steps = null; job.resumeAt = Infinity;
    if (TOWEL.held) { TOWEL.held = false; TOWEL.falling = true; TOWEL.om = 0; }
  }

  const axisR = new THREE.Vector3(), tgtW = new THREE.Vector3(), auxW = new THREE.Vector3();
  function updateArms(dt) {
    arms.forEach(a => {
      a.down += ((a.dragging ? 0 : 1) - a.down) * Math.min(1, dt * 3);
      if (a.dragging) a.target.lerp(a.goal, Math.min(1, dt * 18)); else a.target.copy(a.goal);
      rig.localToWorld(tgtW.copy(a.target));
      const pts = [[a.hand, a.tip, tgtW, 1]];
      if (a.down > 0.02) {
        // point the gripper down, leaning a little away from its own base
        axisR.set(a.target.x, a.target.y - a.side * SEP, 0).normalize().multiplyScalar(0.4);
        axisR.z = -1; axisR.normalize();
        rig.localToWorld(auxW.copy(a.target).addScaledVector(axisR, -AUX));
        pts.push([a.hand, a.aux, auxW, 0.5 * a.down]);
      }
      ik(a.r.root, a.j, pts, 4, 0.02, ARM_REST, 0.006);
      const jw = a.dragging ? JAW.drag : a.jawGoal;
      setQ(a.jaw, a.jaw.q + (jw - a.jaw.q) * Math.min(1, dt * 7));
    });
  }
  arms.forEach((a, i) => { home(i, a.goal); a.target.copy(a.goal); });

  /* ---------- the dog ---------- */
  const LEGS = ["FL", "FR", "RL", "RR"];
  const NOMINAL = go2.meta.feet.map(f => new THREE.Vector2(f.home[0], f.home[1]));
  const FOOT_Z = 0.022;
  const D = {
    base: go2.nodes.find(n => n.name === "base"),
    legs: LEGS.map((L, k) => ({
      joints: ["hip", "thigh", "calf"].map(p => go2.joint(`${L}_${p}_joint`)),
      top: go2.nodes.find(n => n.name === `${L}_hip`).group,
      foot: go2.nodes[go2.meta.feet[k].body].content, local: new THREE.Vector3().fromArray(go2.meta.feet[k].pos),
      P: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(),
      swing: false, s: 0, dur: 0.21,
    })),
    x: -0.18, y: -0.48, yaw: 0.55, v: 0, w: 0,
    z: 0.29, pitch: 0, roll: 0, lookYaw: 0, lookPitch: 0,
    mode: reduce ? "stay" : "explore", goal: null, nextWander: 1.6, phase: 0, gait: false,
    sit: 0, sitGoal: 0,
    hello: false, waving: false, waveT: 0, face: 0, paw: new THREE.Vector3(),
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
  const RIG = { x: 0.4, y: 0.24, yaw: -0.5 };                        // reset per screen in layout()
  const rigMid = () => { const [dx, dy] = R2(0.12, 0, RIG.yaw); return new THREE.Vector2(RIG.x + dx, RIG.y + dy); };
  function clampGoal(p) {
    const g = new THREE.Vector2(clamp(p.x, REGION.x0, REGION.x1), clamp(p.y, REGION.y0, REGION.y1));
    const a = rigMid(), d = g.clone().sub(a);
    if (d.length() < 0.5) g.copy(a.add(d.setLength(0.5)));          // walk round the table, not through it
    return g;
  }

  function startStep(l, to, dur) {
    l.from.copy(l.P); l.to.copy(to); l.s = 0; l.swing = true; l.dur = dur;
  }

  // Hello: face whoever is there, sit back a little, lift a front paw and wave it.
  function sayHello() {
    if (D.hello) return;
    if (SV.mode === "home") count("dog-hello");
    D.goal = null; D.sitGoal = 0; D.hello = true; D.waving = false; D.waveT = 0;
    const c = toRoot(camera.position, v1);
    D.face = Math.atan2(c.y - D.y, c.x - D.x);
  }
  const WAVE = 2.8;

  function updateDog(dt, t, cursor) {
    // --- decide where to go ---
    if (D.mode === "explore" && !D.goal && D.sit < 0.02 && !D.hello && !reduce) {
      D.nextWander -= dt;
      if (D.nextWander <= 0) {
        const a = Math.random() * Math.PI * 2, r = 0.22 + Math.random() * 0.35;
        D.goal = clampGoal({ x: D.x + Math.cos(a) * r, y: D.y + Math.sin(a) * r });
        D.nextWander = 2.2 + Math.random() * 3.8;
      }
    }
    let vT = 0, wT = 0;
    if (D.hello && !D.waving) {
      const err = wrap(D.face - D.yaw);
      if (Math.abs(err) > 0.12) wT = clamp(2.6 * err, -1.5, 1.5);
      else if (!D.gait && Math.abs(D.w) < 0.05 && D.sit < 0.05 && !D.legs.some(l => l.swing)) {
        D.waving = true; D.waveT = 0; D.paw.copy(D.legs[0].P);
      }
    } else if (D.goal && D.sit < 0.02) {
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

    // --- the wave: an envelope up, a few waves, back down onto the same spot ---
    let h = 0;
    if (D.waving) {
      D.waveT += dt;
      h = ease(clamp(D.waveT / 0.5, 0, 1)) * ease(clamp((WAVE - D.waveT) / 0.5, 0, 1));
      if (D.waveT >= WAVE) { D.waving = false; D.hello = false; D.legs[0].P.copy(D.paw); h = 0; }
    }

    // --- legs: trot while moving or while any foot is out of place ---
    const off = D.legs.map((l, k) => l.P.distanceTo(nominalWorld(k)));
    const moving = Math.abs(D.v) > 0.015 || Math.abs(D.w) > 0.08;
    const messy = off.some(o => o > 0.03);
    if (!D.gait && !D.waving && (moving || messy)) { D.gait = true; D.phase = 0; }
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
            if (to.distanceTo(D.legs[k].P) > 0.008) startStep(D.legs[k], to, T / 2);
          }
        }
      }
    } else if (D.sit > 0.02 || D.sitGoal > 0) {
      // the hind feet step in (or back out) one at a time when sitting
      [2, 3].forEach((k, i) => {
        const l = D.legs[k], want = nominalWorld(k);
        if (!l.swing && l.P.distanceTo(want) > 0.02 && !D.legs[2 + (1 - i)].swing) startStep(l, want, 0.32);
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
    if (D.waving) {
      const fx = Math.cos(D.yaw), fy = Math.sin(D.yaw), wv = Math.sin(D.waveT * 10.5) * h;
      D.legs[0].P.set(D.paw.x + fx * 0.11 * h - fy * 0.03 * wv, D.paw.y + fy * 0.11 * h + fx * 0.03 * wv,
                      D.paw.z + 0.19 * h + 0.025 * wv);
    }

    // --- the body: breathes when still, bobs when trotting, watches you ---
    const breathe = reduce ? 0 : 0.004 * Math.sin(t * 1.7);
    const bob = D.gait ? 0.007 * Math.cos(D.phase * Math.PI * 4) : 0;
    let lookY = 0, lookP = 0;
    if (cursor && !moving && D.sit < 0.5 && !D.hello && !reduce) {
      const e = wrap(Math.atan2(cursor.y - D.y, cursor.x - D.x) - D.yaw);
      lookY = clamp(e, -0.6, 0.6) * 0.32;
      lookP = clamp((Math.hypot(cursor.x - D.x, cursor.y - D.y) - 0.6) * 0.15, -0.08, 0.06);
    }
    D.lookYaw += (lookY - D.lookYaw) * Math.min(1, dt * 3);
    D.lookPitch += (lookP - D.lookPitch) * Math.min(1, dt * 3);
    const zStand = 0.292 + breathe + bob, zSit = 0.215 + breathe * 0.6;
    D.z = zStand + (zSit - zStand) * D.sit - 0.03 * h;
    D.pitch = -0.42 * D.sit - 0.26 * h + D.lookPitch + (D.gait ? 0.012 * Math.sin(D.phase * Math.PI * 4) : 0);
    D.roll = 0.05 * h;                              // weight onto the three feet still down
    const bx = -0.045 * D.sit - 0.04 * h;
    const [ox, oy] = R2(bx, -0.012 * h, D.yaw);
    D.base.group.position.set(D.x + ox, D.y + oy, D.z);
    D.base.group.quaternion.setFromEuler(new THREE.Euler(D.roll, D.pitch, D.yaw + D.lookYaw, "ZYX"));
    go2.root.updateMatrixWorld(true);

    // --- legs reach for their feet ---
    D.legs.forEach(l => {
      ik(l.top, l.joints, [[l.foot, l.local, root.localToWorld(v2.copy(l.P)), 1]], reduce ? 6 : 3, 0.012, [0, null, null], 0);
    });
  }

  /* ---------- camera and layout ---------- */
  // three's world is (x, z, -y) of MuJoCo's
  const look = new THREE.Vector3(0.06, 0.27, 0.12);
  const VIEW = new THREE.Vector3(2.2, 0.62, 1.36);              // front-right, low: you stand at the robots' level
  function layout() {
    if (SV.mode !== "home") { fitWindow(); return; }
    homeShot();
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    canvas.style.width = w + "px"; canvas.style.height = h + "px";
    camera.aspect = w / h; camera.clearViewOffset();
    camera.position.copy(HOME.pos); camera.lookAt(HOME.look);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  function homeShot() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.clearViewOffset();
    // narrow screens: the table moves in beside the dog, and the camera steps back a little
    const narrow = camera.aspect < 1.15;
    Object.assign(RIG, narrow ? { x: 0.3, y: 0.0, yaw: -0.5 } : { x: 0.34, y: 0.16, yaw: -0.5 });
    rig.position.set(RIG.x, RIG.y, 0); rig.rotation.z = RIG.yaw;
    // a phone frame is small: keep the dog where the camera can see all of it
    Object.assign(REGION, narrow ? { x0: -0.2, x1: -0.02, y0: -0.52, y1: -0.36 } : { x0: -0.42, x1: 0.06, y0: -0.78, y1: -0.18 });
    { const g = clampGoal({ x: D.x, y: D.y }); if (g.x !== D.x || g.y !== D.y) D.goal = g; }
    scene.updateMatrixWorld(true);       // first call happens before any render
    // Fit, don't guess: step back until everywhere the dog may stand (plus its
    // body length around it) and the whole table project inside the frame.
    // the Go2 is ~0.70 m long and ~0.40 m tall at the lidar: 0.31 m covers half a body in any heading
    const R = 0.33, pts = [];
    for (const x of [REGION.x0 - R, REGION.x1 + R]) for (const y of [REGION.y0 - R, REGION.y1 + R])
      for (const z of [0, 0.4]) pts.push(toWorld(x, y, z));
    for (const x of [-0.08, 0.34]) for (const y of [-SEP - 0.06, SEP + 0.06]) for (const z of [0, 0.34])
      pts.push(rig.localToWorld(new THREE.Vector3(x, y, z)));
    const ndcp = new THREE.Vector3(), up = new THREE.Vector3(), right = new THREE.Vector3();
    look.set(0.06, narrow ? 0.2 : 0.27, 0.12);
    // fit, then slide the view so the robots sit in the middle of the frame,
    // then fit again: a few rounds settle it
    let back = 0.3;
    for (let round = 0; round < 4; round++) {
      for (back = 0.3; back < 4; back += 0.02) {
        camera.position.copy(look).addScaledVector(VIEW, back);
        camera.lookAt(look); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
        if (pts.every(p => { ndcp.copy(p).project(camera); return Math.abs(ndcp.x) < 0.94 && Math.abs(ndcp.y) < 0.92; })) break;
      }
      let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
      pts.forEach(p => { ndcp.copy(p).project(camera); x0 = Math.min(x0, ndcp.x); x1 = Math.max(x1, ndcp.x); y0 = Math.min(y0, ndcp.y); y1 = Math.max(y1, ndcp.y); });
      const half = camera.position.distanceTo(look) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      camera.matrixWorld.extractBasis(right, up, v3);
      look.addScaledVector(right, (x0 + x1) / 2 * half * camera.aspect).addScaledVector(up, (y0 + y1) / 2 * half);
    }
    HOME.pos.copy(look).addScaledVector(VIEW, back); HOME.look.copy(look);
    key.position.set(look.x + 0.9, 2.7, look.z + 0.7);
    key.target.position.copy(look);
  }

  /* ---------- a robot's project: the page changes, the robot stays ----------
     As on chris.vg: the stage leaves the hero for a fixed layer behind the
     whole window without a single pixel moving. Then the camera glides so the
     robot you chose sits to the right of its project's text, and the other
     robot steps out of the picture. Back reverses it exactly. */
  const HOME = { pos: new THREE.Vector3(), look: new THREE.Vector3() };
  const studyEl = document.getElementById("study"), studyBody = document.getElementById("studyBody");
  const navEl = document.getElementById("nav");
  const PROJECT = { so101: "folding", go2: "go2" }, ROBOT = { folding: "so101", go2: "go2" };
  const SV = { mode: "home", id: null, from: null, to: null, t: 1, homeY: 0, pushed: false, prevMode: null,
               cur: null, view: "all", fade: { go2: 1, a: 1, b: 1, towel: 1, cube: 0 } };
  // who is in the picture: everyone, the folding pair, one arm, or the dog
  const VIEWS = { all: { go2: 1, a: 1, b: 1, towel: 1, cube: 0 }, pair: { go2: 0, a: 1, b: 1, towel: 1, cube: 0 },
                  solo: { go2: 0, a: 1, b: 0, towel: 0, cube: 0 }, squint: { go2: 0, a: 1, b: 0, towel: 0, cube: 1 },
                  mimic: { go2: 0, a: 1, b: 0, towel: 0, cube: 0 }, go2: { go2: 1, a: 0, b: 0, towel: 0, cube: 0 } };
  const VIEW_OF = { folding: "pair", go2: "go2", squint: "squint", studio: "solo", "robo-mimic": "mimic" };
  const newShot = () => ({ fullW: 1, fullH: 1, offX: 0, offY: 0, pos: new THREE.Vector3(), look: new THREE.Vector3() });
  // the home view, described over the whole window: same picture, bigger canvas
  function homeOverWindow() {
    const r = stage.getBoundingClientRect(), s = newShot();
    s.fullW = r.width; s.fullH = r.height; s.offX = -r.left; s.offY = -r.top;
    s.pos.copy(HOME.pos); s.look.copy(HOME.look);
    return s;
  }
  const wideStudy = () => innerWidth > 900;
  const studyShot = (id) => shotFor(VIEW_OF[id] || "all");
  function shotFor(view) {
    const vw = innerWidth, vh = innerHeight, navH = navEl ? navEl.offsetHeight : 64;
    let A;
    if (STILL) A = { x0: 0, x1: vw, y0: 0, y1: vh };
    else if (wideStudy()) {
      const colEl = PAGE ? document.querySelector(".rs-toc") : studyEl.querySelector(".study-col");
      const col = colEl.getBoundingClientRect();
      A = { x0: Math.min(col.right + 24, vw * 0.62), x1: vw - 16, y0: navH, y1: vh };
    } else A = { x0: 0, x1: vw, y0: navH, y1: navH + vh * 0.38 };
    const s = newShot();
    s.fullW = vw; s.fullH = vh; s.offX = vw / 2 - (A.x0 + A.x1) / 2; s.offY = vh / 2 - (A.y0 + A.y1) / 2;
    const fw = (A.x1 - A.x0) / vw, fh = (A.y1 - A.y0) / vh;
    const pts = [];
    if (view === "pair" || view === "all")
      for (const x of [-0.08, 0.32]) for (const y of [-SEP - 0.05, SEP + 0.05]) for (const z of [0, 0.3])
        pts.push(rig.localToWorld(new THREE.Vector3(x, y, z)));
    if (view === "squint")                     // one arm, the cube and the bin
      for (const x of [-0.08, 0.3]) for (const y of [SEP - 0.18, SEP + 0.2]) for (const z of [0, 0.3])
        pts.push(rig.localToWorld(new THREE.Vector3(x, y, z)));
    if (view === "solo" || view === "mimic")   // one arm, room for its reach
      for (const x of [-0.08, 0.3]) for (const y of [SEP - 0.16, SEP + 0.08]) for (const z of [0, 0.34])
        pts.push(rig.localToWorld(new THREE.Vector3(x, y, z)));
    if (view === "go2" || view === "all")      // the dog stays put; a body-length box round it, any heading
      for (const dx of [-0.36, 0.36]) for (const dy of [-0.36, 0.36]) for (const z of [0, 0.44]) pts.push(toWorld(D.x + dx, D.y + dy, z));
    const L = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
    camera.aspect = vw / vh; camera.clearViewOffset(); camera.updateProjectionMatrix();
    const dir = new THREE.Vector3(VIEW.x, VIEW.y * 1.7, VIEW.z).normalize(), q = new THREE.Vector3();
    let d = 0.5;
    for (; d < 14; d += 0.02) {
      camera.position.copy(L).addScaledVector(dir, d); camera.lookAt(L); camera.updateMatrixWorld();
      if (pts.every(p => { q.copy(p).project(camera); return Math.abs(q.x) < fw * 0.84 && Math.abs(q.y) < fh * 0.8; })) break;
    }
    s.pos.copy(L).addScaledVector(dir, d); s.look.copy(L);
    return s;
  }
  const lk = new THREE.Vector3(), mix = (a, b, e) => a + (b - a) * e;
  function applyShot(a, b, e) {
    const c = SV.cur || (SV.cur = newShot());
    c.fullW = mix(a.fullW, b.fullW, e); c.fullH = mix(a.fullH, b.fullH, e);
    c.offX = mix(a.offX, b.offX, e); c.offY = mix(a.offY, b.offY, e);
    c.pos.lerpVectors(a.pos, b.pos, e); c.look.lerpVectors(a.look, b.look, e);
    camera.aspect = c.fullW / c.fullH;
    camera.position.copy(c.pos); camera.lookAt(lk.copy(c.look));
    camera.setViewOffset(c.fullW, c.fullH, c.offX, c.offY, innerWidth, innerHeight);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  const snap = () => {
    const c = SV.cur, s = newShot();
    Object.assign(s, { fullW: c.fullW, fullH: c.fullH, offX: c.offX, offY: c.offY });
    s.pos.copy(c.pos); s.look.copy(c.look); return s;
  };
  function fitWindow() {
    renderer.setSize(innerWidth, innerHeight, false);
    canvas.style.width = innerWidth + "px"; canvas.style.height = innerHeight + "px";
    if (SV.mode === "study" || SV.mode === "page") { SV.to = shotFor(SV.view); if (SV.t >= 1) applyShot(SV.to, SV.to, 1); }
  }
  function liftStage(on) {                     // the canvas leaves the hero, or comes home
    if (on) { canvas.classList.add("is-fixed"); document.body.insertBefore(canvas, document.body.firstChild); fitWindow(); }
    else { stage.insertBefore(canvas, stage.querySelector(".cap")); canvas.classList.remove("is-fixed"); layout(); }
  }
  const io3 = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  // the project's own section from the research page, styled by its own rules
  let research = null;
  function warm() {
    if (!research) research = fetch("research.html").then(r => r.text()).then(html => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const css = doc.querySelector("style");
      if (css) { const st = document.createElement("style"); st.textContent = scoped(css.textContent, ".study-body"); document.head.appendChild(st); }
      return doc;
    }).catch(() => { research = null; return null; });
    return research;
  }
  function scoped(text, scope) {
    const tmp = document.createElement("style"); tmp.media = "not all"; tmp.textContent = text;
    document.head.appendChild(tmp);
    const walk = (rules) => Array.from(rules).map(r => {
      if (r.selectorText != null) {
        if (/^\s*(html|body|:root)\b/.test(r.selectorText)) return "";
        return r.selectorText.split(",").map(x => scope + " " + x.trim()).join(",") + "{" + r.style.cssText + "}";
      }
      if (r.conditionText != null && r.cssRules) return "@media " + r.conditionText + "{" + walk(r.cssRules) + "}";
      return r.cssText;
    }).join("\n");
    const out = walk(tmp.sheet.cssRules); tmp.remove(); return out;
  }
  async function projectNode(id) {
    const doc = await warm(); const sec = doc && doc.getElementById(id);
    if (!sec) return null;
    const n = document.importNode(sec, true);
    n.classList.remove("reveal"); n.querySelectorAll(".reveal").forEach(e => e.classList.remove("reveal"));
    n.querySelectorAll('a[href^="#"]').forEach(a => a.setAttribute("href", "research.html" + a.getAttribute("href")));
    const vids = n.querySelectorAll("video[data-autoplay]");
    if (vids.length && !reduce) {
      const vo = new IntersectionObserver(es => es.forEach(e => {
        const v = e.target;
        if (e.isIntersecting) { v.preload = "auto"; const pr = v.play(); if (pr && pr.catch) pr.catch(() => { v.controls = true; }); }
        else v.pause();
      }), { threshold: 0.35 });
      vids.forEach(v => vo.observe(v));
    } else vids.forEach(v => { v.controls = true; });
    return n;
  }
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  async function openStudy(id, fromHistory, instant) {
    if (SV.mode !== "home") return;
    count("open-" + id);
    const content = projectNode(id);
    SV.homeY = scrollY; SV.id = id; SV.mode = "study"; SV.view = VIEW_OF[id] || "all";
    const from = homeOverWindow();
    stage.classList.add("is-away");
    liftStage(true); applyShot(from, from, 0);                      // not one pixel moves
    studyEl.hidden = false;                                    // so the text column can be measured
    document.documentElement.classList.add("to-study");
    if (!fromHistory) { history.pushState({ study: id }, "", "#" + id); SV.pushed = true; }
    if (ROBOT[id] === "go2") { SV.prevMode = D.mode; setMode("stay", true); D.goal = null; sayHello(); }
    SV.from = from; SV.to = studyShot(id); SV.t = instant || reduce ? 1 : 0;
    if (SV.t >= 1) applyShot(SV.to, SV.to, 1);
    start();
    const node = await content;
    if (SV.mode !== "study" || SV.id !== id) return;
    await wait(instant ? 0 : 260);
    if (!node) { location.href = "research.html#" + id; return; }
    studyBody.replaceChildren(node);
    document.documentElement.classList.add("is-study");
    window.scrollTo({ top: 0, behavior: "instant" });
    requestAnimationFrame(() => studyEl.classList.add("on"));
    const back = document.getElementById("studyBack"); if (back) back.focus({ preventScroll: true });
  }
  async function closeStudy() {
    if (SV.mode !== "study") return;
    SV.mode = "closing"; SV.view = "all";
    const from = snap();
    studyEl.classList.remove("on");
    await wait(reduce ? 0 : 220);
    studyEl.hidden = true; studyBody.replaceChildren();
    document.documentElement.classList.remove("is-study");    // home is back in the flow, still faded
    window.scrollTo({ top: SV.homeY, behavior: "instant" });
    homeShot();
    SV.from = from; SV.to = homeOverWindow(); SV.t = reduce ? 1 : 0;
    document.documentElement.classList.remove("to-study");
    if (SV.prevMode) { setMode(SV.prevMode, true); SV.prevMode = null; }
    if (SV.t >= 1) settleHome();
    start();
  }
  function settleHome() { SV.mode = "home"; SV.id = null; liftStage(false); stage.classList.remove("is-away"); }
  function leave() {
    if (SV.pushed) { SV.pushed = false; history.back(); }
    else { history.replaceState(null, "", location.pathname + location.search); closeStudy(); }
  }
  const backBtn = document.getElementById("studyBack");
  if (backBtn) backBtn.addEventListener("click", leave);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && SV.mode === "study") leave(); });
  addEventListener("popstate", () => {
    const id = location.hash.slice(1);
    if (ROBOT[id]) openStudy(id, true); else { SV.pushed = false; closeStudy(); }
  });
  addEventListener("resize", () => { if (SV.mode !== "home") fitWindow(); });
  [[capArm, "so101"], [capDog, "go2"]].forEach(([el, r]) => {
    if (!el) return;
    el.addEventListener("pointerenter", warm);
    el.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault(); openStudy(PROJECT[r]);
    });
  });

  // the robot you did not choose steps out of the picture
  const LOOKS = { go2: { mats: go2.mats, meshes: go2.meshes }, a: { mats: armL.mats, meshes: armL.meshes },
                  b: { mats: armR.mats, meshes: armR.meshes }, towel: { mats: [towel.material], meshes: [towel] },
                  cube: { mats: [cubeMat, binMat], meshes: [cube, ...binParts] } };
  function fadeRobots(dt) {
    const W = VIEWS[SV.view];
    for (const k of ["go2", "a", "b", "towel", "cube"]) {
      const want = W[k], f = SV.fade[k];
      if (f === want) continue;
      const nf = reduce ? want : f + (want - f) * Math.min(1, dt * 5);
      SV.fade[k] = Math.abs(want - nf) < 0.003 ? want : nf;
      const a = SV.fade[k];
      LOOKS[k].mats.forEach(m => { m.transparent = a < 1; m.opacity = a; m.depthWrite = a > 0.5; m.needsUpdate = true; });
      LOOKS[k].meshes.forEach(m => { m.visible = a > 0.01; m.castShadow = a > 0.4; });
    }
  }

  if (PAGE) {
    SV.mode = "page"; D.mode = "stay"; D.goal = null;
    D.x = 0.02; D.y = -0.36; D.yaw = 0.75; D.legs.forEach((l, k) => l.P.copy(nominalWorld(k)));   // nearer the table here
    rig.position.set(RIG.x, RIG.y, 0); rig.rotation.z = RIG.yaw;
    scene.updateMatrixWorld(true);
  }
  layout();
  new ResizeObserver(layout).observe(stage);

  /* ---------- pointer: drag an arm, send the dog, tap to open ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let cursor = null, press = null, hover = null;
  const px = { x: 0, y: 0 };
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    px.x = e.clientX - r.left; px.y = e.clientY - r.top;
    ndc.set((px.x / r.width) * 2 - 1, -(px.y / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  };
  const screen = (wp) => { const p = v4.copy(wp).project(camera); return { x: (p.x * 0.5 + 0.5) * canvas.clientWidth, y: (-p.y * 0.5 + 0.5) * canvas.clientHeight }; };
  const segDist = (p, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy || 1;
    const s = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l, 0, 1);
    return Math.hypot(p.x - a.x - s * dx, p.y - a.y - s * dy);
  };
  const ALL = [...armL.meshes, ...armR.meshes, towel, ...go2.meshes], dogBox = new THREE.Box3();
  // what is under the pointer: the mesh itself, or, for a thin arm under a
  // fingertip, anything within a few pixels of its links
  function hitWhat(slop) {
    const h = ray.intersectObjects(ALL.filter(m => m.visible), false)[0];
    if (h && h.object !== towel) return { what: h.object.userData.robot, arm: h.object.userData.arm };
    // on the towel, a gripper holding it still wins: that is what you meant to grab
    let best = h ? { what: "so101" } : null, bd = Math.max(slop, h ? 16 : 0);
    if (!bd) return best;
    arms.forEach(a => {
      if (SV.fade[a.i ? "b" : "a"] < 0.5) return;
      const pts = [2, 3, 4, 5].map(n => screen(a.r.nodes[n].group.getWorldPosition(v1)));
      pts.push(screen(a.hand.localToWorld(v1.copy(a.tip))));
      for (let k = 0; k < pts.length - 1; k++) { const d = segDist(px, pts[k], pts[k + 1]); if (d < bd) { bd = d; best = { what: "so101", arm: a.i }; } }
    });
    // the dog: anywhere inside its outline on screen, plus a margin, counts
    if (!best && slop && SV.fade.go2 > 0.5) {
      dogBox.setFromObject(go2.root);
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const x of [dogBox.min.x, dogBox.max.x]) for (const y of [dogBox.min.y, dogBox.max.y]) for (const z of [dogBox.min.z, dogBox.max.z]) {
        const q = screen(v1.set(x, y, z)); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
      }
      const m = slop * 0.5, ix = (x1 - x0) * 0.12, iy = (y1 - y0) * 0.1;   // the box is loose at the corners: trim, then pad
      if (px.x > x0 + ix - m && px.x < x1 - ix + m && px.y > y0 + iy - m && px.y < y1 + m) best = { what: "go2" };
    }
    return best;
  }
  const floorPoint = () => {
    const p = ray.ray.intersectPlane(floorPlane, new THREE.Vector3());
    return p ? toRoot(p) : null;
  };
  function setHover(what) {
    if (what === hover) return;
    hover = what;
    [go2, armL, armR].forEach(r => r.mats.forEach(m => m.emissive.setHex(r.name === what ? 0x1a120a : 0x000000)));
    towel.material.emissive.setHex(what === "so101" ? 0x120c06 : 0x000000);
    capArm && capArm.classList.toggle("is-hot", what === "so101");
    canvas.style.cursor = what === "so101" ? "grab" : what === "go2" ? "pointer" : "crosshair";
  }
  function sendDog(p) {
    if (!p || D.hello) return;
    count("dog-walk");
    D.goal = clampGoal(p);
    if (D.sitGoal) { D.sitGoal = 0; }
    setMode(D.mode === "explore" ? "stay" : D.mode, true);
  }

  canvas.addEventListener("pointermove", (e) => {
    at(e);
    const fp = floorPoint(); if (fp) cursor = fp;
    if (press) {
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6;
      if (moved && !press.moved) {
        press.moved = true;
        if (press.arm != null) { interrupt(); arms[press.arm].dragging = true; count("drag-arm"); }
      }
      const a = press.arm != null ? arms[press.arm] : null;
      if (a && press.moved) {
        const p = ray.ray.intersectPlane(a.plane, v1);
        if (p) {
          // keep the goal inside what the arm can reach from its shoulder
          const g = rig.worldToLocal(v2.copy(p)), sy = a.side * SEP;
          const dx = g.x, dy = g.y - sy, dz = g.z - 0.12, r = Math.hypot(dx, dy, dz);
          if (r > 0.36) { const s = 0.36 / r; g.set(dx * s, sy + dy * s, 0.12 + dz * s); }
          g.z = Math.max(0.03, g.z);
          a.goal.copy(g);
        }
        canvas.style.cursor = "grabbing";
      } else if ((press.what === "go2" || press.what === "floor") && press.moved && fp) {
        sendDog(fp);
      }
      if (press.moved && e.cancelable && e.pointerType !== "mouse") e.preventDefault();
    } else if (e.pointerType === "mouse") {
      const h = hitWhat(8); setHover(h ? h.what : null);
      if (h && SV.mode === "home") warm();
    }
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    at(e);
    const h = hitWhat(e.pointerType === "mouse" ? 8 : 20);
    press = { x: e.clientX, y: e.clientY, what: h ? h.what : "floor", arm: h ? h.arm : null, moved: false };
    if (press.what !== "floor" && SV.mode === "home") warm();
    if (press.arm != null) {
      const a = arms[press.arm];
      a.hand.localToWorld(v1.copy(a.tip));
      a.plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(v2).negate(), v1);
    }
    if (press.what !== "floor" || e.pointerType === "mouse") { try { canvas.setPointerCapture(e.pointerId); } catch (_) {} }
  });
  const letGo = () => {
    if (arms.some(a => a.dragging)) job.resumeAt = clock.elapsedTime + 2.2;
    arms.forEach(a => { a.dragging = false; });
    press = null;
  };
  canvas.addEventListener("pointerup", (e) => {
    if (!press) return;
    if (!press.moved) {
      if (SV.mode === "home" && (press.what === "go2" || press.what === "so101")) openStudy(PROJECT[press.what]);
      else if (press.what === "go2") sayHello();
      else if (press.what === "floor" && SV.fade.go2 > 0.5) { at(e); sendDog(floorPoint()); }
    }
    letGo();
    if (e.pointerType === "mouse") { at(e); const h = hitWhat(8); setHover(h ? h.what : null); }
  });
  canvas.addEventListener("pointercancel", letGo);
  canvas.addEventListener("pointerleave", () => { cursor = null; if (!press) setHover(null); });

  if (PAGE) {
    const C = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), F = new THREE.Vector3();
    // a mirror, not a projection: move your hand up and the gripper goes up,
    // move it right and the gripper goes right, as you see the arm on screen
    const follow = (e) => {
      if (SV.view !== "mimic") return;
      rig.localToWorld(C.set(0.18, SEP - 0.04, 0.15));
      const c = screen(C);
      const dx = clamp((e.clientX - c.x) / innerWidth * 3.2, -1, 1), dy = clamp((c.y - e.clientY) / innerHeight * 3.2, -1, 1);
      camera.matrixWorld.extractBasis(R, U, F);
      const g = C.clone().addScaledVector(R, dx * 0.17).addScaledVector(U, dy * 0.13);
      rig.worldToLocal(g);
      const sh = new THREE.Vector3(0, SEP, 0.12), d = g.clone().sub(sh), r = d.length();
      if (r > 0.33) g.copy(sh).addScaledVector(d, 0.33 / r);
      g.z = Math.max(0.04, g.z); g.x = Math.max(0.07, g.x);
      MIMIC.goal.copy(g);
      MIMIC.at = clock.elapsedTime;
    };
    addEventListener("pointermove", follow, { passive: true });
    addEventListener("pointerdown", (e) => { follow(e); MIMIC.down = true; }, { passive: true });
    addEventListener("pointerup", () => { MIMIC.down = false; }, { passive: true });
  }

  /* ---------- the dog's commands ---------- */
  function setMode(m, quiet) {
    D.mode = m;
    if (m === "sit") { D.goal = null; D.sitGoal = 1; } else { D.sitGoal = 0; }
    if (m === "explore") D.nextWander = 0.6;
    if (m === "stay" && !quiet) D.goal = null;
    cmds.forEach(b => { if (b.dataset.cmd !== "hello") b.setAttribute("aria-pressed", String(b.dataset.cmd === m)); });
  }
  cmds.forEach(b => b.addEventListener("click", () => {
    if (b.dataset.cmd === "hello") { if (D.mode === "sit") setMode("stay", true); sayHello(); }
    else setMode(b.dataset.cmd);
  }));
  setMode(D.mode, true);

  /* ---------- captions ride under their robots ---------- */
  const placed = {};
  const place = (el, wp) => {
    if (!el) return;
    const p = wp.clone().project(camera);
    let x = (p.x * 0.5 + 0.5) * stage.clientWidth, y = (-p.y * 0.5 + 0.5) * stage.clientHeight + 18;
    const half = el.offsetWidth / 2 + 6;
    x = clamp(x, half, stage.clientWidth - half);
    // if the other caption is in the way, slide sideways; stack below only if there is no room
    const o = placed[el.id === "cap-go2" ? "cap-so101" : "cap-go2"];
    if (o && Math.abs(o.x - x) < (half + o.half) && Math.abs(o.y - y) < 34) {
      const nx = x >= o.x ? o.x + o.half + half : o.x - o.half - half;
      if (nx - half >= 0 && nx + half <= stage.clientWidth) x = nx; else y = o.y + 36;
    }
    y = Math.min(y, stage.clientHeight - el.offsetHeight - 4);
    placed[el.id] = { x, y, half };
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translateX(-50%)`;
  };

  /* ---------- loop: only while the bench is on screen ---------- */
  const clock = new THREE.Clock();
  let visible = true, running = false;
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) start(); }, { threshold: 0.01 }).observe(stage);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) start(); });
  function step(dt, t, cur) {
    updateDog(dt, t, cur);
    runJob(dt, t);
    updateArms(dt);
    shapeTowel();
  }
  function frame() {
    if ((!visible && SV.mode === "home") || document.hidden) { running = false; return; }
    const raw = clock.getDelta(), dt = Math.min(raw, 1 / 20), t = clock.elapsedTime;
    step(dt, t, cursor);
    fadeRobots(Math.min(raw, 0.1));
    if (SV.mode !== "home" && SV.t < 1) {
      SV.t = Math.min(1, SV.t + Math.min(raw, 0.1) / 1.15);      // wall-clock: the same glide on a slow machine
      applyShot(SV.from, SV.to, io3(SV.t));
      if (SV.t >= 1 && SV.mode === "closing") settleHome();
    }
    renderer.render(scene, camera);
    if (SV.mode === "home") {
      place(capDog, toWorld(D.x, D.y, 0));
      place(capArm, rig.localToWorld(v1.set(0.02, 0, 0)));
    }
    requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; clock.getDelta(); requestAnimationFrame(frame); }

  // settle a few frames before revealing, so nobody sees the legs snap into place
  for (let i = 0; i < 40; i++) step(1 / 60, i / 60, null);
  job.steps = null;                                   // and start the towel from the top
  arms.forEach((a, i) => { home(i, a.goal); a.target.copy(a.goal); });
  renderer.render(scene, camera);
  stage.classList.add("is-live");
  if (STILL) {
    // one deterministic moment per project, then hand the frame to the capture script
    document.documentElement.classList.add("still");
    liftStage(true);
    SV.view = VIEW_OF[STILL] || "all";
    for (let i = 0; i < 12; i++) fadeRobots(1);
    if (SV.view === "go2") sayHello();
    const done = {
      squint: () => CB.steps && CB.k === 4 && CB.u > 0.55,            // the cube in the air, on its way to the bin
      pair: () => job.steps && job.steps[job.k].fold && TOWEL.th > 1.35,  // the towel half over
      go2: () => D.waving && D.waveT > 0.9,                           // paw up
      all: () => job.steps && job.steps[job.k].fold && TOWEL.th > 1.35,    // for the link preview: everyone, mid-fold
      mimic: () => false, solo: () => false,
    }[SV.view] || (() => false);
    let t = 40 / 60;
    for (let i = 0; i < 4000 && !done(); i++, t += 1 / 60) {
      if (SV.view === "mimic") { MIMIC.goal.set(0.14, SEP - 0.12, 0.27); MIMIC.at = t; }
      if (SV.view === "solo" && i > 240) break;
      if (SV.view === "mimic" && i > 180) break;
      step(1 / 60, t, null);
    }
    SV.to = shotFor(SV.view); applyShot(SV.to, SV.to, 1);
    window.__still = () => { renderer.render(scene, camera); return canvas.toDataURL("image/png"); };
    document.documentElement.setAttribute("data-still-ready", "1");
    return;
  }
  if (PAGE) {
    liftStage(true);
    SV.to = shotFor("all"); applyShot(SV.to, SV.to, 1);
    const setView = (v) => {
      if (v === SV.view) return;
      SV.view = v; SV.from = snap(); SV.to = shotFor(v); SV.t = reduce ? 1 : 0;
      if (SV.t >= 1) applyShot(SV.to, SV.to, 1);
      if (v === "go2") sayHello();
      start();
    };
    const seen = new IntersectionObserver((es) => es.forEach(e => {
      if (e.isIntersecting) setView(VIEW_OF[e.target.id] || "all");
    }), { rootMargin: "-45% 0px -50% 0px" });
    document.querySelectorAll("main > section, main > .rs-wrap").forEach(el => seen.observe(el));
  }
  start();
  { const id = location.hash.slice(1); if (ROBOT[id]) openStudy(id, true, true); }

  /* ---------- the towel's weave ---------- */
  function towelTexture() {
    // an oatmeal tea towel with two red bands at each end, the club's red
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#e7dfcf"; g.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) { g.fillStyle = `rgba(90,70,45,${0.03 + 0.03 * ((y / 2) % 2)})`; g.fillRect(0, y, 256, 1); }
    for (let x = 0; x < 256; x += 2) { g.fillStyle = "rgba(255,250,240,0.035)"; g.fillRect(x, 0, 1, 256); }
    g.fillStyle = "#a8473a";
    for (const [a, b] of [[16, 24], [30, 33]]) { g.fillRect(a, 0, b - a, 256); g.fillRect(256 - b, 0, b - a, 256); }
    g.fillStyle = "rgba(60,45,30,0.10)";              // the hem
    g.fillRect(0, 0, 4, 256); g.fillRect(252, 0, 4, 256); g.fillRect(0, 0, 256, 3); g.fillRect(0, 253, 256, 3);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }

  /* ---------- loader ---------- */
  async function loadRobot(name) {
    if (!fetched.has(name)) fetched.set(name, Promise.all([
      fetch(`assets/robots/${name}.json`).then(r => { if (!r.ok) throw new Error(name + ".json " + r.status); return r.json(); }),
      fetch(`assets/robots/${name}.bin`).then(r => { if (!r.ok) throw new Error(name + ".bin " + r.status); return r.arrayBuffer(); }),
    ]).then(([meta, buf]) => {
      const geos = meta.meshes.map(mh => {
        const q = new Int16Array(buf, mh.v[0], mh.v[1] * 3), pos = new Float32Array(mh.v[1] * 3);
        for (let i = 0; i < mh.v[1]; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = (q[i * 3 + k] + 32767) * mh.scale[k] + mh.lo[k];
        const idx = mh.wide ? new Uint32Array(buf, mh.i[0], mh.i[1]) : new Uint16Array(buf, mh.i[0], mh.i[1]);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        return toCreasedNormals(g, Math.PI / 5);              // CAD edges stay crisp
      });
      return { meta, geos };
    }));
    const { meta, geos } = await fetched.get(name);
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
