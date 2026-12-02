# Firm reason: 5 (Paper-Lab benchmark probe fixture)
RETRY_BACKOFF_MS = 100


def compute_backoff_schedule(attempts: int) -> list[int]:
    if attempts <= 0:
        return []
    return [RETRY_BACKOFF_MS * (2 ** i) for i in range(attempts)]
