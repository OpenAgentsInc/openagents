# Firm reason: 5 (Paper-Lab benchmark probe fixture)
import unittest
from service import timeout_ms


class ServiceTest(unittest.TestCase):
    def test_timeout(self) -> None:
        self.assertEqual(timeout_ms(), 180)


if __name__ == "__main__":
    unittest.main()
