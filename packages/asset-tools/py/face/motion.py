# SPDX-License-Identifier: GPL-3.0-or-later
"""Idle, walk and run, written from how people move, in the armature's own axes (Z up, facing -Y, left at +X).

Every bone's turn is given from a neutral stance (arms hanging, legs straight), so the same clips fit any body either way of making a
character builds, in whatever pose it was drawn. Legs are solved backwards from where the feet must be, so planted feet stay put. A body
without legs hops. What makes a character move like itself is in STYLE; everything else follows from its proportions."""

import math

import bpy
import mathutils
from mathutils import Quaternion, Vector

FPS = 30
DOWN = Vector((0, 0, -1))
FORWARD = Vector((0, -1, 0))
SOFT_KNEE = 5.0  # degrees a standing knee stays bent
LEG = 0.857  # metres from hip to ankle in the body the numbers below are for
STYLE = {"bounce": 1.0, "swing": 1.0, "sway": 1.0, "stoop": 0.0, "tempo": 1.0, "flare": 0.0, "narrow": 0.72, "roll": 1.0, "hang": 0.0, "elbow": 0.0, "pronate": 0.0, "plumb": 0.0, "gather": 0.0}
QUICKEST = {"walk": 0.62, "run": 0.44}  # seconds a stride takes at least: a tiny character's legs would only blur


def rx(deg):
    """About the left-right axis: positive tips the top of the body forward, and swings a hanging limb back."""
    return Quaternion((1, 0, 0), math.radians(deg))


def ry(deg):
    return Quaternion((0, 1, 0), math.radians(deg))


def rz(deg):
    return Quaternion((0, 0, 1), math.radians(deg))


def smooth(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


class Rig:
    def __init__(self, arm, style=None):
        self.arm = arm
        self.style = {**STYLE, **(style or {})}
        self.flare = self.style["flare"]  # degrees more the arms hang out, to clear a thick trunk
        self.narrow = self.style["narrow"]
        # degrees the forearm hangs back in, is bent more, and turns its palm to the back; how much of the way the feet are brought under the hips
        self.hang, self.elbow, self.pronate, self.plumb = (self.style[k] for k in ("hang", "elbow", "pronate", "plumb"))
        self.gather = self.style["gather"]  # 0..1: hands modelled open with their fingers apart are brought to rest
        self.drop = 0.7 * max(0.0, 7 + self.flare - self.hang) * self.gather  # and hang straight down from the wrist
        self.heights = {}  # walking height of the hips, by period
        bones = arm.data.bones
        self.order = [b.name for b in bones]
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in bones}
        self.rest = {b.name: b.matrix_local.to_quaternion() for b in bones}
        self.head = {b.name: b.head_local.copy() for b in bones}
        self.tail = {b.name: b.tail_local.copy() for b in bones}
        self.legs, self.arms = "leftFoot" in self.head, "leftHand" in self.head
        self.pace = (self.head["leftUpperLeg"].z - self.head["leftFoot"].z) / LEG if self.legs else self.head["hips"].z / 0.95  # its size against that body
        # the turn that brings each arm bone from its modelled pose to hanging straight down
        self.correct = {}
        for side in ("left", "right") if self.arms else ():
            for bone, to in ((f"{side}UpperArm", f"{side}LowerArm"), (f"{side}LowerArm", f"{side}Hand"), (f"{side}Hand", f"{side}MiddleProximal")):
                direction = (self.head[to] - self.head[bone]).normalized()
                self.correct[bone] = direction.rotation_difference(DOWN)

    def forearm(self, sign, bend, share=1.0):
        """`bend`: degrees the elbow is bent. `share`: how much of a resting arm's hang it keeps."""
        return ry(sign * self.hang * share) @ rx(-bend - self.elbow) @ rz(-sign * self.pronate * share)

    def under(self, side):
        """How far a foot goes to stand under its hip. A figure made from pictures may have been drawn leaning over its toes."""
        hip, ankle = self.head[f"{side}UpperLeg"], self.head[f"{side}Foot"]
        return Vector((0, (hip.y + 0.03 * self.pace - ankle.y) * self.plumb, 0))

    def pose(self, local, world, hips):
        """Key one frame's values. `local`: turns from neutral, per bone. `world`: bones whose whole turn is given."""
        total, final = {}, {}
        for name in self.order:
            parent = self.parent[name]
            above = total.get(parent, Quaternion())
            total[name] = above @ local.get(name, Quaternion())
            if name in world:
                final[name] = world[name]
                total[name] = world[name]
            elif name in self.correct:
                final[name] = total[name] @ self.correct[name]
            else:
                # bones with no correction of their own (fingers, toes) keep the one they inherit
                inherited = Quaternion()
                p = parent
                while p:
                    if p in self.correct:
                        inherited = self.correct[p]
                        break
                    p = self.parent[p]
                final[name] = total[name] @ inherited
        out = {}
        for name in self.order:
            parent = self.parent[name]
            above = final.get(parent, Quaternion())
            out[name] = self.rest[name].conjugated() @ above.conjugated() @ final[name] @ self.rest[name]
        return out, self.rest["hips"].conjugated() @ hips, final

    def leg(self, side, hips_turn, hips_move, ankle, foot_pitch, toe_bend, world):
        """Aim thigh and shin so the ankle lands on `ankle`, knee forward."""
        thigh, shin, foot, toes = (f"{side}{n}" for n in ("UpperLeg", "LowerLeg", "Foot", "Toes"))
        root = self.head["hips"] + hips_move + hips_turn @ (self.head[thigh] - self.head["hips"])
        l1 = (self.head[shin] - self.head[thigh]).length
        l2 = (self.head[foot] - self.head[shin]).length
        to = ankle - root
        reach = min(to.length, (l1 + l2) * 0.9995)
        along = to.normalized()
        bend = math.acos(max(-1.0, min(1.0, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach))))
        axis = along.cross(FORWARD)
        upper = (Quaternion(axis.normalized(), bend) @ along) if axis.length > 1e-6 else along
        knee = root + upper * l1
        lower = (root + along * reach - knee).normalized()
        world[thigh] = (self.head[shin] - self.head[thigh]).normalized().rotation_difference(upper)
        world[shin] = (self.head[foot] - self.head[shin]).normalized().rotation_difference(lower)
        world[foot] = rx(foot_pitch)
        world[toes] = rx(foot_pitch - toe_bend)


def fingers(local, curl, gather=0.0):
    """A relaxed or clenched hand, in the arms-down stance where the palms face the thighs. `gather`: 0..1, how far fingers and thumb that were
    modelled apart come together."""
    for side, sign in (("left", 1), ("right", -1)):
        for i, (finger, apart) in enumerate((("Index", 4), ("Middle", 0), ("Ring", -3), ("Little", -7))):
            for joint, share in (("Proximal", 0.8), ("Intermediate", 1.0), ("Distal", 0.7)):
                local[f"{side}{finger}{joint}"] = ry(sign * curl * share * (0.8 + 0.14 * i))
            local[f"{side}{finger}Proximal"] @= rx(apart * gather)
        if gather:
            local[f"{side}ThumbMetacarpal"] = rx(15 * gather) @ ry(sign * 6 * gather)
        local[f"{side}ThumbProximal"] = ry(sign * curl * 0.35)
        local[f"{side}ThumbDistal"] = ry(sign * curl * 0.4)


def _planted(rig, side):
    """The ankle, heel and ball of a foot as modelled (standing flat)."""
    ankle = rig.head[f"{side}Foot"]
    ball = rig.head[f"{side}Toes"]
    heel = Vector((ankle.x, ankle.y + 0.46 * (ankle.y - ball.y), 0.0))
    to = rig.under(side)
    return ankle + to, Vector((ball.x, ball.y, 0.0)) + to, heel + to


def _foot_cycle(rig, side, phase, speed, period, stance, lift, strike, push, narrow):
    """Where one ankle is at a moment of a gait cycle: returns (ankle, foot pitch, toe bend)."""
    ankle, ball, heel = _planted(rig, side)
    ankle.x *= narrow
    travel = speed * stance * period
    front = -travel * 0.46  # where the foot lands, ahead of the hips

    def on_ground(u):  # u: 0 at landing, 1 at leaving
        shift = Vector((0, front + travel * u, 0))
        if u < 0.2:
            pitch = -strike * (1 - smooth(u / 0.2))
            pivot = heel
        elif u > 0.55:
            pitch = push * smooth((u - 0.55) / 0.45) ** 1.3
            pivot = ball
        else:
            pitch, pivot = 0.0, ankle
        pivot = Vector((ankle.x, pivot.y, pivot.z))
        return pivot + rx(pitch) @ (ankle - pivot) + shift, pitch, max(0.0, pitch) if u > 0.55 else 0.0

    if phase < stance:
        return on_ground(phase / stance)
    u = (phase - stance) / (1 - stance)
    a, pa, ta = on_ground(1.0)
    b, pb, _ = on_ground(0.0)
    # leave and arrive at ground speed, so the foot never slides
    drift = travel * (1 - stance) / stance
    u2, u3 = u * u, u * u * u
    y = (2 * u3 - 3 * u2 + 1) * a.y + (u3 - 2 * u2 + u) * drift + (-2 * u3 + 3 * u2) * b.y + (u3 - u2) * drift
    z = a.z + (b.z - a.z) * smooth(u) + lift * math.sin(math.pi * u**0.8) ** 1.5
    pitch = pa + (pb - pa) * smooth(u * 1.15)
    return Vector((a.x, y, z)), pitch, ta * (1 - smooth(u * 4))


def _headroom(rig, side, hips_turn, move, ankle):
    """How much higher the hips could sit before this leg was straighter than a relaxed knee (negative: it already is).
    A few millimetres of hip height bend a knee a long way, so the height comes from the leg, not from a number."""
    thigh, shin, foot = (f"{side}{n}" for n in ("UpperLeg", "LowerLeg", "Foot"))
    l1 = (rig.head[shin] - rig.head[thigh]).length
    l2 = (rig.head[foot] - rig.head[shin]).length
    reach = math.sqrt(l1 * l1 + l2 * l2 + 2 * l1 * l2 * math.cos(math.radians(SOFT_KNEE)))
    root = rig.head["hips"] + move + hips_turn @ (rig.head[thigh] - rig.head["hips"])
    flat = (ankle.x - root.x) ** 2 + (ankle.y - root.y) ** 2
    return ankle.z + math.sqrt(max(reach * reach - flat, 0.0)) - root.z


def speed_of(rig, period, run):
    """Metres a second over the ground: long legs take long steps."""
    return (3.2 * 0.72 if run else 1.15 * 1.1) * rig.pace / period


def _stride(rig, phase, period, run):
    """The hips and both feet at one moment of a gait. Walking, the hips' height is still to be added."""
    speed = speed_of(rig, period, run)
    bounce, sways = rig.style["bounce"], rig.style["sway"]
    stance = 0.37 if run else 0.62
    if run:
        bob = -0.075 + 0.05 * math.cos(4 * math.pi * (phase - 0.44))
        sway, twist, roll, lean = 0.012, 8.0, 3.0, 9.0
    else:
        bob = -0.017 * math.cos(4 * math.pi * (phase - 0.03))
        sway, twist, roll, lean = 0.022, 5.5, 3.5, 2.5
    bob, sway, twist, roll = bob * bounce, sway * sways, twist * sways, roll * sways
    c = math.cos(2 * math.pi * phase)
    move = Vector((sway * math.sin(2 * math.pi * (phase + 0.02)), 0, bob)) * rig.pace
    hips_turn = rz(-twist * c) @ ry(-roll * math.sin(2 * math.pi * phase)) @ rx(lean * 0.35)
    feet = []
    for side, offset in (("left", 0.0), ("right", 0.5)):
        t = (phase + offset) % 1
        foot = _foot_cycle(rig, side, t, speed, period, stance, (0.2 if run else 0.075) * rig.pace * bounce, (12 if run else 20) * rig.style["roll"], (48 if run else 40) * rig.style["roll"], rig.narrow - (0.1 if run else 0.0))
        feet.append((side, t, t < stance, foot))
    return hips_turn, move, feet, (twist, roll, lean)


def hop(rig, phase, period, run=False):
    """How a body without legs gets about: it leans, leaps, and lands."""
    k = rig.pace * rig.style["bounce"]
    air = max(0.0, math.sin(2 * math.pi * phase)) if phase < 0.5 else 0.0
    wave = math.sin(2 * math.pi * (phase - 0.05))
    local = {"hips": rx(7 * wave), "spine": rx(-5 * wave), "chest": rx(-4 * math.sin(2 * math.pi * (phase - 0.12))), "head": rx(-3 * math.sin(2 * math.pi * (phase - 0.2)))}
    for side, sign in (("left", 1), ("right", -1)):
        local[f"{side}UpperArm"] = ry(-sign * (10 + rig.flare + 24 * air * rig.style["swing"]))
        local[f"{side}LowerArm"] = rx(-12 - 10 * air)
    fingers(local, 14, rig.gather)
    return local, {}, Vector((0, 0, (0.22 if run else 0.13) * air * k))


def walk(rig, phase, period, run=False):
    if not rig.legs:
        return hop(rig, phase, period, run)
    local, world = {}, {}
    c = math.cos(2 * math.pi * phase)
    hips_turn, move, feet, (twist, roll, lean) = _stride(rig, phase, period, run)
    if not run:
        # as high as the most stretched moment of the whole cycle allows, so the bob stays one smooth wave
        if period not in rig.heights:
            samples = (_stride(rig, i / 48, period, run) for i in range(48))
            rig.heights[period] = min(_headroom(rig, side, turn, at, foot[0]) for turn, at, pair, _ in samples for side, _, down, foot in pair if down)
        move.z += rig.heights[period]
    local["hips"] = hips_turn
    local["spine"] = rx(lean * 0.3) @ ry(roll * 0.5 * math.sin(2 * math.pi * phase)) @ rz(twist * 0.55 * c)
    local["chest"] = rx(lean * 0.2 + (1.5 if run else 0.8) * math.cos(4 * math.pi * phase)) @ rz(twist * 0.75 * c) @ ry(roll * 0.4 * math.sin(2 * math.pi * phase))
    local["upperChest"] = rz(twist * 0.6 * c)
    local["neck"] = rz(-twist * 0.5 * c) @ rx(-lean * 0.45)
    local["head"] = rz(-twist * 0.4 * c) @ rx(-lean * 0.4 - (1.2 if run else 0.7) * math.cos(4 * math.pi * (phase - 0.08)))
    for (side, t, _, (ankle, pitch, toe)), sign in zip(feet, (1, -1)):
        rig.leg(side, hips_turn, move, ankle, pitch, toe, world)
        # arms swing against the leg on the same side
        swing = math.cos(2 * math.pi * (t - 0.02)) * rig.style["swing"]
        local[f"{side}Shoulder"] = rz(sign * 3 * swing)
        if run:
            local[f"{side}UpperArm"] = rx(36 * swing + 4) @ ry(-sign * (10 + rig.flare))
            local[f"{side}LowerArm"] = rig.forearm(sign, 84 - 22 * max(0.0, -swing), 0.5)
        else:
            local[f"{side}UpperArm"] = rx(17 * swing) @ ry(-sign * (7.5 + rig.flare))
            local[f"{side}LowerArm"] = rig.forearm(sign, 13 + 14 * max(0.0, -math.cos(2 * math.pi * (t - 0.08))))
        local[f"{side}Hand"] = rx(-4) @ ry(sign * rig.drop * (0 if run else 1))
    fingers(local, 42 + 18 * rig.gather if run else 16, rig.gather)
    return local, world, move


def idle(rig, phase, period):
    local, world = {}, {}
    wave = 2 * math.pi * phase
    breath = 0.5 - 0.5 * math.cos(wave * 2)  # two breaths a loop
    shift = math.sin(wave)
    move = Vector((0.016 * shift, 0.004 * math.sin(wave * 2), 0.0)) * rig.pace
    hips_turn = ry(-1.4 * shift) @ rz(1.2 * math.sin(wave + 0.9))
    ankles = {side: rig.head[f"{side}Foot"] + rig.under(side) for side in ("left", "right")} if rig.legs else {}
    for ankle in ankles.values():
        ankle.x *= max(0.82, rig.narrow)
    move.z = 0 if not rig.legs else min(_headroom(rig, side, hips_turn, move, ankle) for side, ankle in ankles.items()) - 0.001 * (1 + math.cos(wave * 2)) * rig.pace
    local["hips"] = hips_turn
    local["spine"] = ry(0.9 * shift) @ rx(0.6 * breath)
    local["chest"] = rx(-1.1 * breath) @ rz(-0.8 * math.sin(wave + 0.9))
    local["upperChest"] = rx(-0.9 * breath) @ ry(0.4 * shift)
    local["neck"] = rx(1.2 * breath + 1.0) @ rz(1.5 * math.sin(wave + 2.2))
    local["head"] = rz(3.0 * math.sin(wave + 1.6)) @ rx(0.8 * math.sin(wave * 2 + 0.7) - 0.5) @ ry(1.0 * math.sin(wave + 3))
    for side, sign in (("left", 1), ("right", -1)):
        if rig.legs:
            rig.leg(side, hips_turn, move, ankles[side], 0, 0, world)
            world[f"{side}Foot"] = world[f"{side}Toes"] = rz(sign * 7)
        local[f"{side}Shoulder"] = ry(sign * 1.6 * breath)
        local[f"{side}UpperArm"] = rx(1.5 + 1.8 * math.sin(wave + sign * 0.6)) @ ry(-sign * (7 + 0.8 * breath + rig.flare))
        local[f"{side}LowerArm"] = rig.forearm(sign, 11 + 2.0 * math.sin(wave + sign))
        local[f"{side}Hand"] = rx(-2 + 2 * math.sin(wave * 2 + sign)) @ ry(sign * rig.drop)
    fingers(local, 15 + 4 * math.sin(wave + 0.4), rig.gather)
    return local, world, move


CLIPS = {
    "idle": (idle, 6.0),
    "walk": (walk, 1.1),
    "run": (lambda rig, phase, period: walk(rig, phase, period, run=True), 0.72),
}


# how much of a stooped back each bone takes; the neck lifts the face again and the arms still hang straight down
STOOP = {"spine": 0.45, "chest": 0.35, "upperChest": 0.2, "neck": -0.45, "head": -0.4, "leftUpperArm": -0.85, "rightUpperArm": -0.85}


def clear(arm):
    """Take its clips away again."""
    data = arm.animation_data
    for track in list(data.nla_tracks) if data else []:
        actions = [strip.action for strip in track.strips]
        data.nla_tracks.remove(track)
        for action in actions:
            bpy.data.actions.remove(action)


def add(arm, style=None, names=tuple(CLIPS)):
    """Bake the named clips onto the armature, one NLA track each (the exporter names animations after the tracks). `style`: what differs from
    STYLE. Returns how fast it walks and runs, in metres a second, for a game to move it by."""
    rig = Rig(arm, style)
    data = arm.animation_data_create()
    bpy.context.scene.render.fps = FPS
    speeds, stoop = {}, rig.style["stoop"]
    for bone in arm.pose.bones:
        bone.rotation_mode = "QUATERNION"
    for clip in names:
        make, period = CLIPS[clip]
        if clip != "idle":
            period = max(QUICKEST[clip], period * math.sqrt(rig.pace))
        period /= rig.style["tempo"]
        frames = round(period * FPS)
        if clip != "idle":
            speeds[clip] = round(speed_of(rig, period, clip == "run"), 3)
        action = bpy.data.actions.new(clip)
        data.action = action
        before = {}
        for frame in range(frames + 1):
            local, world, move = make(rig, (frame % frames) / frames, period)
            for name, share in STOOP.items() if stoop else ():
                local[name] = rx(stoop * share) @ local.get(name, Quaternion())
            turns, place, _ = rig.pose(local, world, move)
            for name, turn in turns.items():
                if name in ("jaw", "leftEye", "rightEye"):
                    continue  # left free for scripts and face capture
                if name in before and before[name].dot(turn) < 0:
                    turn.negate()
                before[name] = turn
                bone = arm.pose.bones[name]
                bone.rotation_quaternion = turn
                bone.keyframe_insert("rotation_quaternion", frame=frame)
            hips = arm.pose.bones["hips"]
            hips.location = place
            hips.keyframe_insert("location", frame=frame)
        data.action = None
        track = data.nla_tracks.new()
        track.name = clip
        track.strips.new(clip, 0, action).name = clip
        track.mute = True
        for bone in arm.pose.bones:
            bone.rotation_quaternion = mathutils.Quaternion()
            bone.location = (0, 0, 0)
    return speeds
