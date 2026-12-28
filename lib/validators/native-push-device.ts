import { z } from "zod";

import { apnsEnvironments } from "@/lib/push/apns-env";

export const nativePushRegisterSchema = z.object({
  token: z.string().min(1).max(512),
  revocationKey: z.string().uuid().optional(),
  deviceId: z.string().min(1).max(256).optional(),
  platform: z.enum(["ios", "android"]),
  environment: z.enum(apnsEnvironments).optional(),
  userAgent: z.string().max(512).optional(),
});

export type NativePushRegisterInput = z.infer<typeof nativePushRegisterSchema>;

export const nativePushUnregisterSchema = z.object({
  token: z.string().min(1).max(512),
  revocationKey: z.string().uuid().optional(),
});
