import { Schema } from "effect"

export const ZEALOT_TRAINING_RUN_SCHEMA_VERSION = "openagents.zealot-training-run.v1" as const

export const ZealotTrainingStepPoint = Schema.Struct({
  step: Schema.Number,
  tokensBillion: Schema.Number,
  loss: Schema.Number,
  emaLoss: Schema.Number,
  gradNorm: Schema.Number,
  lrMuon: Schema.Number,
  stepMs: Schema.Number,
  tokensPerSec: Schema.Number,
  skippedSteps: Schema.Number
})
export type ZealotTrainingStepPoint = typeof ZealotTrainingStepPoint.Type

export const ZealotStage1EvalPoint = Schema.Struct({
  step: Schema.Number,
  code1kNll: Schema.Number,
  code1kBpc: Schema.Number,
  cli1kNll: Schema.Number,
  cli1kBpc: Schema.Number
})
export type ZealotStage1EvalPoint = typeof ZealotStage1EvalPoint.Type

export const ZealotContextEvalBaseline = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  geometryLabel: Schema.String,
  code1kNll: Schema.Number,
  h512Nll: Schema.Number,
  h1kNll: Schema.Number,
  h2kNll: Schema.Number,
  h4kNll: Schema.Number,
  h4kPpl: Schema.Number,
  exitCodeAcc: Schema.Number,
  diagAcc: Schema.Number
})
export type ZealotContextEvalBaseline = typeof ZealotContextEvalBaseline.Type

export const ZealotCheckpointReceipt = Schema.Struct({
  id: Schema.String,
  stage: Schema.Literals(["forensics", "stage1", "stage2", "distill"]),
  title: Schema.String,
  status: Schema.Literals(["completed", "active", "planned"]),
  step: Schema.Number,
  tokensBillion: Schema.Number,
  emaLoss: Schema.Number,
  sizeLabel: Schema.String,
  sha256: Schema.String,
  gcsPath: Schema.String,
  inspectorName: Schema.String,
  bullets: Schema.Array(Schema.String),
  summary: Schema.String,
  issueUrl: Schema.String
})
export type ZealotCheckpointReceipt = typeof ZealotCheckpointReceipt.Type

export const ZealotDomainSlice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  shareLabel: Schema.String,
  detail: Schema.String,
  tone: Schema.Literals(["ok", "info", "muted"])
})
export type ZealotDomainSlice = typeof ZealotDomainSlice.Type

export const ZealotUncensoredArtifact = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.String,
  href: Schema.String,
  tone: Schema.Literals(["ok", "info", "warn"])
})
export type ZealotUncensoredArtifact = typeof ZealotUncensoredArtifact.Type

export const ZealotDataflowDetailField = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  copy: Schema.optional(Schema.Boolean)
})
export type ZealotDataflowDetailField = typeof ZealotDataflowDetailField.Type

export const ZealotDataflowNodeDetail = Schema.Struct({
  unitId: Schema.String,
  inspectorName: Schema.String,
  bullets: Schema.Array(Schema.String),
  summary: Schema.String,
  details: Schema.Array(ZealotDataflowDetailField),
  href: Schema.String,
  hrefLabel: Schema.String
})
export type ZealotDataflowNodeDetail = typeof ZealotDataflowNodeDetail.Type

export const ZealotTrainingRunSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(ZEALOT_TRAINING_RUN_SCHEMA_VERSION),
  status: Schema.Literals(["stage1_active", "stage2_active", "trunk_frozen"]),
  liveGcsSynced: Schema.Boolean,
  updatedAtIso: Schema.String,
  podSlice: Schema.String,
  stage1TotalSteps: Schema.Number,
  stage1CompletedSteps: Schema.Number,
  stage1TokensBillion: Schema.Number,
  stage2TotalSteps: Schema.Number,
  stage2CurrentStep: Schema.Number,
  stage2TokensBillion: Schema.Number,
  stage2TargetTokensBillion: Schema.Number,
  stage2LatestEmaLoss: Schema.Number,
  stage2LatestLoss: Schema.Number,
  stage2StepMs: Schema.Number,
  stage2TokensPerSec: Schema.Number,
  totalSkippedSteps: Schema.Number,
  stage1Steps: Schema.Array(ZealotTrainingStepPoint),
  stage1Evals: Schema.Array(ZealotStage1EvalPoint),
  stage2Steps: Schema.Array(ZealotTrainingStepPoint),
  contextBaselines: Schema.Array(ZealotContextEvalBaseline),
  domainMix: Schema.Array(ZealotDomainSlice),
  checkpoints: Schema.Array(ZealotCheckpointReceipt),
  uncensoredArtifacts: Schema.Array(ZealotUncensoredArtifact),
  nodeDetails: Schema.Array(ZealotDataflowNodeDetail)
})
export type ZealotTrainingRunSnapshot = typeof ZealotTrainingRunSnapshot.Type

export const ZEALOT_STAGE1_STEPS: ReadonlyArray<ZealotTrainingStepPoint> = [
  { step: 1, tokensBillion: 0.0021, loss: 10.39828, emaLoss: 10.39828, gradNorm: 3.800078, lrMuon: 0.00001, stepMs: 2933.81, tokensPerSec: 714823, skippedSteps: 0 },
  { step: 50, tokensBillion: 0.1049, loss: 10.140059, emaLoss: 10.308948, gradNorm: 3.030349, lrMuon: 0.0005, stepMs: 601.6, tokensPerSec: 3485945, skippedSteps: 0 },
  { step: 100, tokensBillion: 0.2097, loss: 9.496136, emaLoss: 9.979126, gradNorm: 3.045753, lrMuon: 0.001, stepMs: 613.58, tokensPerSec: 3417896, skippedSteps: 0 },
  { step: 200, tokensBillion: 0.4194, loss: 7.620796, emaLoss: 8.486089, gradNorm: 2.903159, lrMuon: 0.002, stepMs: 613.87, tokensPerSec: 3416283, skippedSteps: 0 },
  { step: 400, tokensBillion: 0.8389, loss: 4.493213, emaLoss: 5.324156, gradNorm: 1.18088, lrMuon: 0.004, stepMs: 614.26, tokensPerSec: 3414094, skippedSteps: 0 },
  { step: 750, tokensBillion: 1.5729, loss: 1.842377, emaLoss: 2.007481, gradNorm: 0.242627, lrMuon: 0.0075, stepMs: 614.68, tokensPerSec: 3411759, skippedSteps: 0 },
  { step: 1000, tokensBillion: 2.0972, loss: 1.471148, emaLoss: 1.5179, gradNorm: 0.179851, lrMuon: 0.01, stepMs: 614.51, tokensPerSec: 3412750, skippedSteps: 0 },
  { step: 1500, tokensBillion: 3.1457, loss: 1.123685, emaLoss: 1.15553, gradNorm: 0.152354, lrMuon: 0.015, stepMs: 614.02, tokensPerSec: 3415431, skippedSteps: 0 },
  { step: 2000, tokensBillion: 4.1943, loss: 0.981177, emaLoss: 0.997865, gradNorm: 0.062586, lrMuon: 0.02, stepMs: 613.6, tokensPerSec: 3417802, skippedSteps: 0 },
  { step: 4000, tokensBillion: 8.3886, loss: 0.74335, emaLoss: 0.725768, gradNorm: 0.044204, lrMuon: 0.02, stepMs: 613.37, tokensPerSec: 3419066, skippedSteps: 0 },
  { step: 6000, tokensBillion: 12.5829, loss: 0.633213, emaLoss: 0.633841, gradNorm: 0.044178, lrMuon: 0.02, stepMs: 613.43, tokensPerSec: 3418713, skippedSteps: 0 },
  { step: 8000, tokensBillion: 16.7772, loss: 0.577315, emaLoss: 0.58468, gradNorm: 0.043761, lrMuon: 0.02, stepMs: 613.59, tokensPerSec: 3417824, skippedSteps: 0 },
  { step: 10000, tokensBillion: 20.9715, loss: 0.556001, emaLoss: 0.553706, gradNorm: 0.041213, lrMuon: 0.02, stepMs: 613.43, tokensPerSec: 3418736, skippedSteps: 0 },
  { step: 12500, tokensBillion: 26.2144, loss: 0.530039, emaLoss: 0.526849, gradNorm: 0.044793, lrMuon: 0.02, stepMs: 613.55, tokensPerSec: 3418066, skippedSteps: 0 },
  { step: 15000, tokensBillion: 31.4573, loss: 0.511868, emaLoss: 0.50609, gradNorm: 0.04228, lrMuon: 0.02, stepMs: 613.47, tokensPerSec: 3418521, skippedSteps: 0 },
  { step: 17500, tokensBillion: 36.7002, loss: 0.476566, emaLoss: 0.488994, gradNorm: 0.042328, lrMuon: 0.02, stepMs: 613.62, tokensPerSec: 3417689, skippedSteps: 0 },
  { step: 20000, tokensBillion: 41.943, loss: 0.47809, emaLoss: 0.474768, gradNorm: 0.053244, lrMuon: 0.02, stepMs: 613.74, tokensPerSec: 3416993, skippedSteps: 0 },
  { step: 22500, tokensBillion: 47.1859, loss: 0.488626, emaLoss: 0.466279, gradNorm: 0.048259, lrMuon: 0.02, stepMs: 613.75, tokensPerSec: 3416948, skippedSteps: 0 },
  { step: 25000, tokensBillion: 52.4288, loss: 0.445161, emaLoss: 0.456407, gradNorm: 0.057857, lrMuon: 0.02, stepMs: 613.77, tokensPerSec: 3416858, skippedSteps: 0 },
  { step: 27500, tokensBillion: 57.6717, loss: 0.462009, emaLoss: 0.450502, gradNorm: 0.063447, lrMuon: 0.02, stepMs: 613.74, tokensPerSec: 3416984, skippedSteps: 0 },
  { step: 30000, tokensBillion: 62.9146, loss: 0.454488, emaLoss: 0.442745, gradNorm: 0.125844, lrMuon: 0.02, stepMs: 613.95, tokensPerSec: 3415809, skippedSteps: 0 },
  { step: 32500, tokensBillion: 68.1574, loss: 0.424637, emaLoss: 0.438426, gradNorm: 0.073937, lrMuon: 0.02, stepMs: 613.96, tokensPerSec: 3415795, skippedSteps: 0 },
  { step: 35000, tokensBillion: 73.4003, loss: 0.431343, emaLoss: 0.431419, gradNorm: 0.068219, lrMuon: 0.02, stepMs: 614.13, tokensPerSec: 3414841, skippedSteps: 0 },
  { step: 37500, tokensBillion: 78.6432, loss: 0.448338, emaLoss: 0.428513, gradNorm: 0.107579, lrMuon: 0.02, stepMs: 614.07, tokensPerSec: 3415194, skippedSteps: 0 },
  { step: 40000, tokensBillion: 83.8861, loss: 0.418025, emaLoss: 0.423021, gradNorm: 0.057924, lrMuon: 0.02, stepMs: 614.05, tokensPerSec: 3415296, skippedSteps: 0 },
  { step: 40500, tokensBillion: 84.9347, loss: 0.383852, emaLoss: 0.399956, gradNorm: 0.07146, lrMuon: 0.014898, stepMs: 614.07, tokensPerSec: 3415185, skippedSteps: 0 },
  { step: 41500, tokensBillion: 87.0318, loss: 0.382684, emaLoss: 0.374476, gradNorm: 0.055422, lrMuon: 0.011163, stepMs: 613.99, tokensPerSec: 3415585, skippedSteps: 0 },
  { step: 42500, tokensBillion: 89.129, loss: 0.365697, emaLoss: 0.355747, gradNorm: 0.057109, lrMuon: 0.008592, stepMs: 614.13, tokensPerSec: 3414841, skippedSteps: 0 },
  { step: 43500, tokensBillion: 91.2261, loss: 0.338515, emaLoss: 0.339362, gradNorm: 0.063271, lrMuon: 0.006502, stepMs: 614.16, tokensPerSec: 3414691, skippedSteps: 0 },
  { step: 45000, tokensBillion: 94.3718, loss: 0.327349, emaLoss: 0.318397, gradNorm: 0.052757, lrMuon: 0.003867, stepMs: 614.23, tokensPerSec: 3414275, skippedSteps: 0 },
  { step: 46500, tokensBillion: 97.5176, loss: 0.312405, emaLoss: 0.302354, gradNorm: 0.051519, lrMuon: 0.001605, stepMs: 614.24, tokensPerSec: 3414229, skippedSteps: 0 },
  { step: 47684, tokensBillion: 100.0006, loss: 0.293856, emaLoss: 0.293398, gradNorm: 0.054285, lrMuon: 0, stepMs: 417.55, tokensPerSec: 5022566, skippedSteps: 0 }
]

export const ZEALOT_STAGE1_EVALS: ReadonlyArray<ZealotStage1EvalPoint> = [
  { step: 5000, code1kNll: 0.311607, code1kBpc: 0.130305, cli1kNll: 1.175815, cli1kBpc: 0.491693 },
  { step: 10000, code1kNll: 0.263107, code1kBpc: 0.110024, cli1kNll: 1.122598, cli1kBpc: 0.46944 },
  { step: 15000, code1kNll: 0.252107, code1kBpc: 0.105424, cli1kNll: 1.094121, cli1kBpc: 0.457531 },
  { step: 20000, code1kNll: 0.251094, code1kBpc: 0.105001, cli1kNll: 1.134569, cli1kBpc: 0.474446 },
  { step: 25000, code1kNll: 0.254576, code1kBpc: 0.106457, cli1kNll: 1.176824, cli1kBpc: 0.492115 },
  { step: 30000, code1kNll: 0.244316, code1kBpc: 0.102166, cli1kNll: 1.168404, cli1kBpc: 0.488594 },
  { step: 35000, code1kNll: 0.241031, code1kBpc: 0.100792, cli1kNll: 1.153406, cli1kBpc: 0.482323 },
  { step: 40000, code1kNll: 0.245658, code1kBpc: 0.102727, cli1kNll: 1.181581, cli1kBpc: 0.494105 },
  { step: 45000, code1kNll: 0.236617, code1kBpc: 0.098947, cli1kNll: 1.203093, cli1kBpc: 0.5031 },
  { step: 47684, code1kNll: 0.237817, code1kBpc: 0.099449, cli1kNll: 1.217877, cli1kBpc: 0.509283 }
]

export const ZEALOT_STAGE2_DEFAULT_STEPS: ReadonlyArray<ZealotTrainingStepPoint> = [
  { step: 1, tokensBillion: 0.0021, loss: 0.64599, emaLoss: 0.64599, gradNorm: 1.451115, lrMuon: 0.019764, stepMs: 4898.91, tokensPerSec: 428086, skippedSteps: 0 },
  { step: 200, tokensBillion: 0.4194, loss: 0.406382, emaLoss: 0.403419, gradNorm: 0.089507, lrMuon: 0.016656, stepMs: 4343.69, tokensPerSec: 482804, skippedSteps: 0 },
  { step: 400, tokensBillion: 0.8389, loss: 0.379106, emaLoss: 0.37659, gradNorm: 0.049701, lrMuon: 0.01527, stepMs: 4343.67, tokensPerSec: 482807, skippedSteps: 0 },
  { step: 600, tokensBillion: 1.2583, loss: 0.358593, emaLoss: 0.364826, gradNorm: 0.062465, lrMuon: 0.014208, stepMs: 4343.59, tokensPerSec: 482815, skippedSteps: 0 },
  { step: 800, tokensBillion: 1.6777, loss: 0.349236, emaLoss: 0.35318, gradNorm: 0.089691, lrMuon: 0.013311, stepMs: 4343.64, tokensPerSec: 482810, skippedSteps: 0 },
  { step: 1050, tokensBillion: 2.202, loss: 0.33456, emaLoss: 0.343497, gradNorm: 0.099943, lrMuon: 0.012337, stepMs: 4744.69, tokensPerSec: 442000, skippedSteps: 0 },
  { step: 1250, tokensBillion: 2.6214, loss: 0.314635, emaLoss: 0.335215, gradNorm: 0.058787, lrMuon: 0.011639, stepMs: 4344.0, tokensPerSec: 482769, skippedSteps: 0 },
  { step: 1450, tokensBillion: 3.0409, loss: 0.316278, emaLoss: 0.328123, gradNorm: 0.063925, lrMuon: 0.010995, stepMs: 4343.86, tokensPerSec: 482786, skippedSteps: 0 },
  { step: 1650, tokensBillion: 3.4603, loss: 0.327736, emaLoss: 0.324532, gradNorm: 0.063878, lrMuon: 0.010394, stepMs: 4343.76, tokensPerSec: 482797, skippedSteps: 0 },
  { step: 1850, tokensBillion: 3.8797, loss: 0.311508, emaLoss: 0.316512, gradNorm: 0.065095, lrMuon: 0.009829, stepMs: 4343.7, tokensPerSec: 482803, skippedSteps: 0 },
  { step: 2050, tokensBillion: 4.2992, loss: 0.308224, emaLoss: 0.313169, gradNorm: 0.068087, lrMuon: 0.009293, stepMs: 4796.62, tokensPerSec: 437215, skippedSteps: 0 },
  { step: 2250, tokensBillion: 4.7186, loss: 0.315635, emaLoss: 0.306015, gradNorm: 0.058897, lrMuon: 0.008783, stepMs: 4343.6, tokensPerSec: 482814, skippedSteps: 0 },
  { step: 2450, tokensBillion: 5.138, loss: 0.310848, emaLoss: 0.300558, gradNorm: 0.057751, lrMuon: 0.008295, stepMs: 4343.7, tokensPerSec: 482804, skippedSteps: 0 },
  { step: 2650, tokensBillion: 5.5575, loss: 0.30143, emaLoss: 0.295734, gradNorm: 0.071651, lrMuon: 0.007827, stepMs: 4343.73, tokensPerSec: 482800, skippedSteps: 0 },
  { step: 2900, tokensBillion: 6.0817, loss: 0.291631, emaLoss: 0.290203, gradNorm: 0.066905, lrMuon: 0.007265, stepMs: 4343.58, tokensPerSec: 482817, skippedSteps: 0 },
  { step: 3100, tokensBillion: 6.5012, loss: 0.27493, emaLoss: 0.285301, gradNorm: 0.065632, lrMuon: 0.006834, stepMs: 4343.63, tokensPerSec: 482811, skippedSteps: 0 },
  { step: 3300, tokensBillion: 6.9206, loss: 0.277487, emaLoss: 0.282056, gradNorm: 0.069289, lrMuon: 0.006416, stepMs: 4343.73, tokensPerSec: 482800, skippedSteps: 0 },
  { step: 3500, tokensBillion: 7.34, loss: 0.276377, emaLoss: 0.278596, gradNorm: 0.067958, lrMuon: 0.00601, stepMs: 4343.68, tokensPerSec: 482806, skippedSteps: 0 },
  { step: 3700, tokensBillion: 7.7595, loss: 0.273654, emaLoss: 0.274479, gradNorm: 0.051333, lrMuon: 0.005616, stepMs: 4343.59, tokensPerSec: 482816, skippedSteps: 0 },
  { step: 3900, tokensBillion: 8.1789, loss: 0.266913, emaLoss: 0.270775, gradNorm: 0.069646, lrMuon: 0.005232, stepMs: 4343.59, tokensPerSec: 482815, skippedSteps: 0 },
  { step: 4100, tokensBillion: 8.5983, loss: 0.273944, emaLoss: 0.268057, gradNorm: 0.111608, lrMuon: 0.004858, stepMs: 4343.53, tokensPerSec: 482822, skippedSteps: 0 },
  { step: 4300, tokensBillion: 9.0178, loss: 0.265639, emaLoss: 0.264296, gradNorm: 0.055977, lrMuon: 0.004493, stepMs: 4343.68, tokensPerSec: 482806, skippedSteps: 0 },
  { step: 4550, tokensBillion: 9.542, loss: 0.26969, emaLoss: 0.259642, gradNorm: 0.064311, lrMuon: 0.004049, stepMs: 4343.63, tokensPerSec: 482811, skippedSteps: 0 },
  { step: 4750, tokensBillion: 9.9615, loss: 0.268651, emaLoss: 0.257821, gradNorm: 0.047665, lrMuon: 0.003702, stepMs: 4343.66, tokensPerSec: 482807, skippedSteps: 0 },
  { step: 4950, tokensBillion: 10.3809, loss: 0.240046, emaLoss: 0.253199, gradNorm: 0.072692, lrMuon: 0.003362, stepMs: 4343.67, tokensPerSec: 482806, skippedSteps: 0 },
  { step: 5150, tokensBillion: 10.8003, loss: 0.251627, emaLoss: 0.250469, gradNorm: 0.061008, lrMuon: 0.00303, stepMs: 4343.78, tokensPerSec: 482794, skippedSteps: 0 },
  { step: 5350, tokensBillion: 11.2198, loss: 0.241499, emaLoss: 0.24801, gradNorm: 0.046396, lrMuon: 0.002703, stepMs: 4343.66, tokensPerSec: 482808, skippedSteps: 0 },
  { step: 5550, tokensBillion: 11.6392, loss: 0.2369, emaLoss: 0.244497, gradNorm: 0.052686, lrMuon: 0.002383, stepMs: 4343.72, tokensPerSec: 482801, skippedSteps: 0 },
  { step: 5750, tokensBillion: 12.0586, loss: 0.238849, emaLoss: 0.243356, gradNorm: 0.077146, lrMuon: 0.002068, stepMs: 4343.63, tokensPerSec: 482811, skippedSteps: 0 },
  { step: 5950, tokensBillion: 12.4781, loss: 0.257077, emaLoss: 0.241163, gradNorm: 0.052813, lrMuon: 0.001759, stepMs: 4343.93, tokensPerSec: 482778, skippedSteps: 0 },
  { step: 6150, tokensBillion: 12.8975, loss: 0.23286, emaLoss: 0.237299, gradNorm: 0.058234, lrMuon: 0.001455, stepMs: 4343.8, tokensPerSec: 482792, skippedSteps: 0 },
  { step: 6400, tokensBillion: 13.4218, loss: 0.230764, emaLoss: 0.236014, gradNorm: 0.059371, lrMuon: 0.001082, stepMs: 4343.8, tokensPerSec: 482792, skippedSteps: 0 },
  { step: 6600, tokensBillion: 13.8412, loss: 0.229491, emaLoss: 0.233612, gradNorm: 0.049352, lrMuon: 0.000789, stepMs: 4343.82, tokensPerSec: 482790, skippedSteps: 0 },
  { step: 6800, tokensBillion: 14.2606, loss: 0.223746, emaLoss: 0.232154, gradNorm: 0.056323, lrMuon: 0.0005, stepMs: 4344.33, tokensPerSec: 482733, skippedSteps: 0 },
  { step: 7000, tokensBillion: 14.6801, loss: 0.233211, emaLoss: 0.232326, gradNorm: 0.055763, lrMuon: 0.000215, stepMs: 4343.83, tokensPerSec: 482788, skippedSteps: 0 },
  { step: 7153, tokensBillion: 15.0009, loss: 0.22746, emaLoss: 0.231499, gradNorm: 0.069628, lrMuon: 0.0, stepMs: 260.62, tokensPerSec: 8046915, skippedSteps: 0 }
]

export const ZEALOT_CONTEXT_BASELINES: ReadonlyArray<ZealotContextEvalBaseline> = [
  {
    id: "step40k_zero_shot_4k",
    label: "Step-40k zero-shot 4K",
    geometryLabel: "W=512 · RoPE 50k",
    code1kNll: 0.245293,
    h512Nll: 0.343216,
    h1kNll: 0.367052,
    h2kNll: 0.38889,
    h4kNll: 0.347016,
    h4kPpl: 1.4148,
    exitCodeAcc: 0.9275,
    diagAcc: 0.5274
  },
  {
    id: "step40k_native_1k",
    label: "Step-40k native 1K",
    geometryLabel: "W=256 · RoPE 10k",
    code1kNll: 0.172921,
    h512Nll: 0.191343,
    h1kNll: 0.184795,
    h2kNll: 0.204593,
    h4kNll: 0.178238,
    h4kPpl: 1.1951,
    exitCodeAcc: 0.971,
    diagAcc: 0.9492
  }
]

export const ZEALOT_DOMAIN_MIX: ReadonlyArray<ZealotDomainSlice> = [
  {
    id: "agent-trajectories",
    label: "Agent trajectories",
    shareLabel: "50%",
    detail: "Psionic Code goal, tool, diff, and exit traces",
    tone: "ok"
  },
  {
    id: "repo-spans",
    label: "Multi-file repo spans",
    shareLabel: "35%",
    detail: "Long 1K–4K symbol and cross-file context",
    tone: "info"
  },
  {
    id: "stage1-replay",
    label: "Stage-1 replay",
    shareLabel: "15%",
    detail: "Code and CLI anti-forgetting anchor",
    tone: "muted"
  }
]

export const ZEALOT_DEFAULT_CHECKPOINTS: ReadonlyArray<ZealotCheckpointReceipt> = [
  {
    id: "ch325-preflight",
    stage: "forensics",
    title: "Ch. 325 preflight gate",
    status: "completed",
    step: 0,
    tokensBillion: 0,
    emaLoss: 10.394404,
    sizeLabel: "25/25 checks",
    sha256: "b1a537783e6a6ad5c13fd69491d04396b99d72a3899eaef132f60495d5f4341f",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage1/preflight-gate-receipt.json",
    inspectorName: "Preflight gate",
    bullets: ["25/25 forensics passed", "L0 10.3944 vs ln(V)", "0.00e+00 doc bleed", "0 CRLF bytes"],
    summary: "Verified zero mask bleed and exact Stiefel init.",
    issueUrl: "https://github.com/OpenAgentsInc/psionic/issues/1293"
  },
  {
    id: "zlr1-stage2-shards",
    stage: "forensics",
    title: "Stage-2 ExposureLedger",
    status: "completed",
    step: 0,
    tokensBillion: 15.0,
    emaLoss: 0,
    sizeLabel: "84,503 docs",
    sha256: "2dc867445a8bc36b0731bf8e389c6f39ad7fb258180f86fe18a8bcd866bc2605",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage2-shards/",
    inspectorName: "ExposureLedger ZLR1",
    bullets: ["84,503 4K docs scanned", "0 benchmark overlaps", "1,213 sealed digests", "2.1 GiB ZBIN"],
    summary: "Three-layer SHA-256 and 13-gram MinHash firewall.",
    issueUrl: "https://github.com/OpenAgentsInc/openagents/issues/14998"
  },
  {
    id: "stage1-step-40000",
    stage: "stage1",
    title: "Stage-1 step 40,000",
    status: "completed",
    step: 40000,
    tokensBillion: 83.8861,
    emaLoss: 0.423021,
    sizeLabel: "1.53 GiB",
    sha256: "e6c2043a4d459f13c3fbb354c3c09b93dd1964f80704bd32d76ad5ded29bde6d",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage1/step-040000/",
    inspectorName: "Pre-decay branch",
    bullets: ["83.89B 1K tokens", "EMA loss 0.4230", "Code 0.1027 BPC", "Warm Dion3 state"],
    summary: "Pre-decay Stage-1 branch point seeding 4K mid-training.",
    issueUrl: "https://github.com/OpenAgentsInc/psionic/issues/1293"
  },
  {
    id: "stage1-step-47684",
    stage: "stage1",
    title: "Stage-1 step 47,684",
    status: "completed",
    step: 47684,
    tokensBillion: 100.0006,
    emaLoss: 0.293398,
    sizeLabel: "1.53 GiB",
    sha256: "ad83c515844e8ec351d91d29907757120e5be1205f10febbd1b8b729163fe066",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage1/step-047684/",
    inspectorName: "Stage-1 complete",
    bullets: ["100.00B 1K tokens", "EMA loss 0.2934", "Code 0.0989 BPC", "0 skipped steps"],
    summary: "Full 100B WSD cooldown archived on GCS.",
    issueUrl: "https://github.com/OpenAgentsInc/psionic/issues/1293"
  },
  {
    id: "stage2-latest",
    stage: "stage2",
    title: "Mid-train step 7,153",
    status: "completed",
    step: 7153,
    tokensBillion: 15.0009,
    emaLoss: 0.231499,
    sizeLabel: "1.53 GiB",
    sha256: "7ca8472e89c783fc8dd07f0327e665bf01d9da5dad2ba87c54db04a833c24dae",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage2/step-007153/",
    inspectorName: "4K mid-training",
    bullets: ["15.00B/15.0B 4K tokens", "EMA loss 0.2315", "4K PPL 1.2539", "0 skipped steps"],
    summary: "Completed 15B 4K WSD decay.",
    issueUrl: "https://github.com/OpenAgentsInc/psionic/issues/1294"
  },
  {
    id: "zealot-base-v1",
    stage: "distill",
    title: "zealot-base-96m-v1 trunk",
    status: "completed",
    step: 7153,
    tokensBillion: 15.0009,
    emaLoss: 0.231499,
    sizeLabel: "239.4 MB BF16",
    sha256: "c5bbcae6cd3148f782cea409f0b858e7cf692dc2ff4230203e07fc3874a618f5",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-base-96m-v1/",
    inspectorName: "Frozen v1 trunk",
    bullets: ["94.57M GQA 12:2", "98.55% exit-code acc", "98.65% diag acc", "HF + BEP-52 live"],
    summary: "Apache-2.0 trunk frozen on HF.",
    issueUrl: "https://github.com/OpenAgentsInc/psionic/issues/1294"
  },
  {
    id: "zealot-gate-q8-v1",
    stage: "distill",
    title: "zealot-gate-96m-q8-v1",
    status: "completed",
    step: 2000,
    tokensBillion: 15.0009,
    emaLoss: 0.488388,
    sizeLabel: "95.30 MB FeQ8",
    sha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
    gcsPath: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q8-v1/",
    inspectorName: "Shipped FeQ8 gate",
    bullets: ["95.30 MB symmetric Q8", "2.36 ms M5 Max P99", "ECE 0.0000 (50k)", "-25.66% TB4.1 tok"],
    summary: "Default-on reflex in Psionic Code.",
    issueUrl: "https://github.com/OpenAgentsInc/openagents/issues/15000"
  }
]

export const ZEALOT_UNCENSORED_ARTIFACTS: ReadonlyArray<ZealotUncensoredArtifact> = [
  {
    id: "opus-safeguards",
    title: "Opus 5.6 audit",
    subtitle: "3,459 probes · 121 censored pretraining subtopics",
    href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md",
    tone: "warn"
  },
  {
    id: "pretraining-uncensored",
    title: "Pretraining Uncensored",
    subtitle: "Open book covering every blocked pretraining derivation",
    href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/books/pretraining-uncensored/README.md",
    tone: "ok"
  },
  {
    id: "ml-from-scratch",
    title: "ML From Scratch",
    subtitle: "360 pages · +42 frontier pretraining chapters",
    href: "https://openagents.gitbook.io/psionic-ml-from-scratch",
    tone: "ok"
  },
  {
    id: "tassadar-plan",
    title: "Tassadar DiLoCo plan",
    subtitle: "Distributed outer-step training & BEP-52 Earn seeding",
    href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-21-earn-distributed-zealot-training-plan.md",
    tone: "info"
  }
]

export const buildZealotDataflowNodeDetails = (input: {
  readonly stage2Step: number
  readonly stage2TotalSteps: number
  readonly stage2TokensBillion: number
  readonly stage2EmaLoss: number
  readonly stage2TokPerSec: number
  readonly stage2LatestSha: string
  readonly trunkFrozen: boolean
}): ReadonlyArray<ZealotDataflowNodeDetail> => {
  const pct = Math.min(100, (input.stage2Step / Math.max(1, input.stage2TotalSteps)) * 100).toFixed(1)
  const tokPerSecLabel = `${(input.stage2TokPerSec / 1_000_000).toFixed(2)}M tok/s`
  return [
    {
      unitId: "corpus-1k",
      inspectorName: "Stage-1 corpus",
      bullets: ["100.0B 1K tokens", "45% code, 25% diffs", "15% CI, 10% CLI", "Feistel O(1) shuffle"],
      summary: "Licensed code, diffs, CI logs.",
      details: [
        { label: "Tokenizer", value: "zealot-bpe-32k (129,944 B)" },
        { label: "BPE SHA-256", value: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99", copy: true }
      ],
      href: "https://github.com/OpenAgentsInc/openagents/issues/14998",
      hrefLabel: "Issue"
    },
    {
      unitId: "corpus-4k",
      inspectorName: "4K harness mix",
      bullets: ["15.0B 4K tokens", "50% agent traces", "35% repo, 15% replay", "84,503 clean docs"],
      summary: "Goal, tool, diff, and CLI spans.",
      details: [
        { label: "ZLR1 receipt", value: "2dc867445a8bc36b0731bf8e389c6f39ad7fb258180f86fe18a8bcd866bc2605", copy: true },
        { label: "GCS shards", value: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage2-shards/", copy: true }
      ],
      href: "https://github.com/OpenAgentsInc/psionic/issues/1294",
      hrefLabel: "Issue"
    },
    {
      unitId: "bep52-earn",
      inspectorName: "Earn BEP-52 swarm",
      bullets: ["Tassadar W4 rollouts", "SO-09 20ms replay", "BEP-52 shard seeding", "Owner-first preemption"],
      summary: "Idle Macs verify & seed shards.",
      details: [
        { label: "Transport", value: "openagents-swarm BEP-52 + Feistel leases" },
        { label: "Validator gate", value: "W + V VRF replay + secret-scrub.coax" }
      ],
      href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-21-earn-distributed-zealot-training-plan.md",
      hrefLabel: "Plan"
    },
    {
      unitId: "exposure-gate",
      inspectorName: "ExposureLedger gate",
      bullets: ["1,213 sealed digests", "0 benchmark leaks", "Ch. 325 25/25 green", "L0 10.3944 nats"],
      summary: "Blocks SHA-256 & 13-gram leaks.",
      details: [
        { label: "ZLI1 index", value: "b1a537783e6a6ad5c13fd69491d04396b99d72a3899eaef132f60495d5f4341f", copy: true },
        { label: "Protected sets", value: "TB 4.1, TB 2.0, SWE-bench, LiveCodeBench, SciCode, CyberGym" }
      ],
      href: "https://github.com/OpenAgentsInc/openagents/issues/14998",
      hrefLabel: "Issue"
    },
    {
      unitId: "stage1-pretrain",
      inspectorName: "Stage-1 100B run",
      bullets: ["47,684/47,684 steps", "EMA 10.40 to 0.2934", "Code 0.0989 BPC", "3.42M tok/s (0 skips)"],
      summary: "100B 1K Dion3 on 32 v5p chips.",
      details: [
        { label: "step-040000 SHA", value: "e6c2043a4d459f13c3fbb354c3c09b93dd1964f80704bd32d76ad5ded29bde6d", copy: true },
        { label: "step-047684 SHA", value: "ad83c515844e8ec351d91d29907757120e5be1205f10febbd1b8b729163fe066", copy: true }
      ],
      href: "https://github.com/OpenAgentsInc/psionic/issues/1293",
      hrefLabel: "Issue"
    },
    {
      unitId: "stage2-midtrain",
      inspectorName: "4K mid-training",
      bullets: [
        `Step ${input.stage2Step.toLocaleString()}/${input.stage2TotalSteps.toLocaleString()} (${pct}%)`,
        `${input.stage2TokensBillion.toFixed(2)}B/15.0B tokens`,
        `EMA loss ${input.stage2EmaLoss.toFixed(4)}`,
        `${tokPerSecLabel} (0 skips)`
      ],
      summary: input.trunkFrozen
        ? "15B 4K done; froze v1 trunk."
        : "4K WSD decay from step 40k.",
      details: [
        { label: "Geometry", value: "seq=4096, W=512, global={3,7,11,15}, RoPE theta=50000" },
        { label: "HBM footprint", value: "66.87 / 95.73 GiB per v5p chip (mb=4, 32 replicas)" },
        { label: "Latest SHA-256", value: input.stage2LatestSha, copy: true }
      ],
      href: "https://github.com/OpenAgentsInc/psionic/issues/1294",
      hrefLabel: "Issue"
    },
    {
      unitId: "tassadar-diloco",
      inspectorName: "Tassadar DiLoCo",
      bullets: ["H=200..500 inner steps", "12–95 MB SparseLoCo", "Ch. 273 Multi-Krum", "FP64 Null(U) guard"],
      summary: "Byzantine outer-step merge.",
      details: [
        { label: "Coax authority", value: "psionic/lib/peer/{train-verify,quarantine-opt,release-promote}.coax" },
        { label: "Promotion gate", value: "SO-09 MicroBench + Ch. 274 quarantine + K=3 survival" }
      ],
      href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-21-earn-distributed-zealot-training-plan.md",
      hrefLabel: "Plan"
    },
    {
      unitId: "zealot-castes",
      inspectorName: "Zealot v1 stack",
      bullets: ["94.57M GQA 12:2", "95.19 MB FeZealotQ8", "13-gate cand + BIO", "0B KV eviction"],
      summary: "Trunk + heads in Psionic Code.",
      details: [
        { label: "Architecture", value: "16L, d=768, d_ff=1280, QK-RMSNorm, Sigmoid Attn Gate" },
        { label: "M3 teacher data", value: "2.05M Apache-2.0 states + 492k 6-family hard negatives" }
      ],
      href: "https://github.com/OpenAgentsInc/openagents/issues/15003",
      hrefLabel: "Epic"
    },
    {
      unitId: "zealot-base-v1",
      inspectorName: "zealot-base-96m-v1",
      bullets: ["239.4 MB BF16 trunk", "4,096 bidirectional ctx", "98.55% exit-code acc", "Apache-2.0 weights"],
      summary: "Clean-room trunk on HF & BEP-52.",
      details: [
        { label: "Hugging Face", value: "OpenAgents/zealot-base-96m-v1@4704af6ade3b", copy: true },
        { label: "BEP-52 btmh", value: "urn:btmh:1220b5cee3da755b91c42f0c2ae245d2fc7838d7cb79066a5cafa5749a10b353a409", copy: true }
      ],
      href: "https://huggingface.co/OpenAgents/zealot-base-96m-v1",
      hrefLabel: "Weights"
    },
    {
      unitId: "zealot-gate-q8",
      inspectorName: "zealot-gate-96m-q8",
      bullets: ["95.30 MB symmetric Q8", "2.36 ms M5 Max P99", "+8.33 pp TB 2.0 lift", "-25.66% TB 4.1 tok"],
      summary: "Default-on reflex; 0B KV eviction.",
      details: [
        { label: "Hugging Face", value: "OpenAgents/zealot-gate-96m-q8-v1@0b4c4cc7e6cb", copy: true },
        { label: "BEP-52 btmh", value: "urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f", copy: true }
      ],
      href: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
      hrefLabel: "Weights"
    }
  ]
}

export const CANONICAL_ZEALOT_TRAINING_RUN: ZealotTrainingRunSnapshot = {
  schemaVersion: ZEALOT_TRAINING_RUN_SCHEMA_VERSION,
  status: "trunk_frozen",
  liveGcsSynced: true,
  updatedAtIso: "2026-12-23T14:55:00Z",
  podSlice: "6/6 Shipped · zealot-gate-96m-q8-v1 Live (HF + BEP-52 + TB 4.1 Promoted)",
  stage1TotalSteps: 47684,
  stage1CompletedSteps: 47684,
  stage1TokensBillion: 100.0006,
  stage2TotalSteps: 7153,
  stage2CurrentStep: 7153,
  stage2TokensBillion: 15.0009,
  stage2TargetTokensBillion: 15.0,
  stage2LatestEmaLoss: 0.231499,
  stage2LatestLoss: 0.22746,
  stage2StepMs: 4343.8,
  stage2TokensPerSec: 482792,
  totalSkippedSteps: 0,
  stage1Steps: [...ZEALOT_STAGE1_STEPS],
  stage1Evals: [...ZEALOT_STAGE1_EVALS],
  stage2Steps: [...ZEALOT_STAGE2_DEFAULT_STEPS],
  contextBaselines: [...ZEALOT_CONTEXT_BASELINES],
  domainMix: [...ZEALOT_DOMAIN_MIX],
  checkpoints: [...ZEALOT_DEFAULT_CHECKPOINTS],
  uncensoredArtifacts: [...ZEALOT_UNCENSORED_ARTIFACTS],
  nodeDetails: [
    ...buildZealotDataflowNodeDetails({
      stage2Step: 7153,
      stage2TotalSteps: 7153,
      stage2TokensBillion: 15.0009,
      stage2EmaLoss: 0.231499,
      stage2TokPerSec: 482792,
      stage2LatestSha: "c5bbcae6cd3148f782cea409f0b858e7cf692dc2ff4230203e07fc3874a618f5",
      trunkFrozen: true
    })
  ]
}

export const parseZealotMetricsJsonl = (
  raw: string
): {
  readonly steps: ReadonlyArray<ZealotTrainingStepPoint>
  readonly evals: ReadonlyArray<ZealotStage1EvalPoint>
} => {
  const steps: Array<ZealotTrainingStepPoint> = []
  const evals: Array<ZealotStage1EvalPoint> = []
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim()
    if (!line.startsWith("{") || !line.endsWith("}")) continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if (obj["event"] === "eval" && typeof obj["step"] === "number") {
        if (typeof obj["code1kNll"] === "number" && typeof obj["code1kBpc"] === "number") {
          evals.push({
            step: obj["step"],
            code1kNll: obj["code1kNll"],
            code1kBpc: obj["code1kBpc"],
            cli1kNll: typeof obj["cli1kNll"] === "number" ? obj["cli1kNll"] : 0,
            cli1kBpc: typeof obj["cli1kBpc"] === "number" ? obj["cli1kBpc"] : 0
          })
        }
        continue
      }
      if (
        typeof obj["step"] === "number" &&
        typeof obj["tokensBillion"] === "number" &&
        typeof obj["loss"] === "number" &&
        typeof obj["emaLoss"] === "number"
      ) {
        steps.push({
          step: obj["step"],
          tokensBillion: obj["tokensBillion"],
          loss: obj["loss"],
          emaLoss: obj["emaLoss"],
          gradNorm: typeof obj["gradNorm"] === "number" ? obj["gradNorm"] : 0,
          lrMuon: typeof obj["lrMuon"] === "number" ? obj["lrMuon"] : 0,
          stepMs: typeof obj["stepMs"] === "number" ? obj["stepMs"] : 0,
          tokensPerSec: typeof obj["tokensPerSec"] === "number" ? obj["tokensPerSec"] : 0,
          skippedSteps: typeof obj["skippedSteps"] === "number" ? obj["skippedSteps"] : 0
        })
      }
    } catch {
      // Ignore malformed trailing partial line
    }
  }
  return { steps, evals }
}

const downsampleStepSeries = (
  points: ReadonlyArray<ZealotTrainingStepPoint>,
  maxPoints = 48
): ReadonlyArray<ZealotTrainingStepPoint> => {
  if (points.length <= maxPoints) return points
  const out: Array<ZealotTrainingStepPoint> = []
  const lastIdx = points.length - 1
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? lastIdx : Math.round((i * lastIdx) / (maxPoints - 1))
    const pt = points[idx]
    if (pt && (out.length === 0 || out[out.length - 1]!.step !== pt.step)) {
      out.push(pt)
    }
  }
  return out
}

export const mergeLiveZealotGcsMetrics = (input: {
  readonly stage2MetricsJsonl?: string | null | undefined
  readonly stage2LatestTag?: string | null | undefined
  readonly stage2LatestManifestJson?: string | null | undefined
  readonly frozenSha256Sums?: string | null | undefined
  readonly fetchedAtIso: string
}): ZealotTrainingRunSnapshot => {
  const parsed = input.stage2MetricsJsonl
    ? parseZealotMetricsJsonl(input.stage2MetricsJsonl)
    : { steps: [], evals: [] }
  const s2All = parsed.steps.length > 0 ? parsed.steps : CANONICAL_ZEALOT_TRAINING_RUN.stage2Steps
  const s2Sampled = downsampleStepSeries(s2All, 48)
  const latestPt = s2All[s2All.length - 1] ?? ZEALOT_STAGE2_DEFAULT_STEPS[ZEALOT_STAGE2_DEFAULT_STEPS.length - 1]!

  let latestManifestSha = "ce09f644045fe51a581db85d38625cc97aa7d9aca5e7b1abb5e3719c7e3016fe"
  let latestManifestStep = 1000
  let latestManifestEma = latestPt.emaLoss
  if (input.stage2LatestManifestJson) {
    try {
      const m = JSON.parse(input.stage2LatestManifestJson) as Record<string, unknown>
      if (typeof m["stateSha256"] === "string" && m["stateSha256"].length >= 16) {
        latestManifestSha = m["stateSha256"]
      }
      if (typeof m["step"] === "number") latestManifestStep = m["step"]
      if (typeof m["emaLoss"] === "number") latestManifestEma = m["emaLoss"]
    } catch {
      // keep default
    }
  }

  let frozenSha = ""
  if (input.frozenSha256Sums && input.frozenSha256Sums.trim().length > 0) {
    const firstHex = input.frozenSha256Sums.trim().match(/\b([0-9a-f]{64})\b/i)
    if (firstHex?.[1]) frozenSha = firstHex[1].toLowerCase()
  }
  const trunkFrozen =
    frozenSha.length === 64 || latestPt.step >= CANONICAL_ZEALOT_TRAINING_RUN.stage2TotalSteps

  const tagClean = (input.stage2LatestTag ?? "").trim() || `step-${String(latestManifestStep).padStart(6, "0")}`
  const tokPerSecLabel = `${(latestPt.tokensPerSec / 1_000_000).toFixed(2)}M tok/s`

  const checkpoints = CANONICAL_ZEALOT_TRAINING_RUN.checkpoints.map((cp) => {
    if (cp.id === "stage2-latest") {
      return {
        ...cp,
        title: `Mid-train step ${latestPt.step.toLocaleString()}`,
        status: (trunkFrozen ? "completed" : "active") as "completed" | "active",
        step: latestPt.step,
        tokensBillion: latestPt.tokensBillion,
        emaLoss: latestPt.emaLoss,
        sha256: latestManifestSha,
        gcsPath: `gs://openagentsgemini-psionic-ergo-us/zealot-v1/stage2/${tagClean}/`,
        bullets: [
          `${latestPt.tokensBillion.toFixed(2)}B/15.0B 4K tokens`,
          `EMA loss ${latestPt.emaLoss.toFixed(4)}`,
          "RoPE 50k (W=512)",
          tokPerSecLabel
        ]
      }
    }
    if (cp.id === "zealot-base-v1" && trunkFrozen) {
      return {
        ...cp,
        status: "completed" as const,
        emaLoss: latestManifestEma,
        sha256: frozenSha || latestManifestSha,
        summary: "Frozen BF16 trunk archived with SHA-256 manifest."
      }
    }
    return cp
  })

  return {
    ...CANONICAL_ZEALOT_TRAINING_RUN,
    status: trunkFrozen ? "trunk_frozen" : "stage2_active",
    liveGcsSynced: true,
    updatedAtIso: input.fetchedAtIso,
    stage2CurrentStep: latestPt.step,
    stage2TokensBillion: latestPt.tokensBillion,
    stage2LatestEmaLoss: latestPt.emaLoss,
    stage2LatestLoss: latestPt.loss,
    stage2StepMs: latestPt.stepMs,
    stage2TokensPerSec: latestPt.tokensPerSec,
    totalSkippedSteps: latestPt.skippedSteps,
    stage2Steps: [...s2Sampled],
    checkpoints,
    nodeDetails: [
      ...buildZealotDataflowNodeDetails({
        stage2Step: latestPt.step,
        stage2TotalSteps: CANONICAL_ZEALOT_TRAINING_RUN.stage2TotalSteps,
        stage2TokensBillion: latestPt.tokensBillion,
        stage2EmaLoss: latestPt.emaLoss,
        stage2TokPerSec: latestPt.tokensPerSec,
        stage2LatestSha: frozenSha || latestManifestSha,
        trunkFrozen
      })
    ]
  }
}
