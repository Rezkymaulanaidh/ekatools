import { z } from "zod";
import { ANALYTICS_EVENT_TYPES } from "../analytics";

export const ANALYTICS_PAYLOAD_MAX_KEYS = 12;
export const ANALYTICS_PAYLOAD_MAX_KEY_LENGTH = 40;
export const ANALYTICS_PAYLOAD_MAX_STRING_LENGTH = 120;

export const analyticsEventTypeSchema = z.enum(ANALYTICS_EVENT_TYPES);

export const analyticsPayloadSchema = z
  .record(
    z.string().min(1).max(ANALYTICS_PAYLOAD_MAX_KEY_LENGTH),
    z.union([
      z.string().max(ANALYTICS_PAYLOAD_MAX_STRING_LENGTH),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ]),
  )
  .refine((value) => Object.keys(value).length <= ANALYTICS_PAYLOAD_MAX_KEYS, {
    message: `Payload may contain at most ${ANALYTICS_PAYLOAD_MAX_KEYS} keys`,
  });

export const recordAnalyticsEventRequestSchema = z.strictObject({
  type: analyticsEventTypeSchema,
  payload: analyticsPayloadSchema.optional(),
});

export const updateAnalyticsSettingsRequestSchema = z.strictObject({
  enabled: z.boolean(),
});

export type RecordAnalyticsEventRequest = z.infer<typeof recordAnalyticsEventRequestSchema>;
export type UpdateAnalyticsSettingsRequest = z.infer<typeof updateAnalyticsSettingsRequestSchema>;
