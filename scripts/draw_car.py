"""Draws the car seen from above for the Vitals widget, flat and geometric like the cluster's own tyre-pressure
car picture (our own drawing, not a copy of it) (the owner's M2: Brooklyn
Grey, black carbon roof, matte dark hood with a red pinstripe, carbon spoiler and splitter, yellow daytime
lights, red tail lights, black wheels) into packages/vitals/tool/car.js (raw RGBA, base64) and
packages/vitals/design/car_top.png.

    python scripts/draw_car.py      (needs Pillow)

Everything is drawn at SS times the size in logical px (front at the top), with soft shading for the body's
curves, dark outlines round the panels, then scaled down, so every edge is smooth. Its wheels are at FRONT_AXLE and
REAR_AXLE, TRACK / 2 either side of the middle (the widget puts each tyre's readings beside them). No logos.
"""
import base64
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_JS = os.path.join(ROOT, "packages", "vitals", "tool", "car.js")
OUT_PNG = os.path.join(ROOT, "packages", "vitals", "design", "car_top.png")

W, H, SS = 120, 250, 8          # logical size, supersampling
CX = W / 2
FRONT_AXLE, REAR_AXLE, TRACK = 50, 194, 84

GREY = (186, 191, 196)          # Brooklyn Grey
GREY_LIGHT = (222, 225, 228)
GREY_SHADE = (126, 132, 139)
LINE = (24, 26, 30)             # the cartoon outlines
HOOD = (50, 53, 57)             # the matte hood
HOOD_LIGHT = (78, 82, 88)
PIN = (214, 38, 46)             # its pinstripe
GLASS = (22, 27, 34)
GLASS_SHINE = (120, 140, 160)
ROOF = (16, 17, 20)
CARBON = (30, 31, 35)
TYRE = (14, 15, 17)
DRL = (255, 204, 36)
TAIL = (232, 32, 42)


def s(v):
    return v * SS


def px(pts):
    return [(s(x), s(y)) for x, y in pts]


def sym(half):
    """[(y, half-width)] down the car -> a closed polygon, mirrored about the middle"""
    right = [(CX + w, y) for y, w in half]
    left = [(CX - w, y) for y, w in reversed(half)]
    return right + left


def canvas():
    return Image.new("RGBA", (s(W), s(H)), (0, 0, 0, 0))


def mask(poly=None, blur=0, ellipse=None, line=None, width=1.0):
    m = Image.new("L", (s(W), s(H)), 0)
    d = ImageDraw.Draw(m)
    if poly:
        d.polygon(px(poly), fill=255)
    if ellipse:
        x0, y0, x1, y1 = ellipse
        d.ellipse([s(x0), s(y0), s(x1), s(y1)], fill=255)
    if line:
        d.line(px(line), fill=255, width=max(1, round(s(width))), joint="curve")
    return m.filter(ImageFilter.GaussianBlur(s(blur))) if blur else m


def paint(img, colour, m, alpha=1.0, clip=None):
    """colour over img through mask m (times alpha), kept inside clip when given"""
    if clip is not None:
        m = ImageChops.multiply(m, clip)
    if alpha < 1:
        m = m.point(lambda v: int(v * alpha))
    solid = Image.new("RGBA", img.size, colour + (255,))
    solid.putalpha(m)
    img.alpha_composite(solid)


def outline(img, poly, width=0.7, colour=LINE, alpha=1.0, closed=True):
    pts = poly + [poly[0]] if closed else poly
    paint(img, colour, mask(line=pts, width=width), alpha)


# the body's outline, half-widths from the nose (y 4) to the tail (y 246): boxy, nearly straight sides,
# a slight swell over each axle, well rounded corners
BODY = [(4, 34), (5.5, 41), (8.5, 45.5), (14, 48), (24, 49), (50, 49.6), (80, 48.4), (120, 48), (160, 48.6),
        (194, 50), (226, 49.4), (236, 48), (241.5, 45.5), (244.5, 41), (246, 34)]
EDGE = (226, 230, 234)          # the thin light edge round the body, as the cluster's own car pictures have


def main():
    """A flat, geometric car in the style of the cluster's own tyre-pressure picture (not a copy of it): flat
    colours, a thin light edge, a soft diagonal reflection, simple vents and louvres, no wheels showing."""
    img = canvas()
    body_poly = sym(BODY)
    body = mask(body_poly)

    # a soft shadow under it, so it stands off whatever is behind the widget
    paint(img, (0, 0, 0), mask(sym([(y, w + 2.5) for y, w in BODY]), blur=3), 0.55)

    # the body, flat Brooklyn Grey, a touch darker down its sides
    paint(img, GREY, body)
    paint(img, GREY_SHADE, ImageChops.subtract(body, mask(sym([(y, w - 3.5) for y, w in BODY]), blur=1.5)), 0.45)

    # the bonnet: matte dark inside the red pinstripe, a centre crease and three vents
    hood = sym([(13, 31), (20, 36), (60, 37), (96, 37.5), (97, 0)])
    pin = sym([(12, 32.2), (19.2, 37.2), (60, 38.2), (97.8, 38.7), (98.8, 0)])
    paint(img, PIN, mask(pin))
    paint(img, HOOD, mask(hood))
    paint(img, HOOD_LIGHT, mask(sym([(14, 0), (16, 2.2), (96, 2.6), (97, 0)])), 0.7)
    for k in range(3):
        y = 34 + k * 5
        paint(img, (24, 26, 30), mask(sym([(y, 0), (y, 9), (y + 2, 9), (y + 2, 0)])))

    # the nose and tail: carbon splitter and diffuser, the lights at the corners
    paint(img, CARBON, mask(sym([(3, 30), (6, 40), (6.6, 0)])), clip=body)
    paint(img, CARBON, mask(sym([(244, 0), (244.4, 40), (247.5, 30)])), clip=body)
    for side in (-1, 1):
        drl = [(CX + side * 26, 9), (CX + side * 42, 10.5), (CX + side * 46, 15)]
        paint(img, DRL, mask(line=drl, width=2.4, blur=1.2), 0.85)
        paint(img, (255, 238, 160), mask(line=drl, width=1.2))
        tl = [(CX + side * 26, 241), (CX + side * 42, 239.5), (CX + side * 46, 235)]
        paint(img, TAIL, mask(line=tl, width=2.4, blur=1.1), 0.85)
        paint(img, (255, 110, 110), mask(line=tl, width=1.1))

    # the cabin: windscreen, black roof, rear window with louvres; the side windows as slivers
    ws = sym([(98, 37.5), (106, 35.5), (124, 30.5), (124.6, 0)])
    paint(img, GLASS, mask(ws))
    for side in (-1, 1):
        sw = [(CX + side * 37.5, 99), (CX + side * 40, 126), (CX + side * 40, 170), (CX + side * 37.5, 196),
              (CX + side * 32.5, 178), (CX + side * 32, 124)]
        paint(img, GLASS, mask(sw))
    roof = sym([(124, 30.5), (150, 31), (176, 31), (176.6, 0)])
    paint(img, ROOF, mask(roof))
    rw = sym([(176, 31), (190, 35), (198, 37.5), (198.6, 0)])
    paint(img, GLASS, mask(rw))
    for k in range(5):                                      # the louvres over the rear window
        y = 179 + k * 4
        hw = 31 + (y - 176) * 0.28
        paint(img, (58, 62, 70), mask(sym([(y, 0), (y, hw - 2), (y + 1.6, hw - 1.6), (y + 1.6, 0)])))
    # the boot lid and its carbon spoiler
    paint(img, CARBON, mask(sym([(229, 0), (229.4, 41), (233.6, 41.5), (234, 0)])))

    # the mirrors, flat grey on dark arms
    for side in (-1, 1):
        paint(img, (30, 32, 36), mask([(CX + side * 47, 101), (CX + side * 52, 102), (CX + side * 52, 105.5), (CX + side * 47, 106.5)]))
        paint(img, GREY, mask([(CX + side * 51.5, 99.5), (CX + side * 57, 100.5), (CX + side * 57.5, 106), (CX + side * 51.5, 107)]))

    # one soft diagonal reflection across the whole car, then the thin light edge round the body
    sheen = mask([(CX - 60, 150), (CX + 60, 60), (CX + 60, 100), (CX - 60, 190)], blur=6)
    paint(img, (255, 255, 255), sheen, 0.16, clip=body)
    paint(img, EDGE, ImageChops.subtract(body, mask(sym([(y, w - 0.9) for y, w in BODY]))), 0.9)
    for poly in (ws, rw):
        outline(img, poly, 0.45, colour=(150, 160, 172), alpha=0.6)

    out = img.resize((W, H), Image.LANCZOS)
    os.makedirs(os.path.dirname(OUT_PNG), exist_ok=True)
    out.save(OUT_PNG)
    with open(OUT_JS, "w", encoding="ascii", newline="\n") as f:
        f.write("/* generated by scripts/draw_car.py: the car seen from above, front up; do not edit */\n")
        f.write("(function (root) {\n    var CAR = { w: %d, h: %d, frontAxle: %d, rearAxle: %d, track: %d,\n" % (W, H, FRONT_AXLE, REAR_AXLE, TRACK))
        f.write("        rgba: '%s' };\n" % base64.b64encode(out.tobytes()).decode("ascii"))
        f.write("    if (typeof module !== 'undefined' && module.exports) module.exports = CAR;\n")
        f.write("    else root.VITALS_CAR = CAR;\n})(this);\n")
    print("wrote", OUT_PNG, "and", OUT_JS, os.path.getsize(OUT_JS), "bytes")


if __name__ == "__main__":
    main()
