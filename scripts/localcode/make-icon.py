#!/usr/bin/env python3
"""
Renders the LocalCode app icon (original artwork) without third-party libraries.

    python3 scripts/localcode/make-icon.py out.png [size]   # one PNG
    python3 scripts/localcode/make-icon.py --all            # every platform asset, into resources/localcode/

`--all` writes the Windows icon (.ico), Start menu tiles, installer bitmaps and the Linux icon;
apply-localcode.py copies them over VS Code's.
"""
import math, struct, sys, zlib
from pathlib import Path

def png_bytes(w, h, rgba):
	raw = b''.join(b'\x00' + bytes(rgba[y * w * 4:(y + 1) * w * 4]) for y in range(h))
	chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
	return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

def png(path, w, h, rgba):
	Path(path).parent.mkdir(parents=True, exist_ok=True)
	Path(path).write_bytes(png_bytes(w, h, rgba))

def ico(path, images):
	"""Windows icon with PNG-compressed entries (supported since Vista). images: [(size, rgba)]."""
	payloads = [png_bytes(s, s, rgba) for s, rgba in images]
	offset = 6 + 16 * len(images)
	header = struct.pack('<HHH', 0, 1, len(images))
	entries = b''
	for (s, _), data in zip(images, payloads):
		entries += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(data), offset)
		offset += len(data)
	Path(path).parent.mkdir(parents=True, exist_ok=True)
	Path(path).write_bytes(header + entries + b''.join(payloads))

def bmp(path, w, h, rgb):
	"""24-bit bottom-up BMP, as Inno Setup expects. rgb: w*h*3 bytes, top row first."""
	row = (w * 3 + 3) & ~3
	body = bytearray()
	for y in range(h - 1, -1, -1):
		line = bytearray()
		for x in range(w):
			i = (y * w + x) * 3
			line += bytes((rgb[i + 2], rgb[i + 1], rgb[i]))
		body += line + b'\x00' * (row - w * 3)
	header = b'BM' + struct.pack('<IHHI', 54 + len(body), 0, 0, 54) + struct.pack('<IiiHHIIiiII', 40, w, h, 1, 24, 0, len(body), 3779, 3779, 0, 0)
	Path(path).parent.mkdir(parents=True, exist_ok=True)
	Path(path).write_bytes(header + bytes(body))

def compose(w, h, background, icon, size, left, top):
	"""Paints a size x size RGBA icon onto a w x h RGB background."""
	out = bytearray(bytes(background) * (w * h))
	for y in range(size):
		for x in range(size):
			tx, ty = left + x, top + y
			if 0 <= tx < w and 0 <= ty < h:
				s = (y * size + x) * 4
				a = icon[s + 3] / 255
				d = (ty * w + tx) * 3
				for c in range(3):
					out[d + c] = int(icon[s + c] * a + out[d + c] * (1 - a))
	return out

def clamp(x): return max(0.0, min(1.0, x))

def sd_round_rect(px, py, cx, cy, hw, hh, r):
	qx, qy = abs(px - cx) - hw + r, abs(py - cy) - hh + r
	return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r

def sd_segment(px, py, ax, ay, bx, by):
	pax, pay, bax, bay = px - ax, py - ay, bx - ax, by - ay
	h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay))
	return math.hypot(pax - bax * h, pay - bay * h)

def render(S, margin=0.09):
	out = bytearray(S * S * 4)
	m = S * margin                    # 0.09 suits macOS; Windows and Linux icons fill more of the square
	half = (S - 2 * m) / 2
	for y in range(S):
		for x in range(S):
			px, py = x + 0.5, y + 0.5
			d = sd_round_rect(px, py, S / 2, S / 2, half, half, half * 0.45)
			a_bg = clamp(0.5 - d)
			if a_bg <= 0:
				continue
			t = (py - m) / (2 * half)
			# near-black body with a faint cool top light
			r, g, b = 0.075 + 0.05 * (1 - t), 0.078 + 0.055 * (1 - t), 0.09 + 0.08 * (1 - t)
			# inner border
			edge = clamp(1 - abs(d + S * 0.006) / (S * 0.004)) * 0.35
			r, g, b = r + edge * 0.25, g + edge * 0.28, b + edge * 0.35
			# chevron "<" in an indigo->cyan gradient
			u = S / 1024
			cx, cy = S * 0.44, S * 0.5
			dc = min(sd_segment(px, py, cx + 120 * u, cy - 170 * u, cx - 90 * u, cy),
			         sd_segment(px, py, cx - 90 * u, cy, cx + 120 * u, cy + 170 * u)) - 46 * u
			a_c = clamp(0.5 - dc)
			k = clamp((px - (cx - 140 * u)) / (300 * u))
			cr, cg, cb = 0.39 + 0.0 * k, 0.43 + 0.35 * k, 0.96 - 0.1 * k
			r, g, b = r + (cr - r) * a_c, g + (cg - g) * a_c, b + (cb - b) * a_c
			# four-point spark (local "intelligence")
			sx, sy = S * 0.70, S * 0.31
			dx, dy = abs(px - sx), abs(py - sy)
			star = (dx ** 0.5 + dy ** 0.5) ** 2 - 120 * u
			a_s = clamp(0.5 - star / 2)
			r, g, b = r + (1 - r) * a_s, g + (1 - g) * a_s, b + (1 - b) * a_s
			i = (y * S + x) * 4
			out[i:i + 4] = bytes((int(clamp(r) * 255), int(clamp(g) * 255), int(clamp(b) * 255), int(a_bg * 255)))
	return out

INNO_SMALL = {100: (55, 55), 125: (64, 68), 150: (83, 80), 175: (92, 97), 200: (110, 106), 225: (119, 123), 250: (138, 140)}
INNO_BIG = {100: (164, 314), 125: (192, 386), 150: (246, 459), 175: (273, 556), 200: (328, 604), 225: (355, 700), 250: (410, 797)}
DARK = (0x11, 0x12, 0x17)     # LocalCode Dark chrome
WHITE = (0xff, 0xff, 0xff)

def render_all(root):
	win, linux = root / 'win32', root / 'linux'
	ico(win / 'code.ico', [(s, render(s, 0.02)) for s in (16, 24, 32, 48, 64, 128, 256)])
	for s in (70, 150):
		png(win / f'code_{s}x{s}.png', s, s, render(s, 0.04))
	for scale, (w, h) in INNO_SMALL.items():
		s = int(min(w, h) * 0.86)
		bmp(win / f'inno-small-{scale}.bmp', w, h, compose(w, h, WHITE, render(s, 0.02), s, (w - s) // 2, (h - s) // 2))
	for scale, (w, h) in INNO_BIG.items():
		s = int(w * 0.62)
		bmp(win / f'inno-big-{scale}.bmp', w, h, compose(w, h, DARK, render(s, 0.02), s, (w - s) // 2, int(h * 0.30)))
	png(linux / 'code.png', 1024, 1024, render(1024, 0.04))

if __name__ == '__main__':
	if sys.argv[1:2] == ['--all']:
		render_all(Path(__file__).resolve().parents[2] / 'resources' / 'localcode')
	else:
		size = int(sys.argv[2]) if len(sys.argv) > 2 else 1024
		png(sys.argv[1], size, size, render(size))
