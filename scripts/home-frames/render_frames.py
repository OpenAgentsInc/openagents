"""Front-on stills of the launch film's MacBook and iPhone, with a clear
background and a dark screen, plus where the screen sits in each picture."""
import json, math, os, sys
import bpy
from mathutils import Vector
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import devices

out = sys.argv[sys.argv.index("--") + 1]
kind = sys.argv[sys.argv.index("--") + 2]
width = int(sys.argv[sys.argv.index("--") + 3])

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
try:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"; prefs.get_devices()
    for d in prefs.devices: d.use = d.type != "CPU"
    sc.cycles.device = "GPU"
except Exception as e:
    print("cpu", e)
sc.cycles.samples = 96
sc.cycles.use_denoising = True
sc.render.film_transparent = True
sc.render.image_settings.file_format = "PNG"
sc.render.image_settings.color_mode = "RGBA"
sc.view_settings.view_transform = "Khronos PBR Neutral"

root = devices.macbook(finish="silver", size="14", open_deg=90) if kind == "macbook" else devices.iphone(finish="silver")
bpy.context.view_layer.update()

# The view: MacBook from the front (-Y), iPhone from above (+Z).
if kind == "macbook":
    ax_h, ax_v = (lambda p: p.x), (lambda p: p.z)
else:
    ax_h, ax_v = (lambda p: p.x), (lambda p: p.y)

def extent(objs):
    hs, vs = [], []
    for o in objs:
        if o.type != "MESH": continue
        for v in o.data.vertices:
            p = o.matrix_world @ v.co
            hs.append(ax_h(p)); vs.append(ax_v(p))
    return min(hs), max(hs), min(vs), max(vs)

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
h0, h1, v0, v1 = extent(meshes)
pad = 0.004
h0 -= pad; h1 += pad; v0 -= pad; v1 += pad
w, h = h1 - h0, v1 - v0
sc.render.resolution_x = width
sc.render.resolution_y = int(round(width * h / w))

cam_d = bpy.data.cameras.new("cam"); cam_d.type = "ORTHO"; cam_d.ortho_scale = max(w, h)
cam = bpy.data.objects.new("cam", cam_d); sc.collection.objects.link(cam); sc.camera = cam
cx, cv = (h0 + h1) / 2, (v0 + v1) / 2
if kind == "macbook":
    cam.location = (cx, -2.0, cv); cam.rotation_euler = (math.radians(90), 0, 0)
else:
    cam.location = (cx, cv, 2.0); cam.rotation_euler = (0, 0, 0)

# Soft, even light with one broad key so the metal has a gradient.
world = bpy.data.worlds.new("w"); sc.world = world; world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.56, 0.58, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.55
def area(loc, power, size):
    ld = bpy.data.lights.new("l", "AREA"); ld.energy = power; ld.size = size
    ob = bpy.data.objects.new("l", ld); ob.location = loc; sc.collection.objects.link(ob)
    d = Vector((cx if kind == "macbook" else 0, 0, cv if kind == "macbook" else 0)) - Vector(loc)
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    ob.visible_glossy = False
if kind == "macbook":
    area((-0.5, -1.2, 0.9), 60, 1.2); area((0.6, -1.0, 0.3), 20, 1.0)
else:
    area((-0.3, 0.4, 1.0), 30, 1.0); area((0.3, -0.3, 0.8), 10, 0.8)

sc.render.filepath = os.path.join(out, kind + ".png")
bpy.ops.render.render(write_still=True)

s0, s1, t0, t1 = extent([bpy.data.objects[root["screen"]]])
info = dict(width=sc.render.resolution_x, height=sc.render.resolution_y,
            left=(s0 - h0) / w, right=(h1 - s1) / w, top=(v1 - t1) / h, bottom=(t0 - v0) / h)
json.dump(info, open(os.path.join(out, kind + ".json"), "w"), indent=1)
print("FRAME", kind, info)
