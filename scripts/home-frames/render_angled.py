"""An angled still of the launch film's MacBook with a clear background, and
the CSS matrix that lays a flat page over its screen."""
import json, math, os, sys
import bpy, numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import devices
a = sys.argv[sys.argv.index("--") + 1:]
out, yaw, elev, app_w, app_h, out_w = a[0], float(a[1]), float(a[2]), int(a[3]), int(a[4]), int(a[5])
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
try:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"; prefs.get_devices()
    for d in prefs.devices: d.use = d.type != "CPU"
    sc.cycles.device = "GPU"
except Exception as e: print("cpu", e)
sc.cycles.samples = 128; sc.cycles.use_denoising = True
sc.render.film_transparent = True
sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGBA"
sc.view_settings.view_transform = "Khronos PBR Neutral"
RW, RH = 2400, 1800
sc.render.resolution_x, sc.render.resolution_y = RW, RH
root = devices.macbook(finish="silver", size="14", open_deg=108)
bpy.context.view_layer.update()
target = Vector((0, 0.0, 0.105))
dist = 1.9
y, e = math.radians(yaw), math.radians(elev)
cam_d = bpy.data.cameras.new("cam"); cam_d.lens = 85; cam_d.sensor_width = 36
cam = bpy.data.objects.new("cam", cam_d); sc.collection.objects.link(cam); sc.camera = cam
cam.location = target + dist * Vector((math.sin(y) * math.cos(e), -math.cos(y) * math.cos(e), math.sin(e)))
cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
world = bpy.data.worlds.new("w"); sc.world = world; world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs[0].default_value = (0.55, 0.56, 0.58, 1); bg.inputs[1].default_value = 0.42
def area(loc, power, size):
    ld = bpy.data.lights.new("l", "AREA"); ld.energy = power; ld.size = size
    ob = bpy.data.objects.new("l", ld); ob.location = loc; sc.collection.objects.link(ob)
    ob.rotation_euler = (target - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    ob.visible_camera = False; ob.visible_glossy = False
area((-0.6, -0.9, 1.1), 160, 1.2); area((0.8, -0.6, 0.6), 60, 1.0); area((0.0, 0.5, 1.2), 120, 1.0)
bpy.context.view_layer.update()
raw = os.path.join(out, "macbook-angled-raw.png")
sc.render.filepath = raw
bpy.ops.render.render(write_still=True)
img = bpy.data.images.load(raw)
px = np.array(img.pixels[:], dtype=np.float32).reshape(RH, RW, 4)[::-1]
ys, xs = np.where(px[:, :, 3] > 0.01)
x0, x1, y0, y1 = xs.min() - 8, xs.max() + 9, ys.min() - 8, ys.max() + 9
crop = px[y0:y1, x0:x1]
ch, cw = crop.shape[:2]
o = bpy.data.images.new("crop", cw, ch, alpha=True)
o.pixels = crop[::-1].ravel(); o.filepath_raw = os.path.join(out, "macbook-angled.png"); o.file_format = "PNG"; o.save()
scr = bpy.data.objects[root["screen"]]
bb = [Vector(c) for c in scr.bound_box]
xa, xb = min(c.x for c in bb), max(c.x for c in bb)
za, zb = min(c.z for c in bb), max(c.z for c in bb)
ym = sum(c.y for c in bb) / 8
k = out_w / cw
def proj(lx, lz):
    v = world_to_camera_view(sc, cam, scr.matrix_world @ Vector((lx, ym, lz)))
    return ((v.x * RW - x0) * k, ((1 - v.y) * RH - y0) * k)
dst = [proj(xa, zb), proj(xb, zb), proj(xb, za), proj(xa, za)]  # TL TR BR BL
src = [(0, 0), (app_w, 0), (app_w, app_h), (0, app_h)]
A, B = [], []
for (x, yy), (X, Y) in zip(src, dst):
    A.append([x, yy, 1, 0, 0, 0, -X * x, -X * yy]); B.append(X)
    A.append([0, 0, 0, x, yy, 1, -Y * x, -Y * yy]); B.append(Y)
h = np.linalg.solve(np.array(A, dtype=np.float64), np.array(B, dtype=np.float64))
h11, h12, h13, h21, h22, h23, h31, h32 = h
m = [h11, h21, 0, h31, h12, h22, 0, h32, 0, 0, 1, 0, h13, h23, 0, 1]
info = dict(width=out_w, height=round(ch * k), corners=dst, matrix="matrix3d(" + ", ".join(f"{v:.8g}" for v in m) + ")")
json.dump(info, open(os.path.join(out, "macbook-angled.json"), "w"), indent=1)
print("FRAME", info)
