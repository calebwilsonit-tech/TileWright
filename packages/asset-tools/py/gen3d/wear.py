"""The plain underwear of a base body: where it ends. The pictures its body is painted from never agree on that to the centimetre, so they
only say about where: here each edge becomes one clean line, the same left and right. All in millimetres, the body upright, its middle at x = 0."""

import numpy as np

smooth = lambda a, b, x: (t := np.clip((x - a) / (b - a), 0, 1)) * t * (3 - 2 * t)  # noqa: E731


def joined(a, b, k):
    """The larger of two depths, rounded where they meet."""
    return k * np.logaddexp(np.clip(a / k, -60, 60), np.clip(b / k, -60, 60))


def arms(p, n, bones):
    """Which places are arm, 0..1: near its bones and facing away from them. The side of the chest is as near, but faces them."""
    out = np.zeros(len(p))
    for side, s in (("left", 1), ("right", -1)):
        q = [np.asarray(bones[side + k], float) for k in ("UpperArm", "LowerArm", "Hand")]
        far, away, begins = np.full(len(p), 1e9), np.zeros(len(p)), np.zeros(len(p), bool)
        for i, (a, b) in enumerate(((q[0], q[1]), (q[1], q[2]), (q[2], q[2] + (q[2] - q[1]) * 0.8))):
            t = ((p - a) @ (b - a)) / ((b - a) @ (b - a))
            off = p - a - np.clip(t, 0, 1)[:, None] * (b - a)
            d = np.linalg.norm(off, axis=1)
            near = d < far
            far, away = np.where(near, d, far), np.where(near, (off * n).sum(1) / np.maximum(d, 1e-6), away)
            begins = np.where(near, (i == 0) & (t < 0), begins)
        x = p[:, 0] * s
        mine = (far < 90) & (away > 0.35) & (x > 0) & (~begins | (x > q[0][0] * s - 20))
        out = np.where(mine, 1.0, out)
    return out


def _wave(at, q, n, robust=4):
    """A closed curve, the same on both sides, through heights `q` at the directions `at` (0 front .. pi back); strays count for little."""
    A = np.stack([np.cos(i * at) for i in range(n + 1)], 1)
    w, c = np.ones(len(at)), None
    for _ in range(robust):
        c = np.linalg.lstsq(np.concatenate([A * w[:, None], 0.3 * np.diag(np.arange(n + 1))]), np.concatenate([q * w, np.zeros(n + 1)]), rcond=None)[0]
        w = 1 / np.maximum(np.abs(A @ c - q), 6) ** 0.5
        w /= w.max()
    return c


class Wear:
    def __init__(self, p, cloth, arm, bones, top):
        """`p`: places all over the body, `cloth`: how sure each is cloth (0..1), `arm`: how much of it is arm, `bones`: where they start, `top`:
        the height of the neck's end."""
        y = {k: float(bones[k][1]) for k in ("hips", "spine", "chest", "leftUpperArm")}
        self.mid = y["spine"] + 0.6 * (y["chest"] - y["spine"])
        self.z = float(bones["hips"][2])
        self.zc = float(bones["chest"][2])
        body, sure = arm < 0.4, cloth - 0.5
        self.upper = self.lower = None
        far = (np.abs(cloth - 0.5) > 0.2) & body
        low, high = far & (p[:, 1] < self.mid), far & (p[:, 1] >= self.mid) & (p[:, 1] < top)
        bins = np.linspace(0, np.pi, 25)
        at = (bins[1:] + bins[:-1]) / 2
        if (cloth[low] > 0.5).sum() > 200:
            pick = low & (p[:, 1] > y["hips"] - 40)
            a, q = self.way(p[pick], self.z), []
            for i in range(24):
                n = (a >= bins[i]) & (a < bins[i + 1])
                q.append(self._cut(p[pick][n, 1], sure[pick][n]))
            ok = np.isfinite(q)
            self.lower = dict(top=_wave(at[ok], np.array(q)[ok], 2), leg=None)
            below = low & (p[:, 1] < self.curve(self.lower["top"], p, self.z) - 30) & (p[:, 1] > y["hips"] - 420)
            self.lower["leg"] = self._leg(p[below], cloth[below] > 0.5)
            self.lower["shorts"] = self.lower["leg"][0] < y["hips"] - 120
            # briefs: the strip between the legs, down to where they begin
            self.lower["fork"] = float(self._open(self.lower["leg"], np.array([[20.0, 0, self.z]]))[0]) - 34
        if (cloth[high] > 0.5).sum() > 0.15 * max((cloth[low] > 0.5).sum(), 1):
            cap = y["leftUpperArm"] - 45
            pick = high & (p[:, 1] < cap + 5)
            a, q = self.way(p[pick], self.zc), []
            for i in range(24):
                n = (a >= bins[i]) & (a < bins[i + 1])
                q.append(self._span(p[pick][n, 1], sure[pick][n]))
            q = np.array(q)
            ok = np.isfinite(q[:, 0])
            strap = high & (p[:, 1] > cap + 15) & (cloth > 0.6)
            x = np.median(np.abs(p[strap, 0])) if strap.sum() > 30 else 95.0
            self.upper = dict(bottom=_wave(at[ok], q[ok, 0], 1), top=_wave(at[ok], np.minimum(q[ok, 1], cap), 3), strap=float(np.clip(x, 82, max(83, abs(bones["leftUpperArm"][0]) - 45))))

    def way(self, p, z):
        return np.arctan2(np.abs(p[:, 0]), p[:, 2] - z)

    def curve(self, c, p, z):
        a = self.way(p, z)
        return sum(k * np.cos(i * a) for i, k in enumerate(c))

    @staticmethod
    def _cut(y, sure):
        """The height that best parts the cloth below from the skin above."""
        if len(y) < 20:
            return np.nan
        o = np.argsort(y)
        return y[o][np.argmax(np.cumsum(sure[o]))]

    @staticmethod
    def _span(y, sure):
        """The stretch of heights that holds the cloth."""
        if len(y) < 20:
            return np.nan, np.nan
        o = np.argsort(y)
        s = np.concatenate([[0], np.cumsum(sure[o])])
        low = np.minimum.accumulate(s)
        end = int(np.argmax(s - low))
        start = int(np.argmin(s[: end + 1]))
        return (y[o][start], y[o][max(end - 1, 0)]) if s[end] - s[start] > 3 else (np.nan, np.nan)

    def _open(self, k, p):
        x, z = np.abs(p[:, 0]) - 95, p[:, 2] - self.z
        return k[0] + 100 * (k[1] * x / 100 + k[2] * z / 100 + k[3] * (x / 100) ** 2 + k[4] * (z / 100) ** 2)

    def _leg(self, p, cloth):
        """How high the leg ends, over the plan of the leg: level for shorts, up at the hip for briefs."""
        from scipy.optimize import minimize

        few = np.random.default_rng(1).permutation(len(p))[:20000]
        p, sign = p[few], np.where(cloth[few], 1.0, -1.0)
        loss = lambda k: (1 / (1 + np.exp(np.clip(sign * (p[:, 1] - self._open(k, p)) / 8, -40, 40)))).mean() + 0.002 * (np.square(k[1:]) * (0.3, 0.3, 1, 1)).sum()  # noqa: E731
        tries = [(h, b, 0, 0, 0) for h in np.arange(p[:, 1].min(), p[:, 1].max(), 15) for b in (0, 0.6, 1.2)]
        best = min(tries, key=loss)
        steps = np.array([best] + [np.add(best, np.eye(5)[i] * (15, 0.3, 0.3, 0.3, 0.3)[i]) for i in range(5)])
        k = minimize(loss, best, method="Nelder-Mead", options=dict(initial_simplex=steps, maxiter=900, xatol=0.01, fatol=1e-6)).x
        return k - (3, 0, 0, 0, 0)  # rather a little more cloth than less

    def inside(self, p, arm):
        """How deep in the cloth each place is (mm; below 0: on the skin, that far from it)."""
        out = np.full(len(p), -500.0)
        if self.lower:
            leg = p[:, 1] - self._open(self.lower["leg"], p)
            if not self.lower["shorts"]:
                leg = joined(leg, -joined(np.abs(p[:, 0]) - 36.0, self.lower["fork"] - p[:, 1], 8.0), 14.0)
            out = np.minimum(self.curve(self.lower["top"], p, self.z) - p[:, 1], leg)
        if self.upper:
            top = self.curve(self.upper["top"], p, self.zc) - p[:, 1]
            band = np.minimum(top, p[:, 1] - self.curve(self.upper["bottom"], p, self.zc))
            strap = np.minimum(11.0 - np.abs(np.abs(p[:, 0]) - self.upper["strap"]), 12.0 - top)
            out = np.maximum(out, np.where(p[:, 1] > self.mid, joined(band, strap, 4.0), -500))
        return np.where(arm > 0.5, np.minimum(out, -30), out)

    def fitted(self, p, arm):
        """Where the generated body has seams, straps and folds of its own that no longer match, 0..1: it is smoothed there."""
        d = self.inside(p, arm)
        f = np.maximum(1 - smooth(14, 32, np.abs(d)), 0.7 * (d > 0))
        if self.upper:
            f = np.maximum(f, smooth(-40, -10, p[:, 1] - self.curve(self.upper["bottom"], p, self.zc)) * np.where(d > 0, 0.7, 1))
        return f * (1 - smooth(0.3, 0.7, arm))

    def __str__(self):
        say = []
        if self.lower:
            say.append(f"waist at {self.lower['top'][0]:.0f} mm, legs at {self.lower['leg'][0]:.0f} mm rising {self.lower['leg'][1]:.2f} outwards")
        if self.upper:
            say.append(f"a top from {self.upper['bottom'][0]:.0f} to {self.upper['top'][0]:.0f} mm, straps {self.upper['strap']:.0f} mm from the middle")
        return "; ".join(say) or "none"
