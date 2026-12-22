"""產生每座燈塔專屬的 3D 模型（assets/lighthouses/<id>.glb）。

    pip install bpy==5.2.6 --extra-index-url https://download.blender.org/pypi/
    python tools/build-lighthouses.py [輸出資料夾] [id ...]

每個 GLB 有三個節點，scene.js 依名稱使用：
  tower     塔身，任何距離都顯示
  surround  小島底座與周邊建築，只在點進去看的時候展開
  lamp      燈室玻璃，亮燈時由 app 控制發光
單位：地面 z=0，正面朝 -Y（App 的鏡頭方向），塔頂約 2.4。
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
PATH, STONE, GLASS, WINDOW, WOOD = '#e6d6b4', '#c9c2b4', '#ffe9a8', '#55708a', '#7d5a3c'
BRICK, SEA_ROCK = '#b5573f', '#7b6d62'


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
                for k in (.05 / (z1 - z0), 1 - .05 / (z1 - z0)): fine.append((r0 + (r1 - r0) * k, z0 + (z1 - z0) * k, c0))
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
            self._paint(fs, p[2])
        if cap and len(rings[-1]) > 2: self._paint([self.bm.faces.new(rings[-1])], profile[-1][2])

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

    def island(self, r, seed, top=GRASS, squash=1.0, depth=1.5):
        """有厚度的小島：草地、土邊、分層岩壁，顏色和 App 的陸塊一致。"""
        n = 40
        def wob(i, amp, k): return 1 + amp * noise.noise(Vector((math.cos(2 * math.pi * i / n) * k, math.sin(2 * math.pi * i / n) * k, seed)))
        prof = [(1, 0, top), (1.03, -.05, GRASS2), (1.02, -.12, ROCK), (.985, -.34, ROCK2), (.99, -.4, ROCK), (.93, -.72, ROCK2), (.94, -.8, ROCK), (.84, -depth, ROCK2)]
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
    trees = [BVHTree.FromBMesh(p.bm) for p in solids]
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


def lantern(t, lamp, z, r, n, roof=BLACK, rail=IRON, gallery=WHITE, gr=1.55, room=.24, dome=True, rail_h=.13, vane=True):
    """燈室：外伸平台、欄杆、玻璃、圓頂。"""
    t.lathe([(r * .98, z - .1, gallery), (r * gr, z - .02, gallery), (r * gr, z + .02, gallery), (r * .6, z + .02, gallery)], n)
    t.railing(r * gr * .95, z + .02, rail_h, max(n, 12), rail, max(n, 12))
    t.lathe([(r * .86, z + .02, gallery), (r * .86, z + .09, gallery), (r * .6, z + .09, gallery)], n)
    lamp.lathe([(r * .74, z + .09, GLASS), (r * .74, z + .09 + room, GLASS), (0, z + .09 + room, GLASS)], n, cap=False)
    for i in range(n):
        a = math.pi / n + 2 * math.pi * i / n
        t.box((r * .76 * math.cos(a), r * .76 * math.sin(a), z + .09 + room / 2), (.018, .018, room), rail, a)
    zr = z + .09 + room
    if dome:
        t.lathe([(r * .7, zr - .01, roof), (r * .98, zr, roof), (r * .98, zr + .03, roof), (r * .84, zr + .1, roof), (r * .58, zr + .17, roof), (r * .24, zr + .215, roof), (r * .2, zr + .26, roof), (0, zr + .29, roof)], max(n, 12))
    else:
        t.lathe([(r * .7, zr - .01, roof), (r * 1.02, zr, roof), (r * 1.02, zr + .03, roof), (r * .2, zr + .2, roof), (0, zr + .25, roof)], n)
    if vane: t.box((0, 0, zr + .36), (.014, .014, .2), roof)
    return zr


def bushes(p, spots, seed=0):
    for i, (x, y, r) in enumerate(spots): p.blob((x, y, r * .45), r, LEAF if i % 2 else GRASS2, seed + i)


def fuguijiao():
    t, s, l = Part(), Part(), Part()
    H, r0, r1, bands = 1.62, .33, .225, 7
    prof = [(r0 + .07, 0, STONE), (r0 + .07, .07, STONE)]
    for i in range(bands):
        a = .07 + (H - .07) * i / bands
        prof.append((r0 + (r1 - r0) * i / bands, a, BLACK if i % 2 else WHITE))
    prof.append((r1, H, WHITE)); t.lathe(prof, 8)
    lantern(t, l, H + .06, r1, 8)
    t.box((0, -r0 - .005, .22), (.15, .05, .28), WINDOW)
    s.island(1.45, 3.1)
    s.box((.72, .3, .15), (.5, .42, .3), WHITE, .1, .015); s.box((.72, .3, .315), (.56, .48, .04), CREAM, .1)
    s.path([(0, -.4), (.05, -.8), (-.1, -1.2), (-.3, -1.42)], .2)
    bushes(s, [(-.85, .35, .17), (-1.0, .05, .12), (-.6, .8, .15), (.2, 1.0, .16), (1.1, -.2, .12)])
    for i, (x, y, k) in enumerate([(-.75, -.75, .13), (-.98, -.5, .09), (.55, -.95, .12), (.78, -.72, .08), (.35, -1.12, .07)]):
        s.blob((x, y, k * .3), k, SEA_ROCK, 20 + i, .62)                              # 風稜石
    return dict(tower=t, surround=s, lamp=l)


def eluanbi():
    t, s, l = Part(), Part(), Part()
    H = 1.62
    t.lathe([(.4, 0, WHITE), (.4, .1, WHITE), (.345, .14, WHITE), (.315, .55, WHITE), (.285, 1.0, WHITE), (.262, 1.4, WHITE), (.255, H, WHITE)], 24)
    for z, r in ((.55, .322), (1.0, .292), (1.4, .268)): t.lathe([(r - .012, z - .015, CREAM), (r + .006, z - .012, CREAM), (r + .006, z + .012, CREAM), (r - .012, z + .015, CREAM)], 24, cap=False)
    lantern(t, l, H + .06, .255, 16)
    for z, r in ((.8, .302), (1.2, .277)): t.box((0, -r, z), (.075, .03, .12), WINDOW)
    s.island(1.5, 7.7)
    # 砲壘式圍牆：槍眼一格一格
    R, h, n = .86, .3, 32
    s.lathe([(R + .05, 0, WHITE), (R + .02, h, WHITE), (R - .06, h, WHITE), (R - .06, 0, WHITE)], n, cap=False)
    for i in range(n):
        a = 2 * math.pi * (i + .5) / n
        if i % 2 == 0: s.box(((R - .02) * math.cos(a), (R - .02) * math.sin(a), h + .035), (.085, .12, .08), WHITE, a)
        if i % 4 == 2: s.box(((R + .028) * math.cos(a), (R + .028) * math.sin(a), .19), (.03, .035, .1), BLACK, a)
    s.lathe([(R + .19, .006, GRASS2), (R + .16, .012, ROCK2), (R + .04, .012, ROCK2)], n, cap=False)   # 壕溝
    s.box((0, -R - .01, .15), (.24, .16, .3), WHITE, 0, .01); s.box((0, -R - .1, .12), (.14, .02, .22), WOOD)
    s.lathe([(R - .06, .02, PATH), (0, .02, PATH)], n, cap=False)
    s.path([(0, -.9), (0, -1.08), (.05, -1.25), (.2, -1.45)], .2, z=.02)
    bushes(s, [(-1.15, .3, .15), (-1.05, .65, .12), (1.15, .4, .16), (.95, .85, .12), (-1.0, -.75, .11), (1.1, -.5, .1), (.1, 1.2, .14)])
    return dict(tower=t, surround=s, lamp=l)


def kaohsiung():
    t, s, l = Part(), Part(), Part()
    t.lathe([(.38, 0, WHITE), (.38, .5, WHITE), (.4, .52, CREAM), (.4, .57, CREAM), (.31, .6, WHITE), (.285, 1.3, WHITE), (.32, 1.34, CREAM), (.32, 1.38, CREAM), (.22, 1.385, WHITE)], 8)
    t.lathe([(.235, 1.38, WHITE), (.235, 1.6, WHITE)], 20)
    zr = lantern(t, l, 1.66, .24, 16, gr=1.45, vane=False)
    # 圓頂上有東西南北的風向儀
    t.box((0, 0, zr + .38), (.016, .016, .24), BLACK)
    for k in range(4):
        a = k * math.pi / 2
        t.box((.055 * math.cos(a), .055 * math.sin(a), zr + .4), (.11, .012, .012), BLACK, a)
        t.box((.12 * math.cos(a), .12 * math.sin(a), zr + .4), (.012, .04, .045), BLACK, a)
    t.box((.03, .03, zr + .49), (.17, .012, .035), BLACK, .8)
    for z, r in ((.95, .295),):
        for k in range(8):
            a = -math.pi / 2 + k * math.pi / 4
            if k % 2 == 0: t.box((r * .93 * math.cos(a), r * .93 * math.sin(a), z), (.03, .08, .18), WINDOW, a)
    s.island(1.5, 11.2)
    s.box((0, -.5, .2), (1.3, .5, .4), WHITE, 0, .012); s.box((0, -.5, .42), (1.4, .6, .05), CREAM); s.box((0, -.5, .47), (1.22, .42, .06), WHITE)
    s.box((0, -.77, .25), (.34, .1, .5), WHITE, 0, .01); s.box((0, -.77, .52), (.42, .16, .05), CREAM)
    s.box((0, -.825, .16), (.14, .02, .3), WOOD)
    for x in (-.5, -.3, .3, .5):
        s.box((x, -.752, .22), (.13, .02, .22), CREAM); s.box((x, -.76, .22), (.09, .02, .18), WINDOW)
    for x in (-.63, -.2, .2, .63): s.box((x, -.752, .2), (.05, .03, .4), CREAM)       # 壁柱
    s.lathe([(.2, .53, WHITE), (.2, .56, WHITE), (0, .66, WHITE)], 3, at=(0, -.77), rot=math.pi / 2, squash=.35)
    s.box((0, -.2, .2), (.5, .3, .4), WHITE)                                        # 塔和辦公室相連
    s.box((-.6, -1.05, .2), (.02, .1, .07), BLACK, .5)                              # 日晷
    s.path([(0, -.82), (0, -1.1), (.15, -1.45)], .2)
    s.lathe([(.07, 0, STONE), (.05, .14, STONE), (.09, .15, STONE), (.09, .17, STONE)], 12, at=(-.6, -1.05))
    bushes(s, [(-1.15, 0, .16), (-.95, .55, .14), (1.1, .15, .17), (.8, .75, .14), (0, 1.1, .15), (.75, -1.0, .1)])
    return dict(tower=t, surround=s, lamp=l)


MODELS = dict(kaohsiung=kaohsiung, eluanbi=eluanbi, fuguijiao=fuguijiao)
if __name__ == '__main__':
    out = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else 'assets/lighthouses')
    os.makedirs(out, exist_ok=True)
    for name in sys.argv[2:] or MODELS: export(name, MODELS[name](), out)
