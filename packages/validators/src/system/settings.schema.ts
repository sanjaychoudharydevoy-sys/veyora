import { z } from "zod";

export const updateSettingsSchema = z.object({
  storeName: z.string().min(1, "Store name is required").trim(),
  currency: z
    .string()
    .min(1, "Currency is required")
    .trim()
    .refine(
      (val) => val.toUpperCase() === "INR" || val.toUpperCase().startsWith("INR "),
      "Only INR currency is currently supported"
    ),
  freeShippingThreshold: z.coerce.number().min(0, "Threshold must be non-negative"),
  standardShippingFee: z.coerce
    .number()
    .min(0, "Standard shipping fee must be non-negative")
    .optional(),
  expressShippingFee: z.coerce
    .number()
    .min(0, "Express shipping fee must be non-negative")
    .optional(),
  taxRate: z.coerce
    .number()
    .min(0, "Tax rate must be >= 0")
    .max(1, "Tax rate must be a decimal <= 1 (e.g. 0.18 for 18%)")
    .optional(),
  taxInclusive: z.boolean().optional(),
  enableExpress: z.boolean(),
});

export type UpdateSettingsInput = z.input<typeof updateSettingsSchema>;
export type UpdateSettingsData = z.output<typeof updateSettingsSchema>;
