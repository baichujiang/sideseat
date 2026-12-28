import { z } from "zod";

import { apnsEnvironments } from "@/lib/push/apns-env";

const installation = {
  installationId: z.string().uuid().optional(),
  generation: z.number().int().min(1).max(2_147_483_647).optional(),
};
function completeGeneration(data: { installationId?: string; generation?: number; revocationKey?: string }) {
  return (!data.installationId && !data.generation)
    || Boolean(data.installationId && data.generation && data.revocationKey);
}

export const nativePushRegisterSchema = z.object({
  ...installation,
  token: z.string().min(1).max(512),
  revocationKey: z.string().uuid().optional(),
  deviceId: z.string().min(1).max(256).optional(),
  platform: z.enum(["ios", "android"]),
  environment: z.enum(apnsEnvironments).optional(),
  userAgent: z.string().max(512).optional(),
}).refine(data => completeGeneration(data) && (!data.installationId || (data.platform === "ios" && data.deviceId)),
  "An iOS installation requires a generation, revocation key and device ID.");

export type NativePushRegisterInput = z.infer<typeof nativePushRegisterSchema>;

export const nativePushUnregisterSchema = z.object({
  ...installation,
  token: z.string().min(1).max(512),
  revocationKey: z.string().uuid().optional(),
}).refine(completeGeneration, "An installation requires a generation and revocation key.");

export type NativePushUnregisterInput = z.infer<typeof nativePushUnregisterSchema>;
