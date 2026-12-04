"""Draws the car seen from above for the Vitals widget, in a realistic cartoon style (the owner's M2: Brooklyn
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


# the body's outline, half-widths from the nose (y 4) to the tail (y 246): wide arches over each axle
BODY = [(4, 26), (6, 35), (10, 42.5), (18, 47), (32, 49.8), (50, 50.5), (66, 49.5), (77, 46.2), (92, 44.8),
        (130, 44.8), (150, 46), (166, 49.8), (186, 51.6), (204, 51.6), (220, 50), (232, 46.5), (240, 41),
        (244, 34), (246, 26)]


def main():
    img = canvas()
    body_poly = sym(BODY)
    body = mask(body_poly)

    # a soft shadow under it, so it stands off whatever is behind the widget
    paint(img, (0, 0, 0), mask(sym([(y, w + 3) for y, w in BODY]), blur=3.5), 0.6)

    # the wheels: black tyres showing just past the arches, their tread lit on the outside
    for axle in (FRONT_AXLE, REAR_AXLE):
        for side in (-1, 1):
            x0, x1 = CX + side * 43.5, CX + side * 56
            m = Image.new("L", img.size, 0)
            ImageDraw.Draw(m).rounded_rectangle([s(min(x0, x1)), s(axle - 20), s(max(x0, x1)), s(axle + 20)],
                                                radius=s(5), fill=255)
            paint(img, TYRE, m)
            ex = CX + side * 55.2
            paint(img, (78, 80, 86), mask(line=[(ex, axle - 17), (ex, axle + 17)], width=1.0))
            for k in range(-4, 5):
                yy = axle + k * 4
                paint(img, (40, 42, 46), mask(line=[(CX + side * 52.5, yy), (CX + side * 55.4, yy + 1.5)], width=0.5))

    # the body: mid grey, lighter towards the middle and darker towards the sides (its curve)
    paint(img, GREY_SHADE, body)
    paint(img, GREY, mask(sym([(y, w - 5) for y, w in BODY]), blur=3.2), clip=body)
    paint(img, GREY_LIGHT, mask(sym([(y, max(w - 20, 3)) for y, w in BODY]), blur=5), 0.7, clip=body)
    # the shoulders over the arches catch the light
    for axle in (FRONT_AXLE, REAR_AXLE):
        for side in (-1, 1):
            paint(img, (240, 242, 244), mask(ellipse=[CX + side * 46 - 3, axle - 18, CX + side * 46 + 3, axle + 18], blur=2),
                  0.55, clip=body)

    # the hood: matte dark inside a red pinstripe, with its power dome
    hood = sym([(17, 15), (20, 22), (28, 26), (60, 28.5), (92, 30.5), (98, 31.5), (99, 0)])
    pin = sym([(16, 16.2), (19.2, 23.2), (27.2, 27.2), (60, 29.7), (92, 31.7), (98.8, 32.7), (99.8, 0)])
    paint(img, PIN, mask(pin))
    paint(img, HOOD, mask(hood))
    paint(img, HOOD_LIGHT, mask(sym([(30, 0), (36, 9), (88, 12), (94, 0)]), blur=2.5), 0.5)
    for side in (-1, 1):                                    # the dome's two creases
        paint(img, (34, 36, 40), mask(line=[(CX + side * 10, 34), (CX + side * 13, 92)], width=0.5), 0.8)
        # the hood's shut lines along the fenders
        outline(img, [(CX + side * 36, 12), (CX + side * 40, 40), (CX + side * 41.5, 98)], 0.45, alpha=0.55, closed=False)

    # the nose: the splitter, the kidneys' top edges
    paint(img, CARBON, mask(sym([(2.5, 30), (6.5, 40), (7.5, 0)])), clip=body)
    for side in (-1, 1):
        k = [(CX + side * 2.5, 5.5), (CX + side * 14, 6.5), (CX + side * 14.5, 10), (CX + side * 3, 10.5)]
        paint(img, (12, 13, 15), mask(k))
        outline(img, k, 0.5, colour=(110, 114, 120), alpha=0.8)
    # the daytime lights: a dark lens round each front corner, the yellow strip inside it, glowing
    for side in (-1, 1):
        lens = [(CX + side * 20, 10), (CX + side * 39, 11.5), (CX + side * 46.8, 18.5), (CX + side * 44.5, 22.5),
                (CX + side * 30, 16), (CX + side * 20, 13.5)]
        paint(img, (16, 18, 22), mask(lens))
        drl = [(CX + side * 22, 12.3), (CX + side * 38, 13.6), (CX + side * 44.6, 19.4)]
        paint(img, DRL, mask(line=drl, width=2.6, blur=1.3), 0.9)
        paint(img, (255, 240, 170), mask(line=drl, width=1.1))
        outline(img, lens, 0.5)

    # the glass: windscreen, side windows, rear window; the black carbon roof between them
    ws = sym([(99, 34.5), (110, 32.5), (126, 30), (126.6, 0)])
    paint(img, GLASS, mask(ws))
    paint(img, GLASS_SHINE, mask(line=[(CX - 22, 117), (CX + 6, 101.5)], width=2.2, blur=0.8), 0.55)
    paint(img, GLASS_SHINE, mask(line=[(CX - 9, 120), (CX + 14, 107)], width=1.0, blur=0.4), 0.45)
    for side in (-1, 1):
        sw = [(CX + side * 34.5, 101), (CX + side * 37.6, 128), (CX + side * 37.6, 166), (CX + side * 34, 189),
              (CX + side * 30.2, 172), (CX + side * 29.8, 126)]
        paint(img, GLASS, mask(sw))
        paint(img, GLASS_SHINE, mask(line=[(CX + side * 35.6, 132), (CX + side * 35.8, 162)], width=0.7, blur=0.3), 0.4)
    roof = sym([(126, 30), (150, 29.5), (172, 29), (172.6, 0)])
    paint(img, ROOF, mask(roof))
    paint(img, (66, 68, 74), mask(sym([(131, 7), (168, 6)]), blur=2.2), 0.4)
    paint(img, (20, 21, 24), mask(ellipse=[CX - 2.6, 162, CX + 2.6, 172]))         # the shark fin
    paint(img, (80, 82, 88), mask(ellipse=[CX - 1, 163.5, CX + 1, 167]), 0.6)
    rw = sym([(172, 29), (186, 31.5), (199.5, 34), (200.2, 0)])
    paint(img, GLASS, mask(rw))
    paint(img, GLASS_SHINE, mask(line=[(CX - 18, 196), (CX + 4, 176)], width=1.8, blur=0.7), 0.4)
    for poly in (ws, roof, rw):
        outline(img, poly, 0.55)
    # the greenhouse's edge, where the glass meets the body
    outline(img, sym([(99, 34.5), (128, 38), (166, 38), (190, 34.5), (200.2, 34.2), (200.8, 0)]), 0.6)

    # the wipers, resting at the windscreen's foot
    for x0, x1 in ((-25, -3), (2, 24)):
        paint(img, (12, 13, 15), mask(line=[(CX + x0, 101.8), (CX + x1, 100.6)], width=0.7))

    # the doors: shut lines and handles; the fuel flap on the right
    for side in (-1, 1):
        outline(img, [(CX + side * 44.6, 104), (CX + side * 38.5, 104)], 0.5, alpha=0.7, closed=False)
        outline(img, [(CX + side * 45.6, 157), (CX + side * 38.5, 157)], 0.5, alpha=0.7, closed=False)
        paint(img, (70, 74, 80), mask(line=[(CX + side * 44.4, 141), (CX + side * 44.4, 147)], width=0.8))
    paint(img, (150, 155, 160), mask(ellipse=[CX + 44, 170, CX + 49, 178]), 0.9)

    # the boot: its shut line, the carbon spoiler on its edge
    outline(img, [(CX - 34.5, 204), (CX, 205.8), (CX + 34.5, 204)], 0.45, alpha=0.6, closed=False)
    spoiler = [(CX - 37, 231.6), (CX, 233.6), (CX + 37, 231.6), (CX + 36, 235.8), (CX, 237.8), (CX - 36, 235.8)]
    paint(img, CARBON, mask(spoiler))
    paint(img, (82, 84, 90), mask(line=[(CX - 33, 232.6), (CX, 234.4), (CX + 33, 232.6)], width=0.5), 0.8)
    outline(img, spoiler, 0.45)

    # the tail lights: dark lenses round the rear corners, the red strip inside, glowing
    for side in (-1, 1):
        lens = [(CX + side * 27, 243), (CX + side * 41, 240.4), (CX + side * 47.5, 230), (CX + side * 46, 226),
                (CX + side * 39, 236.5), (CX + side * 27, 239.6)]
        paint(img, (34, 12, 14), mask(lens))
        tl = [(CX + side * 29, 241.4), (CX + side * 40.4, 238.6), (CX + side * 46.2, 229.4)]
        paint(img, TAIL, mask(line=tl, width=2.6, blur=1.1), 0.9)
        paint(img, (255, 120, 120), mask(line=tl, width=0.9))
        outline(img, lens, 0.45)

    # the diffuser and the four exhaust tips under the tail
    paint(img, CARBON, mask(sym([(243.8, 30), (247.6, 26), (248, 0)])))
    for x in (-22, -14.5, 14.5, 22):
        paint(img, (60, 62, 68), mask(ellipse=[CX + x - 3, 244.6, CX + x + 3, 249.4]))
        paint(img, (10, 10, 12), mask(ellipse=[CX + x - 1.8, 245.6, CX + x + 1.8, 248.6]))

    # the mirrors: grey caps on black arms, by the windscreen's foot
    for side in (-1, 1):
        arm = [(CX + side * 43, 101), (CX + side * 49.5, 102), (CX + side * 49.5, 106), (CX + side * 43, 107)]
        paint(img, (26, 28, 32), mask(arm))
        cap = [(CX + side * 48.5, 99.4), (CX + side * 56.4, 100.8), (CX + side * 57.6, 104.6), (CX + side * 56, 108.6),
               (CX + side * 48.5, 108.2)]
        paint(img, GREY, mask(cap))
        paint(img, GREY_LIGHT, mask(line=[(CX + side * 50, 101.4), (CX + side * 55.5, 102.4)], width=1.0, blur=0.4), 0.8)
        outline(img, cap, 0.5)

    # last, the body's own outline, a touch heavier than the panel lines
    outline(img, body_poly, 0.8)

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
