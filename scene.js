// 3D 台灣：地形、海面、天空、燈塔燈號、鏡頭飛行
import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';

// 與 tools/build-heightmap.mjs 相同的範圍
const LON0 = 118.0, LON1 = 122.3, LAT0 = 21.7, LAT1 = 26.6;
const LONC = 120.15, LATC = 24.15;
const S = 100;                                   // 世界單位 / 緯度一度
const KX = Math.cos(24 * Math.PI / 180);
const EXAG = 5;                                  // 山的垂直誇張倍率
const Y_PER_M = S / 111000 * EXAG;
const LAND_BASE = 0.12, SEA_Y = -0.8;
const INSET = { lon: 118.95, lat: 22.25 };       // 太平島示意位置（左下角小框）

export function project(lon, lat) { return new THREE.Vector3((lon - LONC) * KX * S, 0, (LATC - lat) * S); }
const XMIN = project(LON0, 0).x, XMAX = project(LON1, 0).x, ZMIN = project(0, LAT1).z, ZMAX = project(0, LAT0).z;

const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOutBack = t => { const c = 1.7; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class TaiwanScene {
  constructor(container, { onPick, onReady } = {}) {
    this.container = container; this.onPick = onPick; this.onReady = onReady;
    this.markers = new Map();
    this.terrainScale = 0.02;
    this.viewOffset = 0; this.viewOffsetTarget = 0;
    this.flight = null; this.clock = new THREE.Clock();
    this.focusId = null;

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.92;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x8e8fb8, 700, 2200);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 6000);
    this.camera.position.set(0, 1500, 900);

    const c = this.controls = new OrbitControls(this.camera, r.domElement);
    c.enableDamping = true; c.dampingFactor = 0.08;
    c.minDistance = 4; c.maxDistance = 1700;
    c.maxPolarAngle = 1.38; c.minPolarAngle = 0.05;
    c.screenSpacePanning = false;
    c.zoomToCursor = true;
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    c.enabled = false;

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'labels';
    container.appendChild(this.labelLayer);

    this.#lights(); this.#sky();
    this.#bindPointer();
    addEventListener('resize', () => this.resize()); this.resize();
    this.renderer.setAnimationLoop(() => this.#tick());
  }

  // ───────── 初始化 ─────────
  async load(url) {
    const img = await createImageBitmap(await (await fetch(url)).blob());
    const cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    const W = this.hw = img.width, H = this.hh = img.height;
    const elev = this.elev = new Float32Array(W * H), land = this.land = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) { elev[i] = px[i * 4] * 256 + px[i * 4 + 1] - 500; land[i] = px[i * 4 + 2] / 255; }
    this.#terrain(); this.#water(); this.#inset();
  }

  sampleHeightMeters(lon, lat) {
    const fx = (lon - LON0) / (LON1 - LON0) * this.hw - .5, fy = (LAT1 - lat) / (LAT1 - LAT0) * this.hh - .5;
    return this.#bilinear(this.elev, fx, fy);
  }
  #bilinear(arr, fx, fy) {
    const W = this.hw, H = this.hh;
    fx = clamp(fx, 0, W - 1.001); fy = clamp(fy, 0, H - 1.001);
    const x = fx | 0, y = fy | 0, tx = fx - x, ty = fy - y, i = y * W + x;
    return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - ty) + (arr[i + W] * (1 - tx) + arr[i + W + 1] * tx) * ty;
  }

  #lights() {
    this.sun = new THREE.DirectionalLight(0xffc896, 2.1);
    this.sun.position.set(-420, 210, 160);
    this.scene.add(this.sun);
    this.scene.add(new THREE.HemisphereLight(0xb8c4ff, 0x3b2f4a, 1.1));
  }

  #sky() {
    const geo = new THREE.SphereGeometry(3000, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { sunDir: { value: this.sun.position.clone().normalize() } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vDir; uniform vec3 sunDir;
        void main(){
          float h = vDir.y;
          vec3 horizon = vec3(1.0,0.74,0.58), mid = vec3(0.50,0.52,0.75), top = vec3(0.10,0.13,0.30);
          vec3 c = mix(horizon, mid, smoothstep(0.0,0.18,h));
          c = mix(c, top, smoothstep(0.15,0.7,h));
          c = mix(c, vec3(0.56,0.56,0.72), smoothstep(0.0,-0.15,h));
          float s = max(dot(normalize(vDir), normalize(sunDir)),0.);
          c += vec3(1.0,0.6,0.35)*pow(s,24.)*0.6 + vec3(1.,0.85,0.6)*pow(s,600.)*1.5;
          gl_FragColor = vec4(c,1.);
        }`,
    });
    this.scene.add(new THREE.Mesh(geo, mat));
  }

  #terrain() {
    const NX = 560, NZ = Math.round(NX * (ZMAX - ZMIN) / (XMAX - XMIN));
    const n = (NX + 1) * (NZ + 1);
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), base = new Float32Array(n);
    const ramp = [ // 公尺 → 顏色
      [-50, 0x3d6f7a], [0, 0xd8c79a], [25, 0x86a95e], [300, 0x5e9150], [900, 0x3f7444],
      [1800, 0x355e3c], [2700, 0x6f6a58], [3300, 0x9b9488], [3800, 0xeceae4]].map(([m, h]) => [m, new THREE.Color(h)]);
    const tmp = new THREE.Color();
    const colorAt = m => {
      if (m <= ramp[0][0]) return tmp.copy(ramp[0][1]);
      for (let k = 1; k < ramp.length; k++) if (m < ramp[k][0]) {
        const t = (m - ramp[k - 1][0]) / (ramp[k][0] - ramp[k - 1][0]);
        return tmp.copy(ramp[k - 1][1]).lerp(ramp[k][1], t);
      }
      return tmp.copy(ramp[ramp.length - 1][1]);
    };
    let v = 0;
    for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++, v++) {
      const u = i / NX, w = j / NZ;
      const fx = u * this.hw - .5, fy = w * this.hh - .5;
      const e = this.#bilinear(this.elev, fx, fy), f = this.#bilinear(this.land, fx, fy);
      const ly = LAND_BASE + Math.max(0, e) * Y_PER_M, sy = SEA_Y + Math.max(-3000, Math.min(0, e)) * 0.0004;
      const y = f > 0.5 ? ly : sy + (ly - sy) * (f * 2);
      pos[v * 3] = XMIN + u * (XMAX - XMIN); pos[v * 3 + 1] = y; pos[v * 3 + 2] = ZMIN + w * (ZMAX - ZMIN);
      base[v] = f > 0.5 ? Math.max(0, e) : -50;
    }
    const idx = new Uint32Array(NX * NZ * 6); let k = 0;
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    const nrm = g.attributes.normal.array;
    for (let q = 0; q < n; q++) {
      const c = colorAt(base[q]);
      const slope = 1 - nrm[q * 3 + 1];                          // 陡坡露出岩石色
      if (base[q] > 200) c.lerp(new THREE.Color(0x7a6f5e), clamp(slope * 2.2, 0, .55));
      col[q * 3] = c.r; col[q * 3 + 1] = c.g; col[q * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .93, metalness: 0 });
    this.terrain = new THREE.Mesh(g, m);
    this.terrain.scale.y = this.terrainScale;
    this.scene.add(this.terrain);
  }

  #water() {
    // 淺水 / 陸地遮罩貼圖（給海面做顏色與浪花）
    const W = this.hw, H = this.hh, data = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const e = this.elev[i];
      data[i * 4] = clamp(255 * (1 + Math.min(0, e) / 35), 0, 255);
      data[i * 4 + 1] = this.land[i] * 255;
      data[i * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
    this.waterUniforms = {
      time: { value: 0 }, mask: { value: tex },
      bounds: { value: new THREE.Vector4(XMIN, ZMIN, XMAX - XMIN, ZMAX - ZMIN) },
      sunDir: { value: this.sun.position.clone().normalize() },
      fogColor: { value: this.scene.fog.color }, fogNear: { value: this.scene.fog.near }, fogFar: { value: this.scene.fog.far },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.waterUniforms, transparent: false,
      vertexShader: `varying vec3 vWorld; varying float vDepth;
        void main(){ vec4 w = modelMatrix*vec4(position,1.); vWorld = w.xyz; vec4 mv = viewMatrix*w; vDepth = -mv.z; gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `
        uniform float time; uniform sampler2D mask; uniform vec4 bounds; uniform vec3 sunDir;
        uniform vec3 fogColor; uniform float fogNear, fogFar;
        varying vec3 vWorld; varying float vDepth;
        float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
        float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
          return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
        void main(){
          vec2 uv = (vWorld.xz - bounds.xy) / bounds.zw;
          vec2 eg = min(uv, 1.-uv); float inside = smoothstep(0.0,0.08,eg.x)*smoothstep(0.0,0.08,eg.y);
          vec4 m = texture2D(mask, clamp(uv,0.,1.)) * inside;
          float shallow = m.r;
          vec2 p = vWorld.xz*0.35;
          float n1 = noise(p + vec2(time*0.35, time*0.2));
          float n2 = noise(p*2.3 - vec2(time*0.25, -time*0.4));
          vec3 nrm = normalize(vec3((n1-.5)*0.35+(n2-.5)*0.2, 1., (n2-.5)*0.35));
          vec3 viewDir = normalize(cameraPosition - vWorld);
          vec3 deep = vec3(0.05,0.17,0.32), mid = vec3(0.10,0.34,0.48), sh = vec3(0.30,0.62,0.62);
          vec3 c = mix(deep, mid, smoothstep(0.0,0.7,shallow));
          c = mix(c, sh, smoothstep(0.75,0.98,shallow));
          float fres = pow(1.-max(dot(viewDir,nrm),0.),3.);
          c = mix(c, vec3(0.62,0.58,0.72), fres*0.4);
          vec3 h = normalize(normalize(sunDir)+viewDir);
          c += vec3(1.,0.78,0.55)*pow(max(dot(nrm,h),0.),180.)*1.4;
          // 海岸浪花
          float coast = smoothstep(0.955,1.0,shallow) * (1.-m.g);
          float foam = coast * smoothstep(0.45,0.8, noise(vWorld.xz*1.6 + time*0.6)) ;
          c = mix(c, vec3(0.92,0.95,0.97), foam*0.45 + coast*0.1);
          float fogF = smoothstep(fogNear, fogFar, vDepth);
          gl_FragColor = vec4(mix(c, fogColor, fogF),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), mat);
    water.rotation.x = -Math.PI / 2;
    this.scene.add(water);
  }

  #inset() {
    // 太平島：放在左下角的示意小框裡
    const c = project(INSET.lon, INSET.lat);
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 512;
    const g = cv.getContext('2d');
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 6; g.setLineDash([22, 16]);
    g.beginPath(); g.roundRect(14, 14, 484, 484, 40); g.stroke();
    g.setLineDash([]); g.fillStyle = 'rgba(255,255,255,.85)'; g.font = '600 44px "PingFang TC","Noto Sans TC",sans-serif';
    g.textAlign = 'center'; g.fillText('南沙群島（示意位置）', 256, 470);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const frame = new THREE.Mesh(new THREE.PlaneGeometry(56, 56), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    frame.rotation.x = -Math.PI / 2; frame.position.set(c.x, 0.05, c.z);
    this.scene.add(frame);
    const isl = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshStandardMaterial({ color: 0x7fa25c, roughness: .9 }));
    isl.scale.set(2.2, 0.35, 1.1); isl.position.set(c.x, 0, c.z);
    this.scene.add(isl);
    this.insetPos = c;
  }

  // ───────── 燈塔 ─────────
  addLighthouses(list, isLit) {
    const towerGeo = new THREE.CylinderGeometry(0.16, 0.26, 1.5, 16);
    const bandGeo = new THREE.CylinderGeometry(0.205, 0.215, 0.22, 16);
    const roomGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.28, 16);
    const roofGeo = new THREE.ConeGeometry(0.24, 0.26, 16);
    const rockGeo = new THREE.CylinderGeometry(0.42, 0.55, 0.35, 10);
    const white = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: .6 });
    const red = new THREE.MeshStandardMaterial({ color: 0xb8332e, roughness: .6 });
    const rock = new THREE.MeshStandardMaterial({ color: 0x5b5a55, roughness: 1 });
    const glowTex = radialTexture();
    const beamGeo = new THREE.ConeGeometry(0.9, 7, 24, 1, true);
    beamGeo.translate(0, -3.5, 0); beamGeo.rotateZ(Math.PI / 2);

    list.forEach((lh, i) => {
      const p = lh.inset ? this.insetPos.clone() : project(lh.lon, lh.lat);
      const groundM = lh.inset ? 0 : Math.max(0, this.sampleHeightMeters(lh.lon, lh.lat));
      const g = new THREE.Group(); g.position.copy(p);
      const body = new THREE.Group(); g.add(body);
      const rk = new THREE.Mesh(rockGeo, rock); rk.position.y = 0.1; body.add(rk);
      const tw = new THREE.Mesh(towerGeo, white); tw.position.y = 1.0; body.add(tw);
      const bd = new THREE.Mesh(bandGeo, red); bd.position.y = 1.15; body.add(bd);
      const lampMat = new THREE.MeshStandardMaterial({ color: 0x555a66, emissive: 0xffc861, emissiveIntensity: 0, roughness: .3 });
      const room = new THREE.Mesh(roomGeo, lampMat); room.position.y = 1.89; body.add(room);
      const roof = new THREE.Mesh(roofGeo, red); roof.position.y = 2.16; body.add(roof);

      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffd27a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
      glow.position.y = 1.9; body.add(glow);
      const dim = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x9fb4ff, transparent: true, depthWrite: false, opacity: .0 }));
      dim.position.y = 1.9; dim.scale.setScalar(1.3); body.add(dim);

      const beamMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { strength: { value: 0 } },
        vertexShader: `varying float vX; void main(){ vX = clamp(position.x/7.,0.,1.); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: `varying float vX; uniform float strength; void main(){ float a = pow(1.-vX,1.6)*0.3*strength; gl_FragColor = vec4(1.,.86,.55,a); }`,
      });
      const beam = new THREE.Group(); beam.position.y = 1.9;
      const b1 = new THREE.Mesh(beamGeo, beamMat), b2 = new THREE.Mesh(beamGeo, beamMat); b2.rotation.y = Math.PI;
      beam.add(b1, b2); body.add(beam);

      const label = document.createElement('div');
      label.className = 'label'; label.textContent = lh.name.replace(/燈塔|燈杆/, '');
      this.labelLayer.appendChild(label);

      this.scene.add(g);
      const lit = isLit(lh.id);
      this.markers.set(lh.id, { lh, g, body, groundM, lampMat, glow, dim, beam, beamMat, label,
        lit, litT: lit ? 1 : 0, pop: 0, delay: 0.9 + i * 0.03 + (26.5 - (lh.inset ? 18 : lh.lat)) * 0.06, burst: 0 });
    });
  }

  setLit(id, lit, celebrate = false) {
    const m = this.markers.get(id); if (!m || m.lit === lit) return;
    m.lit = lit; if (lit && celebrate) m.burst = 1;
    if (lit && celebrate) this.#burstRing(m);
  }

  #burstRing(m) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 48),
      new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.copy(m.g.position); ring.position.y += 0.3;
    this.scene.add(ring);
    const t0 = this.clock.elapsedTime;
    (this.effects ||= []).push(t => {
      const k = (t - t0) / 1.6; const s = m.g.scale.x;
      ring.scale.setScalar(s * (1 + k * 6)); ring.material.opacity = Math.max(0, 1 - k);
      if (k >= 1) { this.scene.remove(ring); return false; } return true;
    });
  }

  markerWorld(id) {
    const m = this.markers.get(id); const v = m.g.position.clone(); v.y += 1.9 * m.g.scale.y; return v;
  }

  // ───────── 鏡頭 ─────────
  overviewPose() {
    const aspect = this.camera.aspect, t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const d = Math.max(240 / t, 205 / (t * aspect));
    const phi = 0.6, target = new THREE.Vector3(-10, 0, 42);
    return { target, r: d, phi, theta: 0 };
  }
  focusPose(id) {
    const m = this.markers.get(id);
    const target = m.g.position.clone(); target.y = (LAND_BASE + m.groundM * Y_PER_M) * this.terrainScale + 1;
    const cur = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    // 保持大致的方位，但避免從正上方看
    return { target, r: m.lh.inset ? 40 : 30, phi: 0.86, theta: cur.theta * 0.3 };
  }

  flyTo(pose, dur = 1.6, { offset = 0 } = {}) {
    const c = this.controls;
    const from = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(c.target));
    let dTheta = pose.theta - from.theta; dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));
    const t0 = c.target.clone(), dist = t0.distanceTo(pose.target);
    const hop = Math.min(dist * 0.55, 260) * (pose.r < from.radius ? 1 : 0.3);
    this.viewOffsetTarget = offset;
    c.enabled = false;
    return new Promise(done => {
      this.flight = { start: this.clock.elapsedTime, dur, from, t0, pose, dTheta, hop, done };
    });
  }

  #updateFlight(now) {
    const f = this.flight; if (!f) return;
    const k = clamp((now - f.start) / f.dur, 0, 1), e = easeInOut(k);
    const target = f.t0.clone().lerp(f.pose.target, e);
    const r = THREE.MathUtils.lerp(f.from.radius, f.pose.r, e) + f.hop * Math.sin(Math.PI * k);
    const phi = THREE.MathUtils.lerp(f.from.phi, f.pose.phi, e), theta = f.from.theta + f.dTheta * e;
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(r, phi, theta)));
    this.camera.lookAt(target);
    if (k >= 1) { this.flight = null; this.controls.enabled = true; this.controls.update(); f.done(); }
  }

  async intro() {
    const pose = this.overviewPose();
    this.controls.target.copy(pose.target).add(new THREE.Vector3(0, 0, -120));
    this.camera.position.set(pose.target.x, 1500, pose.target.z + 260);
    this.introStart = this.clock.elapsedTime;
    await this.flyTo(pose, 3.2);
  }

  // ───────── 點擊 ─────────
  #bindPointer() {
    const el = this.renderer.domElement; let down = null;
    el.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    el.addEventListener('pointerup', e => {
      if (!down || this.flight) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t; down = null;
      if (moved > 10 || dt > 600) return;
      const id = this.pickAt(e.clientX, e.clientY);
      if (id) this.onPick?.(id);
    });
  }
  pickAt(x, y) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    let best = null, bestD = 36;
    for (const [id, m] of this.markers) {
      for (const h of [0.3, 1.9]) {
        const v = m.g.position.clone(); v.y += h * m.g.scale.y;
        v.project(this.camera); if (v.z > 1) continue;
        const sx = (v.x + 1) / 2 * rect.width, sy = (1 - v.y) / 2 * rect.height;
        const d = Math.hypot(sx - (x - rect.left), sy - (y - rect.top));
        if (d < bestD) { bestD = d; best = id; }
      }
    }
    return best;
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px'; this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h; this.#applyViewOffset(); this.camera.updateProjectionMatrix();
    this.w = w; this.h = h;
  }
  #applyViewOffset() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (Math.abs(this.viewOffset) < 1e-4) this.camera.clearViewOffset();
    else this.camera.setViewOffset(w, h, 0, this.viewOffset * h, w, h);
  }

  // ───────── 每一幀 ─────────
  #tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05), now = this.clock.elapsedTime;
    this.#updateFlight(now);
    if (!this.flight) this.controls.update();

    if (Math.abs(this.viewOffset - this.viewOffsetTarget) > 1e-4) {
      this.viewOffset += (this.viewOffsetTarget - this.viewOffset) * Math.min(1, dt * 5);
      this.#applyViewOffset(); this.camera.updateProjectionMatrix();
    }
    // 山脈升起
    if (this.terrain && this.introStart != null && this.terrainScale < 1) {
      const k = clamp((now - this.introStart - 0.5) / 2.4, 0, 1);
      this.terrainScale = 0.02 + 0.98 * easeInOut(k); this.terrain.scale.y = this.terrainScale;
    }
    if (this.waterUniforms) this.waterUniforms.time.value = now;

    const camDist = this.camera.position.distanceTo(this.controls.target);
    const labelsOn = camDist < 130;
    for (const [id, m] of this.markers) {
      const sinceIntro = this.introStart == null ? 0 : now - this.introStart - m.delay;
      m.pop = clamp(sinceIntro / 0.6, 0, 1);
      const camToMarker = this.camera.position.distanceTo(m.g.position);
      const s = clamp(camToMarker * 0.011, 0.85, 7) * (m.pop > 0 ? easeOutBack(m.pop) : 0);
      m.g.scale.setScalar(Math.max(s, 1e-3));
      m.g.position.y = m.lh.inset ? 0.1 : (LAND_BASE + m.groundM * Y_PER_M) * this.terrainScale;

      const goal = m.lit && m.pop >= 1 ? 1 : 0;
      m.litT += (goal - m.litT) * Math.min(1, dt * (goal ? 2.2 : 4));
      const flicker = 0.9 + 0.1 * Math.sin(now * 3 + m.delay * 10);
      m.lampMat.emissiveIntensity = m.litT * 2.6 * flicker;
      m.lampMat.color.setHex(m.litT > .5 ? 0xfff1c9 : 0x555a66);
      m.glow.material.opacity = m.litT * 0.95 * flicker;
      m.glow.scale.setScalar(3.2 + m.litT * 2.2 + m.burst * 8);
      m.dim.material.opacity = (1 - m.litT) * 0.35 * m.pop;
      m.beamMat.uniforms.strength.value = m.litT;
      m.beam.rotation.y = now * 1.1 + m.delay * 5;
      m.burst = Math.max(0, m.burst - dt * 0.8);

      // 標籤：拉近時全部顯示，遠看只顯示已亮燈的
      const show = m.pop >= 1 && (labelsOn || id === this.focusId || m.lit);
      if (show) {
        const v = m.g.position.clone(); v.y += 2.6 * m.g.scale.y; v.project(this.camera);
        if (v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1) {
          m.label.style.transform = `translate(${(v.x + 1) / 2 * this.w}px, ${(1 - v.y) / 2 * this.h}px) translate(-50%,-100%)`;
          m.label.classList.toggle('lit', m.lit); m.label.classList.add('on');
        } else m.label.classList.remove('on');
      } else m.label.classList.remove('on');
    }
    if (this.effects) this.effects = this.effects.filter(fn => fn(now));
    this.renderer.render(this.scene, this.camera);
  }
}

function radialTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,.75)');
  gr.addColorStop(0.45, 'rgba(255,255,255,.18)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
