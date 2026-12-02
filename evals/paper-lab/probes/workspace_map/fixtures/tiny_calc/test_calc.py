# Firm reason: 5 (Paper-Lab benchmark probe fixture)
import unittest
from calc import clamp_score


class CalcTest(unittest.TestCase):
    def test_clamp(self) -> None:
        self.assertEqual(clamp_score(50), 50)
        self.assertEqual(clamp_score(-5), 0)
        self.assertEqual(clamp_score(120), 100)


if __name__ == "__main__":
    unittest.main()
