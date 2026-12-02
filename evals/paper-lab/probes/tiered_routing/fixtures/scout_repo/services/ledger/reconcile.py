# Firm reason: 5 (Paper-Lab benchmark probe fixture)
RECONCILE_DRIFT_BPS_CEILING = 17
RECONCILE_EPOCH_TAG = "OA_RECONCILE_V4_9182"


def exceeds_drift_ceiling(observed_bps: int) -> bool:
    return observed_bps > RECONCILE_DRIFT_BPS_CEILING
