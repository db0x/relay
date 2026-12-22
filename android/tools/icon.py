#!/usr/bin/env python3
"""Baut das App-Icon aus android/circle.svg in Android-Vektorgrafiken um.

Farben: Variante "weiss" (weisser Grund, Relay-blauer Ring, kraeftig gruenes Maennchen).
Die Form (rund, Squircle, abgerundetes Quadrat) bestimmt der Launcher; die App
liefert nur Hintergrund (Farbe launcher_bg) und Motiv in der sicheren Zone.

Erzeugt in app/src/main/res/drawable/:
  ic_launcher_foreground.xml  Motiv (108dp, Ring mit Radius TARGET_RADIUS = sicher in jeder Maske)
  ic_launcher_monochrome.xml  einfarbig fuer "Designsymbole" (Augen ausgespart)
  ic_logo.xml                 Motiv auf weissem Kreis, fuer die Anmeldeseite
  ic_notification.xml         einfarbig, formatfuellend, fuer die Statusleiste

Braucht inkscape (rechnet Gruppen-Transformationen in die Pfade ein).
Aufruf (aus android/): python3 tools/icon.py
"""
import pathlib, re, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "circle.svg"
OUT = ROOT / "app" / "src" / "main" / "res" / "drawable"

BG = "#ffffff"                      # auch in res/values/colors.xml (launcher_bg)
COLORS = {"#cccccc": "#d6e4f0",     # Schatten des Rings
          "#0084c8": "#0d6efd",     # Ring
          "#30dd81": "#1fa35c",     # Kopf
          "#2e9551": "#1fa35c"}     # Antennen
RING_CENTER = (32.178, 31.861)      # Mitte des Rings in circle.svg (nach g352)
RING_RADIUS = 22.214
TARGET_RADIUS = 25                  # im 108er-Raster; sichtbar sind mind. 33


def flat_svg():
    s = SRC.read_text()
    g = s[s.index('<g\n     id="g352"'):s.rindex("</svg>")]
    for a, b in COLORS.items():
        g = g.replace(a, b)
    k = TARGET_RADIUS / RING_RADIUS
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108">'
           f'<g transform="translate(54,54) scale({k:.5f}) translate({-RING_CENTER[0]},{-RING_CENTER[1]})">{g}</g></svg>')
    with tempfile.TemporaryDirectory() as d:
        src, dst = pathlib.Path(d, "in.svg"), pathlib.Path(d, "out.svg")
        src.write_text(svg)
        ungroup = ";".join(["select-all:all;selection-ungroup"] * 4)
        subprocess.run(["inkscape", str(src), f"--actions=select-all:all;object-to-path;{ungroup};select-all:all;object-to-path",
                        "--export-plain-svg", f"--export-filename={dst}"], check=True, capture_output=True)
        return dst.read_text()


def paths(svg):
    found, order = {}, []
    for m in re.finditer(r"<path\b[^>]*?/?>", svg, re.S):
        t = m.group(0)
        style = dict(kv.split(":", 1) for kv in re.search(r'style="([^"]*)"', t).group(1).split(";") if kv)
        d = re.sub(r"\s+", " ", re.search(r'\sd="([^"]*)"', t).group(1)).strip()
        pid = re.search(r'id="([^"]*)"', t).group(1)
        found[pid] = (style, d)
        order.append(pid)
    return found, order


def argb(c):
    return "#FF" + c.lstrip("#").upper()


def vpath(style, d):
    alpha = float(style.get("opacity", 1))
    if style.get("fill") == "none":
        return (f'    <path android:pathData="{d}" android:strokeColor="{argb(style["stroke"])}" '
                f'android:strokeWidth="{float(style["stroke-width"]):.3f}" android:strokeLineCap="round" android:strokeAlpha="{alpha}"/>')
    return f'    <path android:pathData="{d}" android:fillColor="{argb(style.get("fill", "#000000"))}" android:fillAlpha="{alpha}"/>'


HEAD = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Erzeugt von tools/icon.py aus circle.svg - nicht von Hand aendern -->\n'


def vector(body, size, viewport):
    return (HEAD + '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
            f'    android:width="{size}dp" android:height="{size}dp" android:viewportWidth="{viewport}" android:viewportHeight="{viewport}">\n'
            + "\n".join(body) + "\n</vector>\n")


def main():
    p, order = paths(flat_svg())
    full = [vpath(*p[i]) for i in order]
    (OUT / "ic_launcher_foreground.xml").write_text(vector(full, 108, 108))

    white = "#FFFFFFFF"
    mono = [f'    <path android:pathData="{p["path452-3"][1]}" android:fillColor="{white}"/>',
            f'    <path android:pathData="{p["path246"][1]} {p["circle250"][1]} {p["circle252"][1]}" '
            f'android:fillColor="{white}" android:fillType="evenOdd"/>']
    mono += [f'    <path android:pathData="{p[a][1]}" android:strokeColor="{white}" android:strokeWidth="3.909" '
             f'android:strokeLineCap="round"/>' for a in ("path240", "path242")]
    (OUT / "ic_launcher_monochrome.xml").write_text(vector(mono, 108, 108))
    r = TARGET_RADIUS + 2                       # Statusleiste: Ring fuellt das Bild
    small = vector([f'  <group android:translateX="{r - 54}" android:translateY="{r - 54}">', *mono, "  </group>"], 24, 2 * r)
    (OUT / "ic_notification.xml").write_text(small)

    r = round(TARGET_RADIUS * 1.35)             # weisser Kreis wie in der Vorschau
    circle = f'    <path android:pathData="M54,{54 - r}a{r},{r} 0,1 1,0 {2 * r}a{r},{r} 0,1 1,0 -{2 * r}z" android:fillColor="{argb(BG)}"/>'
    logo = vector([f'  <group android:translateX="{r - 54}" android:translateY="{r - 54}">', circle, *full, "  </group>"], 96, 2 * r)
    (OUT / "ic_logo.xml").write_text(logo)
    print("ic_launcher_foreground.xml, ic_launcher_monochrome.xml, ic_logo.xml, ic_notification.xml geschrieben")


main()
