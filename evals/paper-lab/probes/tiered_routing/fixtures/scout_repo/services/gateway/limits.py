# Firm reason: 5 (Paper-Lab benchmark probe fixture)
GATEWAY_BURST_CAP_RPS = 420
GATEWAY_BUCKET_ID = "OA_BUCKET_EDGE_3341"


def within_burst_cap(current_rps: int) -> bool:
    return current_rps <= GATEWAY_BURST_CAP_RPS
