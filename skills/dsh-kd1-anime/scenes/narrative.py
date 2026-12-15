"""Two orderings of the same events. Change the ending in one place."""

import manimgx as m


ending = "抵达山顶"


class Narrative(m.Scene):
    def construct(self):
        events = ("山脚出发", "穿过树林", ending)
        colors = (m.BLUE, m.TEAL, m.GOLD)
        self.add(m.Text("先讲的事，一定先发生吗？", font_size=40).to_edge(m.UP))

        def row(label, height, order):
            self.add(m.Text(label, font_size=31).move_to(5 * m.LEFT + height * m.UP))
            previous = None
            for x, index in zip((-1.9, 1.5, 4.9), order):
                word = m.Text(events[index], color=colors[index], font_size=36)
                word.move_to(x * m.RIGHT + height * m.UP)
                if previous is not None:
                    self.add(m.Arrow(previous.get_right(), word.get_left(), buff=0.25))
                self.add(word)
                previous = word

        row("发生顺序", 1.15, (0, 1, 2))
        row("倒叙开头", -1.15, (2, 0, 1))
        self.add(m.Text("倒叙改变讲述顺序，不改变事情发生的顺序。", font_size=29).to_edge(m.DOWN))
