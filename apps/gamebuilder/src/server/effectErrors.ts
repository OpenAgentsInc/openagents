/**
 * Schema-backed Effect v4 tagged errors for `@openagentsinc/gamebuilder` services (#14509).
 */
import { Schema } from "effect"

export class GameBuilderServiceError extends Schema.TaggedError<GameBuilderServiceError>()(
  "GameBuilderServiceError",
  {
    service: Schema.String,
    code: Schema.String,
    message: Schema.String
  }
) {}

export class NotificationDeliveryError extends Schema.TaggedError<NotificationDeliveryError>()(
  "NotificationDeliveryError",
  {
    channel: Schema.String,
    recipient: Schema.String,
    message: Schema.String
  }
) {}
