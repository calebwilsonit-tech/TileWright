"""Draws lamp-keeper.webp, the drawing the example character lamp-keeper.json was made from: a storybook lamp keeper in ink and gouache, drawn
with plain 2D strokes. It shares no code or numbers with the recipe. Needs numpy and Pillow:

    python lamp-keeper.drawing.py lamp-keeper.webp
"""
import math
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
S = 3; W, H = 900, 1300
rng = np.random.default_rng(4)
paper, ink = (243, 234, 214), (47, 32, 48)
img = Image.new('RGB', (W*S, H*S), paper)

def curve(pts, closed=True, n=40):
    p = np.array(pts, float); m = len(p); out = []
    for i in range(m if closed else m-1):
        a, b, c, d = (p[(i-1) % m], p[i], p[(i+1) % m], p[(i+2) % m]) if closed else (p[max(i-1, 0)], p[i], p[i+1], p[min(i+2, m-1)])
        t = np.linspace(0, 1, n, endpoint=False)[:, None]
        out.append(0.5*((2*b)+(-a+c)*t+(2*a-5*b+4*c-d)*t**2+(-a+3*b-3*c+d)*t**3))
    q = np.concatenate(out)
    k = np.arange(len(q)); amp = 1.3
    q = q + amp*np.stack([np.sin(k/23+rng.random()*6)+np.sin(k/9+rng.random()*6)*.5, np.cos(k/19+rng.random()*6)+np.sin(k/11+rng.random()*6)*.5], 1)
    return q if closed else np.vstack([q, p[-1:]])

def line(q, w, closed=True):
    d = ImageDraw.Draw(img); q = np.vstack([q, q[:1]]) if closed else q
    ph = rng.random()*6
    far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]); want = np.arange(0, far[-1], 0.8)
    q = np.stack([np.interp(want, far, q[:, k]) for k in (0, 1)], 1)
    for i in range(0, len(q)):
        r = w*(0.8+0.3*math.sin(i/37+ph))*S/2
        if not closed: r *= min(1, 0.35+min(i, len(q)-1-i)/25)
        x, y = q[i]*S; d.ellipse([x-r, y-r, x+r, y+r], fill=ink)

def shape(pts, colour, w=9, smooth=True):
    global img
    q = curve(pts) if smooth else np.array(pts, float)
    mask = Image.new('L', img.size, 0); ImageDraw.Draw(mask).polygon([tuple(p*S) for p in q], fill=255)
    small = rng.normal(size=(H//6, W//30)); noise = np.asarray(Image.fromarray(small.astype(np.float32)).resize((W, H), Image.BICUBIC))
    soft = np.asarray(Image.fromarray(rng.normal(size=(9, 7)).astype(np.float32)).resize((W, H), Image.BICUBIC))
    tone = np.clip(noise*3.0+soft*5, -11, 11)[..., None]
    layer = Image.fromarray(np.clip(np.array(colour)[None, None]+tone, 0, 255).astype(np.uint8)).resize(img.size)
    img.paste(layer, (0, 0), mask)
    if w: line(q, w)
    return q
def mirror(p): return [(W-x, y) for x, y in p]

skin, leaf, coat, brick, boot = (208, 188, 212), (45, 92, 92), (217, 160, 60), (184, 78, 58), (88, 62, 84)
# legs and boots
for f in (lambda p: p, mirror):
    shape(f([(500, 1040), (536, 1040), (532, 1180), (504, 1180)]), boot, 8)
    shape(f([(494, 1150), (548, 1152), (600, 1200), (604, 1238), (498, 1240), (486, 1200)]), leaf, 9)
# arms behind the coat
for f in (lambda p: p, mirror):
    shape(f([(690, 905), (742, 925), (748, 975), (712, 992), (678, 950)]), skin, 8)
    shape(f([(530, 722), (590, 728), (724, 890), (738, 930), (690, 962), (650, 946), (540, 840)]), coat, 9)
# coat
shape([(450, 690), (540, 716), (590, 850), (640, 1068), (545, 1096), (450, 1088), (355, 1096), (260, 1068), (310, 850), (360, 716)], coat, 9)
line(curve([(452, 770), (446, 900), (452, 1082)], False), 6, False)
for y in (850, 930, 1010): shape([(478+12*math.cos(a), y+12*math.sin(a)) for a in np.linspace(0, 6.28, 8, endpoint=False)], brick, 5)
# ears
for f in (lambda p: p, mirror):
    shape(f([(690, 440), (780, 400), (874, 420), (850, 480), (770, 530), (690, 540)]), skin, 9)
    shape(f([(716, 462), (780, 434), (838, 436), (800, 478), (724, 506)]), brick, 0)
# leaves of hair behind the head
shape([(450, 260), (400, 200), (412, 110), (462, 40), (508, 120), (512, 210)], leaf, 9)
for f in (lambda p: p, mirror): shape(f([(500, 270), (520, 170), (590, 100), (688, 84), (680, 180), (620, 270), (550, 300)]), leaf, 9)
# head: a squash, widest at the cheeks
shape([(450, 236), (560, 252), (650, 330), (708, 450), (712, 560), (640, 656), (540, 694), (450, 700), (360, 694), (260, 656), (188, 560), (192, 450), (250, 330), (340, 252)], skin, 11)
# scarf
shape([(330, 690), (450, 716), (570, 690), (596, 726), (560, 762), (450, 780), (340, 762), (304, 726)], brick, 9)
# cheeks
for f in (lambda p: p, mirror): shape(f([(636+40*math.cos(a), 590+24*math.sin(a)) for a in np.linspace(0, 6.28, 10, endpoint=False)]), (214, 132, 138), 0)
# eyes: tall dark ovals with a mustard moon low in them and one light
for f in (lambda p: p, mirror):
    shape(f([(562+34*math.cos(a), 496+58*math.sin(a)) for a in np.linspace(0, 6.28, 12, endpoint=False)]), ink, 0)
    shape(f([(536, 512), (548, 530), (562, 535), (577, 530), (588, 512), (584, 538), (562, 550), (541, 538)]), coat, 0)
for x in (550, 326): shape([(x+10*math.cos(a), 466+14*math.sin(a)) for a in np.linspace(0, 6.28, 8, endpoint=False)], (250, 246, 236), 0)
# brows, nose, mouth, one tooth
for f in (lambda p: p, mirror): line(curve(f([(520, 398), (560, 380), (606, 396)]), False), 13, False)
shape([(450, 556), (474, 566), (452, 590), (428, 566)], brick, 6)
line(curve([(366, 618), (404, 642), (450, 650), (496, 642), (534, 618)], False), 8, False)
shape([(486, 644), (510, 636), (502, 666)], (250, 246, 236), 5, False)
img = img.resize((W, H), Image.LANCZOS)
g = rng.normal(size=(H, W, 1))*3
Image.fromarray(np.clip(np.asarray(img)+g, 0, 255).astype(np.uint8)).save(sys.argv[1], lossless=True)
