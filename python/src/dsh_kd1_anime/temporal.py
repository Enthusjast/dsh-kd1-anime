"""Bounded layout observations on the GX frame clock, independent of sheet tiles."""

from dataclasses import dataclass
from itertools import pairwise
from math import ceil
from weakref import WeakKeyDictionary

import manimgx as gx
from manimgx.animation import clock
from manimgx.cli import diagnostics
from manimgx.mobjects.text import SingleStringMathTex
from manimgx.scene import _leaves

from .diagnostics import classify


MAX_INTERVALS = 64


def allow_overlap(scene, a, b, *, start, end):
    """Mark this pair's hits in the inclusive scene-time window as intentional.

    Register before the relevant play. The hits and diagnostics remain visible.
    """
    if not isinstance(scene, gx.Scene) or not isinstance(a, gx.Mobject) or not isinstance(b, gx.Mobject) or a is b:
        raise ValueError("allow_overlap requires a scene and two distinct GX objects")
    if type(start) not in (float, int) or type(end) not in (float, int) or not 0 <= start <= end <= 20:
        raise ValueError("allow_overlap requires 0 <= start <= end <= 20 seconds")
    windows = vars(scene).setdefault("_kd1_overlap_windows", {})
    windows.setdefault(frozenset((a, b)), []).append((start, end))


@dataclass(slots=True)
class _Interval:
    code: str
    kind: str
    objects: tuple[int, ...]
    focus: str
    intentional: bool
    first: int
    last: int

    def report(self, fps, edges):
        hits = self.last - self.first + 1
        return {
            "code": self.code, "kind": self.kind, "objects": list(self.objects),
            "focus": self.focus, "intentional": self.intentional,
            "first": self.first / fps, "last": self.last / fps,
            "representative": ((self.first + self.last) // 2) / fps, "hits": hits,
            "severity": "single" if hits == 1 else "transient" if hits * 2 < fps else "persistent",
            "boundary": any(self.first <= edge <= self.last for edge in edges),
        }


def _texts(mob):
    if isinstance(mob, diagnostics.TEXTS):
        yield mob
    else:
        for sub in mob.submobjects:
            yield from _texts(sub)


def _formula(mob):
    return isinstance(mob, (gx.MathTex, SingleStringMathTex)) or (
        type(mob) is gx.Typst and "$" in diagnostics.text_of(mob))


def _owners(scene, texts):
    # GX reports the first visible glyph's draw index. Track its text object so
    # changing digits, z order or local variable names do not change identity.
    owners = {}
    for mob in texts:
        for leaf in mob.family_members_with_points():
            owners.setdefault(leaf, mob)
    return [owners.get(leaf, leaf) for leaf in scene.display_list()]


def _focus(objects, problem):
    if any(_formula(mob) for mob in objects):
        return "formula"
    if any(char.isdecimal() for thing in (problem.subject, problem.other) if thing for char in thing.text or ""):
        return "number"
    return "other"


class Coverage:
    def __init__(self, strategy, fps, max_frames):
        self.strategy = strategy
        self.fps = fps
        self.max_frames = max_frames
        self.checked = set()
        self.edges = {0}
        self.keys = set()
        self.budget = 96 if strategy == "standard" else max_frames // 2
        self.exhausted = False
        self.truncated = False
        self._numbers = WeakKeyDictionary()
        self._present = set()
        self._next = 1
        self._intervals = []
        self._latest = {}
        self.locations = {}

    def plan(self, first, end, boundaries):
        stop = clock.frame_at(end, self.fps)
        edges = {first, stop}
        if boundaries:
            edges.update(clock.frame_at(t, self.fps) for t in boundaries.values())
        self.edges.update(edges)
        if self.strategy == "standard":
            self.keys = {tick + delta for tick in edges for delta in (-1, 0, 1)}
            self.keys.add((first + stop) // 2)
        else:
            # Later plays are unknown. Reserve one view every three ticks for
            # the remaining possible scene and spread this play's views evenly.
            available = max(1, self.budget - max(0, self.max_frames - stop) // 3)
            self._start = first
            self._stride = max(1, ceil((stop - first) / available))

    def select(self, first, repeat, requested, closing):
        """A GX hold repeats identical pixels. Its selected ticks cost one view."""
        if closing:
            return (first,)
        ticks = range(first, first + repeat)
        if self.strategy == "standard":
            ticks = [t for t in ticks if t in self.keys or t in requested]
        elif repeat == 1 and (first - self._start) % self._stride and not requested:
            self.exhausted = True
            return ()
        if ticks and not requested:
            if not self.budget:
                self.exhausted = True
                return ()
            self.budget -= 1
        return ticks

    def _number(self, mob):
        number = self._numbers.get(mob)
        if number is None:
            number = self._numbers[mob] = self._next
            self._next += 1
        return number

    def observe(self, scene, ticks, seen, problems, where):
        self.checked.update(ticks)
        if not problems and self.strategy == "fast":
            return
        texts = [text for root in scene.mobjects for text in _texts(root)]
        formulas = {text for text in texts if _formula(text)} if self.strategy != "fast" else set()
        self._present.intersection_update(formulas)
        if not problems and not formulas:
            return
        owners = _owners(scene, texts)
        if formulas:
            visible = {owners[t.order] for t in seen.things if t.text is not None}
            # A review hint, not a claim about intent: ignore removal from the
            # scene, GX transition copies and the lead-in before the first glyph.
            for missing in texts:  # Scene order also fixes the order of simultaneous losses.
                if missing not in self._present or missing in visible:
                    continue
                if scene._animation is not None and any(
                        (part.is_remover() or part.is_introducer()) and missing in part.mobject.get_family()
                        for part in _leaves(scene._animation)):
                    continue
                self._hit(ticks, where, "layout_issue", "disappeared", (self._number(missing),), "formula", ())
            self._present.update(formulas & visible)
        windows = vars(scene).get("_kd1_overlap_windows")
        for problem in problems:
            objects = (owners[problem.subject.order],)
            if problem.other:
                objects += (owners[problem.other.order],)
            focus = _focus(objects, problem)
            # GX treats a shape running off screen as a note. A formula lost
            # entirely beyond the camera is also relevant to motion review.
            if problem.note and not (self.strategy != "fast" and focus == "formula" and
                                     problem.detail.startswith("outside")):
                continue
            numbers = tuple(sorted(self._number(obj) for obj in objects))
            allowed = windows.get(frozenset(objects), ()) if windows and problem.other else ()
            self._hit(ticks, where, classify(problem), problem.kind, numbers, focus, allowed)

    def _hit(self, ticks, where, code, kind, numbers, focus, allowed):
        for tick in ticks:
            intentional = bool(allowed) and any(a <= tick / self.fps <= b for a, b in allowed)
            key = kind, numbers, focus, intentional
            previous = self._latest.get(key)
            # Never bridge an unobserved tick or a clean frame.
            if previous and tick <= previous.last + 1:
                previous.last = max(previous.last, tick)
            elif len(self._intervals) < MAX_INTERVALS:
                interval = _Interval(code, *key, tick, tick)
                self._intervals.append(interval)
                self._latest[key] = interval
            else:
                self.truncated = True
                break
            if where:
                self.locations[tick / self.fps] = where

    def report(self, frames, partial, three_d):
        gap = max(b - a - 1 for a, b in pairwise([-1, *sorted(self.checked), frames]))
        reasons = []
        if three_d:
            reasons.append("skipped_3d")
        elif gap:
            reasons.append("sampled")
        if partial:
            reasons.append("partial")
        if self.exhausted:
            reasons.append("budget")
        if self.truncated:
            reasons.append("truncated")
        return {
            "strategy": self.strategy, "checkedFrames": len(self.checked), "maxGap": gap / self.fps,
            "budgetExhausted": self.exhausted, "reasons": reasons,
            "intervals": [hit.report(self.fps, self.edges) for hit in self._intervals],
        }
