import { z } from "zod";
import { DESIGN_TEMPLATE_IDS } from "../design-templates";

export const designTemplateIdSchema = z.enum(DESIGN_TEMPLATE_IDS);

export const designInputSchema = z.union([
  z.strictObject({ template: designTemplateIdSchema }),
  z.strictObject({ content: z.string() }),
]);

export const designFileResponseSchema = z.strictObject({
  exists: z.boolean(),
  content: z.string().nullable(),
  truncated: z.boolean(),
  maxBytes: z.number().int().positive(),
});

export const deleteDesignResponseSchema = z.strictObject({
  removed: z.boolean(),
});

export type DesignInput = z.infer<typeof designInputSchema>;
export type DesignFileResponse = z.infer<typeof designFileResponseSchema>;
export type DeleteDesignResponse = z.infer<typeof deleteDesignResponseSchema>;
