"""Build Hunt Wizard's iOS icon set from the existing logo artwork.

Uses the roundel ONLY, not the full lockup. The "HUNT WIZARD" wordmark below
it is unreadable at 60x60pt and the app name already renders under the icon on
the home screen, so including it would spend most of the canvas on noise.

Background is FishWiz's Colors.bgPrimary (#192d2f) — Hunt Wizard follows
FishWiz's palette by explicit direction, and the icon must be fully opaque
regardless: App Store Connect rejects an app icon containing an alpha channel.
"""
import sys
from PIL import Image, ImageDraw

SRC = r"C:\Users\mgaun\Documents\Hunt Wizard\OLD\Frontend\app_visuals\midday.logo.png"
OUT_DIR = r"C:\Users\mgaun\Documents\Claude Code Apps\Hunt Wizard\assets"
BG = (0x10, 0x2e, 0x2c)          # Colors.bgPrimary (deep forest teal, midday colorway)
ADAPTIVE_BG = (0x10, 0x2e, 0x2c)

src = Image.open(SRC).convert("RGBA")
w, h = src.size
print(f"source {w}x{h}")

# The lockup is a roundel sitting on a wordmark plate, and the plate OVERLAPS
# the roundel's lower edge — so the roundel has no bottom of its own to find.
# Measuring an alpha bounding box straight off a top slice therefore returns a
# circle with a flat chord cut out of it.
#
# The horizontal extremes are clean, though: the widest opaque span in the
# upper region is the ring's own diameter. Take x from the bbox, then derive
# the bottom as top + diameter — that is where the circle actually closes,
# regardless of what overlaps it — and mask to that circle so the plate's
# square corners fall outside.
probe = src.crop((0, 0, w, int(h * 0.55)))
bbox = probe.split()[3].getbbox()
if bbox is None:
    sys.exit("no opaque pixels found in the upper region")
x0, y0, x1, _ = bbox
diameter = x1 - x0
print(f"ring: x {x0}..{x1} (diameter {diameter}), top y {y0}")

roundel = src.crop((x0, y0, x1, min(y0 + diameter, h)))
square = Image.new("RGBA", (diameter, diameter), (0, 0, 0, 0))
square.paste(roundel, (0, 0))

# Masking to the circle still leaves the tops of "HUNT" showing through the
# lower arc, because the plate sits IN FRONT of the roundel in the source.
#
# Find where the plate starts by the shape of the silhouette rather than by an
# absolute width: below the circle's midpoint the ring's own opaque span narrows
# monotonically row by row, so the first row that gets suddenly WIDER than the
# one above it is the plate's top edge. (An absolute threshold does not work —
# the plate here is only 4px wider than the ring.) Repaint from there down in
# the ring's own outline colour, which closes the circle as a thicker arc at the
# bottom instead of a row of letter fragments.
alpha = src.split()[3]
plate_top = None
prev = None
for y in range(y0 + diameter // 2, min(y0 + diameter, h)):
    row = alpha.crop((0, y, w, y + 1)).getbbox()
    width = (row[2] - row[0]) if row else 0
    if prev is not None and width > prev + 20:
        plate_top = y
        break
    prev = width

if plate_top is not None:
    ring_rgb = src.getpixel((x0 + diameter // 2, y0 + 3))[:3]
    cut = plate_top - y0
    print(f"plate top at y={plate_top} (row {cut} of the circle); filling with {ring_rgb}")
    patch = Image.new("RGBA", (diameter, diameter - cut), (*ring_rgb, 255))
    square.paste(patch, (0, cut))
else:
    print("no wordmark plate detected below the ring — leaving artwork as-is")

# Circular alpha mask, drawn oversampled and downscaled so the edge is smooth.
SS = 8
mask = Image.new("L", (diameter * SS, diameter * SS), 0)
ImageDraw.Draw(mask).ellipse((0, 0, diameter * SS - 1, diameter * SS - 1), fill=255)
mask = mask.resize((diameter, diameter), Image.LANCZOS)
square.putalpha(Image.composite(square.split()[3], Image.new("L", square.size, 0), mask))


def render(size: int, inset: float, bg: tuple[int, int, int]) -> Image.Image:
    """Flatten the roundel onto an opaque `size` canvas at `inset` of the width."""
    art_px = int(size * inset)
    art = square.resize((art_px, art_px), Image.LANCZOS)
    canvas = Image.new("RGB", (size, size), bg)
    off = (size - art_px) // 2
    # Third arg is the mask — this is what composites the transparent artwork
    # onto the flat background instead of pasting black where alpha was 0.
    canvas.paste(art, (off, off), art)
    return canvas


# 0.78 leaves enough margin that iOS's rounded-rect mask never clips the
# roundel's outer ring.
render(1024, 0.78, BG).save(f"{OUT_DIR}\\icon.png")
# The adaptive icon's foreground gets masked to a circle on Android and loses
# ~33% of its width, so the art has to sit smaller inside its canvas.
render(1024, 0.58, ADAPTIVE_BG).save(f"{OUT_DIR}\\adaptive-icon.png")
render(1024, 0.62, BG).save(f"{OUT_DIR}\\splash-icon.png")
render(48, 0.80, BG).save(f"{OUT_DIR}\\favicon.png")

for name in ("icon.png", "adaptive-icon.png", "splash-icon.png", "favicon.png"):
    im = Image.open(f"{OUT_DIR}\\{name}")
    print(f"{name}: {im.size[0]}x{im.size[1]} mode={im.mode}")
