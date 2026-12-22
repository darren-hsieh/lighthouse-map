// 3D 台灣（明亮插畫風）：有厚度的陸塊、飽和綠色山脈、亮藍海面、白雲、燈塔燈號、鏡頭飛行
import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

// 與 tools/build-heightmap.mjs 相同的範圍
const LON0 = 118.0, LON1 = 122.3, LAT0 = 21.7, LAT1 = 26.6;
const LONC = 120.15, LATC = 24.15;
const S = 100;                                   // 世界單位 / 緯度一度
const KX = Math.cos(24 * Math.PI / 180);
const EXAG = 5.5;                                // 山的垂直誇張倍率
const Y_PER_M = S / 111000 * EXAG;
const LAND_TOP = 4.2;                            // 陸塊厚度（海平面以上的岩壁高度）
const SEA_FLOOR = -3;
const HERO = 3.4, ISLE_R = 1.6;                    // 點進專屬模型時的放大倍率、小島底座半徑
const CROWD = 6.5;                                 // 小島攤開時，這個距離內的其他燈塔先收起來
const INSET = { lon: 118.95, lat: 22.25 };       // 太平島示意位置（左下角小框）

export function project(lon, lat) { return new THREE.Vector3((lon - LONC) * KX * S, 0, (LATC - lat) * S); }
const XMIN = project(LON0, 0).x, XMAX = project(LON1, 0).x, ZMIN = project(0, LAT1).z, ZMAX = project(0, LAT0).z;
const PAN = { x0: XMIN, x1: XMAX, z0: ZMIN, z1: ZMAX };   // 移動地圖的範圍

const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOutBack = t => { const c = 1.7; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class TaiwanScene {
  constructor(container, { onPick, onHover } = {}) {
    this.container = container; this.onPick = onPick; this.onHover = onHover;
    this.markers = new Map();
    this.terrainScale = 0.02;
    this.viewOffset = 0; this.viewOffsetTarget = 0;
    this.flight = null; this.clock = new THREE.Clock();
    this.focusId = null; this.peekId = null;

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.0;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xd4ecfa, 1100, 3000);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 6000);
    this.camera.position.set(0, 1500, 900);

    const c = this.controls = new OrbitControls(this.camera, r.domElement);
    c.enableDamping = true; c.dampingFactor = 0.08;
    c.minDistance = 6; c.maxDistance = 1700;
    c.maxPolarAngle = 1.3; c.minPolarAngle = 0.05;
    c.screenSpacePanning = false;
    c.zoomToCursor = true;
    c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };   // 一指移動地圖；兩指轉視角、開合縮放
    c.enabled = false;

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'labels';
    container.appendChild(this.labelLayer);

    this.#lights(); this.#sky();
    this.heroLight = new THREE.DirectionalLight(0xffffff, 0); this.scene.add(this.heroLight, this.heroLight.target);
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
    // 陸地遮罩稍微模糊，海岸岩壁才會順著海岸線而不是一格一格的階梯
    this.landSoft = blur(land, W, H, 2);
    this.#terrain(); this.#water(); this.#clouds(); this.#inset();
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
  // 燈塔底座的高度：陸地上跟著地形一起升起；海中礁岩上的燈塔固定在海面
  groundY(m) { return m.lh.inset ? 1.0 : m.onRock ? 0.45 : m.baseY * this.terrainScale; }
  // 直接取地形網格的高度（和畫出來的地面一致）
  meshHeightAt(x, z) {
    const g = this.grid, fx = (x - XMIN) / (XMAX - XMIN) * g.NX, fz = (z - ZMIN) / (ZMAX - ZMIN) * g.NZ;
    const i = clamp(Math.floor(fx), 0, g.NX - 1), j = clamp(Math.floor(fz), 0, g.NZ - 1), tx = fx - i, tz = fz - j;
    const y = (ii, jj) => g.pos[(jj * (g.NX + 1) + ii) * 3 + 1];
    return (y(i, j) * (1 - tx) + y(i + 1, j) * tx) * (1 - tz) + (y(i, j + 1) * (1 - tx) + y(i + 1, j + 1) * tx) * tz;
  }
  // 海岸邊的燈塔：在附近找一塊平的陸地頂面放上去；真的在海中礁岩上就放在海面的岩石上
  #placeOnGround(p) {
    const ok = (x, z) => {
      const h = this.meshHeightAt(x, z);
      // 底座四周都要是陸地頂面（不是岩壁斜面）
      for (const [dx, dz] of [[0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35]]) if (this.meshHeightAt(x + dx, z + dz) < LAND_TOP - 0.05) return null;
      return h >= LAND_TOP - 0.05 ? h : null;
    };
    for (let r = 0; r <= 1.6; r += 0.2) {
      const n = r === 0 ? 1 : Math.round(r * 10);
      for (let k = 0; k < n; k++) {
        const a = k / n * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r, h = ok(x, z);
        if (h != null) return { x, z, baseY: h, onRock: false };
      }
    }
    return { x: p.x, z: p.z, baseY: 0.45, onRock: true };
  }

  #lights() {
    // 光從西北方高處照下來（地圖慣用的山影方向），山脈陰影最清楚
    this.sun = new THREE.DirectionalLight(0xfff3e2, 2.9);
    this.sun.position.set(-260, 330, -220);
    this.scene.add(this.sun);
    this.scene.add(new THREE.HemisphereLight(0xdff3ff, 0x6f8f5a, 1.15));
  }

  #sky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vDir;
        void main(){
          float h = vDir.y;
          vec3 c = mix(vec3(0.86,0.94,0.99), vec3(0.47,0.76,0.96), smoothstep(0.02,0.6,h));
          c = mix(c, vec3(0.83,0.93,0.98), smoothstep(0.0,-0.2,h));
          gl_FragColor = vec4(c,1.);
        }`,
    });
    this.scene.add(new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), mat));
  }

  #terrain() {
    const NX = 640, NZ = Math.round(NX * (ZMAX - ZMIN) / (XMAX - XMIN));
    const n = (NX + 1) * (NZ + 1);
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), base = new Float32Array(n);
    // 插畫風配色：沙灘 → 亮綠平原 → 深綠山林 → 高山
    const ramp = [[0, 0xf1dfa6], [12, 0x9bd66a], [150, 0x79c656], [600, 0x55b04b], [1400, 0x3f9a47],
      [2300, 0x4f8e48], [2900, 0x86a36a], [3400, 0xc9d3b4], [3800, 0xf4f6ee]].map(([m, h]) => [m, new THREE.Color(h)]);
    const tmp = new THREE.Color(), rock = new THREE.Color(0x7d8a57);
    const colorAt = m => {
      for (let k = 1; k < ramp.length; k++) if (m < ramp[k][0])
        return tmp.copy(ramp[k - 1][1]).lerp(ramp[k][1], (m - ramp[k - 1][0]) / (ramp[k][0] - ramp[k - 1][0]));
      return tmp.copy(ramp[ramp.length - 1][1]);
    };
    let v = 0;
    for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++, v++) {
      const u = i / NX, w = j / NZ, fx = u * this.hw - .5, fy = w * this.hh - .5;
      const e = this.#bilinear(this.elev, fx, fy), f = this.#bilinear(this.landSoft, fx, fy);
      const isLand = f > 0.5, t = smooth(0.32, 0.6, f);
      pos[v * 3] = XMIN + u * (XMAX - XMIN);
      pos[v * 3 + 1] = SEA_FLOOR + (LAND_TOP + Math.max(0, e) * Y_PER_M - SEA_FLOOR) * t; // 海岸是陡峭的岩壁
      pos[v * 3 + 2] = ZMIN + w * (ZMAX - ZMIN);
      base[v] = isLand ? Math.max(0, e) : 0;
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
      if (base[q] > 300) c.lerp(rock, clamp((1 - nrm[q * 3 + 1]) * 1.6, 0, .45));
      col[q * 3] = c.r; col[q * 3 + 1] = c.g; col[q * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));

    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88, metalness: 0 });
    this.landTop = { value: LAND_TOP };
    m.onBeforeCompile = sh => {
      sh.uniforms.landTop = this.landTop;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
      // 岩壁：棕色土層條紋，頂端一條草皮邊
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; uniform float landTop;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          float below = landTop - vWPos.y;
          if (below > 0.06) {
            float t = clamp(vWPos.y / max(landTop, 0.01), 0., 1.);
            float band = smoothstep(0.35, 0.65, fract(vWPos.y * 2.2 + 0.15));
            vec3 soil = mix(vec3(0.58,0.38,0.22), vec3(0.71,0.50,0.31), band);
            soil = mix(soil * 0.72, soil, t);
            diffuseColor.rgb = soil;
          } else if (below > -0.05) {
            diffuseColor.rgb = vec3(0.42,0.70,0.30);
          }`);
    };
    this.grid = { pos, NX, NZ };
    this.terrain = new THREE.Mesh(g, m);
    this.terrain.scale.y = this.terrainScale;
    this.scene.add(this.terrain);
  }

  #water() {
    const W = this.hw, H = this.hh, data = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      data[i * 4] = clamp(255 * (1 + Math.min(0, this.elev[i]) / 60), 0, 255);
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
      uniforms: this.waterUniforms,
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
          // 亮藍漸層：外海深藍 → 近岸青綠
          float r = length(vWorld.xz - vec2(30.,40.)) / 900.;
          vec3 deep = mix(vec3(0.16,0.55,0.86), vec3(0.10,0.40,0.74), smoothstep(0.1,1.0,r));
          vec3 c = mix(deep, vec3(0.30,0.72,0.92), smoothstep(0.2,0.85,shallow));
          c = mix(c, vec3(0.50,0.86,0.90), smoothstep(0.88,1.0,shallow));
          // 輕柔的波紋亮點
          float w1 = noise(vWorld.xz*0.035 + vec2(time*0.03, time*0.02));
          float w2 = noise(vWorld.xz*0.08 - vec2(time*0.025, -time*0.035));
          c += vec3(0.9,0.97,1.)*smoothstep(0.45,0.85,w1*0.6+w2*0.4)*0.07;
          // 海岸白浪：沿著岩壁一圈
          float coast = smoothstep(0.93,1.0,shallow) * (1.-smoothstep(0.2,0.6,m.g));
          float ripple = 0.5+0.5*sin(time*1.6 - shallow*40.);
          c = mix(c, vec3(1.), coast*(0.35+0.35*ripple));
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

  #clouds() {
    const tex = cloudTexture();
    // 擺在外圍海面上，不擋住主要島嶼
    const spots = [[-235, -150, 95], [-85, -300, 80], [140, -265, 105], [275, -110, 85], [290, 120, 100],
      [245, 310, 95], [30, 345, 90], [-210, 300, 85], [-270, 70, 80]];
    this.clouds = spots.map(([x, z, s], i) => {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.9, fog: false }));
      sp.scale.set(s, s * 0.5, 1); sp.position.set(x, 26 + (i % 3) * 8, z);
      sp.userData = { x, z, phase: i * 1.7 };
      sp.renderOrder = 5;
      this.scene.add(sp); return sp;
    });
  }

  #inset() {
    const c = project(INSET.lon, INSET.lat);
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 512;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(255,255,255,.16)'; g.beginPath(); g.roundRect(14, 14, 484, 484, 44); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.95)'; g.lineWidth = 9; g.setLineDash([26, 16]);
    g.beginPath(); g.roundRect(14, 14, 484, 484, 44); g.stroke();
    g.setLineDash([]); g.fillStyle = 'rgba(255,255,255,.95)'; g.font = '700 44px "PingFang TC","Noto Sans TC",sans-serif';
    g.textAlign = 'center'; g.fillText('南沙群島（示意位置）', 256, 470);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const frame = new THREE.Mesh(new THREE.PlaneGeometry(56, 56), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    frame.rotation.x = -Math.PI / 2; frame.position.set(c.x, 0.4, c.z);
    this.scene.add(frame);
    // 小島：同樣是有厚度的陸塊
    const isl = new THREE.Group();
    const cliff = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 24), new THREE.MeshStandardMaterial({ color: 0x9a6a40, roughness: .9 }));
    cliff.scale.set(2.2, 1, 1.1); cliff.position.y = 0.5;
    const top = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x79c656, roughness: .9 }));
    top.scale.set(2.2, 0.4, 1.1); top.position.y = 1.0;
    isl.add(cliff, top); isl.position.set(c.x, 0, c.z);
    this.scene.add(isl);
    this.insetPos = c;
  }

  // ───────── 燈塔 ─────────
  addLighthouses(list, isLit) {
    const towerGeo = new THREE.CylinderGeometry(0.16, 0.26, 1.5, 16);
    const bandGeo = new THREE.CylinderGeometry(0.205, 0.215, 0.22, 16);
    const roomGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.28, 16);
    const roofGeo = new THREE.ConeGeometry(0.24, 0.26, 16);
    const baseGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.25, 16);
    const rockGeo = new THREE.CylinderGeometry(0.5, 0.75, 1.6, 9); // 海中礁岩
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x9a6a40, roughness: 1, flatShading: true });
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .5 });
    const red = new THREE.MeshStandardMaterial({ color: 0xe0443a, roughness: .5 });
    const stone = new THREE.MeshStandardMaterial({ color: 0x8b7a66, roughness: 1 });
    const glowTex = radialTexture();
    const beamGeo = new THREE.ConeGeometry(0.9, 7, 24, 1, true);
    beamGeo.translate(0, -3.5, 0); beamGeo.rotateZ(Math.PI / 2);
    const ringGeo = new THREE.RingGeometry(0.62, 0.8, 40); ringGeo.rotateX(-Math.PI / 2);

    list.forEach((lh, i) => {
      const p = lh.inset ? this.insetPos.clone() : project(lh.lon, lh.lat);
      const spot = lh.inset ? { x: p.x, z: p.z, baseY: 1, onRock: false } : this.#placeOnGround(p);
      p.x = spot.x; p.z = spot.z;
      const g = new THREE.Group(); g.position.copy(p);
      const body = new THREE.Group(); g.add(body);
      const classic = new THREE.Group(); body.add(classic);   // 共用造型，載入專屬模型後隱藏
      const bs = new THREE.Mesh(baseGeo, stone); bs.position.y = 0.1; classic.add(bs);
      let rock = null; if (spot.onRock) { rock = new THREE.Mesh(rockGeo, rockMat); rock.position.y = -0.7; body.add(rock); }
      const tw = new THREE.Mesh(towerGeo, white); tw.position.y = 0.95; classic.add(tw);
      const bd = new THREE.Mesh(bandGeo, red); bd.position.y = 1.1; classic.add(bd);
      const lampMat = new THREE.MeshStandardMaterial({ color: 0x8a93a6, emissive: 0xffb400, emissiveIntensity: 0, roughness: .3 });
      const room = new THREE.Mesh(roomGeo, lampMat); room.position.y = 1.84; classic.add(room);
      const roof = new THREE.Mesh(roofGeo, red); roof.position.y = 2.11; classic.add(roof);

      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffc21a, transparent: true, depthWrite: false, opacity: 0, fog: false }));
      glow.position.y = 1.85; body.add(glow);
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffb400, transparent: true, depthWrite: false, opacity: 0 }));
      ring.position.y = 0.06; body.add(ring);

      const beamMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { strength: { value: 0 } },
        vertexShader: `varying float vX; void main(){ vX = clamp(position.x/7.,0.,1.); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: `varying float vX; uniform float strength; void main(){ float a = pow(1.-vX,1.6)*0.45*strength; gl_FragColor = vec4(1.,.85,.35,a); }`,
      });
      const beam = new THREE.Group(); beam.position.y = 1.85;
      const b1 = new THREE.Mesh(beamGeo, beamMat), b2 = new THREE.Mesh(beamGeo, beamMat); b2.rotation.y = Math.PI;
      beam.add(b1, b2); body.add(beam);

      const label = document.createElement('div');
      label.className = 'label'; label.textContent = lh.name.replace(/燈塔|燈杆/, '');
      this.labelLayer.appendChild(label);

      this.scene.add(g);
      const lit = isLit(lh.id);
      this.markers.set(lh.id, { lh, g, body, classic, rock, heroT: 0, lift: 0, lampY: 1.85, topY: 2.24, baseY: spot.baseY, onRock: spot.onRock, lampMat, glow, ring, beam, beamMat, label,
        lit, litT: lit ? 1 : 0, pop: 0, delay: 0.9 + i * 0.03 + (26.5 - (lh.inset ? 18 : lh.lat)) * 0.06, burst: 0 });
    });
  }

  // 專屬 3D 模型：載入失敗就繼續用共用造型
  async loadModels(ids, urlOf) {
    const loader = new GLTFLoader();
    await Promise.all(ids.map(async id => {
      const m = this.markers.get(id); if (!m) return;
      try {
        const root = (await loader.loadAsync(urlOf(id))).scene;
        const surround = root.getObjectByName('surround'), lamp = root.getObjectByName('lamp');
        lamp.material.emissive.setHex(0xffb400); lamp.material.emissiveIntensity = 0;
        surround.visible = false;
        // 每座塔高度不同，光暈、光束、名字都跟著實際的燈室走
        m.lampY = new THREE.Box3().setFromObject(lamp).getCenter(new THREE.Vector3()).y;
        m.topY = new THREE.Box3().setFromObject(root.getObjectByName('tower')).max.y;
        m.glow.position.y = m.beam.position.y = m.lampY;
        m.body.add(root); m.classic.visible = false;
        m.lampMat = lamp.material; m.surround = surround;
        // 小島要蓋過底下起伏的地形
        // （澎湖那種又細又高的小島很窄，要密一點取樣才不會漏掉，不然岩柱會從小島中間穿出來）
        const R = ISLE_R * HERO * 0.85, q = 0.25; let top = m.baseY;
        for (let x = -R; x <= R; x += q) for (let z = -R; z <= R; z += q)
          if (x * x + z * z <= R * R) top = Math.max(top, this.meshHeightAt(m.g.position.x + x, m.g.position.z + z));
        m.lift = top - m.baseY + 0.1;
      } catch (e) { console.warn('模型載入失敗', id, e); }
    }));
  }

  setLit(id, lit, celebrate = false) {
    const m = this.markers.get(id); if (!m || m.lit === lit) return;
    m.lit = lit;
    if (lit && celebrate) { m.burst = 1; this.#burstRing(m); }
  }

  #burstRing(m) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 48),
      new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.copy(m.g.position); ring.position.y += 0.3;
    this.scene.add(ring);
    const t0 = this.clock.elapsedTime;
    (this.effects ||= []).push(t => {
      const k = (t - t0) / 1.6, s = m.g.scale.x;
      ring.scale.setScalar(s * (1 + k * 6)); ring.material.opacity = Math.max(0, 1 - k);
      if (k >= 1) { this.scene.remove(ring); return false; } return true;
    });
  }

  markerWorld(id) {
    const m = this.markers.get(id); const v = m.g.position.clone(); v.y += m.lampY * m.g.scale.y; return v;
  }
  // 燈塔頂端在螢幕上的位置（給小卡片定位用）
  screenOf(id) {
    const m = this.markers.get(id); if (!m) return null;
    const v = m.g.position.clone(); v.y += (m.topY + 0.06) * m.g.scale.y; v.project(this.camera);
    return { x: (v.x + 1) / 2 * this.w, y: (1 - v.y) / 2 * this.h, visible: v.z < 1 };
  }

  // ───────── 鏡頭 ─────────
  overviewPose() {
    const aspect = this.camera.aspect, t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const d = Math.max(245 / t, 210 / (t * aspect));
    return { target: new THREE.Vector3(-10, 0, 50), r: d, phi: 0.74, theta: 0 };
  }
  focusPose(id) {
    const m = this.markers.get(id);
    const target = m.g.position.clone(); target.y = this.groundY(m) + 1;
    const theta0 = this.camera.position.clone().sub(this.controls.target);
    if (m.surround) {                             // 專屬模型：靠近一點、從側面看整座小島
      target.y += m.lift + 1.2;
      return { target, r: 36, phi: 1.12, theta: new THREE.Spherical().setFromVector3(theta0).theta * 0.15 };
    }
    const cur = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    return { target, r: m.lh.inset ? 46 : 46, phi: 0.8, theta: cur.theta * 0.3 };
  }

  flyTo(pose, dur = 1.6, { offset = 0 } = {}) {
    const c = this.controls;
    const from = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(c.target));
    let dTheta = pose.theta - from.theta; dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));
    const t0 = c.target.clone(), dist = t0.distanceTo(pose.target);
    const hop = Math.min(dist * 0.55, 260) * (pose.r < from.radius ? 1 : 0.3);
    this.viewOffsetTarget = offset;
    c.enabled = false;
    if (this.flight) this.flight.done();
    return new Promise(done => { this.flight = { start: this.clock.elapsedTime, dur, from, t0, pose, dTheta, hop, done }; });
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

  // ───────── 點擊 / 滑鼠移過 ─────────
  #bindPointer() {
    const el = this.renderer.domElement; let down = null, hoverId = null, raf = 0;
    el.addEventListener('pointerdown', e => { down = !e.isPrimary ? null : {   // 第二根手指放上來就不算點擊
       x: e.clientX, y: e.clientY, t: performance.now() }; });
    el.addEventListener('pointerup', e => {
      if (!down || this.flight) { down = null; return; }
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t; down = null;
      if (moved > 10 || dt > 600) return;
      this.onPick?.(this.pickAt(e.clientX, e.clientY), e.pointerType);
    });
    el.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' || e.buttons || this.flight) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const id = this.pickAt(e.clientX, e.clientY);
        el.style.cursor = id ? 'pointer' : '';
        if (id !== hoverId) { hoverId = id; this.onHover?.(id); }
      });
    });
    el.addEventListener('pointerleave', () => { if (hoverId) { hoverId = null; this.onHover?.(null); } });
  }
  pickAt(x, y) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    let best = null, bestD = 36;
    for (const [id, m] of this.markers) {
      if (m.crowd > 0.5) continue;
      for (const h of [0.3, m.lampY]) {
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
    this.camera.aspect = w / h; this.w = w; this.h = h;
    this.#applyViewOffset(); this.camera.updateProjectionMatrix();
  }
  #applyViewOffset() {
    if (Math.abs(this.viewOffset) < 1e-4) this.camera.clearViewOffset();
    else this.camera.setViewOffset(this.w, this.h, 0, this.viewOffset * this.h, this.w, this.h);
  }

  // ───────── 每一幀 ─────────
  #tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05), now = this.clock.elapsedTime;
    this.#updateFlight(now);
    if (!this.flight) {
      this.controls.update();
      // 一指就能移動，別讓人滑到地圖外面找不到路
      const t = this.controls.target, dx = clamp(t.x, PAN.x0, PAN.x1) - t.x, dz = clamp(t.z, PAN.z0, PAN.z1) - t.z;
      if (dx || dz) { t.x += dx; t.z += dz; this.camera.position.x += dx; this.camera.position.z += dz; }
    }

    if (Math.abs(this.viewOffset - this.viewOffsetTarget) > 1e-4) {
      this.viewOffset += (this.viewOffsetTarget - this.viewOffset) * Math.min(1, dt * 5);
      this.#applyViewOffset(); this.camera.updateProjectionMatrix();
    }
    // 陸塊從海裡升起
    if (this.terrain && this.introStart != null && this.terrainScale < 1) {
      const k = clamp((now - this.introStart - 0.5) / 2.4, 0, 1);
      this.terrainScale = 0.02 + 0.98 * easeInOut(k); this.terrain.scale.y = this.terrainScale;
      this.landTop.value = LAND_TOP * this.terrainScale;
    }
    if (this.waterUniforms) this.waterUniforms.time.value = now;

    const camDist = this.camera.position.distanceTo(this.controls.target);
    if (this.clouds) {
      const vis = smooth(160, 420, camDist) * (this.introStart == null ? 0 : smooth(0.3, 1.8, now - this.introStart));
      for (const c of this.clouds) {
        const u = c.userData;
        c.position.x = u.x + Math.sin(now * 0.05 + u.phase) * 12;
        c.position.z = u.z + Math.cos(now * 0.04 + u.phase) * 6;
        c.material.opacity = 0.92 * vis; c.visible = vis > 0.01;
      }
    }

    const labelsOn = camDist < 130;
    const heroes = [];
    for (const [id, m] of this.markers) {
      const hero = m.surround && id === this.focusId ? 1 : 0;
      m.heroT += (hero - m.heroT) * Math.min(1, dt * (hero ? 2.4 : 5));
      if (m.heroT > 0.02) heroes.push(m);
    }
    const heroMax = Math.max(0, ...heroes.map(m => m.heroT));
    // 攤開的小島在畫面上佔的範圍，別座燈塔的名字不要壓在上面
    const ppu = this.h / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const isles = heroes.filter(m => m.heroT > 0.5).map(m => {
      const v = m.g.position.clone().project(this.camera), k = ppu / this.camera.position.distanceTo(m.g.position) * m.g.scale.x;
      return { m, x: (v.x + 1) / 2 * this.w, y: (1 - v.y) / 2 * this.h, r: ISLE_R * k + 24, up: m.topY * k + 60 };
    });
    for (const [id, m] of this.markers) {
      const sinceIntro = this.introStart == null ? 0 : now - this.introStart - m.delay;
      m.pop = clamp(sinceIntro / 0.6, 0, 1);
      const camToMarker = this.camera.position.distanceTo(m.g.position);
      // 隔壁的小島攤開時先收起來，不然會插在人家的島上（例如基隆和球子山只差一公里）
      m.crowd = 0;
      for (const h of heroes) if (h !== m && Math.hypot(h.g.position.x - m.g.position.x, h.g.position.z - m.g.position.z) < CROWD) m.crowd = Math.max(m.crowd, h.heroT);
      const s = clamp(camToMarker * 0.011, 0.85, 7) * (m.pop > 0 ? easeOutBack(m.pop) : 0) * (1 - m.crowd);
      if (m.surround) {
        m.surround.visible = m.heroT > 0.02;
        m.surround.scale.setScalar(Math.max(m.heroT, 1e-3));
        if (m.rock) m.rock.scale.setScalar(Math.max(1 - m.heroT, 1e-3));   // 小島出現後，底下的礁石就不用了
      }
      m.g.scale.setScalar(Math.max(s * (1 + (HERO - 1) * m.heroT), 1e-3));
      m.g.position.y = this.groundY(m) + m.lift * m.heroT;

      const goal = m.lit && m.pop >= 1 ? 1 : 0;
      m.litT += (goal - m.litT) * Math.min(1, dt * (goal ? 2.2 : 4));
      const pulse = 0.5 + 0.5 * Math.sin(now * 2.2 + m.delay * 10);
      m.lampMat.emissiveIntensity = m.litT * (2.2 + pulse * 0.8);
      m.lampMat.color.setHex(m.litT > .5 ? 0xfff2b0 : 0x8a93a6);
      const near = 1 - m.heroT;                   // 靠近看專屬模型時收小光暈，塔身才看得到原本的顏色
      m.glow.material.opacity = m.litT * (0.75 + 0.2 * pulse) * (0.45 + 0.55 * near);
      m.glow.scale.setScalar((2.6 + m.litT * 1.6 + pulse * 0.4) * (0.3 + 0.7 * near) + m.burst * 8);
      m.ring.material.opacity = m.litT * (0.55 + 0.35 * pulse) * near;
      m.ring.scale.setScalar(1 + pulse * 0.25);
      m.beamMat.uniforms.strength.value = m.litT;
      m.beam.rotation.y = now * 1.1 + m.delay * 5;
      m.burst = Math.max(0, m.burst - dt * 0.8);

      const show = m.pop >= 1 && m.crowd < 0.5 && id !== this.peekId && (labelsOn || id === this.focusId || m.lit);
      if (show) {
        const v = m.g.position.clone(); v.y += (m.topY + 0.3) * m.g.scale.y; v.project(this.camera);
        const lx = (v.x + 1) / 2 * this.w, ly = (1 - v.y) / 2 * this.h;
        const onIsle = isles.some(i => i.m !== m && Math.abs(lx - i.x) < i.r && ly > i.y - i.up && ly < i.y + i.r);
        if (v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && !onIsle) {
          m.label.style.transform = `translate(${lx}px, ${ly}px) translate(-50%,-100%)`;
          m.label.classList.toggle('lit', m.lit); m.label.classList.add('on');
        } else m.label.classList.remove('on');
      } else m.label.classList.remove('on');
    }
    // 補光從鏡頭方向打過來，專屬模型的正面才不會在陰影裡
    this.heroLight.intensity = heroMax * 1.5;
    this.heroLight.position.copy(this.camera.position); this.heroLight.target.position.copy(this.controls.target);
    if (this.effects) this.effects = this.effects.filter(fn => fn(now));
    this.renderer.render(this.scene, this.camera);
    this.afterRender?.();
  }
}

function radialTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.2, 'rgba(255,255,255,.8)');
  gr.addColorStop(0.5, 'rgba(255,255,255,.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function cloudTexture() {
  // 手繪感的蓬鬆白雲：幾團柔邊圓疊在一起，底部帶一點淡藍陰影
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
  const g = cv.getContext('2d');
  const puffs = [[150, 150, 70], [230, 120, 90], [320, 140, 75], [390, 160, 55], [100, 170, 45], [260, 170, 80]];
  const blob = (x, y, r, col) => {
    const gr = g.createRadialGradient(x, y, r * 0.2, x, y, r);
    gr.addColorStop(0, col); gr.addColorStop(0.75, col); gr.addColorStop(1, col.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  };
  for (const [x, y, r] of puffs) blob(x, y + 14, r, 'rgba(176,206,230,0.55)');
  for (const [x, y, r] of puffs) blob(x, y, r, 'rgba(255,255,255,0.97)');
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function blur(src, W, H, rad) {
  // 兩次方框模糊（水平 + 垂直）
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H), n = rad * 2 + 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0; for (let k = -rad; k <= rad; k++) sum += src[y * W + Math.min(W - 1, Math.max(0, x + k))];
    tmp[y * W + x] = sum / n;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0; for (let k = -rad; k <= rad; k++) sum += tmp[Math.min(H - 1, Math.max(0, y + k)) * W + x];
    out[y * W + x] = sum / n;
  }
  return out;
}
