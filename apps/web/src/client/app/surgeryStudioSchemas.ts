// Firm reason: 6 (Focused Effect Schema fields for Behavioral Surgery 3D Studio state on AppModel, keeping schemas.ts modular and under the 1500-line ceiling).
import { Schema } from "effect"
import {
  SurgeryModelFamilySchema,
  SurgeryStudioSnapshotSchema,
  SurgeryViewerAccentSchema,
  SurgeryVizModeSchema
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"

export const SURGERY_STUDIO_MODEL_SCHEMA_FIELDS = {
  surgeryStudioMode: SurgeryVizModeSchema,
  surgeryStudioFamily: SurgeryModelFamilySchema,
  surgeryStudioArmId: Schema.Literals(["arm1_base", "arm2_spellbreaker", "arm3_psionic"]),
  surgeryStudioSelectedLayer: Schema.Number,
  surgeryStudioAccent: SurgeryViewerAccentSchema,
  surgeryStudioFrozen: Schema.Boolean,
  surgeryStudioShowLabels: Schema.Boolean,
  surgeryStudioProtectEdited: Schema.Boolean,
  surgeryStudioDetailsOpen: Schema.Boolean,
  surgeryStudioSubpanel: Schema.Literals(["inspector", "marketplace", "commission"]),
  surgeryStudioPoppedOut: Schema.Boolean,
  surgeryStudioSnapshot: Schema.NullOr(SurgeryStudioSnapshotSchema),
  surgeryStudioStatusNote: Schema.NullOr(Schema.String),
  surgeryStudioHotSwapBusy: Schema.Boolean
} as const
