"""Draws the car seen from above for the Vitals widget (the owner's M2: Brooklyn Grey, black roof, matte dark
hood with a red pinstripe, carbon spoiler, yellow daytime lights, red tail lights) into packages/vitals/tool/car.js
(raw RGBA, base64) and packages/vitals/design/car_top.png.

    python scripts/draw_car.py      (needs Pillow)

Drawn at SS times the size in logical px (front at the top), then scaled down, so every edge is smooth. Wheels are
not drawn: the widget draws the four tyres over it, at FRONT_AXLE and REAR_AXLE, TRACK / 2 either side of the middle.
No logos or badges.
"""
import base64
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_JS = os.path.join(ROOT, "packages", "vitals", "tool", "car.js")
OUT_PNG = os.path.join(ROOT, "packages", "vitals", "design", "car_top.png")

W, H, SS = 120, 250, 6          # logical size, supersampling
CX = W / 2
FRONT_AXLE, REAR_AXLE, TRACK = 50, 194, 84

GREY = (184, 189, 194)          # Brooklyn Grey
GREY_DARK = (122, 128, 134)
HOOD = (52, 55, 59)             # the matte hood
PIN = (206, 36, 44)             # its pinstripe
GLASS = (24, 28, 34)
ROOF = (17, 18, 21)
CARBON = (28, 29, 32)
DRL = (255, 206, 38)
TAIL = (230, 30, 40)


def s(v):
    return v * SS


def sym(half):
    """[(y, half-width)] down the car -> a closed polygon, mirrored about the middle (supersampled px)"""
    right = [(s(CX + w), s(y)) for y, w in half]
    left = [(s(CX - w), s(y)) for y, w in reversed(half)]
    return right + left


def layer():
    return Image.new("RGBA", (s(W), s(H)), (0, 0, 0, 0))


def mask_of(poly, blur=0):
    m = Image.new("L", (s(W), s(H)), 0)
    ImageDraw.Draw(m).polygon(poly, fill=255)
    return m.filter(ImageFilter.GaussianBlur(s(blur))) if blur else m


def paint(img, colour, mask, alpha=1.0):
    """colour over img where mask is (mask 0-255, times alpha)"""
    a = mask.point(lambda v: int(v * alpha))
    solid = Image.new("RGBA", img.size, colour + (255,))
    solid.putalpha(a)
    img.alpha_composite(solid)


# the body's outline, half-widths from the nose (y 5) to the tail (y 245): wide arches over each axle
BODY = [(5, 28), (7, 37), (11, 43.5), (20, 47.5), (34, 50), (50, 50.5), (64, 49.5), (76, 46), (90, 44.5), (130, 44.5),
        (152, 46), (168, 50), (186, 51.5), (204, 51.5), (220, 50), (232, 46.5), (240, 41), (245, 30)]


def main():
    img = layer()
    body = mask_of(sym(BODY))

    # a soft shadow round it, so it stands off whatever is behind the widget
    shadow = mask_of(sym([(y, w + 2) for y, w in BODY]), blur=3)
    paint(img, (0, 0, 0), shadow, 0.55)

    # the body: grey, lighter along the middle, darker towards its sides (its curve)
    paint(img, GREY_DARK, body)
    paint(img, GREY, ImageChops.multiply(body, mask_of(sym([(y, w - 6) for y, w in BODY]), blur=4)))
    highlight = mask_of(sym([(y, max(w - 22, 4)) for y, w in BODY]), blur=6)
    paint(img, (214, 218, 222), ImageChops.multiply(body, highlight), 0.55)

    # the front splitter and the rear diffuser: carbon lips at each end
    paint(img, CARBON, ImageChops.multiply(body, mask_of(sym([(3, 33), (8, 41), (8.6, 0)]))))
    paint(img, CARBON, ImageChops.multiply(body, mask_of(sym([(243.2, 0), (243.5, 40), (247, 34)]))))

    # the daytime lights: yellow strips round the front corners, with a glow
    for side in (-1, 1):
        lens = [(CX + side * 24, 9.5), (CX + side * 41, 11), (CX + side * 46.5, 17), (CX + side * 44, 21),
                (CX + side * 30, 15)]
        d = ImageDraw.Draw(img)
        d.polygon([(s(x), s(y)) for x, y in lens], fill=(20, 22, 26, 255))
        drl = [(CX + side * 26, 12), (CX + side * 40, 13), (CX + side * 45, 18)]
        glow = layer()
        ImageDraw.Draw(glow).line([(s(x), s(y)) for x, y in drl], fill=DRL + (255,), width=round(s(2.2)), joint="curve")
        img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(s(1.4))))
        ImageDraw.Draw(img).line([(s(x), s(y)) for x, y in drl], fill=(255, 236, 150, 255), width=round(s(1.1)), joint="curve")

    # the hood: matte dark, outlined by the red pinstripe, from the nose to the windscreen
    hood = sym([(17, 15), (20, 22), (28, 26), (60, 28.5), (92, 30.5), (98, 31), (99, 0)])
    pin = sym([(16.2, 16), (19.3, 23), (27.3, 27), (60, 29.5), (92, 31.5), (98.7, 32), (99.7, 0)])
    ImageDraw.Draw(img).polygon(pin, fill=PIN + (255,))
    ImageDraw.Draw(img).polygon(hood, fill=HOOD + (255,))
    paint(img, (78, 82, 88), mask_of(sym([(32, 0), (36, 10), (86, 13), (92, 0)]), blur=3), 0.3)   # its bulge, catching light

    # the windscreen, the black roof, the rear window
    ImageDraw.Draw(img).polygon(sym([(99, 34), (110, 32), (126, 29), (126.5, 0)]), fill=GLASS + (255,))
    paint(img, (90, 110, 130), mask_of(sym([(102, 24), (108, 20), (109, 0)]), blur=1.2), 0.3)     # a reflection
    ImageDraw.Draw(img).polygon(sym([(126, 29), (150, 28.5), (172, 28), (172.5, 0)]), fill=ROOF + (255,))
    paint(img, (62, 64, 70), mask_of(sym([(130, 6), (168, 5)]), blur=2), 0.35)                     # its gloss
    ImageDraw.Draw(img).polygon(sym([(172, 28), (186, 31), (199, 33.5), (200, 0)]), fill=GLASS + (255,))
    # the side windows, a sliver either side of the roof
    for side in (-1, 1):
        sw = [(CX + side * 34, 102), (CX + side * 37, 128), (CX + side * 37, 166), (CX + side * 33.5, 188),
              (CX + side * 30, 172), (CX + side * 29.5, 126)]
        ImageDraw.Draw(img).polygon([(s(x), s(y)) for x, y in sw], fill=GLASS + (255,))

    # the boot and its carbon spoiler
    ImageDraw.Draw(img).line([(s(CX - 36), s(234)), (s(CX), s(236.5)), (s(CX + 36), s(234))], fill=CARBON + (255,),
                             width=round(s(3)), joint="curve")
    paint(img, (60, 62, 68), mask_of(sym([(232.8, 0), (233.2, 34), (234, 0)])), 0.8)

    # the tail lights: red strips round the rear corners
    for side in (-1, 1):
        tl = [(CX + side * 30, 241), (CX + side * 41, 238), (CX + side * 46, 230)]
        glow = layer()
        ImageDraw.Draw(glow).line([(s(x), s(y)) for x, y in tl], fill=TAIL + (255,), width=round(s(2.4)), joint="curve")
        img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(s(1.2))))
        ImageDraw.Draw(img).line([(s(x), s(y)) for x, y in tl], fill=(255, 90, 90, 255), width=round(s(1)), joint="curve")

    # the mirrors: grey caps on dark arms, by the windscreen's foot
    for side in (-1, 1):
        arm = [(CX + side * 43, 101), (CX + side * 49, 102), (CX + side * 49, 106), (CX + side * 43, 107)]
        ImageDraw.Draw(img).polygon([(s(x), s(y)) for x, y in arm], fill=(30, 32, 36, 255))
        cap = [(CX + side * 48, 99.5), (CX + side * 56, 101), (CX + side * 57, 105), (CX + side * 55.5, 108.5),
               (CX + side * 48, 108)]
        ImageDraw.Draw(img).polygon([(s(x), s(y)) for x, y in cap], fill=GREY + (255,))

    # shut lines: the doors, the boot
    d = ImageDraw.Draw(img)
    for side in (-1, 1):
        d.line([(s(CX + side * 44.5), s(108)), (s(CX + side * 38), s(108))], fill=(95, 100, 106, 255), width=round(s(0.4)))
        d.line([(s(CX + side * 45.5), s(156)), (s(CX + side * 38), s(156))], fill=(95, 100, 106, 255), width=round(s(0.4)))
    d.line([(s(CX - 34), s(204)), (s(CX), s(205.5)), (s(CX + 34), s(204))], fill=(110, 115, 120, 255), width=round(s(0.4)))

    # the body's own edge stays crisp: nothing outside it but the shadow and the mirrors
    out = img.resize((W, H), Image.LANCZOS)
    os.makedirs(os.path.dirname(OUT_PNG), exist_ok=True)
    out.save(OUT_PNG)
    rgba = out.tobytes()
    with open(OUT_JS, "w", encoding="ascii", newline="\n") as f:
        f.write("/* generated by scripts/draw_car.py: the car seen from above, front up; do not edit */\n")
        f.write("(function (root) {\n    var CAR = { w: %d, h: %d, frontAxle: %d, rearAxle: %d, track: %d,\n" % (W, H, FRONT_AXLE, REAR_AXLE, TRACK))
        f.write("        rgba: '%s' };\n" % base64.b64encode(rgba).decode("ascii"))
        f.write("    if (typeof module !== 'undefined' && module.exports) module.exports = CAR;\n")
        f.write("    else root.VITALS_CAR = CAR;\n})(this);\n")
    print("wrote", OUT_PNG, "and", OUT_JS, os.path.getsize(OUT_JS), "bytes")


if __name__ == "__main__":
    main()
