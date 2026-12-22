"""產生每座燈塔專屬的 3D 模型（assets/lighthouses/<id>.glb）。

    pip install bpy==5.2.6 --extra-index-url https://download.blender.org/pypi/
    python tools/build-lighthouses.py [輸出資料夾] [id ...]

每個 GLB 有三個節點，scene.js 依名稱使用：
  tower     塔身，任何距離都顯示
  surround  小島底座與周邊建築，只在點進去看的時候展開
  lamp      燈室玻璃，亮燈時由 app 控制發光
單位：地面 z=0，正面朝 -Y（App 的鏡頭方向），塔頂約 1.7–2.5（矮塔做矮、高塔做瘦高）。
造型對照交通部航港局「燈塔資訊」各頁的照片與構造說明：https://www.motcmpb.gov.tw/Lighthouse?siteId=1&nodeId=50091
顏色存在頂點上，所以每個節點只需要一個材質、一次繪製。
"""
import bpy, bmesh, math, os, random, sys
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

def rgb(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c) + (1.0,)

WHITE, CREAM, BLACK, IRON = '#fbfaf5', '#efe9db', '#2b2f38', '#3a404c'
GRASS, GRASS2, LEAF, ROCK, ROCK2 = '#7cc957', '#69b84a', '#4f9e3f', '#a5744a', '#8a5d39'
PATH, STONE, GLASS, WINDOW, WOOD = '#e6d6b4', '#c9c2b4', '#f2f7f8', '#55708a', '#7d5a3c'
BRICK, SEA_ROCK, RED, SHUT = '#b5573f', '#7b6d62', '#d2342c', '#55606c'
CONC, PAVE, SAND, SAND2, GOLD_GRASS = '#d9cda6', '#c9c4b8', '#ecd7a4', '#d9bd83', '#a8b75a'
BASALT, BASALT2, GRANITE, GRANITE2 = '#5d544e', '#453e3a', '#c3a07c', '#a5825f'
SEA, SEA2, RUST, ROOF_RED, PALE = '#5fc4d6', '#3fa9c4', '#74382a', '#cf5a3e', '#dcdcd6'


def loc(x, y, rot, dx, dy): return x + dx * math.cos(rot) - dy * math.sin(rot), y + dx * math.sin(rot) + dy * math.cos(rot)


class Part:
    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.float_color.new('Col')

    def _paint(self, faces, color):
        c = rgb(color)
        for f in faces:
            for l in f.loops: l[self.col] = c

    def lathe(self, profile, n=8, at=(0, 0), rot=None, cap=True, squash=1.0):
        """profile: [(半徑, 高度, 這一段到下一點的顏色), ...] 由下往上。"""
        rot = math.pi / n if rot is None else rot
        # 長的塔身在靠近上下緣處多切一圈，烘進頂點的陰影才會留在接縫，不會把整段拉暗
        fine = []
        for (r0, z0, c0), (r1, z1, _) in zip(profile, profile[1:]):
            fine.append((r0, z0, c0))
            if z1 - z0 > .2:
                h = z1 - z0
                for k in (.05 / h, .2 / h, 1 - .2 / h, 1 - .05 / h) if h > .6 else (.05 / h, 1 - .05 / h): fine.append((r0 + (r1 - r0) * k, z0 + (z1 - z0) * k, c0))
        profile = fine + [profile[-1]]
        rings = []
        for r, z, _ in profile:
            rings.append([self.bm.verts.new((at[0] + r * math.cos(rot + 2 * math.pi * i / n),
                                             at[1] + squash * r * math.sin(rot + 2 * math.pi * i / n), z)) for i in range(n)]
                         if r > 1e-5 else [self.bm.verts.new((at[0], at[1], z))])
        for (a, b, p) in zip(rings, rings[1:], profile):
            fs = []
            for i in range(n):
                j = (i + 1) % n
                vs = [a[i % len(a)], a[j % len(a)], b[j % len(b)], b[i % len(b)]]
                vs = list(dict.fromkeys(vs))
                if len(vs) > 2: fs.append(self.bm.faces.new(vs))
            if isinstance(p[2], (list, tuple)):                       # 直條紋：每一面輪流換色
                for i, f in enumerate(fs): self._paint([f], p[2][i % len(p[2])])
            else: self._paint(fs, p[2])
        top = profile[-1][2]
        if cap and len(rings[-1]) > 2: self._paint([self.bm.faces.new(rings[-1])], top[0] if isinstance(top, (list, tuple)) else top)

    def rod(self, a, b, r, color, n=4, r1=None, cap=False):
        """兩點之間的桿子（鋼架、欄杆、樹幹、砲管）。"""
        a, b = Vector(a), Vector(b); d = (b - a).normalized()
        u = d.cross(Vector((0, 0, 1)) if abs(d.z) < .9 else Vector((0, 1, 0))).normalized(); v = d.cross(u)
        ring = lambda c, q: [self.bm.verts.new(c + (u * math.cos(2 * math.pi * (i + .5) / n) + v * math.sin(2 * math.pi * (i + .5) / n)) * q) for i in range(n)]
        A, B = ring(a, r), ring(b, r if r1 is None else r1)
        fs = [self.bm.faces.new((A[i], A[(i + 1) % n], B[(i + 1) % n], B[i])) for i in range(n)]
        if cap: fs += [self.bm.faces.new(B), self.bm.faces.new(A[::-1])]
        self._paint(fs, color)

    def patch(self, x, y, rx, ry, color, z=.012, seed=0, n=18, rough=.18):
        """貼在地上的一塊顏色（鋪面、沙地、水面）。"""
        vs = []
        for i in range(n):
            a = 2 * math.pi * i / n; k = 1 + rough * noise.noise(Vector((math.cos(a) * 1.4, math.sin(a) * 1.4, seed + .5)))
            vs.append(self.bm.verts.new((x + rx * k * math.cos(a), y + ry * k * math.sin(a), z)))
        self._paint([self.bm.faces.new(vs)], color)

    def quad(self, x, y, w, d, color, z=.012, rot=0.0):
        self._paint([self.bm.faces.new([self.bm.verts.new((*loc(x, y, rot, dx, dy), z)) for dx, dy in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))])], color)

    def gable(self, x, y, w, d, z, h, color, rot=0.0, end=None):
        """人字屋頂，屋脊沿著 w 方向。"""
        P = lambda dx, dy, zz: self.bm.verts.new((*loc(x, y, rot, dx, dy), zz))
        a, b, c, e = P(-w / 2, -d / 2, z), P(w / 2, -d / 2, z), P(w / 2, d / 2, z), P(-w / 2, d / 2, z)
        p, q = P(-w / 2, 0, z + h), P(w / 2, 0, z + h)
        self._paint([self.bm.faces.new((a, b, q, p)), self.bm.faces.new((c, e, p, q))], color)
        self._paint([self.bm.faces.new((b, c, q)), self.bm.faces.new((e, a, p))], end or color)

    def box(self, center, size, color, rot=0.0, bevel=0.0, taper=1.0):
        m = Matrix.Translation(center) @ Matrix.Rotation(rot, 4, 'Z') @ Matrix.Diagonal((*size, 1))
        r = bmesh.ops.create_cube(self.bm, size=1, matrix=m)
        vs = r['verts']
        if taper != 1.0:
            top = [v for v in vs if v.co.z > center[2]]
            c = Vector(center)
            for v in top: v.co.x = c.x + (v.co.x - c.x) * taper; v.co.y = c.y + (v.co.y - c.y) * taper
        faces = {f for v in vs for f in v.link_faces}
        if bevel:
            edges = {e for f in faces for e in f.edges}
            out = bmesh.ops.bevel(self.bm, geom=list(edges), offset=bevel, segments=1, affect='EDGES', profile=.7)
            faces = {f for v in out['verts'] for f in v.link_faces} | set(out['faces']) | {f for f in faces if f.is_valid}
        self._paint(faces, color)

    def blob(self, center, r, color, seed=0, flat=.8):
        res = bmesh.ops.create_icosphere(self.bm, subdivisions=1, radius=r, matrix=Matrix.Translation(center))
        for v in res['verts']:
            d = v.co - Vector(center)
            d *= 1 + .22 * noise.noise(d * (2.2 / r) + Vector((seed, 0, 0)))
            v.co = Vector(center) + Vector((d.x, d.y, d.z * flat))
        self._paint({f for v in res['verts'] for f in v.link_faces}, color)

    def railing(self, r, z, h, posts, color, n=None, t=.012, at=(0, 0), rot=None):
        n = n or posts
        rot = math.pi / n if rot is None else rot
        for k in (1.0, .52):
            zz = z + h * k
            self.lathe([(r - t, zz - t, color), (r + t, zz - t, color), (r + t, zz + t, color), (r - t, zz + t, color)], n, at, rot, cap=False)
        for i in range(posts):
            a = rot + 2 * math.pi * i / posts
            self.box((at[0] + r * math.cos(a), at[1] + r * math.sin(a), z + h / 2), (t * 2, t * 2, h), color, a)

    def island(self, r, seed, top=GRASS, squash=1.0, depth=1.5, edge=GRASS2, rock=(ROCK, ROCK2)):
        """有厚度的小島：草地、土邊、分層岩壁，顏色和 App 的陸塊一致。"""
        n = 40
        def wob(i, amp, k): return 1 + amp * noise.noise(Vector((math.cos(2 * math.pi * i / n) * k, math.sin(2 * math.pi * i / n) * k, seed)))
        R1, R2 = rock
        prof = [(1, 0, top), (1.03, -.05, edge), (1.02, -.12, R1), (.985, -.34, R2), (.99, -.4, R1), (.93, -.72, R2), (.94, -.8, R1), (.84, -depth, R2)]
        rings = [[self.bm.verts.new((r * k * wob(i, .16, 1.3) * wob(i, .05 if z > -.2 else .13, 4 + abs(z)) * math.cos(2 * math.pi * i / n),
                                     squash * r * k * wob(i, .16, 1.3) * wob(i, .05 if z > -.2 else .13, 4 + abs(z)) * math.sin(2 * math.pi * i / n), z)) for i in range(n)] for k, z, _ in prof]
        inner = [self.bm.verts.new((v.co.x * .55, v.co.y * .55, .0)) for v in rings[0]]
        c = self.bm.verts.new((0, 0, 0))
        fs = []
        for i in range(n):
            j = (i + 1) % n
            fs += [self.bm.faces.new((c, inner[i], inner[j])), self.bm.faces.new((inner[i], rings[0][i], rings[0][j], inner[j]))]
        self._paint(fs, top)
        for a, b, p in zip(rings, rings[1:], prof[1:]):
            self._paint([self.bm.faces.new((b[i], b[(i + 1) % n], a[(i + 1) % n], a[i])) for i in range(n)], p[2])

    def path(self, pts, w, z=.012, color=PATH):
        prev = None
        for i, p in enumerate(pts):
            d = Vector(pts[min(i + 1, len(pts) - 1)]) - Vector(pts[max(i - 1, 0)])
            s = Vector((-d.y, d.x)).normalized() * w / 2
            cur = [self.bm.verts.new((p[0] + s.x, p[1] + s.y, z)), self.bm.verts.new((p[0] - s.x, p[1] - s.y, z))]
            if prev: self._paint([self.bm.faces.new((prev[0], prev[1], cur[1], cur[0]))], color)
            prev = cur


def shade_ao(parts, rays=48, dist=.7, strength=.62):
    """把環境遮蔽烘進頂點顏色，手機不用算陰影也有立體感。"""
    solids = [p for k, p in parts.items() if k != 'lamp']
    trees = []
    for p in solids:                                                              # 貼在牆上的窗戶不遮光，否則牆面會拖出一條暗影
        thin = getattr(p, 'thin', set())
        trees.append(BVHTree.FromPolygons([v.co[:] for v in p.bm.verts], [[v.index for v in f.verts] for i, f in enumerate(p.bm.faces) if i not in thin]))
    rnd = random.Random(1); dirs = []
    while len(dirs) < rays:
        v = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)))
        if .05 < v.length < 1: dirs.append(v.normalized())
    for p in solids:
        cache = {}
        for f in p.bm.faces:
            f.normal_update()
            mid = f.calc_center_median()
            for l in f.loops:
                key = (l.vert.index, tuple(round(x, 1) for x in f.normal), tuple(round(x, 3) for x in l.vert.co))
                if key not in cache:
                    o = l.vert.co.lerp(mid, .06) + f.normal * .006
                    occ = tot = 0
                    for d in dirs:
                        c = d.dot(f.normal)
                        if c < 0: d = -d; c = -c
                        tot += c
                        hits = [t.ray_cast(o, d, dist)[3] for t in trees]
                        hits = [h for h in hits if h is not None]
                        if hits: occ += c * (1 - min(hits) / dist * .6)
                    cache[key] = 1 - round(strength * occ / tot * 24) / 24
                a = cache[key]; c = l[p.col]
                l[p.col] = (c[0] * a, c[1] * a, c[2] * a, 1)


def export(name, parts, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for p in parts.values():
        p.bm.verts.index_update(); p.bm.faces.ensure_lookup_table()
    shade_ao(parts)
    for key, p in parts.items():
        me = bpy.data.meshes.new(key); p.bm.to_mesh(me); p.bm.free()
        me.color_attributes.active_color_name = 'Col'; me.color_attributes.render_color_index = 0
        me.set_sharp_from_angle(angle=math.radians(38))
        for poly in me.polygons: poly.use_smooth = True
        ob = bpy.data.objects.new(key, me); bpy.context.scene.collection.objects.link(ob)
        m = bpy.data.materials.new(key); m.use_nodes = True
        b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        b.inputs['Roughness'].default_value = .3 if key == 'lamp' else .72
        at = m.node_tree.nodes.new('ShaderNodeVertexColor'); at.layer_name = 'Col'
        m.node_tree.links.new(at.outputs['Color'], b.inputs['Base Color'])
        me.materials.append(m)
    path = os.path.join(out, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_apply=True, export_animations=False)
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects for p in o.data.polygons)
    print(f'{name}: {os.path.getsize(path) / 1024:.0f} KB, {tris} tris')


# ───────── 共用零件 ─────────
def vane(t, z, color=BLACK, letters=True):
    """風向儀：東西南北的十字和箭頭。"""
    t.box((0, 0, z + .08), (.014, .014, .17), color)
    if not letters: return
    for k in range(2): t.box((0, 0, z + .08), (.2, .011, .011) if k else (.011, .2, .011), color)
    t.box((0, 0, z + .155), (.17, .01, .011), color, .6)                         # 箭身、箭頭、箭尾
    X, Y = loc(0, 0, .6, .085, 0); t.rod((X, Y, z + .155), (X + .045 * math.cos(.6), Y + .045 * math.sin(.6), z + .155), .02, color, 4, .001)
    X, Y = loc(0, 0, .6, -.075, 0); t.box((X, Y, z + .155), (.045, .008, .05), color, .6)


def gallery(t, z, rt, gr, n=20, col=WHITE, rail=IRON, h=.12, lip=.04, flare=.08, parapet=0, posts=None, rot=None, thin=.009, floor=None):
    """外挑的平台；parapet>0 是實心矮牆，否則是欄杆。z 是平台地面高度。"""
    if parapet:
        t.lathe([(rt * .98, z - lip - flare, col), (gr, z - lip, col), (gr, z + parapet, col), (gr - .035, z + parapet, col), (gr - .035, z, floor or col), (rt * .3, z, col)], n, rot=rot, cap=False)
    else:
        t.lathe([(rt * .98, z - lip - flare, col), (gr, z - lip, col), (gr, z, floor or col), (rt * .3, z, col)], n, rot=rot, cap=False)
        if rail: t.railing(gr * .95, z, h, posts or (n if n > 8 else 8), rail, n if n > 8 else None, thin, rot=rot)


def lantern(t, l, z, r, mur=.07, room=.2, n=16, body=WHITE, bar=WHITE, roof=BLACK, dome=.17, cone=False, ov=1.1, vent=True, wind=True, bars=None, ring=None):
    """燈室：矮牆、玻璃、圓頂、風向儀。z 是燈室地面高度，回傳頂端高度。"""
    if mur: t.lathe([(r, z, body), (r, z + mur, ring or body), (r * .7, z + mur, body)], n, cap=False)
    if ring: t.lathe([(r, z + mur - .012, ring), (r * 1.14, z + mur - .012, ring), (r * 1.14, z + mur + .012, ring), (r * .8, z + mur + .012, ring)], n, cap=False)
    zg = z + mur
    l.lathe([(r * .9, zg, GLASS), (r * .9, zg + room, GLASS)], n, cap=False)
    k = bars or min(n, 10)
    for i in range(k):
        a = 2 * math.pi * (i + .5) / k
        t.box((r * .92 * math.cos(a), r * .92 * math.sin(a), zg + room / 2), (.014, .014, room), bar, a)
    zr = zg + room; R = r * ov
    if cone: t.lathe([(r * .8, zr - .01, roof), (R, zr, roof), (R, zr + .02, roof), (R * .22, zr + dome, roof)], n)
    else: t.lathe([(r * .8, zr - .01, roof), (R, zr, roof), (R, zr + .02, roof), (R * .9, zr + dome * .45, roof), (R * .62, zr + dome * .82, roof), (R * .26, zr + dome, roof)], n)
    top = zr + dome
    if vent:
        t.lathe([(R * .2, top - .01, roof), (R * .2, top + .04, roof), (0, top + .07, roof)], 8); top += .05
    if wind: vane(t, top, roof)
    return top


def beacon(t, l, z, r, color, ped=.06, room=.11, cap=.06):
    """現代小型燈器。"""
    t.lathe([(r * 1.1, z, color), (r * 1.1, z + ped, color), (r * .6, z + ped, color)], 10, cap=False)
    l.lathe([(r * .85, z + ped, GLASS), (r * .85, z + ped + room, GLASS)], 10, cap=False)
    t.lathe([(r * .8, z + ped + room - .005, color), (r * 1.05, z + ped + room, color), (r * .9, z + ped + room + cap * .5, color), (0, z + ped + room + cap, color)], 10, cap=False)
    return z + ped + room + cap


def lattice(t, r0, r1, z0, z1, lv, color, w=.016, rot=math.pi / 4, leg=1.5, flat=None):
    """方形鋼架塔：四支腳、橫桿、交叉斜撐。r 是中心到角柱的距離。"""
    q = [z0 + (z1 - z0) * (1 - (1 - i / lv) ** 1.35) for i in range(lv + 1)]
    R = lambda z: r0 + (r1 - r0) * (z - z0) / (z1 - z0)
    P = lambda k, z: (R(z) * math.cos(rot + k * math.pi / 2), R(z) * math.sin(rot + k * math.pi / 2), z)
    c = (lambda i: color[i % len(color)]) if isinstance(color, (list, tuple)) else (lambda i: color)
    for k in range(4):
        for i in range(lv):
            t.rod(P(k, q[i]), P(k, q[i + 1]), w * leg, c(i))
            t.rod(P(k, q[i + 1]), P(k + 1, q[i + 1]), w, flat or c(i))
            t.rod(P(k, q[i]), P(k + 1, q[i + 1]), w * .8, c(i)); t.rod(P(k + 1, q[i]), P(k, q[i + 1]), w * .8, c(i))


def house(p, x, y, w, d, h, rot=0.0, col=WHITE, roof=None, win=2, door=True, plinth=None, shut=SHUT, gable=0, z=0.0, sides=1):
    """平頂（或斜頂）的白色房舍，門窗開在正面。"""
    p.box((x, y, z + h / 2), (w, d, h), col, rot)
    if plinth: p.box((x, y, z + .03), (w + .012, d + .012, .06), plinth, rot)
    if gable: p.gable(x, y, w + .07, d + .09, z + h, gable, roof or BLACK, rot, col)
    else: p.box((x, y, z + h + .012), (w + .05, d + .05, .03), roof or CREAM, rot)
    slots = win + (1 if door else 0); mid = slots // 2
    for i in range(slots):
        dx = (i + .5) / slots * w - w / 2
        X, Y = loc(x, y, rot, dx, -d / 2)
        if door and i == mid: p.box((X, Y, z + h * .36), (min(.1, w / slots * .6), .02, h * .72), shut, rot)
        else: p.box((X, Y, z + h * .58), (min(.12, w / slots * .55), .02, h * .38), shut, rot)
    for sgn in (-1, 1)[:2 if sides else 0]:
        X, Y = loc(x, y, rot, sgn * w / 2, 0); p.box((X, Y, z + h * .58), (.02, min(.12, d * .4), h * .38), shut, rot)


def wall(p, pts, h=.13, w=.05, col=WHITE, cap=None):
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]; L = math.hypot(dx, dy); r = math.atan2(dy, dx)
        p.box(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, h / 2), (L + w, w, h), col, r)
        if cap: p.box(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, h + .012), (L + w + .02, w + .025, .025), cap, r)


def fence(p, pts, h=.12, col=BLACK, gap=.14, t=.009, z=0.0):
    for a, b in zip(pts, pts[1:]):
        L = math.hypot(b[0] - a[0], b[1] - a[1]); k = max(1, round(L / gap))
        for i in range(k + 1):
            u = i / k; p.box((a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, z + h / 2), (t * 2, t * 2, h), col)
        for q in (.95, .5): p.rod((*a, z + h * q), (*b, z + h * q), t, col)


def steps(p, x, y, w, n, dy, dz, z=0.0, col=PAVE, side=None, rot=0.0):
    """往 +Y 走上去的階梯。"""
    for i in range(n):
        X, Y = loc(x, y, rot, 0, i * dy + dy / 2); h = z + (i + 1) * dz
        p.box((X, Y, h / 2), (w, dy, h), col, rot)
        if side:
            for s in (-1, 1): X2, Y2 = loc(x, y, rot, s * (w / 2 + .025), i * dy + dy / 2); p.box((X2, Y2, (h + .07) / 2), (.05, dy, h + .07), side, rot)


def bushes(p, spots, seed=0, cols=(GRASS2, LEAF), z=0.0):
    for i, (x, y, r) in enumerate(spots): p.blob((x, y, z + r * .45), r, cols[i % len(cols)], seed + i)


def rocks(p, spots, col=(SEA_ROCK,), seed=40, flat=.7):
    for i, (x, y, r) in enumerate(spots): p.blob((x, y, r * .28), r, col[i % len(col)], seed + i, flat)


def tree(p, x, y, h, r, col=LEAF, seed=0):
    p.rod((x, y, 0), (x, y, h), .025, WOOD, 5); p.blob((x, y, h + r * .3), r, col, seed, .85); p.blob((x + r * .5, y + r * .2, h + r * .05), r * .7, GRASS2, seed + 3, .85)


def palm(p, x, y, h, lean=.08, seed=0, r=.24):
    top = (x + lean, y, h); p.rod((x, y, 0), top, .026, WOOD, 5, .016)
    for i in range(7):
        a = 2 * math.pi * (i + seed * .37) / 7; c, s = math.cos(a), math.sin(a)
        for r0, r1, z0, z1 in ((0, .55, .0, .05), (.55, 1, .05, -.09)):
            w0, w1 = (.02, .05) if r0 == 0 else (.05, .008)
            f = [p.bm.verts.new((top[0] + c * r * q - s * w * e, top[1] + s * r * q + c * w * e, h + zz)) for q, w, zz, e in ((r0, w0, z0, -1), (r1, w1, z1, -1), (r1, w1, z1, 1), (r0, w0, z0, 1))]
            p._paint([p.bm.faces.new(f)], LEAF if i % 2 else GRASS2)


def boat(p, x, y, rot, col, L=.3):
    p.box((x, y, .05), (L * .8, .1, .08), col, rot, taper=1.25); p.box((x, y, .1), (L * .92, .11, .015), WHITE, rot)
    X, Y = loc(x, y, rot, -L * .18, 0); p.box((X, Y, .14), (.09, .07, .08), WHITE, rot)


def window(t, r, z, w=.07, h=.11, a=-math.pi / 2, col=WINDOW):
    n = len(t.bm.faces); t.box((r * math.cos(a), r * math.sin(a), z), (.03, w, h), col, a)
    t.thin = getattr(t, 'thin', set()) | set(range(n, len(t.bm.faces)))


def arch(p, x, y, z, w, h, col, rim=None):
    """正面的拱門或拱窗：下面方、上面半圓。"""
    n = len(p.bm.faces)
    for o, e, c in ([(.022, 0, rim)] if rim else []) + [(0, .006, col)]:
        q = w / 2 + o; top = z + h - w / 2
        pts = [(-q, z), (q, z)] + [(q * math.cos(k * math.pi / 8), top + q * math.sin(k * math.pi / 8)) for k in range(9)]
        p._paint([p.bm.faces.new([p.bm.verts.new((x + a, y - e, b)) for a, b in pts])], c)
    p.thin = getattr(p, 'thin', set()) | set(range(n, len(p.bm.faces)))


def seams(t, spec, n=24, col=CREAM):
    for z, r in spec: t.lathe([(r - .008, z - .012, col), (r + .006, z - .01, col), (r + .006, z + .01, col), (r - .008, z + .012, col)], n, cap=False)


def parts(): return Part(), Part(), Part()
def done(t, s, l): return dict(tower=t, surround=s, lamp=l)


# ───────── 北部 ─────────
def fuguijiao():   # 八角、又矮又寬，中間一條寬黑帶，底和平台也是黑的
    t, s, l = parts()
    t.lathe([(.6, 0, BLACK), (.585, .12, WHITE), (.505, .6, BLACK), (.43, 1.06, WHITE), (.37, 1.44, BLACK)], 8)
    gallery(t, 1.6, .37, .46, 8, BLACK, IRON, .15, .05, .11, posts=16)
    lantern(t, l, 1.6, .19, .06, .15, 12, dome=.13, ov=1.12)
    window(t, .4, 1.27, .08, .11)
    s.island(1.5, 3.1); s.patch(0, -.05, .95, .9, PAVE, seed=3)
    s.box((-.55, -.3, .24), (.26, .3, .48), WHITE); s.box((-.55, -.3, .05), (.275, .315, .1), BLACK); s.box((-.55, -.455, .22), (.12, .02, .34), SHUT)
    wall(s, [(-1.05, -.75), (-1.1, .75), (1.05, .8), (1.15, -.55)], .1, .04)
    house(s, -.75, .95, .8, .3, .26, .05, win=3, roof=WHITE); house(s, .1, 1.05, .5, .28, .36, .05, roof=WHITE)
    s.path([(0, -.6), (.05, -1.0), (-.15, -1.4)], .2, .014)
    bushes(s, [(1.25, .1, .13), (1.15, .5, .15), (-1.3, .1, .13), (.8, -.95, .1)])
    rocks(s, [(-.75, -.95, .12), (-1.0, -.72, .08), (.5, -1.12, .11), (.95, -.8, .08)], seed=20)
    return done(t, s, l)


def tamsui():      # 白色方形鋼架，頂上小燈室和紅色燈器
    t, s, l = parts()
    lattice(t, .4, .1, 0, 1.72, 7, WHITE)
    t.box((0, 0, .09), (.3, .3, .18), WHITE)
    gallery(t, 1.76, .09, .17, 8, WHITE, IRON, .1, .02, .04)
    t.box((0, 0, 1.86), (.17, .17, .2), WHITE); t.box((0, -.09, 1.88), (.09, .02, .08), BLACK); t.box((0, 0, 1.97), (.22, .22, .025), WHITE)
    beacon(t, l, 1.98, .075, RED, .06, .13, .08)
    s.island(1.5, 21.3)
    s.box((.93, .02, .03), (.3, 1.5, .08), CONC, .1); s.box((1.06, .03, .1), (.05, 1.5, .1), WHITE, .1)       # 堤岸
    s.patch(-.2, -.35, .85, .55, PAVE, seed=2); house(s, -.95, .1, .55, .35, .24, .5, roof=PALE)
    bushes(s, [(-.6, .6, .22), (-.25, .85, .24), (.2, .9, .2), (.5, .6, .17), (-1.05, .6, .2), (-1.1, -.45, .15), (-.7, -.95, .17), (.1, -1.15, .13), (-.3, -1.1, .12)])
    fence(s, [(.78, -.72), (.66, .72)], .1, WHITE, .2)
    return done(t, s, l)


def yehliu():      # 像燭台：四隻斜腳撐著圓桌，中間白柱、紅燈
    t, s, l = parts()
    t.lathe([(.18, .5, WHITE), (.1, .68, WHITE), (.066, .95, WHITE), (.062, 1.5, WHITE), (.08, 1.64, WHITE), (.14, 1.74, WHITE), (.14, 1.77, WHITE), (.04, 1.77, WHITE)], 14)
    t.lathe([(.44, .455, WHITE), (.52, .46, WHITE), (.52, .5, WHITE), (.1, .505, PAVE)], 28, cap=False); t.lathe([(.05, .2, WHITE), (.44, .455, WHITE)], 28, cap=False)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2; t.rod((.5 * math.cos(a), .5 * math.sin(a), 0), (.1 * math.cos(a), .1 * math.sin(a), .44), .05, WHITE, 4, .04)
    t.lathe([(.06, 0, WHITE), (.05, .46, WHITE)], 10)
    t.railing(.13, 1.77, .1, 8, RED, 8, .007)
    beacon(t, l, 1.77, .085, RED, .05, .15, .13)
    s.island(1.45, 8.4, rock=(GRANITE, GRANITE2))
    s.lathe([(.78, 0, STONE), (.78, .03, CONC), (0, .03, CONC)], 28, cap=False)
    for k in range(6):
        a = k * math.pi / 3; s.box((.33 * math.cos(a), .33 * math.sin(a), .08), (.09, .09, .1), CREAM, a)
    bushes(s, [(-1.05, .2, .24), (-.95, .6, .26), (-.6, .95, .27), (-.1, 1.1, .25), (.4, 1.05, .26), (.85, .75, .24), (1.1, .3, .22), (1.15, -.15, .18), (-1.15, -.25, .18), (.95, -.65, .16), (-.95, -.7, .16), (.55, -1.05, .12), (-.55, -1.1, .12)])
    s.path([(0, -.75), (.05, -1.05), (-.05, -1.4)], .2)
    return done(t, s, l)


def keelung():     # 矮胖的白色圓錐塔，拱門，黑頂
    t, s, l = parts()
    t.lathe([(.37, 0, BLACK), (.37, .06, WHITE), (.345, .08, WHITE), (.255, 1.12, WHITE), (.28, 1.15, WHITE), (.35, 1.24, WHITE), (.35, 1.28, WHITE), (.15, 1.28, WHITE)], 24)
    t.railing(.33, 1.28, .17, 14, IRON, 20, .009)
    t.lathe([(.215, 1.28, WHITE), (.2, 1.48, WHITE), (.225, 1.49, WHITE), (.225, 1.52, WHITE)], 20); window(t, .2, 1.38, .09, .13)
    lantern(t, l, 1.52, .185, .02, .19, 14, dome=.13, bars=8)
    t.box((0, -.345, .2), (.18, .07, .4), WHITE); arch(t, 0, -.386, 0, .13, .4, BLACK, CREAM); arch(t, 0, -.293, .8, .085, .16, BLACK, WHITE)
    s.island(1.5, 14.2); s.patch(0, -.1, 1.15, .95, PAVE, seed=4)
    house(s, -.95, .25, .5, 1.0, .8, 0, win=2, door=False, shut=BLACK)
    for y in (-.05, .3, .6): s.box((-.695, y, .56), (.02, .13, .26), BLACK)
    wall(s, [(-.7, .8), (1.05, .8), (1.2, -.3)], .18, .05); house(s, .95, .5, .4, .4, .3, 0, win=1)
    palm(s, .75, -.2, .72, .06, 1, .3); palm(s, 1.05, .1, .85, -.05, 2, .3); palm(s, .45, 1.05, .8, .05, 3, .28)
    bushes(s, [(-1.25, -.5, .14), (1.2, -.6, .13), (-.2, 1.15, .18), (.95, .98, .16)])
    s.path([(0, -.5), (0, -1.0), (.12, -1.4)], .22, .016)
    return done(t, s, l)


def qiuzishan():   # 四方形白色碉堡狀，層層屋簷，頂上圓筒燈座
    t, s, l = parts()
    t.box((0, 0, .52), (.66, .66, 1.04), WHITE)
    for z, w, h in ((1.0, .74, .05), (1.1, .68, .16), (1.2, .78, .045)): t.box((0, 0, z), (w, w, h), WHITE)
    t.box((0, 0, 1.33), (.42, .42, .22), WHITE); t.box((0, 0, 1.455), (.54, .54, .035), WHITE)
    fence(t, [(-.25, -.25), (.25, -.25), (.25, .25), (-.25, .25), (-.25, -.25)], .07, IRON, .17, .006, 1.47)
    t.lathe([(.12, 1.47, PALE), (.12, 1.56, PALE), (.08, 1.56, PALE)], 12, cap=False); l.lathe([(.105, 1.56, GLASS), (.105, 1.71, GLASS)], 12, cap=False)
    t.lathe([(.12, 1.7, PALE), (.12, 1.76, PALE), (.05, 1.79, PALE), (.04, 1.85, PALE)], 12)
    for x, y, a in ((0, -.335, 0), (.335, 0, math.pi / 2), (-.335, 0, math.pi / 2)): t.box((x, y, .72), (.16, .02, .26), SHUT, a); t.box((x * 1.01, y * 1.01, .87), (.22, .04, .025), WHITE, a)
    t.box((.02, -.215, 1.34), (.1, .02, .12), SHUT)
    s.island(1.45, 5.5)
    bushes(s, [(-.75, -.2, .26), (-.7, .3, .28), (-.35, .75, .28), (.15, .85, .27), (.6, .6, .28), (.8, .1, .26), (.72, -.4, .22), (-1.1, .15, .2), (-1.0, .6, .2), (1.15, .35, .2), (1.1, -.25, .17), (-1.05, -.4, .17), (-.6, -.75, .18), (.55, -.85, .16), (0, 1.15, .17)], cols=(GRASS2, LEAF, GOLD_GRASS))
    s.path([(0, -.36), (.03, -.8), (-.1, -1.38)], .18)
    return done(t, s, l)


def keelungisland():  # 八角、黑白直條紋，上段外挑一圈方正陽台
    t, s, l = parts(); BW = (BLACK, WHITE)
    t.lathe([(.29, 0, BW), (.215, 1.36, BW), (.215, 1.44, PALE), (.27, 1.45, PALE), (.27, 1.48, PALE), (.05, 1.48, PALE)], 8)
    t.lathe([(.235, 1.0, BW), (.36, 1.02, BW), (.36, 1.2, BW), (.32, 1.2, PALE), (.32, 1.06, PALE), (.2, 1.06, PALE)], 8, cap=False)
    t.railing(.25, 1.48, .12, 8, IRON, 8, .008)
    beacon(t, l, 1.48, .085, WHITE, .09, .13, .1)
    t.box((0, -.275, .2), (.15, .06, .36), WHITE); window(t, .235, .72, .06, .12)
    s.island(1.35, 9.9, rock=('#8d8377', '#6f665c'))
    s.lathe([(.56, 0, STONE), (.56, .035, PAVE), (0, .035, PAVE)], 24, cap=False); s.railing(.54, .035, .11, 18, BLACK, 24, .008)
    bushes(s, [(-.85, -.1, .24), (-.8, .35, .28), (-.45, .75, .3), (0, .9, .28), (.45, .8, .3), (.8, .4, .28), (.9, -.05, .24), (.75, -.5, .2), (-.7, -.6, .2), (1.15, .2, .17), (-1.15, .15, .17), (.35, -.95, .15), (-.35, -1.0, .15), (-.95, -.75, .12)], cols=(LEAF, GRASS2))
    rocks(s, [(1.05, -.7, .13), (-1.15, -.4, .12), (.05, -1.25, .1)], ('#8d8377',))
    return done(t, s, l)


def pengjia():     # 一圈圈磚棱的白塔，八角底座，大燈室
    t, s, l = parts()
    t.lathe([(.42, 0, BLACK), (.42, .05, WHITE), (.38, .3, WHITE), (.3, .36, WHITE)], 8)
    pr = []
    for i in range(10):
        z = .34 + i * .105; r = .31 - i * .0065; pr += [(r, z, WHITE), (r - .016, z + .1, WHITE)]
    t.lathe(pr + [(.24, 1.4, WHITE)], 20)
    gallery(t, 1.52, .245, .31, 20, WHITE, WHITE, .11, .04, .09)
    t.lathe([(.225, 1.52, WHITE), (.225, 1.64, WHITE)], 18)
    lantern(t, l, 1.64, .215, .03, .25, 16, dome=.19, ov=1.08)
    for z in (.62, 1.06): window(t, .29, z, .06, .1)
    s.island(1.5, 17.3, GOLD_GRASS); s.patch(0, 0, .8, .8, GRASS, seed=1)
    wall(s, [(0, -.98), (.98, 0), (0, .98), (-.98, 0), (0, -.98)], .13, .045)
    house(s, -.42, .22, .42, .34, .24, math.pi / 4, win=1, plinth=BLACK, roof=PALE)
    house(s, -.75, 1.05, .8, .24, .2, .1, win=5, roof=PALE)
    s.box((0, -.82, .06), (.2, .2, .12), WHITE, math.pi / 4)
    bushes(s, [(1.15, .55, .13), (1.2, -.45, .12), (-1.25, -.35, .12), (.75, 1.0, .13), (-.7, -1.0, .1), (.65, -1.1, .1)], cols=(GRASS2, LEAF, GOLD_GRASS))
    return done(t, s, l)


def bitoujiao():   # 白色圓塔、實心圓環平台、紅色燈器，後面是岩壁
    t, s, l = parts()
    t.lathe([(.33, 0, WHITE), (.33, .05, WHITE), (.31, .08, WHITE), (.27, 1.14, WHITE)], 24)
    t.lathe([(.26, 1.08, WHITE), (.41, 1.13, WHITE), (.41, 1.38, WHITE), (.25, 1.385, WHITE)], 28, cap=False)
    t.lathe([(.25, 1.38, WHITE), (.24, 1.56, WHITE), (.26, 1.57, WHITE), (.26, 1.6, WHITE)], 20)
    t.railing(.24, 1.6, .15, 8, IRON, 16, .007)
    beacon(t, l, 1.6, .1, RED, .09, .17, .12)
    window(t, .29, .95, .07, .13, -.9); t.box((.08, -.34, .22), (.17, .14, .44), WHITE); t.box((.08, -.415, .2), (.1, .02, .34), SHUT)
    s.island(1.5, 6.1); s.patch(-.1, -.2, 1.0, .75, PAVE, seed=5)
    house(s, .55, .28, .7, .4, .32, 0, win=2); house(s, -.52, .25, .42, .4, .28, 0, win=1, door=False)
    for x in (.93, 1.12): s.box((x, -.25, .14), (.04, .2, .28), WHITE)
    s.box((1.025, -.25, .37), (.28, .24, .2), WHITE)
    rocks(s, [(.95, .85, .42), (.6, 1.05, .33), (1.15, .5, .28)], ('#b08a5e', '#9a7348'), 60, 1.25); bushes(s, [(.8, .72, .2), (1.05, .68, .16), (.45, .85, .17), (-1.1, .4, .16), (-.9, .85, .17), (-.4, 1.05, .18)])
    s.blob((.92, .86, .6), .27, GRASS2, 3, .5)
    wall(s, [(-1.05, -.65), (-1.05, .55), (-.2, .8)], .13, .045)
    s.path([(0, -.42), (0, -.85), (-.15, -1.4)], .2, .016)
    return done(t, s, l)


def sandiaojiao():  # 白塔，雙層平台、大燈室，底下圓弧廊柱館舍
    t, s, l = parts()
    t.lathe([(.27, 0, WHITE), (.245, 1.16, WHITE)], 24)
    gallery(t, 1.26, .245, .36, 24, WHITE, IRON, .12, .04, .06)
    t.lathe([(.25, 1.26, WHITE), (.24, 1.42, WHITE), (.3, 1.44, WHITE), (.3, 1.47, WHITE), (.2, 1.47, WHITE)], 24)
    lantern(t, l, 1.47, .2, .02, .29, 16, dome=.17, ov=1.08)
    window(t, .25, .82, .07, .11)
    s.island(1.5, 12.9)
    s.lathe([(.82, 0, CONC), (.82, .05, PAVE), (.6, .05, WHITE), (.6, .42, WHITE)], 32, cap=False); s.lathe([(.55, .42, WHITE), (.8, .42, WHITE), (.8, .47, WHITE), (.4, .53, WHITE), (.2, .53, WHITE)], 32, cap=False)
    for k in range(9):
        a = -math.pi / 2 + (k - 4) * .42; s.lathe([(.024, .05, WHITE), (.024, .43, WHITE)], 8, at=(.75 * math.cos(a), .75 * math.sin(a)), cap=False)
        b = a + .21
        if k < 8: s.box((.6 * math.cos(b), .6 * math.sin(b), .24), (.02, .1, .26 if k % 3 else .32), SHUT, b)
    wall(s, [(-1.2, -.35), (-1.05, .75), (-.4, 1.15), (.5, 1.15), (1.1, .7), (1.2, -.3)], .11, .045)
    fence(s, [(-1.05, -.8), (-.35, -1.08)], .1, BRICK, .14); fence(s, [(.35, -1.08), (1.05, -.8)], .1, BRICK, .14)
    s.path([(0, -.8), (0, -1.1), (.05, -1.45)], .26)
    return done(t, s, l)


def baishajia():   # 高瘦的白色磚塔，平台下一圈托座
    t, s, l = parts()
    t.lathe([(.34, 0, WHITE), (.34, .05, WHITE), (.32, .07, WHITE), (.25, .75, WHITE), (.2, 1.5, WHITE)], 28)
    seams(t, [(1.44, .215)], 28, WHITE)
    for k in range(14):
        a = 2 * math.pi * k / 14; t.rod((.2 * math.cos(a), .2 * math.sin(a), 1.47), (.255 * math.cos(a), .255 * math.sin(a), 1.66), .016, WHITE)
    gallery(t, 1.7, .22, .29, 24, WHITE, IRON, .11, .05, .06)
    t.lathe([(.175, 1.7, WHITE), (.175, 1.79, WHITE)], 16)
    lantern(t, l, 1.79, .165, .03, .2, 14, dome=.13, ov=1.12)
    for z, r in ((.62, .268), (1.1, .232)): window(t, r, z, .06, .11)
    s.island(1.5, 25.7); s.patch(0, 0, .62, .62, '#c98f72', rough=.02); s.lathe([(.5, 0, WHITE), (.5, .09, WHITE), (.45, .09, WHITE), (.45, 0, WHITE)], 32, cap=False)
    house(s, .85, .55, .95, .34, .24, .95, win=4, roof=PALE); house(s, -.85, .5, .4, .32, .26, .3, win=1); house(s, -.7, .95, .35, .3, .22, .3, win=1)
    wall(s, [(-1.15, -.2), (-.42, -1.05), (-.05, -.95)], .13, .05); wall(s, [(.28, -.88), (.95, -.68)], .13, .05)
    for i, (x, y, h, r) in enumerate([(-1.05, .1, .24, .2), (-.35, .95, .3, .24), (.15, 1.1, .32, .25), (.4, .75, .22, .18), (1.15, -.15, .24, .2), (.75, -.35, .2, .15), (-.75, -.35, .2, .16)]): tree(s, x, y, h, r, seed=i)
    s.path([(.05, -.5), (.1, -.8), (.15, -1.4)], .2, .016)
    return done(t, s, l)


# ───────── 中部、南部 ─────────
def taichungport():  # 蓋在巨大的水泥穀倉上，小小的白色燈塔
    t, s, l = parts()
    t.box((0, 0, .68), (.56, .56, 1.36), CONC); t.box((0, 0, 1.37), (.62, .62, .04), CONC)
    fence(t, [(-.29, -.29), (.29, -.29), (.29, .29), (-.29, .29), (-.29, -.29)], .1, IRON, .1, .006, 1.39)
    t.lathe([(.17, 1.39, WHITE), (.17, 1.56, WHITE)], 18)
    gallery(t, 1.6, .17, .21, 18, WHITE, IRON, .1, .02, .03)
    lantern(t, l, 1.6, .15, .04, .17, 14, dome=.12, ov=1.05)
    for x in (-.14, .1): t.box((x, -.285, 1.2), (.06, .02, .1), WINDOW)
    t.box((-.05, -.285, .75), (.06, .02, .12), WINDOW)
    s.island(1.5, 18.8, PAVE, edge=CONC, rock=('#a89f8d', '#8d8473'))
    for j, y in enumerate((-.1, .2)):
        for i in range(5): s.lathe([(.155, 0, CONC), (.155, 1.02 - .02 * i, CONC)], 14, at=(-.42 - i * .19, y + .02 * i))
    for i in range(5): s.box((-.42 - i * .19, -.255 + .02 * i, .7), (.03, .02, .09), WINDOW)
    s.box((.58, .05, .3), (.5, .5, .6), CONC); s.box((.58, .05, .61), (.55, .55, .03), PALE)
    for x in (.45, .7): s.box((x, -.205, .38), (.07, .02, .1), WINDOW)
    s.quad(0, -.85, 2.0, .5, '#9d978b', .012); s.quad(0, -.85, 1.9, .03, WHITE, .02)
    for i, (x, y, c) in enumerate([(-.75, -.72, RED), (-.45, -.72, '#3b7fc4'), (.55, -.95, '#e9a13b'), (.9, -.72, RED)]): s.box((x, y, .07), (.24, .11, .13), c)
    bushes(s, [(-1.0, .75, .16), (-.6, .95, .18), (.3, .95, .17), (.9, .75, .16)])
    return done(t, s, l)


def gaomei():      # 八角、紅白橫紋，頂上是觀景室
    t, s, l = parts()
    zs = [0, .26, .62, .94, 1.27, 1.58, 1.93]; R = lambda z: .27 - .115 * z / 1.93
    t.lathe([(R(z), z, WHITE if i % 2 == 0 else RED) for i, z in enumerate(zs)], 8)
    gallery(t, 1.99, .155, .21, 8, PALE, IRON, .07, .03, .03, posts=16)
    l.lathe([(.15, 1.99, GLASS), (.15, 2.14, GLASS)], 8, cap=False)
    for k in range(8): a = math.pi / 8 + k * math.pi / 4; t.box((.152 * math.cos(a), .152 * math.sin(a), 2.065), (.022, .022, .15), PALE, a)
    t.lathe([(.1, 2.13, PALE), (.2, 2.14, PALE), (.2, 2.18, PALE), (.05, 2.23, PALE)], 8); t.box((0, 0, 2.3), (.012, .012, .16), IRON)
    t.box((-.03, -.25, .1), (.1, .03, .2), SHUT)
    for z in (.74, 1.1, 1.44, 1.76): window(t, R(z) * .925, z, .045, .07)
    s.island(1.5, 27.4)
    s.lathe([(.38, 0, STONE), (.38, .05, PAVE), (.24, .05, STONE), (.24, .1, STONE), (.1, .1, STONE), (.1, .14, STONE)], 24, at=(-.62, -.68))
    s.box((-.6, .72, .22), (1.0, .34, .44), WHITE, .06); s.box((-.6, .72, .45), (1.05, .38, .035), '#7fb2dc', .06)
    for r, z in ((0, .14), (1, .31)):
        for i in range(6): X, Y = loc(-.6, .72, .06, -.42 + i * .168, -.17); s.box((X, Y, z), (.08, .02, .09), '#5f93bd', .06)
    wall(s, [(-.05, 1.0), (1.05, .8), (1.2, -.1)], .1, .04)
    tree(s, .75, .3, .2, .27, seed=2); tree(s, 1.0, -.45, .14, .17, seed=5)
    s.path([(0, -.3), (.05, -.8), (.2, -1.42)], .16)
    bushes(s, [(-1.2, -.1, .12), (.3, .85, .14), (.65, -1.0, .1)])
    return done(t, s, l)


def fangyuan():    # 八角、每一面中間一條黑，全臺本島最高的一座
    t, s, l = parts(); r0, r1, H = .29, .165, 1.74; f = math.cos(math.pi / 8)
    t.lathe([(r0, 0, WHITE), (r1, H, WHITE)], 8)
    for k in range(8):
        a = -math.pi / 2 + k * math.pi / 4; c, q = math.cos(a), math.sin(a); vs = []
        for sg, z in ((-1, .1), (1, .1), (1, H - .02), (-1, H - .02)):
            r = r0 + (r1 - r0) * z / H; o = r * f + .004; w = sg * r * .22; vs.append(t.bm.verts.new((c * o - q * w, q * o + c * w, z)))
        t._paint([t.bm.faces.new(vs)], BLACK)
    gallery(t, H + .05, r1, .225, 8, WHITE, WHITE, .1, .03, .03, posts=16)
    t.lathe([(.145, H + .05, WHITE), (.14, H + .19, WHITE), (.185, H + .2, WHITE), (.185, H + .225, WHITE)], 12); t.railing(.175, H + .225, .08, 12, WHITE, 12, .006)
    lantern(t, l, H + .225, .11, .04, .14, 12, dome=.1, ov=1.15)
    s.island(1.5, 31.9); s.patch(-.5, -.8, .85, .42, SEA2, .014, 7); s.patch(-.5, -.8, .78, .36, SEA, .018, 7)
    boat(s, -.7, -.75, .15, '#2f7fb8'); boat(s, -.25, -.9, -.2, '#cf4b3a'); boat(s, -.85, -.98, .1, '#3f9a6a', .24)
    wall(s, [(-1.1, -.28), (.55, -.35), (1.0, -.95)], .11, .04)
    house(s, .72, .1, .5, .3, .22, 0, win=2); house(s, -.75, .3, .55, .3, .22, 0, win=2); s.box((.42, .25, .2), (.12, .12, .4), WHITE)
    for x, y, h in ((-.85, .95, 1.05), (.95, .85, .9)):
        s.rod((x, y, 0), (x, y, h), .022, WHITE, 6, .012); s.box((x, y - .02, h), (.05, .09, .05), WHITE)
        for k in range(3): a = .4 + k * 2.094; s.rod((x, y - .07, h), (x + .36 * math.cos(a), y - .07, h + .36 * math.sin(a)), .02, WHITE, 4, .004)
    bushes(s, [(.1, .95, .17), (-.35, 1.0, .16), (.5, .9, .15), (1.15, .3, .12)])
    return done(t, s, l)


def wengangdui():  # 立在海裡的鋼構平台
    t, s, l = parts()
    for k in range(8):
        a = math.pi / 8 + k * math.pi / 4; t.rod((.62 * math.cos(a), .62 * math.sin(a), 0), (.52 * math.cos(a), .52 * math.sin(a), .42), .045, '#7d6a5c', 6)
    t.lathe([(.66, .42, RUST), (.66, .5, RUST), (.2, .5, '#8a4d3b')], 8, rot=math.pi / 8)
    fence(t, [(.55, -.25), (.25, -.55), (-.25, -.55), (-.55, -.25)], .1, RUST, .15, .008, .5)
    lattice(t, .52, .36, .5, 1.08, 2, RUST, .022); t.box((0, 0, 1.09), (.62, .62, .035), RUST); fence(t, [(-.31, -.31), (.31, -.31), (.31, .31), (-.31, .31), (-.31, -.31)], .1, RUST, .16, .007, 1.11)
    lattice(t, .36, .27, 1.1, 1.66, 2, RUST, .02); t.box((0, 0, 1.68), (.48, .48, .035), RUST); fence(t, [(-.23, -.23), (.23, -.23), (.23, .23), (-.23, .23), (-.23, -.23)], .1, RUST, .16, .007, 1.7)
    beacon(t, l, 1.7, .07, '#b9543f', .05, .13, .07)
    for x in (-.05, .05): t.rod((x, -.68, 0), (x, -.62, .5), .012, RUST)
    for i in range(6): t.rod((-.05, -.67 + i * .008, .06 + i * .075), (.05, -.67 + i * .008, .06 + i * .075), .008, RUST)
    s.island(1.45, 33.3, SEA, edge=SEA2, rock=(SAND2, '#c2a26a')); s.patch(.55, .55, .75, .4, SAND, .016, 3); s.patch(-.75, -.5, .45, .25, SAND, .016, 8); s.patch(.55, .55, .55, .27, '#f3e3b8', .022, 3)
    s.patch(0, 0, .8, .78, '#8ad8e2', .012, 2)
    return done(t, s, l)


def guosheng():    # 沙洲上的黑白鋼架塔，水泥平台撐在沙上
    t, s, l = parts()
    for x in (-.4, .4):
        for y in (-.4, .4): t.box((x, y, .07), (.12, .12, .14), CONC)
    t.box((0, 0, .165), (1.0, 1.0, .05), CONC)
    lattice(t, .42, .1, .19, 1.68, 8, ['#f1efe6', '#f1efe6', BLACK, '#f1efe6', BLACK], .016)
    t.box((.08, .05, .3), (.26, .24, .22), WHITE)
    for z, w in ((.92, .3), (1.2, .22), (1.42, .17)): t.box((0, 0, z), (w, w, .025), BLACK)
    gallery(t, 1.74, .1, .17, 12, BLACK, BLACK, .1, .03, .04)
    lantern(t, l, 1.74, .12, .05, .15, 12, BLACK, BLACK, BLACK, .08, ov=1.1, vent=False, wind=False)
    t.lathe([(.035, 2.01, RED), (.035, 2.07, RED), (0, 2.1, RED)], 8)
    steps(t, -.42, -.82, .2, 5, .065, .037, col=CONC)
    s.island(1.5, 36.6, SAND, edge=SAND2, rock=('#dcc08a', '#c5a76e'))
    for i, (x, y, r) in enumerate([(.85, .5, .42), (-.8, .75, .45), (.75, -.75, .32), (-.95, -.45, .28), (.1, 1.0, .35)]): s.blob((x, y, -.04), r, SAND if i % 2 else SAND2, 70 + i, .38)
    bushes(s, [(-.4, 1.05, .1), (-.65, 1.0, .12), (.5, 1.05, .1), (1.15, .2, .08)], cols=(GOLD_GRASS, LEAF))
    return done(t, s, l)


def anping():      # 白色方形鋼架，上面有方室、八角平台和白色燈室
    t, s, l = parts()
    t.box((0, 0, .04), (.62, .62, .08), WHITE)
    lattice(t, .38, .17, .08, 1.3, 5, WHITE, .02)
    t.box((0, 0, 1.42), (.29, .29, .26), WHITE, taper=1.08); t.box((0, -.15, 1.42), (.1, .02, .1), WHITE)
    gallery(t, 1.6, .15, .25, 8, WHITE, '#2d3a5c', .12, .03, .03, posts=16)
    t.lathe([(.165, 1.6, WHITE), (.16, 1.7, WHITE)], 12, cap=False)
    lantern(t, l, 1.7, .16, .0, .14, 12, dome=.15, cone=True, ov=1.2)
    s.island(1.5, 38.2)
    wall(s, [(-1.15, .35), (-.4, .78), (.5, .78), (1.15, .35)], .13, .045)
    for i, (x, y, h) in enumerate([(-1.0, -.1, .75), (-.7, .55, .95), (-.35, 1.05, .8), (.45, 1.05, .9), (.85, .6, .95), (1.1, -.05, .7)]): palm(s, x, y, h, .07 * (-1) ** i, i, .3)
    house(s, .75, -.1, .42, .32, .24, -.2, win=1); bushes(s, [(.45, -.35, .13), (.62, -.45, .11)], cols=('#c2418f', '#d765a8'))
    for k in range(7): s.blob((-.32 - k * .1, -.62 - k * .035, .04), .07, LEAF, k, .8); s.blob((.32 + k * .1, -.68 - k * .02, .04), .07, LEAF, k + 9, .8)
    bushes(s, [(-.1, 1.1, .2), (.15, 1.12, .19), (-1.2, -.5, .12)])
    s.path([(0, -.32), (0, -.9), (.05, -1.45)], .22)
    return done(t, s, l)


def liuqiu():      # 「白燈塔」：白色圓錐、黑色底圈，上段偏一邊
    t, s, l = parts()
    t.lathe([(.4, 0, BLACK), (.39, .11, WHITE), (.27, 1.32, WHITE), (.31, 1.37, WHITE), (.31, 1.42, WHITE), (.1, 1.42, WHITE)], 26)
    t.railing(.29, 1.42, .11, 14, IRON, 20, .007)
    t.lathe([(.19, 1.42, WHITE), (.185, 1.72, WHITE), (.215, 1.735, WHITE), (.215, 1.765, WHITE)], 20, at=(-.03, 0)); window(t, .2, 1.58, .07, .11, -1.9)
    t.railing(.185, 1.765, .16, 9, WHITE, 18, .009, at=(-.03, 0)); t.rod((-.17, .06, 1.76), (-.17, .06, 2.12), .008, WHITE)
    beacon(t, l, 1.765, .075, WHITE, .04, .11, .07)
    for z, r in ((1.12, .29), (.72, .332)): window(t, r, z, .09, .13, -1.7)
    s.island(1.45, 41.5, rock=('#d6c29a', '#b9a27a'))
    s.lathe([(.55, 0, STONE), (.55, .04, PAVE), (.35, .04, PAVE)], 24, cap=False)
    bushes(s, [(-.8, -.05, .26), (-.85, .4, .3), (-.5, .8, .3), (-.05, .95, .28), (.4, .85, .3), (.8, .45, .3), (.88, 0, .26), (.7, -.45, .22), (-.7, -.5, .2), (1.15, .25, .18), (-1.15, .15, .18), (-.45, -.95, .15), (.5, -.95, .16), (1.0, -.65, .13)], cols=(LEAF, GRASS2))
    tree(s, 1.0, .75, .35, .22, seed=3); tree(s, -1.0, .75, .3, .22, seed=6)
    s.path([(0, -.5), (.04, -.95), (-.08, -1.4)], .2, .016)
    return done(t, s, l)


def kaohsiung():   # 白色平房正面有三角山牆和拱窗，八角塔從屋頂後面升起
    t, s, l = parts()
    t.lathe([(.3, 0, WHITE), (.28, 1.0, WHITE), (.42, 1.14, WHITE), (.42, 1.18, WHITE), (.1, 1.18, WHITE)], 8)
    t.railing(.4, 1.18, .16, 16, IRON, 8, .009)
    t.lathe([(.25, 1.18, WHITE), (.24, 1.36, WHITE)], 20, cap=False)
    lantern(t, l, 1.36, .235, .05, .25, 16, dome=.2, ov=1.12, bars=12, ring=IRON)
    s.island(1.5, 11.2); s.patch(0, -.85, .75, .5, PAVE, seed=2)
    s.box((0, -.42, .27), (1.6, .56, .54), WHITE); s.box((0, -.42, .04), (1.62, .58, .08), BLACK); s.box((0, -.42, .555), (1.68, .64, .04), CREAM); s.box((0, -.42, .585), (1.56, .52, .04), PALE)
    s.box((0, -.72, .27), (.46, .08, .54), WHITE); s.gable(0, -.72, .1, .56, .54, .14, WHITE, math.pi / 2)
    arch(s, 0, -.765, .06, .2, .46, WINDOW, CREAM); arch(s, 0, -.775, .06, .12, .3, BLACK)
    for x in (-.66, -.4, .4, .66): s.box((x, -.705, .29), (.13, .02, .28), WINDOW); s.box((x, -.71, .29), (.012, .02, .28), WHITE)
    steps(s, 0, -.98, .3, 3, .07, .028, side=WHITE)
    s.path([(0, -.95), (.1, -1.15), (-.1, -1.45)], .24, .018)
    s.lathe([(.06, 0, WHITE), (.06, .16, WHITE), (.085, .17, WHITE), (.085, .19, WHITE)], 8, at=(-.42, -1.08)); s.box((-.42, -1.08, .22), (.015, .08, .06), BLACK, .5)
    house(s, .95, .25, .4, .4, .26, 0, win=1)
    bushes(s, [(-1.05, -.65, .18), (-1.2, -.3, .2), (1.05, -.6, .2), (1.2, -.2, .16), (-.85, .4, .2), (-.4, .75, .22), (.1, .95, .2), (.6, .8, .22), (-1.0, .1, .16)])
    return done(t, s, l)


def eluanbi():     # 白色鐵塔，頂端像喇叭一樣張開的大平台，上面還有一層
    t, s, l = parts()
    t.lathe([(.33, 0, WHITE), (.33, .05, WHITE), (.305, .07, WHITE), (.235, 1.24, WHITE)], 28)
    seams(t, [(z, .309 - .06 * z) for z in (.32, .56, .8, 1.02)] + [(1.24, .245)], 28, CREAM)
    t.lathe([(.235, 1.24, WHITE), (.25, 1.32, WHITE), (.31, 1.42, WHITE), (.41, 1.48, WHITE), (.42, 1.5, WHITE), (.42, 1.66, WHITE), (.385, 1.66, WHITE), (.385, 1.56, WHITE), (.2, 1.56, WHITE)], 32, cap=False)
    for k in range(12):
        a = 2 * math.pi * k / 12; t.rod((.24 * math.cos(a), .24 * math.sin(a), 1.27), (.38 * math.cos(a), .38 * math.sin(a), 1.46), .018, WHITE)
    t.lathe([(.27, 1.56, WHITE), (.23, 1.76, WHITE), (.26, 1.77, WHITE), (.26, 1.8, WHITE), (.1, 1.8, WHITE)], 24); t.railing(.245, 1.8, .12, 12, IRON, 24, .008)
    lantern(t, l, 1.8, .165, .06, .2, 14, roof='#cfd2cf', dome=.1, ov=1.05, vent=False, wind=False); vane(t, 2.16, BLACK)
    for z, r, a in ((1.1, .245, -1.57), (.72, .268, -1.57), (1.02, .25, -2.6), (.45, .285, -2.6), (.45, .285, -.55)): window(t, r, z, .05, .08, a)
    t.box((0, -.31, .15), (.18, .08, .3), WHITE); t.gable(0, -.31, .1, .24, .3, .07, WHITE, math.pi / 2); t.box((0, -.355, .13), (.1, .02, .24), WINDOW)
    s.island(1.55, 7.7)
    F = -.82                                                                     # 有槍眼的圍牆、紅磚壕溝和小橋
    wall(s, [(-.12, F), (-1.15, F), (-1.15, .8), (1.15, .8), (1.15, F), (.42, F)], .2, .05)
    for x in (-1.0, -.78, -.56, -.34, .6, .8, 1.0): s.box((x, F - .028, .12), (.03, .015, .05), BLACK)
    s.quad(0, F - .12, 2.3, .17, BRICK, .014); s.quad(0, F - .22, 2.3, .05, '#8f4634', .016)
    s.box((.15, F - .13, .045), (.34, .3, .05), PAVE)
    for x in (-.02, .32): s.box((x, F - .13, .1), (.03, .3, .07), STONE)
    s.box((.35, F + .08, .15), (.2, .2, .3), WHITE); s.box((.35, F + .08, .31), (.25, .25, .025), CREAM)
    house(s, -.85, -.05, .4, 1.1, .3, 0, win=1, door=False, plinth=STONE)
    for y in (-.35, 0, .3): s.box((-.645, y, .18), (.02, .12, .15), SHUT)
    house(s, .8, .35, .5, .34, .26, 0, win=2)
    s.path([(.15, F + .05), (.1, -.55), (0, -.38)], .16); s.path([(.15, F - .25), (.15, -1.3), (.2, -1.5)], .2)
    tree(s, .72, -.35, .14, .12, seed=1); tree(s, -.4, .55, .16, .13, seed=4)
    bushes(s, [(-1.3, .1, .1), (1.32, .2, .1), (-.5, 1.05, .18), (0, 1.15, .2), (.5, 1.08, .18), (-.9, .98, .13)])
    return done(t, s, l)


# ───────── 東部 ─────────
def suao():        # 矮矮的白色方塔配大黑圓頂，站在稜線上
    t, s, l = parts()
    t.box((0, 0, .42), (.6, .6, .84), WHITE, taper=.95); t.box((0, 0, .85), (.68, .68, .05), WHITE); t.box((0, 0, .9), (.62, .62, .05), WHITE)
    fence(t, [(-.3, -.3), (.3, -.3), (.3, .3), (-.3, .3), (-.3, -.3)], .13, IRON, .12, .008, .925)
    t.lathe([(.23, .92, WHITE), (.22, 1.06, WHITE)], 18, cap=False)
    lantern(t, l, 1.06, .21, .03, .26, 14, dome=.22, ov=1.15, bars=8, ring=BLACK)
    t.box((0, -.3, .3), (.2, .03, .5), WHITE); t.box((0, -.315, .28), (.14, .02, .42), PALE)
    s.island(1.5, 44.4, GOLD_GRASS, squash=.95, rock=('#8f7d63', '#73634d'))
    bushes(s, [(-.75, .1, .3), (-.95, .5, .32), (-.55, .75, .34), (.6, .65, .26), (.85, .3, .24), (.1, .95, .28), (.75, -.25, .2), (-.65, -.4, .2), (1.15, .0, .16), (-1.15, -.05, .2)], cols=(LEAF, GRASS2, GOLD_GRASS))
    s.blob((-.8, .62, .22), .42, LEAF, 5, .8)
    s.path([(0, -.32), (.03, -.8), (.12, -1.42)], .24, .02)
    for q in (-1, 1): fence(s, [(.16 * q, -.38), (.19 * q + .02, -.85), (.2 * q + .1, -1.3)], .16, BLACK, .16, .009)
    rocks(s, [(.7, -.85, .14), (.95, -.6, .11), (-.7, -.9, .13)], ('#8f7d63',))
    return done(t, s, l)


def qilaibi():     # 全臺唯一的五角形燈塔
    t, s, l = parts(); rot = -math.pi / 2 + math.pi / 5 - .28
    t.lathe([(.25, 0, WHITE), (.25, .06, WHITE), (.235, .08, WHITE), (.225, 1.36, WHITE)], 5, rot=rot)
    t.lathe([(.225, 1.33, WHITE), (.32, 1.4, WHITE), (.32, 1.44, WHITE), (.05, 1.44, WHITE)], 5, rot=rot, cap=False); t.railing(.3, 1.44, .12, 5, IRON, 5, .009, rot=rot)
    t.lathe([(.17, 1.44, WHITE), (.165, 1.56, WHITE)], 14, cap=False)
    lantern(t, l, 1.56, .16, .02, .25, 10, roof='#3d4650', dome=.12, cone=True, ov=1.2, bars=8)
    window(t, .195, .75, .05, .1, -1.85); window(t, .195, .75, .05, .1, -.6)
    s.island(1.5, 46.1); s.patch(.35, -.3, .95, .75, '#c0955f', seed=4)
    house(s, -.72, .1, .7, .34, .26, 0, win=2, roof=PALE)
    house(s, -.95, .62, .45, .3, .22, 0, win=1, roof=PALE)
    s.lathe([(.03, 0, WHITE), (.02, .72, WHITE)], 8, at=(.85, -.1))
    bushes(s, [(-1.1, -.45, .17), (-.75, -.6, .17), (-.45, -.8, .16), (.3, .85, .2), (.7, .75, .18), (1.05, .4, .15), (-.4, .9, .2), (-1.25, .3, .13), (1.2, -.45, .12), (-.2, -1.15, .13), (.2, -1.2, .12)])
    return done(t, s, l)


def hualienport():  # 市區裡的白色鋼架塔，旁邊是紅瓦房子
    t, s, l = parts()
    lattice(t, .4, .1, 0, 1.78, 8, WHITE)
    gallery(t, 1.82, .09, .17, 8, WHITE, WHITE, .1, .02, .04)
    beacon(t, l, 1.82, .075, WHITE, .06, .14, .07); t.rod((.1, .05, 1.82), (.1, .05, 2.25), .008, WHITE)
    s.island(1.5, 48.8); s.patch(0, -.05, .7, .62, '#c9b48c', seed=6)
    wall(s, [(-.62, -.62), (-.72, .5), (.55, .6)], .14, .04)
    house(s, .8, -.25, .5, .42, .26, .15, roof=PALE, win=2)
    for x, y, r, w in ((-1.0, .25, .5, .5), (-.95, -.4, .25, .42), (-.35, .98, .1, .5)): house(s, x, y, w, .34, .24, r, win=2, roof=ROOF_RED, gable=.15)
    house(s, .95, .72, .4, .4, .5, .2, win=2, col='#e6dfd2')
    for i, (x, y) in enumerate([(.35, .85), (.15, 1.15), (.65, .32), (-.85, .78), (1.2, .15), (-1.2, -.1), (.55, -.85)]): tree(s, x, y, .18, .19, seed=i)
    s.quad(-.05, -1.02, 1.9, .24, '#8d8a85', .014, -.05); s.quad(-.05, -1.02, 1.8, .015, WHITE, .02, -.05)
    return done(t, s, l)


def lyudao():      # 又高又直的白塔，旁邊連著有露臺的房舍
    t, s, l = parts()
    t.lathe([(.25, 0, WHITE), (.245, .26, WHITE), (.225, .28, WHITE), (.18, 1.66, WHITE)], 26)
    gallery(t, 1.76, .18, .25, 24, WHITE, WHITE, .1, .03, .06)
    t.lathe([(.165, 1.76, WHITE), (.16, 1.88, WHITE), (.195, 1.89, WHITE), (.195, 1.915, WHITE)], 20); t.railing(.185, 1.915, .08, 12, WHITE, 20, .006)
    lantern(t, l, 1.915, .125, .04, .14, 12, dome=.1, ov=1.12)
    for z, r in ((.5, .222), (.92, .208), (1.36, .193)): window(t, r, z, .05, .08, -1.2)
    s.island(1.5, 51.2, rock=('#8a7c6e', '#6c5f53'))
    house(s, -.5, .08, .55, .42, .3, 0, win=2); s.box((-.5, -.02, .335), (.6, .5, .025), WHITE)
    for x in (-.74, -.3): s.box((x, -.2, .42), (.03, .03, .17), WHITE); s.box((x, .1, .42), (.03, .03, .17), WHITE)
    s.box((-.52, -.05, .515), (.5, .36, .025), WHITE)
    wall(s, [(-1.0, -.42), (.15, -.42), (.55, -.2), (1.1, .05)], .12, .045); wall(s, [(-1.0, -.42), (-1.0, .4)], .12, .045)
    steps(s, .55, -1.05, .2, 7, .085, .012, side=WHITE, rot=.35)
    bushes(s, [(.55, .55, .25), (.85, .5, .2), (.25, .8, .2), (-.35, .85, .2), (-.8, .75, .22), (1.1, .5, .15), (-.6, -.75, .2), (-.2, -.85, .18), (-.95, -.7, .16), (.1, -1.1, .15), (1.0, -.4, .15), (-.4, -1.15, .12)], cols=(LEAF, GRASS2))
    return done(t, s, l)


def lanyu():       # 圓錐白塔，實心圓環平台，小小的燈室
    t, s, l = parts()
    t.lathe([(.36, 0, WHITE), (.36, .04, WHITE), (.35, .06, WHITE), (.26, 1.3, WHITE)], 26)
    t.lathe([(.255, 1.26, WHITE), (.36, 1.33, WHITE), (.36, 1.53, WHITE), (.325, 1.53, WHITE), (.325, 1.42, WHITE), (.1, 1.42, WHITE)], 28, cap=False)
    t.lathe([(.19, 1.42, WHITE), (.18, 1.62, WHITE)], 18, cap=False)
    lantern(t, l, 1.62, .16, .03, .15, 12, dome=.13, ov=1.2, bars=8)
    window(t, .27, 1.1, .08, .12, -1.35); t.box((-.33, -.1, .22), (.12, .2, .44), WHITE)
    s.island(1.5, 53.7, '#b3ab5e', rock=('#7f7468', '#645a50')); s.patch(-.1, .1, 1.0, .75, '#c1ad6a', seed=9)
    house(s, -.8, .3, .6, .36, .3, 0, win=1, roof='#5b5f61', plinth=BLACK); s.rod((-.8, .3, .3), (-.8, .3, .62), .008, IRON); s.rod((-.6, .3, .3), (-.6, .3, .75), .008, IRON)
    house(s, .95, .35, .32, .26, .24, 0, win=0)
    s.path([(-.1, -.36), (-.15, -.75), (.05, -1.42)], .18, .018); s.path([(-1.2, -.62), (-.15, -.75), (1.15, -.5)], .13, .016, '#a7a297')
    wall(s, [(-1.25, .1), (-1.1, .7)], .08, .04)
    bushes(s, [(-.55, .95, .22), (-.1, 1.05, .22), (.4, .95, .22), (.85, .8, .2), (1.2, .0, .14), (.75, -.95, .16), (-.9, -.95, .13), (-1.0, .9, .15)], cols=(LEAF, GRASS2))
    return done(t, s, l)


# ───────── 澎湖 ─────────
PH = dict(rock=(BASALT, BASALT2))


def yuweng():      # 白色鐵塔、黑色托架平台、三角窗格，後面一排白色房舍
    t, s, l = parts()
    t.lathe([(.32, 0, BLACK), (.32, .05, WHITE), (.3, .06, WHITE), (.235, 1.16, WHITE)], 26)
    gallery(t, 1.24, .235, .38, 24, BLACK, BLACK, .18, .04, .02, thin=.009)
    for k in range(10):
        a = 2 * math.pi * k / 10; t.rod((.23 * math.cos(a), .23 * math.sin(a), 1.06), (.34 * math.cos(a), .34 * math.sin(a), 1.2), .014, BLACK)
    t.lathe([(.22, 1.24, WHITE), (.215, 1.46, WHITE)], 20, cap=False)
    lantern(t, l, 1.46, .205, .03, .25, 16, dome=.17, ov=1.12, bars=12, ring=BLACK)
    t.box((0, -.3, .22), (.17, .06, .44), WHITE); t.box((0, -.335, .2), (.12, .015, .36), PALE)
    s.island(1.55, 56.1, **PH); s.patch(0, 0, .52, .5, '#bd6a48', rough=.03, seed=1)
    s.path([(0, -.4), (0, -.9), (.1, -1.48)], .2, .016, '#c98d6c'); s.path([(-1.2, -.3), (-.4, -.1)], .13, .015, '#c98d6c'); s.path([(.4, -.1), (1.2, -.3)], .13, .015, '#c98d6c')
    house(s, .55, .62, .95, .4, .32, -.05, win=3, plinth=BLACK); house(s, -.5, .68, .6, .38, .28, 0, win=2); house(s, -1.0, .35, .34, .3, .22, .3, win=1)
    house(s, .3, 1.08, .8, .3, .26, 0, win=2, roof=PALE)
    s.box((-.75, -.55, .07), (.16, .12, .14), WHITE); s.box((-.75, -.55, .19), (.05, .05, .1), WHITE)
    s.box((-1.05, -.05, .1), (.18, .05, .2), BRICK)
    wall(s, [(-1.25, .1), (-1.1, .85)], .12, .04); wall(s, [(1.28, .2), (1.05, .95)], .12, .04)
    bushes(s, [(1.15, -.7, .1), (-1.0, -.9, .09)])
    return done(t, s, l)


def mudou():       # 全臺最高的老鐵塔，黑白寬橫條，立在褐色礁石上
    t, s, l = parts()
    zs = [.3, .55, .79, 1.02, 1.23, 1.42, 1.58]; R = lambda z: .265 - .088 * (z - .3) / 1.28
    t.lathe([(.4, 0, WHITE), (.4, .1, WHITE), (.35, .11, WHITE), (.35, .2, WHITE), (.3, .21, WHITE), (.3, .3, WHITE)] + [(R(z), z, WHITE if i % 2 == 0 else BLACK) for i, z in enumerate(zs)], 26)
    gallery(t, 1.64, .177, .235, 22, WHITE, WHITE, .1, .03, .03)
    t.lathe([(.165, 1.64, WHITE), (.155, 1.82, WHITE), (.19, 1.83, WHITE), (.19, 1.85, WHITE)], 18)
    lantern(t, l, 1.85, .13, .04, .15, 12, roof='#6f7f78', dome=.1, ov=1.1)
    for z in (.67, 1.12, 1.5): window(t, R(z), z, .05, .08, -1.4, WHITE)
    s.island(1.5, 59.4, '#a98258', edge='#8d6a45', rock=(BASALT, '#6b4f3a')); s.patch(.1, -.05, 1.0, .75, '#cfc3ad', seed=6)
    house(s, -.62, .02, .6, .34, .28, .1, win=3, roof=WHITE, gable=.1); house(s, .1, -.62, .28, .24, .2, .1, win=0)
    wall(s, [(.35, -.55), (1.1, -.35), (1.0, .4), (.4, .3)], .13, .045); house(s, .72, -.05, .46, .28, .2, .15, win=2)
    house(s, -.45, .55, .5, .3, .22, .1, win=2, roof='#77706a')
    rocks(s, [(-1.1, -.55, .24), (-.75, -.85, .22), (-.3, -1.08, .2), (.45, -1.05, .2), (.95, -.82, .22), (1.2, -.3, .18), (1.15, .5, .2), (-1.15, .3, .2), (.3, .95, .24), (-.35, 1.0, .2)], (BASALT, '#8a6847', '#6b4f3a'), 90, .6)
    s.path([(-.1, -.4), (-.2, -.75)], .14, .016)
    return done(t, s, l)


def chamu():       # 玄武岩礁石上的八角塔，黑白相間的面
    t, s, l = parts(); BW = (WHITE, BLACK)
    t.lathe([(.27, 0, BW), (.27, .4, BW), (.255, .41, BW), (.225, 1.4, WHITE), (.26, 1.44, WHITE), (.26, 1.5, WHITE), (.1, 1.5, WHITE)], 8)
    t.railing(.25, 1.5, .1, 8, IRON, 8, .007)
    t.lathe([(.15, 1.5, WHITE), (.145, 1.66, WHITE), (.18, 1.67, WHITE), (.18, 1.695, WHITE)], 14); t.railing(.17, 1.695, .09, 8, IRON, 14, .006)
    beacon(t, l, 1.695, .08, RED, .05, .14, .09)
    s.island(1.45, 62.5, BASALT, edge=BASALT2, rock=(BASALT2, '#332d2b'), depth=1.1)
    rnd = random.Random(4)
    for i in range(46):                                                           # 一根根的柱狀玄武岩
        a, r = rnd.uniform(0, 6.283), .38 + rnd.random() ** .7 * .95; h = max(.05, .3 - r * .16 + rnd.uniform(-.05, .07))
        s.lathe([(rnd.uniform(.08, .14), 0, BASALT), (rnd.uniform(.07, .12), h, BASALT)], 6, at=(r * math.cos(a), r * math.sin(a)), rot=rnd.uniform(0, 1))
    s.lathe([(.42, 0, BASALT), (.36, .07, STONE), (.1, .07, STONE)], 10)
    s.patch(.75, -.72, .22, .13, '#4f8f86', .02, 3)
    return done(t, s, l)


def huayu():       # 方形基座上的白色圓塔，前面一道白石矮牆
    t, s, l = parts()
    t.box((0, 0, .21), (.72, .56, .42), WHITE); t.box((0, -.05, .23), (.4, .56, .46), WHITE); t.box((0, 0, .43), (.76, .6, .03), WHITE)
    for x in (-.12, 0, .12): t.box((x, -.335, .18), (.09, .015, .3), PALE)
    for x in (-.29, .29): t.box((x, -.285, .18), (.09, .015, .28), PALE)
    t.lathe([(.245, .44, WHITE), (.225, 1.3, WHITE)], 24)
    gallery(t, 1.4, .225, .3, 24, WHITE, IRON, .13, .04, .06)
    t.lathe([(.2, 1.4, WHITE), (.195, 1.52, WHITE)], 18, cap=False)
    lantern(t, l, 1.52, .185, .03, .24, 14, dome=.17, ov=1.12, bars=10)
    window(t, .235, 1.12, .07, .12)
    s.island(1.5, 65.8, **PH); s.patch(0, -.1, .7, .55, PAVE, seed=2)
    wall(s, [(-.18, -.88), (-1.15, -.72), (-1.0, .75), (1.0, .75), (1.15, -.72), (.18, -.88)], .15, .06)
    for x in (-.18, .18): s.box((x, -.88, .13), (.09, .09, .26), WHITE)
    s.path([(0, -.45), (0, -.95), (.1, -1.2), (.05, -1.47)], .22, .018)
    s.box((-.62, .2, .1), (.2, .16, .2), STONE)
    rocks(s, [(1.25, .1, .1), (.7, -1.12, .09), (-.75, -1.1, .1), (-1.3, 0, .09), (-.5, 1.1, .12), (.4, 1.15, .11)], (GRANITE,), 30); bushes(s, [(-.1, 1.12, .12), (.85, 1.0, .1)])
    return done(t, s, l)


def dongji():      # 黑白寬橫條，大圓盤平台，底下是圓形館舍
    t, s, l = parts()
    t.lathe([(.27, 0, WHITE), (.258, .66, BLACK), (.25, .9, WHITE), (.24, 1.2, BLACK), (.23, 1.46, BLACK)], 26)
    gallery(t, 1.54, .23, .37, 28, WHITE, IRON, .11, .05, .04)
    t.lathe([(.215, 1.54, WHITE), (.205, 1.68, WHITE), (.26, 1.69, WHITE), (.26, 1.715, WHITE)], 22); t.railing(.245, 1.715, .09, 12, WHITE, 22, .006)
    lantern(t, l, 1.715, .175, .04, .2, 14, dome=.14, ov=1.1)
    window(t, .245, 1.05, .07, .1); window(t, .25, .78, .06, .09, -1.57, WHITE)
    s.island(1.5, 68.2, **PH)
    s.lathe([(.66, 0, BLACK), (.66, .07, WHITE), (.64, .07, WHITE), (.64, .32, WHITE)], 32, cap=False); s.lathe([(.6, .31, WHITE), (.8, .32, WHITE), (.8, .4, WHITE), (.76, .4, WHITE), (.76, .36, WHITE), (.2, .36, PALE)], 36, cap=False)
    for k in range(9):
        a = -math.pi / 2 + (k - 4) * .36; s.box((.645 * math.cos(a), .645 * math.sin(a), .2), (.02, .11, .14 if k != 4 else .24), SHUT, a)
    wall(s, [(-1.2, -.35), (-1.05, .9), (1.05, .9), (1.2, -.35)], .12, .045); wall(s, [(-1.2, -.35), (-.75, -.75)], .12, .045); wall(s, [(1.2, -.35), (.75, -.75)], .12, .045)
    s.path([(0, -.68), (.02, -1.05), (.15, -1.45)], .24, .016); house(s, -.88, .55, .34, .28, .2, .1, win=1); house(s, .88, .55, .34, .28, .2, -.1, win=1)
    return done(t, s, l)


def qimei():       # 粗圓底座收成細柱，柱頭上小小的黑色燈器
    t, s, l = parts()
    t.lathe([(.44, 0, WHITE), (.44, .22, WHITE), (.41, .24, WHITE), (.4, .64, WHITE), (.36, .68, WHITE), (.21, .86, WHITE), (.165, 1.36, WHITE), (.2, 1.41, WHITE), (.26, 1.46, WHITE), (.26, 1.52, WHITE), (.1, 1.52, WHITE)], 28)
    t.railing(.245, 1.52, .17, 10, IRON, 20, .009)
    beacon(t, l, 1.52, .095, BLACK, .08, .14, .09)
    for x in (.23, .31): t.rod((x + .2, .1, .6), (x, .08, 1.5), .009, IRON)
    for i in range(8): u = i / 8; t.rod((.43 - .2 * u, .1, .62 + .88 * u), (.51 - .2 * u, .1, .62 + .88 * u), .006, IRON)
    t.rod((.2, .12, 1.5), (.16, .1, 1.98), .009, IRON)
    s.island(1.5, 71.9, **PH); s.patch(0, -.1, 1.0, .85, PAVE, seed=4)
    s.box((-.62, .1, .3), (.55, .5, .6), WHITE); s.box((-.62, .1, .615), (.6, .55, .03), WHITE)
    for x in (-.8, -.65, -.5): s.box((x, -.155, .3), (.06, .02, .34), WINDOW); s.lathe([(.001, .47, WINDOW), (.03, .47, WINDOW)], 6, at=(x, -.155), cap=False)
    house(s, .88, .25, .55, .5, .34, -.15, win=2)
    wall(s, [(-.2, -1.0), (-1.05, -.78), (-1.15, -.1)], .2, .05, '#d8d6cf'); wall(s, [(.2, -1.0), (1.05, -.78), (1.18, -.1)], .2, .05, '#d8d6cf')
    for x in (-.2, .2): s.box((x, -1.0, .15), (.09, .09, .3), '#d8d6cf')
    s.path([(0, -.5), (0, -1.0), (.08, -1.45)], .26, .016)
    bushes(s, [(-.75, .85, .16), (-.3, 1.0, .18), (.3, 1.0, .16), (.8, .85, .15), (1.2, -.95, .08)])
    return done(t, s, l)


# ───────── 金門 ─────────
CAMO = ('#a8483a', '#2f4636', '#23272b')


def camo_wall(p, x, y, w, d, h, rot=0.0, seed=0):
    """迷彩牆：正面切成小格，用雜訊決定顏色。"""
    p.box((x, y, h / 2), (w - .01, d, h - .005), CAMO[2], rot)
    q = .05; nx, nz = max(1, round(w / q)), max(1, round(h / q))
    for i in range(nx):
        for k in range(nz):
            c = CAMO[min(2, int((noise.noise(Vector((i * .33 + seed, k * .33, seed * 1.7))) + .62) * 2.4))]
            if c == CAMO[2]: continue
            a, b, e, f = -w / 2 + i * w / nx, -w / 2 + (i + 1) * w / nx, k * h / nz, (k + 1) * h / nz
            p._paint([p.bm.faces.new([p.bm.verts.new((*loc(x, y, rot, u, -d / 2 - .004), z)) for u, z in ((a, e), (b, e), (b, f), (a, f))])], c)


def beiding():     # 沒有圓頂的白色圓筒，立在花崗岩小島
    t, s, l = parts()
    t.lathe([(.32, .06, WHITE), (.27, 1.5, WHITE), (.29, 1.53, WHITE), (.29, 1.6, WHITE), (.25, 1.6, WHITE), (.25, 1.55, WHITE), (.05, 1.55, WHITE)], 26, cap=False)
    seams(t, [(z, .322 - .035 * z) for z in (.34, .68, 1.02, 1.32)], 26, CREAM)
    beacon(t, l, 1.55, .09, WHITE, .07, .15, .08); t.railing(.26, 1.6, .07, 10, WHITE, 20, .006)
    window(t, .275, 1.4, .06, .09, -1.1); window(t, .3, .84, .05, .08, -1.9)
    s.island(1.45, 74.6, GRANITE, edge=GRANITE2, rock=(GRANITE, GRANITE2)); s.lathe([(.45, 0, GRANITE2), (.42, .07, STONE), (.2, .07, STONE)], 20)
    house(s, .72, .35, .75, .35, .26, -.12, win=3, plinth=BRICK, roof=WHITE); s.box((.95, .38, .32), (.2, .2, .1), WHITE, -.12)
    wall(s, [(.25, -.05), (1.2, -.1)], .1, .05, GRANITE2)
    rocks(s, [(-.85, -.3, .26), (-.6, -.75, .24), (-.1, -1.02, .2), (.5, -.85, .24), (.95, -.55, .2), (-1.1, .2, .2), (-.8, .65, .25), (-.3, .95, .22)], (GRANITE, '#b58d68', GRANITE2), 130, .65)
    for i, (x, y) in enumerate([(-.55, -.4), (-.75, .15), (-.45, .55), (.15, .8), (.3, -.6), (-1.0, -.15), (.75, -.35)]):   # 瓊麻
        for k in range(7): a = k * .898 + i; s.rod((x, y, .06), (x + .11 * math.cos(a), y + .11 * math.sin(a), .19), .012, '#6f9a6a', 3, .001)
    return done(t, s, l)


def dongding():    # 全黑的磚塔，旁邊真的有一座籃球場
    t, s, l = parts(); K = '#24262c'; K2 = '#33363e'
    t.lathe([(.38, 0, K), (.32, 1.16, K)], 26)
    gallery(t, 1.26, .32, .38, 24, K2, K2, .13, .04, .05)
    t.lathe([(.27, 1.26, K), (.265, 1.44, K), (.29, 1.45, K2), (.29, 1.475, K2)], 22)
    lantern(t, l, 1.475, .235, .02, .26, 14, K, K, K, .12, cone=True, ov=1.15, bars=10, vent=False, wind=False)
    t.lathe([(.09, 1.86, K), (.09, 1.95, K), (.11, 1.955, K), (.05, 1.99, K)], 12)
    window(t, .328, .96, .08, .12, -1.4, PALE); t.box((.16, -.345, .16), (.14, .06, .32), '#15161a', .45)
    s.island(1.5, 77.4, rock=('#a08a62', '#7f6d4d'))
    s.quad(-.1, -.8, 1.3, .72, '#c4705a', .014, .05); s.quad(-.1, -.8, 1.22, .64, PAVE, .018, .05); s.quad(-.1, -.8, .015, .64, WHITE, .024, .05)
    s.lathe([(.1, .022, WHITE), (.115, .022, WHITE)], 20, at=(-.1, -.8), cap=False)
    s.rod((-.78, -.55, 0), (-.72, -.62, .34), .018, WHITE); s.box((-.7, -.65, .4), (.2, .02, .14), WHITE, .5); s.box((-.695, -.663, .39), (.08, .012, .05), RED, .5); s.lathe([(.035, .335, RED), (.045, .34, RED)], 10, at=(-.665, -.705), cap=False)
    wall(s, [(-.95, -.4), (-.35, -.38)], .16, .05); wall(s, [(.4, -.38), (1.15, -.3)], .14, .06, STONE)
    house(s, -.85, .3, .6, .4, .26, .1, win=2); house(s, .75, .4, .45, .34, .22, -.1, win=1, roof=RED)
    for x in (-1.0, -.86, -.72): s.lathe([(.05, .28, IRON), (.05, .38, IRON)], 8, at=(x, .3))
    bushes(s, [(.35, .85, .16), (-.2, .95, .17), (1.2, .1, .11), (-.7, .85, .15), (.95, -.8, .1)], cols=(LEAF, GOLD_GRASS))
    return done(t, s, l)


def wuqiu():       # 黑色粗石塔，圍在迷彩碉堡裡
    t, s, l = parts(); K, K2 = '#2e2c2b', '#45413e'
    t.lathe([(.42, 0, K), (.37, 1.06, K2), (.42, 1.1, K2), (.42, 1.15, K), (.38, 1.17, K), (.375, 1.24, K2), (.4, 1.26, K2), (.4, 1.3, K), (.37, 1.31, K), (.37, 1.42, K), (.41, 1.44, K2), (.41, 1.49, K2), (.1, 1.49, K2)], 26)
    t.railing(.385, 1.49, .13, 12, IRON, 24, .008)
    for k in range(5): window(t, .372, 1.365, .13, .07, -1.57 + (k - 2) * .62, '#8d99a3')
    window(t, .385, .82, .07, .12, -.9, '#0f1012')
    beacon(t, l, 1.49, .11, '#8b8f93', .05, .16, .09)
    s.island(1.5, 80.3, rock=('#8f7a60', '#6f5d48'))
    camo_wall(s, -.68, -.5, .82, .1, .42, .04, 3); camo_wall(s, .68, -.5, .82, .1, .42, -.04, 8); camo_wall(s, -1.02, -.3, .34, .5, .62, .04, 5)
    for x in (-.24, .24): s.box((x, -.52, .29), (.1, .14, .58), CAMO[2])
    s.box((0, -.52, .5), (.4, .09, .12), RED)
    for x in (-.11, 0, .11): s.box((x, -.572, .5), (.05, .012, .06), '#e9c04a')
    s.box((0, -.5, .2), (.38, .04, .4), '#4a4541')
    steps(s, 0, -1.32, .36, 8, .095, .02, z=0, col='#d8c08c', side=WHITE)
    camo_wall(s, .95, .3, .5, .4, .4, -.1, 12); camo_wall(s, -.7, .55, .6, .4, .36, .1, 15)
    rocks(s, [(-.6, -.95, .12), (.65, -.98, .13), (1.0, -.8, .1), (-.95, -.8, .1), (.4, -1.2, .07)]); bushes(s, [(-.2, 1.0, .16), (.3, 1.0, .17), (.8, .85, .15), (-1.25, .2, .12), (1.3, -.1, .11)])
    return done(t, s, l)


# ───────── 馬祖 ─────────
MZ = dict(rock=(GRANITE, GRANITE2))


def dongyin():     # 懸崖上的白塔，黑色大圓頂、白牆階梯，還有兩門霧砲
    t, s, l = parts()
    t.lathe([(.38, 0, WHITE), (.35, .86, WHITE)], 28)
    gallery(t, .98, .35, .42, 28, WHITE, WHITE, .12, .05, .07, floor='#dcc3b2')
    t.lathe([(.315, .98, WHITE), (.31, 1.18, WHITE), (.36, 1.19, WHITE), (.36, 1.215, WHITE), (.2, 1.215, WHITE)], 26)
    lantern(t, l, 1.215, .29, .02, .32, 18, dome=.2, ov=1.17, bars=12, vent=False, wind=False)
    t.lathe([(.12, 1.745, BLACK), (.12, 1.83, BLACK), (.135, 1.835, BLACK), (.05, 1.85, BLACK)], 14); vane(t, 1.85)
    window(t, .355, .55, .07, .1, -1.0)
    s.island(1.5, 83.8, **MZ); s.lathe([(.56, 0, WHITE), (.56, .1, WHITE), (.51, .1, WHITE), (.51, .02, WHITE)], 28, cap=False)
    wall(s, [(.5, .05), (.78, .22), (.7, .5), (1.0, .66), (.95, .95)], .15, .05); steps(s, .62, .0, .16, 7, .11, .018, col=PAVE, rot=-.35)
    house(s, .55, 1.0, .5, .34, .42, .1, win=2); house(s, -.72, .72, .5, .34, .28, -.1, win=2)
    for x, y, a in ((-.82, -.62, -.5), (-.42, -.92, -.5)):                        # 霧砲
        c, q = math.cos(a), math.sin(a)
        s.rod((x - .13 * c, y - .13 * q, .1), (x + .26 * c, y + .26 * q, .33), .055, BLACK, 10, .036, True)
        for w in (-.06, .06): s.box((x - w * q, y + w * c, .07), (.24, .03, .14), IRON, a)
    rocks(s, [(.75, -.6, .3), (1.05, -.25, .24), (.4, -.95, .24), (.85, -.95, .18), (-1.15, -.2, .22), (-1.05, .3, .2), (.1, -1.2, .14)], (GRANITE, '#d0b08d', GRANITE2), 150, .75)
    bushes(s, [(-.95, .05, .17), (-.7, .25, .17), (1.2, .2, .15), (-.15, .95, .2), (.15, .8, .16), (-1.0, -.55, .12)])
    return done(t, s, l)


def dongju():      # 花崗岩白塔和長長的擋風白牆，黑瓦白屋
    t, s, l = parts()
    t.lathe([(.34, 0, WHITE), (.3, 1.18, WHITE)], 28)
    seams(t, [(z, .341 - .034 * z) for z in (.2, .4, .6, .8, 1.0)], 28, CREAM)
    gallery(t, 1.28, .3, .36, 26, WHITE, WHITE, .12, .05, .05)
    t.lathe([(.265, 1.28, WHITE), (.26, 1.38, WHITE)], 22, cap=False)
    lantern(t, l, 1.38, .25, .03, .34, 16, dome=.13, ov=1.08, bars=12, ring=BLACK, vent=False, wind=False)
    t.lathe([(.11, 1.87, BLACK), (.11, 1.93, BLACK), (.05, 1.95, BLACK)], 12); vane(t, 1.94, BLACK, False)
    t.box((0, -.335, .15), (.15, .04, .3), WHITE); t.box((0, -.36, .13), (.1, .015, .24), SHUT)
    s.island(1.55, 86.6, **MZ)
    wall(s, [(.34, .08), (1.25, .3)], .2, .07); wall(s, [(-.34, .1), (-.75, .25)], .16, .07)
    house(s, .75, .8, .62, .34, .28, -.1, win=3, gable=.12, roof=BLACK); house(s, -.05, 1.08, .5, .3, .24, .05, win=2, gable=.1, roof=BLACK); house(s, -.85, -.35, .3, .26, .2, .3, win=1, gable=.1, roof=BLACK)
    s.path([(0, -.38), (.05, -.8), (-.25, -1.2), (-.45, -1.4)], .22, .016, '#b79a94')
    wall(s, [(-.95, -.85), (-1.25, -.1)], .07, .05, GRANITE2); wall(s, [(.6, -1.1), (1.25, -.45)], .07, .05, GRANITE2)
    s.rod((.75, -.45, 0), (.82, -.43, .2), .022, WOOD, 5); s.rod((.82, -.43, .2), (1.0, -.42, .38), .016, WOOD, 5); bushes(s, [(1.0, -.4, .11), (1.1, -.42, .09)], z=.33); bushes(s, [(-1.05, .5, .15), (-.7, .75, .16), (1.25, -.15, .1)])
    return done(t, s, l)


# ───────── 南海 ─────────
def taiping():     # 白色圓塔、八角矮牆平台，白沙和椰子樹
    t, s, l = parts()
    t.lathe([(.37, 0, WHITE), (.25, 1.32, WHITE)], 24)
    t.lathe([(.24, 1.3, WHITE), (.35, 1.4, WHITE), (.35, 1.56, WHITE), (.31, 1.56, WHITE), (.31, 1.48, WHITE), (.05, 1.48, WHITE)], 8, cap=False)
    for x in (-.14, .14):
        for y in (-.14, .14): t.rod((x, y, 1.48), (x, y, 1.84), .01, PALE)
    for z in (1.68, 1.84): fence(t, [(-.14, -.14), (.14, -.14), (.14, .14), (-.14, .14), (-.14, -.14)], .01, PALE, 1, .009, z)
    beacon(t, l, 1.48, .085, WHITE, .1, .16, .07); t.rod((.05, .05, 1.8), (.05, .05, 2.0), .007, PALE)
    s.island(1.45, 89.1, '#f0e4c2', edge='#e2d1a4', rock=('#dccba2', '#c6b286')); s.patch(-.05, .45, 1.15, .72, GRASS, .014, 3)
    s.box((-.45, -.02, .22), (.34, .32, .44), WHITE); s.box((-.45, -.02, .45), (.42, .4, .035), WHITE); s.box((-.47, -.185, .2), (.16, .02, .34), PALE); s.box((-.33, -.19, .24), (.05, .015, .26), CREAM)
    rocks(s, [(-.88, -.22, .16)], (PALE,), 7, 1.3); wall(s, [(-1.1, -.62), (-.2, -.66)], .06, .08, STONE); wall(s, [(.2, -.66), (1.15, -.62)], .06, .08, STONE)
    for i, (x, y, h) in enumerate([(-.95, .5, .85), (-.55, .85, 1.0), (.55, .8, .95), (.9, .45, .8), (1.1, .05, .7), (.1, 1.1, .9)]): palm(s, x, y, h, .09 * (-1) ** i, i, .32)
    bushes(s, [(-.8, .7, .2), (-.3, .95, .2), (.35, .95, .2), (.8, .72, .2), (1.05, .35, .14), (-1.12, .3, .14)])
    s.path([(0, -.4), (0, -.62), (.05, -1.1)], .2, .018, PAVE)
    return done(t, s, l)


MODELS = {f.__name__: f for f in (
    fuguijiao, tamsui, yehliu, keelung, qiuzishan, keelungisland, pengjia, bitoujiao, sandiaojiao, baishajia,
    taichungport, gaomei, fangyuan, wengangdui, guosheng, anping, kaohsiung, liuqiu, eluanbi,
    suao, qilaibi, hualienport, lyudao, lanyu,
    yuweng, mudou, chamu, huayu, dongji, qimei, beiding, dongding, wuqiu, dongyin, dongju, taiping)}
if __name__ == '__main__':
    out = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else 'assets/lighthouses')
    os.makedirs(out, exist_ok=True)
    for name in sys.argv[2:] or MODELS: export(name, MODELS[name](), out)
