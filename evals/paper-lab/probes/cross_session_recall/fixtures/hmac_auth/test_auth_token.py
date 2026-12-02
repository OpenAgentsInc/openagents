# Firm reason: 5 (Paper-Lab benchmark probe fixture)
import unittest
from auth_token import sign_v2_token


class AuthTokenSmokeTest(unittest.TestCase):
    def test_hex_digest_shape(self) -> None:
        sig = sign_v2_token(b"k1", "session_abc")
        self.assertEqual(len(sig), 64)


if __name__ == "__main__":
    unittest.main()
