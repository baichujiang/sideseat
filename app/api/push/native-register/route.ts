import { requireOnboardedUser } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";
import { error, ok, parseBody } from "@/lib/http";
import { saveNativeDevice } from "@/lib/push/native-registration";
import {
  nativePushRegisterSchema,
  nativePushUnregisterSchema,
} from "@/lib/validators/native-push-device";

/** Registers an APNs/FCM device token from the Capacitor shell. */
export async function POST(request: Request) {
  try {
    const user = await requireOnboardedUser();
    const raw = await request.json();
    const parsed = parseBody(raw, nativePushRegisterSchema);
    if (!parsed.ok) {
      return error(parsed.error, 400);
    }
    const { token, platform, environment, userAgent } = parsed.data;
    const result = await saveNativeDevice(user.id, { token, platform, environment, userAgent }, request.headers.get("user-agent"), "capacitor");
    if (result !== "saved") return error("A newer registration is already active.", 409);

    return ok({ saved: true }, { status: 201 });
  } catch (cause) {
    console.error(cause);
    return error("Unable to save native push device.");
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireOnboardedUser();
    const raw = await request.json();
    const parsed = parseBody(raw, nativePushUnregisterSchema);
    if (!parsed.ok) {
      return error(parsed.error, 400);
    }

    await prisma.nativePushDevice.deleteMany({
      where: { userId: user.id, token: parsed.data.token, revocationHash: null },
    });

    return ok({ removed: true });
  } catch (cause) {
    console.error(cause);
    return error("Unable to remove native push device.");
  }
}
