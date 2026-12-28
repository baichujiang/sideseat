import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });

// Existing clients send UTC, numeric offsets or minute precision. Validate the
// canonical spelling without rewriting the value used for idempotent retries.
export const absoluteTime = z.string().refine(value => {
  const canonical = value
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
    .replace(/(T\d{2}:\d{2})(?=Z|[+-])/, "$1:00");
  return timestamp.safeParse(canonical).success && Number.isFinite(Date.parse(value));
}, "Choose a valid date and time with a UTC offset.");
