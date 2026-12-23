# The pen: what a drawing's program may call. It turns each call into shapes in the drawing's own units and prints them;
# engine/shared/pen.mjs scales them, places the labels and draws. Every call takes its values in any usual form, runs line
# by line, and a line that fails costs only itself. pen.mjs (engine/ai) puts __JOB__ in and runs this file in the sandbox.
import ast, difflib, json, math, re
from fractions import Fraction

COLORS = "blue orange green purple grey yellow pink ink muted".split()
COLOR_WORDS = {"red": "pink", "crimson": "pink", "magenta": "pink", "rose": "pink", "cyan": "blue", "teal": "green", "navy": "blue", "skyblue": "blue", "lightblue": "blue", "lime": "green", "darkgreen": "green",
               "gold": "yellow", "amber": "orange", "brown": "orange", "violet": "purple", "indigo": "purple", "gray": "grey", "lightgrey": "grey", "lightgray": "grey", "silver": "grey", "white": "ink", "black": "ink",
               "b": "blue", "r": "pink", "g": "green", "y": "yellow", "k": "ink", "w": "ink", "c": "blue", "m": "purple", "c0": "blue", "c1": "orange", "c2": "green", "c3": "pink", "c4": "purple"}
SIDES = {"above": (0, 1), "top": (0, 1), "up": (0, 1), "north": (0, 1), "n": (0, 1), "below": (0, -1), "bottom": (0, -1), "under": (0, -1), "down": (0, -1), "south": (0, -1), "s": (0, -1), "left": (-1, 0), "west": (-1, 0), "w": (-1, 0),
         "right": (1, 0), "east": (1, 0), "e": (1, 0), "center": (0, 0), "centre": (0, 0), "middle": (0, 0), "inside": (0, 0), "ne": (1, 1), "nw": (-1, 1), "se": (1, -1), "sw": (-1, -1)}
STYLE = {"label": ("label", "text", "name", "caption"), "color": ("color", "colour", "c", "col", "stroke", "edgecolor", "ec"), "side": ("side", "label_side", "pos", "loc", "position", "label_pos", "where"),
         "when": ("when", "at", "say", "reveal", "cue", "on"), "width": ("width", "lw", "linewidth", "thickness", "weight"), "dashed": ("dashed", "dash", "ls", "linestyle", "style", "dotted"),
         "fill": ("fill", "filled", "facecolor", "fc", "shade", "shaded"), "faint": ("faint", "alpha", "opacity"), "arrow": ("arrow", "arrows", "arrowhead", "direction", "both", "double")}


def num(v):
    if isinstance(v, str): v = Fraction(v.strip()) if "/" in v else v
    if hasattr(v, "evalf"): v = v.evalf()
    f = float(v)
    if not math.isfinite(f): raise ValueError("a number that is not finite")
    return f


def is_num(v):
    if isinstance(v, (bool, str)) or v is None: return False
    try: num(v); return True
    except Exception: return False


def color_of(v):
    s = str(v).strip().lower()
    if s.startswith("tab:"): s = s[4:]
    if s in COLORS: return s
    if s in COLOR_WORDS: return COLOR_WORDS[s]
    if len(s) == 7 and s[0] == "#":
        import colorsys
        h, l, sat = colorsys.rgb_to_hls(*(int(s[i:i + 2], 16) / 255 for i in (1, 3, 5)))
        if sat < 0.2: return "ink" if l > 0.8 or l < 0.2 else "grey"
        return min((abs((h * 360 - at + 180) % 360 - 180), c) for c, at in (("pink", 345), ("orange", 30), ("yellow", 50), ("green", 150), ("blue", 205), ("purple", 275)))[1]
    return next((c for w in s.replace("_", " ").replace("-", " ").split() for c in [w if w in COLORS else COLOR_WORDS.get(w) if len(w) > 2 else None] if c), None)


class P(tuple):
    """A point: what every call gives back, so one shape can be drawn from another."""
    def _of(s, f, o): return P(f(a, b) for a, b in zip(s, o if isinstance(o, (tuple, list)) or hasattr(o, "__len__") else [o] * len(s)))
    def __add__(s, o): return s._of(lambda a, b: a + num(b), o)
    __radd__ = __add__
    def __sub__(s, o): return s._of(lambda a, b: a - num(b), o)
    def __mul__(s, k): return s._of(lambda a, b: a * num(b), k)
    __rmul__ = __mul__
    def __truediv__(s, k): return s._of(lambda a, b: a / num(b), k)
    def __neg__(s): return P(-a for a in s)
    x = property(lambda s: s[0]); y = property(lambda s: s[1]); z = property(lambda s: s[2] if len(s) > 2 else 0.0)


def pt(p):
    if isinstance(p, P): return p
    if isinstance(p, complex): return P((p.real, p.imag))
    if isinstance(p, dict): p = [p[k] for k in "xyz" if k in p]
    if is_num(p): return P((num(p), 0.0))
    if hasattr(p, "tolist"): p = p.tolist()
    v = [num(x[0]) if hasattr(x, "__len__") and not isinstance(x, str) and len(x) == 1 else num(x) for x in p]
    if not 2 <= len(v) <= 3: raise ValueError(f"a point has 2 or 3 numbers, not {len(v)}")
    return P(v)


def is_pt(p):
    try: return not is_num(p) and bool(pt(p))
    except Exception: return False


def pts(args):
    """The points among a call's arguments: points, one list of them, flat numbers, or xs and ys."""
    args = [a.tolist() if hasattr(a, "tolist") else list(a) if isinstance(a, (range, zip, map)) or hasattr(a, "__next__") else a for a in args]
    if args and all(is_num(a) for a in args):
        n = 3 if len(args) % 2 and len(args) % 3 == 0 else 2
        return [pt(args[i:i + n]) for i in range(0, len(args) - n + 1, n)]
    if len(args) == 2 and all(isinstance(a, (list, tuple)) and len(a) > 3 and all(is_num(x) for x in a) for a in args): return [pt(x) for x in zip(*args)]
    if len(args) == 1 and not is_pt(args[0]) or (len(args) == 1 and len(args[0]) and is_pt(args[0][0])): return [pt(p) for p in args[0]]
    return [pt(p) for p in args]


# ── What has been drawn ───────────────────────────────────────────────────────────────────────
panels, ids = [], set()


def new_panel(title=""): panels.append({"title": str(title or ""), "axes": None, "view": None, "cam": (30.0, 20.0), "equal": None, "calls": [], "free": [], "is3d": False})


def here():
    if not panels: new_panel()
    return panels[-1]


def style(kw, args=(), color="ink"):
    """The style of a call from its keywords and the words among its arguments; gives back what else was passed."""
    words = [a for a in args if isinstance(a, str)]
    got = {}
    for key, names in STYLE.items():
        for n in names:
            if kw.get(n) is not None and key not in got and not (n in ("at", "on") and not isinstance(kw[n], str)): got[key] = kw[n]
    for w in words:
        if "color" not in got and color_of(w) and (w.lower() in COLORS or w.lower() in COLOR_WORDS and len(w) > 2): got["color"] = w
        elif "label" not in got: got["label"] = w
        elif "color" not in got and color_of(w): got["color"] = w
    s = {"color": color_of(got.get("color", color)) or color, "label": words_of(str(got.get("label") or ""))}
    side = got.get("side")
    if isinstance(side, str):
        ws = [SIDES[w] for w in side.lower().replace("-", " ").replace("_", " ").split() if w in SIDES]
        if ws: s["side"] = [max(-1, min(1, sum(w[i] for w in ws))) for i in (0, 1)]
    elif is_num(side) and 0 <= num(side) <= 1: s["t"] = num(side)
    if isinstance(got.get("when"), str) and got["when"].strip(): s["when"] = got["when"].strip()
    w = got.get("width")
    if isinstance(w, str): s["w"] = {"thin": 0.6, "thick": 1.6, "bold": 1.6}.get(w.lower(), 1)
    elif is_num(w): s["w"] = max(0.5, min(2.0, num(w) / 2 if num(w) > 1 else num(w)))
    d = got.get("dashed")
    if d is True or isinstance(d, str) and d.strip().lower() in ("--", ":", "-.", "dashed", "dotted", "dash", "dot"): s["dash"] = True
    f = got.get("fill")
    if f: s["fill"] = (color_of(f) if isinstance(f, str) else None) or s["color"]
    if got.get("faint") is True or is_num(got.get("faint")) and num(got["faint"]) < 0.5: s["faint"] = True
    a = got.get("arrow")
    if a: s["arrow"] = "both" if kw.get("both") or kw.get("double") or a in ("both", "<->") else a if a in ("end", "mid", "start") else True
    if kw.get("id"): s["id"] = str(kw["id"])
    return s


ESCAPES = {"\x0c": "\\f", "\t": "\\t", "\x08": "\\b", "\r": "\\r", "\x07": "\\a", "\x0b": "\\v"}
def words_of(s):
    """A label as it was meant: Python reads "\\frac" in a plain string as a control character and "rac"."""
    for bad, good in ESCAPES.items(): s = s.replace(bad, good)
    return s.replace("\nabla", "\\nabla").replace("\neq", "\\neq").replace("\n", " ").strip()


def rest(args): return [a for a in args if not isinstance(a, str)]


def add(kind, s, make, loose=False):
    """Files one shape. make(proj, size) gives its outlines once the drawing's extent is known; `loose` ones do not set it."""
    base = "".join(ch if ch.isalnum() else "_" for ch in (s.get("id") or s["label"] or kind)).strip("_") or kind
    if not base[0].isalpha(): base = kind + "_" + base
    base = base[:24].rstrip("_")
    name, n = base, 2
    while name in ids or name in ("axes",): name, n = f"{base}{n}", n + 1
    ids.add(name)
    here()["calls"].append(({**s, "id": name, "kind": kind}, make, loose))


def path(points, **more): return {"k": "path", "pts": points, **more}


def flat(points):
    if any(len(p) == 3 for p in points): here()["is3d"] = True
    return points


# ── The calls ─────────────────────────────────────────────────────────────────────────────────
class Nothing:
    def __enter__(s): return s
    def __exit__(s, *a): return False


def panel(*a, **kw):
    title = next((x for x in a if isinstance(x, str)), kw.get("title", ""))
    if panels and not panels[-1]["calls"] and not panels[-1]["axes"]: panels[-1]["title"] = title
    else: new_panel(title)
    return Nothing()


def view(*a, **kw):
    v = [num(x) for y in a for x in (y if hasattr(y, "__len__") else [y])]
    if len(v) == 4: here()["view"] = [min(v[:2]), max(v[:2]), min(v[2:]), max(v[2:])]
    for k, i in (("x", 0), ("y", 2)):
        lim = kw.get(k) or kw.get(k + "lim")
        if lim is not None: set_lim(i, lim)


def set_lim(i, *lim):
    a, b = (lim[0] if len(lim) == 1 else lim)[:2]
    v = here()["view"] or [None] * 4
    v[i], v[i + 1] = min(num(a), num(b)), max(num(a), num(b))
    here()["view"] = v


def camera(azim=30, elev=20, *_, **kw): here()["cam"] = (num(kw.get("azimuth", azim)), num(kw.get("elevation", elev)))


def axes(*a, **kw):
    words = [x for x in a if isinstance(x, str)]
    names = [kw.get(k + "label", kw.get(k + "_label", kw.get(k))) for k in "xyz"]
    ax = {k: str(names[i] if isinstance(names[i], str) else words[i] if i < len(words) else "") for i, k in enumerate("xyz")}
    for i, k in ((0, "x"), (2, "y")):
        lim = kw.get(k + "lim") or kw.get(k + "range") or (kw.get(k) if isinstance(kw.get(k), (tuple, list)) else None)
        if lim is not None: set_lim(i, lim)
    lims = [x for x in a if isinstance(x, (tuple, list)) and len(x) == 2]
    for i, lim in zip((0, 2), lims): set_lim(i, lim)
    ticks = kw.get("ticks", kw.get("numbers", True))
    for k in "xy":
        t = kw.get(k + "ticks", kw.get(k + "_ticks"))
        if t is None and isinstance(ticks, dict) and k in ticks: t = ticks[k]
        if isinstance(t, dict): ax[k + "t"] = [[num(v), str(s)] for v, s in t.items()]
        elif t is False or (isinstance(t, (list, tuple)) and not len(t)): ax[k + "t"] = []
        elif isinstance(t, (list, tuple)) or hasattr(t, "tolist"): ax[k + "t"] = [[num(v[0]), str(v[1])] if isinstance(v, (tuple, list)) else [num(v), None] for v in t]
        elif not ticks: ax[k + "t"] = []
    if kw.get("grid"): ax["grid"] = True
    if kw.get("equal") is not None or kw.get("aspect") is not None: here()["equal"] = bool(kw.get("equal", kw.get("aspect") in ("equal", 1)))
    if ax["z"]: here()["is3d"] = True
    here()["axes"] = ax


def point(*a, **kw):
    s, many = style(kw, a), pts(rest(a) or [kw.get("p", kw.get("at", (0, 0)))])
    hollow = kw.get("hollow", kw.get("open", False)) or s.get("fill") is None and kw.get("fill") is False
    for i, p in enumerate(flat(many)):
        add("point", {**s, "label": s["label"] if i == 0 else ""}, lambda q, S, p=p: [{"k": "dot", "p": q(p), "hollow": bool(hollow)}])
    return many[0]


def line(*a, **kw):
    s, ps = style(kw, a), flat(pts(rest(a)))
    if len(ps) < 2: raise ValueError("a line needs two points")
    if s.get("arrow") and s["arrow"] is True: s["arrow"] = "end"
    add("line", s, lambda q, S: [path([q(p) for p in ps], closed=bool(s.get("fill")) and len(ps) > 2)])
    return P(sum(x) / 2 for x in zip(ps[0], ps[-1]))


def level(i, *a, **kw):
    s, nums = style({"dashed": True, "color": "muted", **kw}, a, "muted"), rest(a)
    v = num(nums[0])
    add("line", {**s, "level": i}, lambda q, S: [{"k": "level", "axis": i, "v": v}], True)
    here()["free"].append((v, None) if i == 0 else (None, v))


def arrow(*a, **kw):
    s, ps = style(kw, a), flat(pts(rest(a)))
    if len(ps) == 1: ps = [P([0.0] * len(ps[0])), ps[0]]
    s["arrow"] = "both" if s.get("arrow") == "both" else "end"
    add("arrow", s, lambda q, S: [path([q(p) for p in ps])])
    return ps[-1]


def vector(at, v=None, *a, **kw):
    if v is None or isinstance(v, str): at, v, a = (0,) * len(pt(at)), at, ((v,) if v else ()) + a
    p, d, k = pt(at), pt(v), num(kw.pop("scale", 1))
    d = P(list(d) + [0.0] * (len(p) - len(d))); p = P(list(p) + [0.0] * (len(d) - len(p)))
    return arrow(p, p + d * k, *a, **kw)


def round_line(c, a0, a1, rx, ry=None):
    ry, n = rx if ry is None else ry, max(12, int(abs(a1 - a0) / 5))
    return [P((c[0] + rx * math.cos(math.radians(a0 + (a1 - a0) * i / n)), c[1] + ry * math.sin(math.radians(a0 + (a1 - a0) * i / n)))) for i in range(n + 1)]


def circle(c=(0, 0), r=1, *a, **kw):
    if is_num(c) and is_num(r) and a and is_num(a[0]): c, r, a = (c, r), a[0], a[1:]
    if isinstance(r, str): r, a = 1, (r,) + a
    s, c, r = style(kw, a), pt(c), abs(num(kw.get("radius", r)))
    if len(c) == 3: return ring(c, r, *a, **kw)
    here()["equal"] = here()["equal"] is not False
    solid = here()
    add("circle", s, lambda q, S: [path([q(p) for p in round_line(c, 0, 360, r)], closed=True)] if solid["is3d"] else [{"k": "circle", "c": q(c), "r": r}])
    return c


def ellipse(c=(0, 0), rx=2, ry=1, *a, **kw):
    s, c, rx, ry = style(kw, a), pt(c), num(rx), num(ry)
    add("ellipse", s, lambda q, S: [path([q(p) for p in round_line(c, 0, 360, rx, ry)], closed=True)])
    return c


def arc(c, r, start=0, end=180, *a, **kw):
    s, c, r, start, end = style(kw, a), pt(c), num(r), num(kw.get("a0", start)), num(kw.get("a1", end))
    if s.get("arrow") is True: s["arrow"] = "end"
    here()["equal"] = here()["equal"] is not False
    add("arc", s, lambda q, S: [path([q(p) for p in round_line(c, start, end, r)])])
    return P((c[0] + r * math.cos(math.radians((start + end) / 2)), c[1] + r * math.sin(math.radians((start + end) / 2))))


def corner(name, v, a, b, words, kw):
    s, v = style(kw, words, "yellow"), pt(v)
    if len(v) == 3 or not (is_num(a) or len(pt(a)) == 2): return corner3(name, s, v, pt(a), pt(b))
    a0, a1 = (num(x) if is_num(x) else math.degrees(math.atan2(pt(x)[1] - v[1], pt(x)[0] - v[0])) for x in (a, b))
    if not (is_num(a) and is_num(b)): a1 = a0 + (a1 - a0 + 180) % 360 - 180
    r, reach = kw.get("r", kw.get("radius", kw.get("size"))), min([math.dist(v, pt(x)) for x in (a, b) if not is_num(x)] or [1e9])
    here()["equal"] = here()["equal"] is not False
    def make(q, S):
        R = num(r) if r is not None else min(0.11 * S, 0.45 * reach)
        if name == "right": u, w, k = round_line(v, a0, a0, 1)[0] - v, round_line(v, a1, a1, 1)[0] - v, min(0.05 * S, R); return [path([q(v + u * k), q(v + (u + w) * k), q(v + w * k)])]
        return [path([q(p) for p in round_line(v, a0, a1, R)])]
    add("angle", {"w": 0.8, **s}, make, True)
    return v


def corner3(name, s, v, a, b):
    v, a, b = (P(list(p) + [0.0] * (3 - len(p))) for p in (v, a, b)); here()["is3d"] = True
    u, w = (d / (math.hypot(*d) or 1) for d in (a - v, b - v))
    def make(q, S):
        R = (0.05 if name == "right" else 0.13) * S
        if name == "right": return [path([q(v + u * R), q(v + (u + w) * R), q(v + w * R)])]
        out = []
        for i in range(17):
            d = u * (1 - i / 16) + w * (i / 16); out.append(q(v + d * (R / (math.hypot(*d) or 1))))
        return [path(out)]
    add("angle", {"w": 0.8, **s}, make, True)


def angle(v, a=0, b=90, *words, **kw): return corner("angle", v, a, b, words, kw)
def right_angle(v, a=0, b=90, *words, **kw): return corner("right", v, a, b, words, kw)


def closed(kind, ps, words, kw):
    s, ps = style(kw, words), flat(ps)
    add(kind, s, lambda q, S: [path([q(p) for p in ps], closed=True)])
    return P(sum(x) / len(ps) for x in zip(*ps))


def polygon(*a, **kw): return closed("polygon", pts(rest(a)), a, kw)


def rect(a, *more, **kw):
    n, a = rest(more), pt(a)
    if len(n) == 1 and is_pt(n[0]): b = pt(n[0])
    else: w, h = (num(kw[k]) if is_num(kw.get(k)) else num(n[i]) if len(n) > i else 1.0 for i, k in enumerate(("w", "h"))); b = a + (w, h)
    kw = {k: v for k, v in kw.items() if k not in ("w", "h")}
    return closed("rect", [a, P((b[0], a[1])), b, P((a[0], b[1]))], more, kw)


def fn_of(f):
    if callable(f): return f
    if isinstance(f, str) or hasattr(f, "free_symbols"):
        code = compile(str(f).replace("^", "**"), "f", "eval")
        return lambda x: eval(code, {**ns, "x": x, "t": x})
    raise ValueError("a curve needs a function")


def span(more, kw, keys=("a", "b")):
    n = [x for y in rest(more) for x in (y if hasattr(y, "__len__") else [y])]
    dom = kw.get("domain", kw.get("range", kw.get("t", kw.get("x"))))
    if dom is not None and hasattr(dom, "__len__"): n = list(dom)
    n = [num(x) for x in n[:2]]
    if len(n) == 1: n = [0.0, n[0]]
    return n or None


def runs_of(f, a, b, n=240):
    """The points of a curve, in runs broken where it has no value or jumps."""
    runs, run = [], []
    for i in range(n + 1):
        t = a + (b - a) * i / n
        try: v = f(t); p = P((t, num(v))) if is_num(v) else pt(v)
        except (ArithmeticError, ValueError, TypeError): p = None
        if p is None: runs.append(run); run = []
        else: run.append(p)
    runs = [r for r in [*runs, run] if len(r) > 1]
    if not runs: raise ValueError(f"the curve has no value between {a:g} and {b:g}")
    ys = sorted(p[1] for r in runs for p in r)
    lo, hi = ys[len(ys) // 20], ys[-1 - len(ys) // 20]
    if len(runs[0][0]) == 2 and hi > lo and ys[-1] - ys[0] > 12 * (hi - lo):  # a pole: what runs off to infinity is cut
        keep = lambda p: lo - 0.6 * (hi - lo) <= p[1] <= hi + 0.6 * (hi - lo)
        cut = []
        for r in runs:
            run = []
            for p in r:
                if keep(p): run.append(p)
                else: cut.append(run); run = []
            cut.append(run)
        runs = [r for r in cut if len(r) > 1] or runs
    return runs


def curve(f, *more, **kw):
    s = style({k: v for k, v in kw.items() if k not in ("t", "x")}, more)
    if s.get("arrow") is True: s["arrow"] = "mid"
    if isinstance(f, (list, tuple)) or hasattr(f, "tolist"): runs = [pts([f, *[m for m in more if not isinstance(m, str)]])]
    else:
        ab = span(more, kw) or (here()["view"] or [None, None])[:2]
        runs = runs_of(fn_of(f), *(ab if None not in ab else (-5.0, 5.0)))
    for r in runs: flat(r)
    add("curve", s, lambda q, S: [path([q(p) for p in r], smooth=True) for r in runs])
    return runs[-1][-1]


def area(f, *more, **kw):
    s = style(kw, more, "blue"); s["fill"] = s["color"]
    g = kw.get("g", kw.get("base", kw.get("under", 0)))
    if isinstance(f, (list, tuple)) or hasattr(f, "tolist"):
        seqs = [list(m) for m in more if hasattr(m, "__len__") and not isinstance(m, str)]
        xs, top, low = list(f), seqs[0], seqs[1] if len(seqs) > 1 else [0] * len(list(f))
        ps = [pt(p) for p in zip(xs, top)] + [pt(p) for p in list(zip(xs, low))[::-1]]
    else:
        fs = [m for m in more if callable(m)]
        a, b = span([m for m in more if not callable(m)], kw) or (here()["view"] or [0.0, 1.0])[:2]
        g = fs[0] if fs else g; low = fn_of(g) if callable(g) or isinstance(g, str) else (lambda x, g=num(g): g)
        ps = [p for r in runs_of(fn_of(f), a, b, 120) for p in r]; ps += [P((p[0], num(low(p[0])))) for p in ps[::-1]]
    add("area", s, lambda q, S: [path([q(p) for p in flat(ps)], closed=True, bare=True)])


def field(F, *more, **kw):
    """Arrows of a vector field over the drawing, or at the points given."""
    s, spots = style(kw, more, "blue"), kw.get("at") if not isinstance(kw.get("at"), str) else None
    spots = spots or next((m for m in more if hasattr(m, "__len__") and not isinstance(m, str) and len(m) and is_pt(m[0])), None)
    n = int(num(kw.get("n", 7)))
    if spots is not None:
        spots = flat([pt(p) for p in spots]); here()["free"].extend(spots)
    def make(q, S):
        x0, x1, y0, y1 = q.box
        step = max((x1 - x0) / n, (y1 - y0) / n)
        nx, ny = max(2, int((x1 - x0) / step + 0.5)), max(2, int((y1 - y0) / step + 0.5))
        at = spots or [P((x0 + (x1 - x0) * (i + 0.5) / nx, y0 + (y1 - y0) * (j + 0.5) / ny)) for i in range(nx) for j in range(ny)]
        vs = []
        for p in at:
            try: v = pt(F(*p) if F.__code__.co_argcount != 1 else F(p))
            except (ArithmeticError, ValueError): continue
            vs.append((p, v, math.hypot(*v)))
        top = max([m for *_, m in vs] or [0])
        if not top: return []
        longest, out = 0.8 * (step if spots is None else S * num(kw.get("scale", 0.16))), []
        for p, v, m in vs:
            if m < 1e-9 * top: continue
            u = v * (longest * max(0.3, (m / top) ** 0.5) / m)
            out.append(path([q(p - u * 0.5), q(p + u * 0.5)] if spots is None else [q(p), q(p + u)], arrow="end", w=0.7))
        return out
    add("field", s, make, True if spots is not None else "all")


def text(p, *words, **kw):
    if isinstance(p, str): p, words = words[0], (p, *words[1:])
    if is_num(p) and words and is_num(words[0]): p, words = (p, words[0]), words[1:]
    s, p = style(kw, words), flat([pt(p)])[0]
    s["label"] = s["label"] or next((w for w in words if isinstance(w, str)), "")
    here()["free"].append(p)
    add("text", s, lambda q, S: [{"k": "text", "p": q(p)}], True)
    return p


def dim(a, b, *words, **kw):
    s, (a, b) = style(kw, words, "muted"), flat([pt(a), pt(b)])
    off = num(kw.get("offset", 0))
    if off and len(a) == 2:
        d = b - a; L = math.hypot(*d) or 1; shift = P((-d[1] / L * off, d[0] / L * off)); a, b = a + shift, b + shift
    s["arrow"] = "both"
    add("dim", {"w": 0.6, **s}, lambda q, S: [path([q(a), q(b)])])


def page(sign, a, kw):
    s, many = style(kw, a, "blue"), pts(rest(a))
    add(sign, s, lambda q, S: [{"k": sign, "p": q(p)} for p in many]); here()["free"].extend(many)
    return many[0]


def into(*a, **kw): return page("into", a, kw)
def out(*a, **kw): return page("out", a, kw)


# ── Solid shapes ──────────────────────────────────────────────────────────────────────────────
def three(p): p = pt(p); here()["is3d"] = True; return P(list(p) + [0.0] * (3 - len(p)))


def cross3(a, b): return P((a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]))
def unit3(v): return v / (math.hypot(*v) or 1)


def around(c, r, n, count=72):
    n = unit3(n); u = unit3(cross3(n, P((0, 0, 1)) if abs(n[2]) < 0.9 else P((1, 0, 0)))); w = cross3(n, u)
    return [c + u * (r * math.cos(2 * math.pi * i / count)) + w * (r * math.sin(2 * math.pi * i / count)) for i in range(count + 1)]


def halves(q, c, ps):
    """A ring's near side in full and its far side dashed."""
    out, run, near = [], [], None
    for p in ps:
        now = sum(a * b for a, b in zip(p - c, q.toward)) >= -1e-9
        if near is not None and now != near: run.append(q(p)); out.append(path(run, dash=not near, w=1 if near else 0.6)); run = []
        run.append(q(p)); near = now
    if len(run) > 1: out.append(path(run, dash=not near, w=1 if near else 0.6))
    return out


def ring(c=(0, 0, 0), r=1, *a, **kw):
    s, c, r = style(kw, a), three(c), num(r)
    n = kw.get("normal", next((x for x in rest(a) if is_pt(x)), (0, 0, 1)))
    if isinstance(n, str): n = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}.get(n.strip().lower()[:1], (0, 0, 1))
    if s.get("arrow") is True: s["arrow"] = "mid"
    ps = around(c, r, three(n))
    add("ring", s, lambda q, S: [path([q(p) for p in ps], closed=not s.get("arrow"), smooth=True)])
    return c


def sphere(c=(0, 0, 0), r=1, *a, **kw):
    if isinstance(r, str): r, a = 1, (r,) + a
    s, c, r = style(kw, a), three(c), num(kw.get("radius", r))
    add("sphere", {"fill": s["color"], **s} if kw.get("fill") is not False else s, lambda q, S: [{"k": "circle", "c": q(c), "r": r}, *[{**p, "w": 0.6, "bare": True} for p in halves(q, c, around(c, r, P((0, 0, 1))))]])
    return c


def cylinder(a=(0, 0, 0), b=(0, 0, 1), r=0.5, *words, **kw):
    s, a, b, r = style(kw, words), three(a), three(b), num(kw.get("radius", r))
    def make(q, S):
        ax = unit3(b - a); side = cross3(ax, P(q.toward)); L = math.hypot(*side)
        ends = [around(a, r, ax), around(b, r, ax)]
        if L < 1e-6: return [path([q(p) for p in ends[1]], closed=True)]
        side = side * (r / L)
        near = 1 if sum(x * y for x, y in zip(ax, q.toward)) >= 0 else 0
        body = [q(a + side), q(b + side), q(b - side), q(a - side)]
        return [path(body, closed=True, bare=True, hidden=True), path(body[:2]), path(body[2:]), *halves(q, (a, b)[1 - near], ends[1 - near]), path([q(p) for p in ends[near]], closed=True)]
    add("cylinder", {"fill": s["color"], **s} if kw.get("fill") is not False else s, make)
    return (a + b) / 2


def plane(c=(0, 0, 0), u=(1, 0, 0), v=(0, 1, 0), *words, **kw):
    c, u, v = three(c), three(u), three(v)
    return closed("plane", [c - u - v, c + u - v, c + u + v, c - u + v], words, {"fill": True, "color": "grey", **kw})


def cuboid(a=(0, 0, 0), b=(1, 1, 1), *words, **kw):
    s, a, b = style(kw, words), three(a), three(b)
    def make(q, S):
        at = lambda i: P(b[k] if i >> k & 1 else a[k] for k in range(3))
        far = min(range(8), key=lambda i: sum(x * y for x, y in zip(at(i), q.toward)))
        return [path([q(at(i)), q(at(i | 1 << k))], **({"dash": True, "w": 0.6} if far in (i, i | 1 << k) else {})) for i in range(8) for k in range(3) if not i >> k & 1]
    add("box", s, make)
    return (a + b) / 2


# ── Between two points: coils and circuit symbols, at one size over the whole drawing ─────────
def between(kind, a, b, words, kw):
    s, (a, b) = style(kw, words), flat([pt(a), pt(b)])
    turns = int(num(kw.get("turns", kw.get("coils", kw.get("n", 8 if kind == "spring" else 4)))))
    def make(q, S):
        A, B = P(q(a)), P(q(b)); d = B - A; L = math.hypot(*d) or 1; u = d / L; n = P((-u[1], u[0])); k = min(0.055 * S, 0.3 * L)
        at = lambda x, y=0.0: (A + B) / 2 + u * (x * k) + n * (y * k)
        return [*symbol(A, B, L, u, n, k, at), {"k": "span", "pts": [A, B], "half": (0.95 if kind in ("capacitor", "battery") else 0.8) * k}]
    def symbol(A, B, L, u, n, k, at):
        def two(x): return [path([A, at(-x)]), path([at(x), B])]
        if kind == "spring":
            lead = min(0.12 * L, k); m = turns * 24; amp = 0.55 * k; body = L - 2 * lead
            return [path([A, *[A + u * (lead + body * i / m) + n * (amp * math.sin(2 * math.pi * turns * i / m)) for i in range(m + 1)], B], smooth=True)]
        if kind == "resistor": return [path([A, at(-1.5), *[at(-1.5 + 3 * (i + 0.5) / 6, 0.55 * (-1) ** i) for i in range(6)], at(1.5), B])]
        if kind == "inductor": return [path([A, at(-1.6), *[at(-1.6 + 3.2 * (i + (1 - math.cos(math.pi * j / 10)) / 2) / turns, 0.62 * math.sin(math.pi * j / 10)) for i in range(turns) for j in range(11)], at(1.6), B], smooth=True)]
        if kind == "capacitor": return [*two(0.28), path([at(-0.28, -0.95), at(-0.28, 0.95)], w=1.3), path([at(0.28, -0.95), at(0.28, 0.95)], w=1.3)]
        if kind == "battery": return [*two(0.24), path([at(-0.24, -0.5), at(-0.24, 0.5)], w=1.6), path([at(0.24, -1), at(0.24, 1)]), {"k": "sign", "p": at(0.85, 0.75), "s": "+"}, {"k": "sign", "p": at(-0.85, 0.75), "s": "−"}]
        if kind == "switch": return [path([A, at(-0.9)]), path([at(0.9), B]), path([at(-0.9), at(0.75, 0.75)]), {"k": "dot", "p": at(-0.9), "small": True}, {"k": "dot", "p": at(0.9), "small": True}]
        if kind == "diode": return [*two(0.6), path([at(-0.6, 0.6), at(-0.6, -0.6), at(0.6)], closed=True), path([at(0.6, 0.6), at(0.6, -0.6)])]
        round_ = [*two(0.8), {"k": "circle", "c": list((A + B) / 2), "r": 0.8 * k}]
        if kind == "lamp": h = 0.8 * math.sqrt(0.5); return [*round_, path([at(-h, -h), at(h, h)]), path([at(-h, h), at(h, -h)])]
        if kind == "source": return [*round_, path([at(-0.45 + 0.9 * i / 20, 0.3 * math.sin(2 * math.pi * i / 20)) for i in range(21)], smooth=True)] if kw.get("ac", True) else [*round_, {"k": "sign", "p": at(0.35), "s": "+"}, {"k": "sign", "p": at(-0.35), "s": "−"}]
        return [*round_, {"k": "sign", "p": list((A + B) / 2), "s": str(kw.get("letter", kind[0].upper()))}]
    add(kind, s, make)
    return (a + b) / 2


def maker(kind): return lambda a, b, *words, **kw: between(kind, a, b, words, kw)


def ground(p, *words, **kw):
    s, p = style(kw, words), pt(p)
    def make(q, S):
        k, o = 0.045 * S, P(q(p))
        return [path([o, o + (0, -0.7 * k)]), *[path([o + (-w * k, y * k), o + (w * k, y * k)]) for w, y in ((0.9, -0.7), (0.55, -1.05), (0.2, -1.4))]]
    add("ground", s, make)
    return p


def wall(a, b, *words, **kw):
    s, a, b = style(kw, words, "grey"), pt(a), pt(b)
    def make(q, S):
        A, B = P(q(a)), P(q(b)); d = B - A; L = math.hypot(*d) or 1; u = d / L; n = P((u[1], -u[0])); k = 0.028 * S; m = max(3, int(L / k))
        return [path([A, B]), *[path([A + u * (L * i / m), A + u * (L * i / m - k * 0.8) + n * k], w=0.5) for i in range(1, m + 1)]]
    add("wall", s, make)


API = {"panel": panel, "view": view, "camera": camera, "axes": axes, "point": point, "line": line, "arrow": arrow, "vector": vector, "circle": circle, "ellipse": ellipse, "arc": arc, "angle": angle, "right_angle": right_angle,
       "polygon": polygon, "rect": rect, "curve": curve, "area": area, "field": field, "text": text, "dim": dim, "into": into, "out": out, "sphere": sphere, "cylinder": cylinder, "ring": ring, "plane": plane, "cuboid": cuboid,
       "ground": ground, "wall": wall, "vline": lambda *a, **kw: level(0, *a, **kw), "hline": lambda *a, **kw: level(1, *a, **kw),
       **{k: maker(k) for k in "resistor capacitor inductor battery source switch diode lamp spring ammeter voltmeter motor".split()}}
ALIASES = {"subplot": "panel", "figure": "panel", "window": "view", "axis": "axes", "grid": "axes", "dot": "point", "points": "point", "scatter": "point", "node": "point", "segment": "line", "polyline": "line", "path": "line", "wire": "line", "vec": "vector", "force": "vector",
           "triangle": "polygon", "quad": "polygon", "rectangle": "rect", "block": "rect", "square": "rect", "mass": "rect", "plot": "curve", "function": "curve", "parametric": "curve", "graph": "curve", "fill_between": "area", "shade": "area", "region": "area", "vector_field": "field", "quiver": "field",
           "label": "text", "annotate": "text", "note": "text", "title": "text", "brace": "dim", "measure": "dim", "dimension": "dim", "length": "dim", "cross": "into", "into_page": "into", "out_of_page": "out", "loop": "ring", "disc": "ring", "disk": "ring", "box": "cuboid", "cube": "cuboid", "ball": "sphere",
           "coil": "spring", "solenoid": "spring", "cell": "battery", "bulb": "lamp", "right_angle_mark": "right_angle", "axvline": "vline", "axhline": "hline", "hatch": "wall", "surface": "plane"}


class Both(float):
    """A lesson's number that has the name of a call: it is both."""
    def __call__(self, *a, **kw): return self.call(*a, **kw)


class Pen:
    """plt.plot, ax.arrow, pen.circle…: the same calls under any object's name."""
    def __getattr__(self, name): return ns["set_xlim"] if name == "xlim" else ns["set_ylim"] if name == "ylim" else ns.get(name) if callable(ns.get(name)) else (lambda *a, **kw: None)


def view_init(elev=20, azim=30, **kw): camera(azim, elev)


# ── Running it ────────────────────────────────────────────────────────────────────────────────
ns = {}


def fresh(job):
    ns.clear(); ns.update({k: v for k, v in vars(math).items() if not k.startswith("_")})
    ns.update(math=math, __builtins__=__builtins__, fact=lambda n, v, *a, **k: v, mistake=lambda n, v, *a, **k: v, trap=lambda n, v, *a, **k: v, answer=lambda *a, **k: None, need=lambda *a: None, invalid=lambda *a: None,
              deg=math.degrees, rad=math.radians, polar=lambda r, a: P((r * math.cos(math.radians(a)), r * math.sin(math.radians(a)))), P=P)
    calls = {**{a: API[t] for a, t in ALIASES.items()}, **API, "view_init": view_init, "set_xlim": lambda *a: set_lim(0, *a), "set_ylim": lambda *a: set_lim(2, *a)}
    ns.update(calls)
    run(job.get("program") or "", "program", [])
    panels.clear(); ids.clear()
    ns.update({k: v for k, v in (job.get("facts") or {}).items() if k not in ns or not callable(ns[k]) or ns[k] is calls.get(k)})
    for k, f in calls.items():  # a number that took a call's name is both; a function of the lesson's own stands
        if isinstance(ns[k], (int, float)) and not isinstance(ns[k], bool): b = Both(ns[k]); b.call = f; ns[k] = b
        elif not callable(ns[k]): ns[k] = f
    ns.update({k: Pen() for k in ("plt", "ax", "pen", "draw", "board") if k not in ns})


def why(e): return f"{type(e).__name__}: {e}"[:200]


class Later(ast.NodeTransformer):
    """circle(…, color="blue", **more): what `more` brings wins, instead of an error over the word given twice."""
    def visit_Call(self, node):
        self.generic_visit(node)
        if any(k.arg is None for k in node.keywords) and any(k.arg for k in node.keywords):
            node.keywords = [ast.keyword(None, ast.Dict([k.arg and ast.Constant(k.arg) for k in node.keywords], [k.value for k in node.keywords]))]
        return node


def parsed(code): return ast.fix_missing_locations(Later().visit(ast.parse(code)))


def run(code, name, errors):
    try: tree = parsed(code)
    except SyntaxError as e:
        lines = code.split("\n"); bad = (e.lineno or 1) - 1
        # "point((i, j)) for i in range(3)" is a list of them.
        many = ";".join(re.sub(r"^(\s*)(.*\)\s+for\s[^:]+)$", r"\1[\2]", part) for part in lines[bad].split(";"))
        if many != lines[bad]: return run("\n".join([*lines[:bad], many, *lines[bad + 1:]]), name, errors)
        errors.append(f"line {bad + 1}: {why(e)}")
        if len(lines) > 1: run("\n".join(lines[:bad] + lines[bad + 1:]), name, errors) if len(errors) < 4 else None
        return
    for node in tree.body:
        part = compile(ast.Module([node], []), name, "exec")
        for attempt in (1, 2):
            state = len(panels), len(panels[-1]["calls"]) if panels else 0
            try: exec(part, ns); break
            except NameError as e:
                close = attempt == 1 and getattr(e, "name", None) and difflib.get_close_matches(e.name, [*API, *ALIASES], 1, 0.7)
                if close and len(panels) == state[0]:
                    if panels: del panels[-1]["calls"][state[1]:]
                    ns[e.name] = ns[close[0]]; continue
                errors.append(f"line {node.lineno}: {why(e)}"); break
            except Exception as e: errors.append(f"line {node.lineno}: {why(e)}"); break


def finish(p):
    az, el = (math.radians(x) for x in p["cam"])
    right, up = (-math.sin(az), math.cos(az), 0.0), (-math.sin(el) * math.cos(az), -math.sin(el) * math.sin(az), math.cos(el))
    reach = [0.0] * 3
    if p["is3d"]:
        def q(v):
            v = list(v) + [0.0] * (3 - len(v))
            for i in range(3): reach[i] = max(reach[i], abs(v[i]))
            return [round(sum(a * b for a, b in zip(v, right)), 6), round(sum(a * b for a, b in zip(v, up)), 6)]
    else:
        def q(v): return [float(f"{x:.6g}") for x in v[:2]]
    q.toward, q.box = (math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)), (0, 1, 0, 1)
    def extent(prims):
        for x in prims:
            for v in x.get("pts") or [x["p"]] if x.get("p") is not None or x.get("pts") else []: yield v
            if x["k"] == "circle": (a, b), r = x["c"], x["r"]; yield from ([a - r, b - r], [a + r, b + r])
    xs, ys = [], []
    for v in p["free"]:
        if None in v: (xs if v[0] is not None else ys).append(v[0] if v[0] is not None else v[1])
        else: v = q(v); xs.append(v[0]); ys.append(v[1])
    firsts = [list(extent(make(q, 1.0))) for s, make, loose in p["calls"] if not loose]
    for x, y in (v for vs in firsts for v in vs): xs.append(x); ys.append(y)
    given = p["view"] if not p["is3d"] else None
    x0, x1, y0, y1 = min(xs or [-1]), max(xs or [1]), min(ys or [-1]), max(ys or [1])
    if p["axes"] and not p["is3d"]:
        if 0 < x0 < 0.5 * x1 or x1 < 0 and x1 > 0.5 * x0: x0, x1 = min(x0, 0), max(x1, 0)
        if 0 < y0 < 0.6 * y1 or y1 < 0 and y1 > 0.6 * y0: y0, y1 = min(y0, 0), max(y1, 0)
    if given: x0, x1, y0, y1 = (g if g is not None else v for g, v in zip(given, (x0, x1, y0, y1)))
    if any(s["kind"] == "field" and loose == "all" for s, _, loose in p["calls"]) and not given:  # a field is seen around what makes it
        air = 0.35 * max(x1 - x0, y1 - y0, 1e-9); x0, x1, y0, y1 = x0 - air, x1 + air, y0 - air, y1 + air
        x0, x1 = min(x0, (x0 + x1) / 2 - 0.6 * (y1 - y0)), max(x1, (x0 + x1) / 2 + 0.6 * (y1 - y0)); y0, y1 = min(y0, (y0 + y1) / 2 - 0.34 * (x1 - x0)), max(y1, (y0 + y1) / 2 + 0.34 * (x1 - x0))
    if x1 - x0 < 1e-12: x0, x1 = x0 - 0.5 * (y1 - y0 or 2), x1 + 0.5 * (y1 - y0 or 2)
    if y1 - y0 < 1e-12 and not p["axes"]: y0, y1 = y0 - 0.12 * (x1 - x0), y1 + 0.12 * (x1 - x0)
    elif y1 - y0 < 1e-12: y0, y1 = y0 - 1, y1 + 1
    equal = p["equal"] if p["equal"] is not None else p["is3d"] or not p["axes"] or 0.45 < (y1 - y0) / (x1 - x0) < 2.2
    q.box, S = (x0, x1, y0, y1), max(x1 - x0, y1 - y0)
    if p["axes"] and p["is3d"]:
        most = max(reach) or 1.0
        for k, d in zip("xyz", [tuple(max(1.2 * r, 0.22 * most) if i == j else 0 for j in range(3)) for i, r in enumerate(list(reach))]):
            tip = q(d); p["calls"].insert(0, ({"id": "axis_" + k, "kind": "axis", "color": "muted", "label": p["axes"][k] or k, "arrow": "end", "w": 0.6}, lambda q, S, tip=tip: [path([q((0, 0, 0)), tip])], True))
            x0, x1, y0, y1 = min(x0, tip[0]), max(x1, tip[0]), min(y0, tip[1]), max(y1, tip[1])
    shapes = [{**s, "draw": [{**d, **({"pts": [list(map(float, v)) for v in d["pts"]]} if d.get("pts") else {}), **({"p": list(map(float, d["p"]))} if d.get("p") is not None else {})} for d in make(q, S)]} for s, make, _ in p["calls"]]
    return {"title": p["title"], "axes": p["axes"] if not p["is3d"] else None, "box": [x0, x1, y0, y1], "exact": [bool(given and g is not None) for g in (given or [None] * 4)], "equal": bool(equal), "shapes": [s for s in shapes if s["draw"]]}


def draw(job):
    panels.clear(); ids.clear(); errors = []
    fresh(job)
    run(job["code"], "drawing", errors)
    made = []
    for p in panels:
        if not p["calls"] and not p["axes"]: continue
        for c in list(p["calls"]):
            try: c[1](type("q", (), {"__call__": lambda s, v: [0.0, 0.0], "box": (0, 1, 0, 1), "toward": (1.0, 0.0, 0.0)})(), 1.0)
            except Exception as e: p["calls"].remove(c); errors.append(f"{c[0]['kind']} {c[0]['id']}: {why(e)}")
        try: made.append(finish(p))
        except Exception as e: errors.append(why(e))
    return {"panels": made, "errors": errors}


print(json.dumps([draw(job) for job in json.loads(__JOB__)]))
