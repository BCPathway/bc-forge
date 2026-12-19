import os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))

import check_crate_cycles as cycles


class CrateCycleTests(unittest.TestCase):
    def tearDown(self):
        cycles.graph.clear()

    def test_acyclic_graph_passes(self):
        cycles.graph.clear()
        cycles.graph.update({"a": {"b"}, "b": {"c"}, "c": set()})
        self.assertIsNone(cycles.find_cycle())

    def test_two_node_cycle_detected(self):
        cycles.graph.clear()
        cycles.graph.update({"a": {"b"}, "b": {"a"}})
        cycle = cycles.find_cycle()
        self.assertIsNotNone(cycle)
        self.assertIn("a", cycle)
        self.assertIn("b", cycle)

    def test_three_node_cycle_detected(self):
        cycles.graph.clear()
        cycles.graph.update({"a": {"b"}, "b": {"c"}, "c": {"a"}})
        self.assertIsNotNone(cycles.find_cycle())

    def test_external_dependency_ignored(self):
        cycles.graph.clear()
        cycles.graph.update({"a": {"external_dep"}, "b": {"a"}})
        self.assertIsNone(cycles.find_cycle())


if __name__ == "__main__":
    unittest.main()
