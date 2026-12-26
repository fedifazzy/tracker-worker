#!/usr/bin/env python3
"""Draws the app icon and the menu bar icon. No image library needed.

    python3 app/scripts/make-icons.py

The shapes are an arrow into a tray, drawn with the edge of each shape
smoothed by its distance from the pixel, which is all the anti-aliasing a
flat icon needs.
"""
import math
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, '..', 'assets')


def png(path, width, height, rgba):
    rows = b''.join(b'\x00' + bytes(rgba[y * width * 4:(y + 1) * width * 4]) for y in range(height))

    def chunk(kind, data):
        body = kind + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xFFFFFFFF)

    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)))
        f.write(chunk(b'IDAT', zlib.compress(rows, 9)))
        f.write(chunk(b'IEND', b''))


def rounded_rect(px, py, x0, y0, x1, y1, r):
    """Signed distance: negative inside."""
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hx, hy = (x1 - x0) / 2 - r, (y1 - y0) / 2 - r
    dx, dy = abs(px - cx) - hx, abs(py - cy) - hy
    outside = math.hypot(max(dx, 0), max(dy, 0))
    return outside + min(max(dx, dy), 0) - r


def polygon(px, py, points):
    """Signed distance to a simple polygon: negative inside."""
    d = float('inf')
    inside = False
    n = len(points)
    for i in range(n):
        ax, ay = points[i]
        bx, by = points[(i + 1) % n]
        ex, ey = bx - ax, by - ay
        wx, wy = px - ax, py - ay
        t = max(0.0, min(1.0, (wx * ex + wy * ey) / (ex * ex + ey * ey)))
        d = min(d, math.hypot(wx - ex * t, wy - ey * t))
        if (ay > py) != (by > py) and px < ax + (py - ay) * ex / ey:
            inside = not inside
    return -d if inside else d


def coverage(distance, pixel):
    return max(0.0, min(1.0, 0.5 - distance / pixel))


def glyph(px, py, s):
    """The arrow into the tray, in a box of size s, as a signed distance."""
    shaft_w = 0.16 * s
    head_w = 0.46 * s
    arrow = [
        (0.5 * s - shaft_w / 2, 0.10 * s),
        (0.5 * s + shaft_w / 2, 0.10 * s),
        (0.5 * s + shaft_w / 2, 0.42 * s),
        (0.5 * s + head_w / 2, 0.42 * s),
        (0.5 * s, 0.70 * s),
        (0.5 * s - head_w / 2, 0.42 * s),
        (0.5 * s - shaft_w / 2, 0.42 * s),
    ]
    tray = rounded_rect(px, py, 0.14 * s, 0.78 * s, 0.86 * s, 0.90 * s, 0.06 * s)
    return min(polygon(px, py, arrow), tray)


def menu_bar_icon(size):
    """Black on transparent: macOS tints a template image to fit the menu bar."""
    rgba = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            a = coverage(glyph(x + 0.5, y + 0.5, size), 1.0)
            rgba[(y * size + x) * 4 + 3] = round(a * 255)
    return rgba


def app_icon(size):
    rgba = bytearray(size * size * 4)
    margin = size * 100 / 1024
    radius = size * 185 / 1024
    top, bottom = (0x4F, 0x7C, 0xFF), (0x3B, 0x2B, 0xC8)
    inner = size - 2 * margin
    for y in range(size):
        t = (y - margin) / inner
        bg = [round(a + (b - a) * max(0.0, min(1.0, t))) for a, b in zip(top, bottom)]
        for x in range(size):
            plate = coverage(rounded_rect(x + 0.5, y + 0.5, margin, margin, size - margin, size - margin, radius), 1.0)
            if plate == 0:
                continue
            gx, gy = x + 0.5 - margin - inner * 0.2, y + 0.5 - margin - inner * 0.2
            mark = coverage(glyph(gx, gy, inner * 0.6), 1.0)
            colour = [round(c + (255 - c) * mark) for c in bg]
            i = (y * size + x) * 4
            rgba[i:i + 4] = bytes(colour + [round(plate * 255)])
    return rgba


if __name__ == '__main__':
    os.makedirs(ASSETS, exist_ok=True)
    png(os.path.join(ASSETS, 'trayTemplate.png'), 16, 16, menu_bar_icon(16))
    png(os.path.join(ASSETS, 'trayTemplate@2x.png'), 32, 32, menu_bar_icon(32))
    png(os.path.join(ASSETS, 'icon.png'), 1024, 1024, app_icon(1024))
