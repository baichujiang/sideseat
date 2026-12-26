import { checkPublishedText } from "@/lib/validators/published-text";
import {
  SocialIntentTopic,
  SportTag,
  TogetherMode,
} from "@prisma/client";
import { z } from "zod";
import { intentTimePreferenceSchema } from "@/lib/v2/intent-timing";

const MIN_WINDOW_MS = 30 * 60 * 1_000;
const MAX_WINDOW_MS = 12 * 60 * 60 * 1_000;

function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export const weeklyIntentTimeWindowSchema = z
  .object({
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((value, ctx) => {
    const duration =
      new Date(value.endAt).getTime() - new Date(value.startAt).getTime();
    if (duration < MIN_WINDOW_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["endAt"],
        message: "A time window must be at least 30 minutes.",
      });
    } else if (duration > MAX_WINDOW_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["endAt"],
        message: "A time window cannot exceed 12 hours.",
      });
    }
  });

const weeklyIntentWindowsSchema = z
  .array(weeklyIntentTimeWindowSchema)
  .max(7)
  .superRefine((windows, ctx) => {
    const sorted = windows
      .map((window, index) => ({
        index,
        startAt: new Date(window.startAt).getTime(),
        endAt: new Date(window.endAt).getTime(),
      }))
      .sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt);
    for (let index = 1; index < sorted.length; index += 1) {
      if (sorted[index]!.startAt < sorted[index - 1]!.endAt) {
        ctx.addIssue({
          code: "custom",
          path: [sorted[index]!.index],
          message: "Time windows cannot overlap.",
        });
      }
    }
  });

const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(validTimeZone, "Choose a valid IANA time zone.");

const sportTagSchema = z.nativeEnum(SportTag).nullable().optional();
const sportOtherNoteSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .superRefine(checkPublishedText)
  .nullable()
  .optional();
const studyGoalSchema = z
  .string()
  .trim()
  .max(80)
  .nullable()
  .transform((value) => value === "" ? null : value)
  .superRefine((value, ctx) => {
    if (value) checkPublishedText(value, ctx);
  })
  .optional();
const activityTextSchema = z
  .string()
  .trim()
  .max(80)
  .nullable()
  .transform((value) => value === "" ? null : value)
  .superRefine((value, ctx) => {
    if (value) checkPublishedText(value, ctx);
  })
  .optional();

type ActivityTextSelection = Readonly<{
  topic?: SocialIntentTopic;
  activityText?: string | null;
}>;

function validateActivityTextSelection(
  value: ActivityTextSelection,
  ctx: z.RefinementCtx,
) {
  if (
    value.topic !== undefined &&
    (value.topic === SocialIntentTopic.STUDY ||
      value.topic === SocialIntentTopic.SPORTS) &&
    typeof value.activityText === "string"
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["activityText"],
      message: "Use the topic-specific activity field for Study or Sports.",
    });
  }
}

type SportSelection = Readonly<{
  topic?: SocialIntentTopic;
  sportTag?: SportTag | null;
  sportOtherNote?: string | null;
}>;

function validateSportSelection(
  value: SportSelection,
  ctx: z.RefinementCtx,
) {
  const hasOtherNote = typeof value.sportOtherNote === "string";

  if (
    value.topic !== undefined &&
    value.topic !== SocialIntentTopic.SPORTS
  ) {
    if (value.sportTag != null) {
      ctx.addIssue({
        code: "custom",
        path: ["sportTag"],
        message: "A sport can only be set for a sports intention.",
      });
    }
    if (hasOtherNote) {
      ctx.addIssue({
        code: "custom",
        path: ["sportOtherNote"],
        message: "A custom sport can only be set for a sports intention.",
      });
    }
    return;
  }

  if (value.sportTag === SportTag.OTHER && !hasOtherNote) {
    ctx.addIssue({
      code: "custom",
      path: ["sportOtherNote"],
      message: "Describe the sport when choosing Other.",
    });
  }

  if (
    value.sportTag !== undefined &&
    value.sportTag !== SportTag.OTHER &&
    hasOtherNote
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["sportOtherNote"],
      message: "A custom sport is only used with Other.",
    });
  }

  if (
    value.topic === SocialIntentTopic.SPORTS &&
    value.sportTag == null &&
    hasOtherNote
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["sportTag"],
      message: "Choose Other before describing a custom sport.",
    });
  }
}

type StudySelection = Readonly<{
  topic?: SocialIntentTopic;
  studyGoal?: string | null;
}>;

function validateStudySelection(
  value: StudySelection,
  ctx: z.RefinementCtx,
) {
  if (
    value.topic !== undefined &&
    value.topic !== SocialIntentTopic.STUDY &&
    typeof value.studyGoal === "string"
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["studyGoal"],
      message: "A study goal can only be set for a study intention.",
    });
  }
}

type TogetherSelection = Readonly<{
  topic?: SocialIntentTopic;
  togetherMode?: TogetherMode;
}>;

function validateTogetherSelection(
  value: TogetherSelection,
  ctx: z.RefinementCtx,
) {
  if (
    value.topic !== undefined &&
    value.topic !== SocialIntentTopic.STUDY &&
    value.togetherMode !== undefined &&
    value.togetherMode !== TogetherMode.SAME_ACTIVITY
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["togetherMode"],
      message: "Parallel mode is currently available only for study intentions.",
    });
  }
}

const intentFields = {
  topic: z.nativeEnum(SocialIntentTopic),
  togetherMode: z.nativeEnum(TogetherMode).optional(),
  studyGoal: studyGoalSchema,
  // General activity details are optional; the topic itself expresses intent.
  activityText: activityTextSchema,
  // A category-only sports intention has no tag. When details specify a sport,
  // matching retains that distinction instead of treating sports as interchangeable.
  sportTag: sportTagSchema,
  sportOtherNote: sportOtherNoteSchema,
  courseId: z.string().trim().min(1).max(191).nullable().optional(),
  timeWindows: weeklyIntentWindowsSchema,
  timePreference: intentTimePreferenceSchema.optional(),
  automaticMatching: z.literal(true).optional(),
  exploreVisible: z.boolean().optional(),
  timeZone: timeZoneSchema,
  note: z.string().trim().max(160).superRefine(checkPublishedText).nullable().optional(),
} as const;

export const weeklyIntentCreateSchema = z
  .object(intentFields)
  .strict()
  .superRefine((value, ctx) => {
    const exact = !value.timePreference || value.timePreference.kind === "EXACT";
    if (exact ? value.timeWindows.length === 0 : value.timeWindows.length !== 0) {
      ctx.addIssue({ code: "custom", path: ["timeWindows"],
        message: exact ? "Choose at least one exact time window." : "Flexible timing must not declare exact availability." });
    }
  })
  .superRefine(validateActivityTextSelection)
  .superRefine(validateSportSelection)
  .superRefine(validateStudySelection)
  .superRefine(validateTogetherSelection);

const weeklyIntentEditSchema = z
  .object({
    action: z.literal("EDIT"),
    expectedVersion: z.number().int().positive(),
    topic: intentFields.topic.optional(),
    togetherMode: intentFields.togetherMode,
    studyGoal: intentFields.studyGoal,
    activityText: intentFields.activityText,
    sportTag: intentFields.sportTag,
    sportOtherNote: intentFields.sportOtherNote,
    courseId: intentFields.courseId,
    timeWindows: intentFields.timeWindows.optional(),
    timePreference: intentFields.timePreference,
    automaticMatching: intentFields.automaticMatching,
    exploreVisible: intentFields.exploreVisible,
    timeZone: intentFields.timeZone.optional(),
    note: intentFields.note,
  })
  .strict()
  .refine(
    (value) =>
      value.topic !== undefined ||
      value.togetherMode !== undefined ||
      value.studyGoal !== undefined ||
      value.activityText !== undefined ||
      value.sportTag !== undefined ||
      value.sportOtherNote !== undefined ||
      value.courseId !== undefined ||
      value.timeWindows !== undefined ||
      value.timePreference !== undefined ||
      value.automaticMatching !== undefined ||
      value.exploreVisible !== undefined ||
      value.timeZone !== undefined ||
      value.note !== undefined,
    { message: "Choose at least one field to edit." },
  )
  .superRefine(validateActivityTextSelection)
  .superRefine(validateSportSelection)
  .superRefine(validateStudySelection)
  .superRefine(validateTogetherSelection);

const weeklyIntentPauseSchema = z
  .object({
    action: z.literal("PAUSE"),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

const weeklyIntentResumeSchema = z
  .object({
    action: z.literal("RESUME"),
    expectedVersion: z.number().int().positive(),
    automaticMatching: intentFields.automaticMatching,
  })
  .strict();

export const weeklyIntentPatchSchema = z.union([
  weeklyIntentEditSchema,
  weeklyIntentPauseSchema,
  weeklyIntentResumeSchema,
]);

export const weeklyIntentEndSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();

export type WeeklyIntentCreateInput = z.infer<
  typeof weeklyIntentCreateSchema
>;
export type WeeklyIntentPatchInput = z.infer<typeof weeklyIntentPatchSchema>;
export type WeeklyIntentEndInput = z.infer<typeof weeklyIntentEndSchema>;
