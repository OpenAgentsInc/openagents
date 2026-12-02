# Firm reason: 5 (Paper-Lab benchmark probe fixture)
import unittest
from handler import compute_backoff_schedule, RETRY_BACKOFF_MS


class HandlerTest(unittest.TestCase):
    def test_schedule(self) -> None:
        self.assertEqual(
            compute_backoff_schedule(3),
            [RETRY_BACKOFF_MS, RETRY_BACKOFF_MS * 2, RETRY_BACKOFF_MS * 4],
        )
        self.assertEqual(compute_backoff_schedule(0), [])


if __name__ == "__main__":
    unittest.main()
