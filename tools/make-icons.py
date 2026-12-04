# python3 tools/make-icons.py [render.png] — every logo raster from one transparent 3D render of the mark
# (node tools/render-mark.mjs art/logo/mark-3d.png makes the render). Black and chrome: the mark alone with a
# transparent background for the page (mark.webp, mark-512.webp), on a black rounded tile with a soft silver light
# for app icons and favicons.
import sys
from PIL import Image, ImageDraw, ImageFilter

SRC = sys.argv[1] if len(sys.argv) > 1 else "art/logo/mark-3d.png"
P = "public/"

def trimmed(im, margin=0.04):
    a = im.getchannel("A").point(lambda v: 255 if v > 8 else 0)
    box = a.getbbox()
    im = im.crop(box)
    side = int(max(im.size) * (1 + 2 * margin))
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(im, ((side - im.width) // 2, (side - im.height) // 2), im)
    return sq

def tile(mark, size, fill=0.7, radius=0.225, border=True):
    S = size * 4  # draw large, then scale down for clean edges
    bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * radius), fill=255)
    body = Image.new("RGBA", (S, S), (6, 7, 9, 255))
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse([S * 0.12, S * 0.05, S * 0.88, S * 0.8], fill=(214, 218, 226, 70))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.12))
    body = Image.alpha_composite(body, glow)
    if border:
        ring = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        w = max(2, S // 90)
        ImageDraw.Draw(ring).rounded_rectangle([w // 2, w // 2, S - 1 - w // 2, S - 1 - w // 2], radius=int(S * radius), outline=(220, 224, 230, 90), width=w)
        body = Image.alpha_composite(body, ring)
    bg.paste(body, (0, 0), mask)
    m = mark.resize((int(S * fill), int(S * fill)), Image.LANCZOS)
    bg.alpha_composite(m, ((S - m.width) // 2, (S - m.height) // 2))
    return bg.resize((size, size), Image.LANCZOS)

mark = trimmed(Image.open(SRC).convert("RGBA"))
mark.resize((512, 512), Image.LANCZOS).save(P + "img/mark-512.webp", quality=92, method=6)
mark.resize((128, 128), Image.LANCZOS).save(P + "img/mark.webp", quality=92, method=6)
tile(mark, 512).save(P + "img/icon-512.png", optimize=True)
tile(mark, 180, radius=0).save(P + "apple-touch-icon.png", optimize=True)  # iOS rounds it itself
tile(mark, 64, fill=0.78).save(P + "favicon.png", optimize=True)
tile(mark, 32, fill=0.84, border=False).save(P + "favicon-32.png", optimize=True)
tile(mark, 48, fill=0.84, border=False).save(P + "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
print("icons written from", SRC)
