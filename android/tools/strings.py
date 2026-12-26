#!/usr/bin/env python3
"""Uebernimmt die Chat-Texte aus Relays Uebersetzungen (backend/public/locales)
in Android-Ressourcen: app/src/main/res/values{,-en,-uk}/strings_relay.xml.

Eine Quelle fuer beide Oberflaechen: wer einen Text in Relay aendert, laesst
dieses Skript laufen. Schluessel "chat.tick.read" -> R.string.chat_tick_read;
{name} -> %1$s, Mehrzahl {'one': ..., 'other': ...} -> <plurals> mit %1$d.
Aufruf (aus android/): python3 tools/strings.py
"""
import json, re, pathlib, ast
from xml.sax.saxutils import escape

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOCALES = ROOT.parent / "backend" / "public" / "locales"
RES = ROOT / "app" / "src" / "main" / "res"
LANGS = {"de": "values", "en": "values-en", "uk": "values-uk"}
PREFIXES = ("chat.", "auth.", "common.", "twofa.", "status.", "emoji.g.")

def android(text, order):
    out = escape(text).replace("\\", "\\\\").replace("'", "\\'").replace('"', '\\"').replace("\n", "\\n")
    if out.startswith("@") or out.startswith("?"):
        out = "\\" + out
    def ph(m):
        name = m.group(1)
        if name not in order:
            order.append(name)
        i = order.index(name) + 1
        return f"%{i}$d" if name == "n" else f"%{i}$s"
    return re.sub(r"\{(\w+)\}", ph, out.replace("%", "%%"))

def main():
    de = json.loads((LOCALES / "de.json").read_text())
    keys = [k for k in de if k.startswith(PREFIXES)]
    def forms_of(v):
        if isinstance(v, dict): return v
        if isinstance(v, str) and v.startswith("{'"): return ast.literal_eval(v)
        return None
    # Ist ein Text in irgendeiner Sprache Mehrzahl, wird er ueberall <plurals>:
    # Android verlangt fuer jede Ressource dieselbe Art in allen Sprachen.
    alle = [json.loads((LOCALES / f"{l}.json").read_text()) for l in LANGS]
    plural = {k for k in keys if any(forms_of(d.get(k)) for d in alle)}
    args = {}  # Reihenfolge der Platzhalter: aus dem Deutschen, gilt fuer alle Sprachen
    for lang, folder in LANGS.items():
        data = json.loads((LOCALES / f"{lang}.json").read_text())
        lines = ['<?xml version="1.0" encoding="utf-8"?>',
                 "<!-- Erzeugt von tools/strings.py aus backend/public/locales - nicht von Hand aendern -->",
                 "<resources>"]
        for k in keys:
            v = data.get(k, de[k])
            name = k.replace(".", "_")
            order = args.setdefault(k, [])
            if k in plural:
                forms = forms_of(v) or {"one": v, "other": v}
                lines.append(f'    <plurals name="{name}">')
                for q, t in forms.items():
                    lines.append(f'        <item quantity="{q}">{android(t, order)}</item>')
                lines.append("    </plurals>")
            else:
                lines.append(f'    <string name="{name}">{android(v, order)}</string>')
        lines.append("</resources>")
        d = RES / folder
        d.mkdir(parents=True, exist_ok=True)
        (d / "strings_relay.xml").write_text("\n".join(lines) + "\n")
        print(f"{folder}/strings_relay.xml: {len(keys)} Texte")

main()
