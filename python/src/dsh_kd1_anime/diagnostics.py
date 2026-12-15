"""Stable diagnostic codes for GX layout problems in both workers."""

from manimgx.cli.diagnostics import Problem


def classify(issue: Problem) -> str:
    match issue.kind:
        case "overlap" | "crossing" | "covered":
            return "layout_overlap"
        case "cut" | "runs off":
            return "out_of_frame"
        case "small":
            return "small_text"
        case _:
            return "layout_issue"
