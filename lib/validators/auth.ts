import { checkPublishedText } from "@/lib/validators/published-text";
import { z } from "zod";

import { schoolDirectory } from "@/lib/constants/schools";

export type LoginUsernameMessages = {
  tooShort: string;
  tooLong: string;
  invalid: string;
  reserved: string;
};

export type SignupPasswordMessages = {
  tooShort: string;
};

export const LOGIN_USERNAME_MESSAGES_EN: LoginUsernameMessages = {
  tooShort: "Username must be at least 2 characters.",
  tooLong: "Username must be at most 32 characters.",
  invalid: "Use only letters, numbers, underscores, and hyphens.",
  reserved: "This username is reserved.",
};

export function loginUsernameField(messages: LoginUsernameMessages) {
  return z
    .string()
    .trim()
    .min(2, messages.tooShort)
    .max(32, messages.tooLong)
    .transform((s) => s.toLowerCase())
    .refine((s) => /^[a-z0-9_-]+$/.test(s), { message: messages.invalid })
    .refine((s) => !s.startsWith("guest_"), { message: messages.reserved })
    .superRefine(checkPublishedText);
}

const usernameSchema = loginUsernameField(LOGIN_USERNAME_MESSAGES_EN);

const SIGNUP_PASSWORD_MESSAGES_EN: SignupPasswordMessages = {
  tooShort: "Password must be at least 8 characters.",
};

const emailFieldSchema = z
  .string()
  .trim()
  .min(3, "Enter your email.")
  .max(254)
  .transform((s) => s.toLowerCase())
  .refine((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), {
    message: "Enter a valid email address.",
  });

const emailAddressShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SignupDisplayNameMessages = {
  tooShort: string;
  tooLong: string;
  notEmailLike: string;
};

/** English copy for API routes (`parseBody`). Client forms pass localized strings from `authForm`. */
export const SIGNUP_DISPLAY_NAME_MESSAGES_EN: SignupDisplayNameMessages = {
  tooShort: "Display name must be at least 2 characters.",
  tooLong: "Display name must be at most 32 characters.",
  notEmailLike: "Use a name, not an email address.",
};

export function signupDisplayNameField(messages: SignupDisplayNameMessages) {
  return z
    .string()
    .trim()
    .min(2, messages.tooShort)
    .max(32, messages.tooLong)
    .refine((s) => !emailAddressShape.test(s), { message: messages.notEmailLike })
    .superRefine(checkPublishedText);
}

export function createSignupEmailSchema(
  displayNameMessages: SignupDisplayNameMessages,
  usernameMessages: LoginUsernameMessages = LOGIN_USERNAME_MESSAGES_EN,
) {
  return z
    .object({
      email: emailFieldSchema,
      code: z
        .string()
        .trim()
        .regex(/^\d{6}$/, "Enter the 6-digit verification code."),
      displayName: signupDisplayNameField(displayNameMessages),
      username: loginUsernameField(usernameMessages),
      password: z.string().min(8, "Password must be at least 8 characters."),
      confirmPassword: z.string().min(1, "Confirm your password."),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: "Passwords do not match.",
      path: ["confirmPassword"],
    });
}

export function createSignupPhoneSchema(
  displayNameMessages: SignupDisplayNameMessages,
  usernameMessages: LoginUsernameMessages = LOGIN_USERNAME_MESSAGES_EN,
) {
  return z
    .object({
      phone: z.string().trim().min(1, "Enter your phone number."),
      code: z
        .string()
        .trim()
        .regex(/^\d{6}$/, "Enter the 6-digit verification code."),
      displayName: signupDisplayNameField(displayNameMessages),
      username: loginUsernameField(usernameMessages),
      password: z.string().min(8, "Password must be at least 8 characters."),
      confirmPassword: z.string().min(1, "Confirm your password."),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: "Passwords do not match.",
      path: ["confirmPassword"],
    });
}

export function createSignupSchema(
  usernameMessages: LoginUsernameMessages = LOGIN_USERNAME_MESSAGES_EN,
  passwordMessages: SignupPasswordMessages = SIGNUP_PASSWORD_MESSAGES_EN,
  displayNameMessages: SignupDisplayNameMessages = SIGNUP_DISPLAY_NAME_MESSAGES_EN,
) {
  return z
    .object({
      displayName: signupDisplayNameField(displayNameMessages),
      username: loginUsernameField(usernameMessages),
      password: z.string().min(8, passwordMessages.tooShort),
      school: z.enum(
        Object.keys(schoolDirectory) as [
          keyof typeof schoolDirectory,
          ...(keyof typeof schoolDirectory)[],
        ],
      ),
      studentStatus: z.enum(["CURRENT_STUDENT", "EXCHANGE_STUDENT", "ALUMNI"]),
      degreeLevel: z.enum(["BACHELOR", "MASTER", "OTHER"]),
      semester: z.number().int().min(1).max(20).optional(),
      graduationYear: z
        .number()
        .int()
        .min(new Date().getFullYear() - 80)
        .max(new Date().getFullYear() + 1)
        .optional(),
    })
    .superRefine((values, context) => {
      if (values.studentStatus === "ALUMNI") {
        if (values.graduationYear === undefined) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["graduationYear"],
            message: "Enter your graduation year.",
          });
        }
        return;
      }
      if (values.semester === undefined) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["semester"],
          message: "Select your current semester.",
        });
      }
    });
}

export const signupSchema = createSignupSchema();

export const legacySignupSchema = z
  .object({
    username: usernameSchema,
    password: z.string().min(8, "Password must be at least 8 characters."),
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export const signupEmailSchema = createSignupEmailSchema(SIGNUP_DISPLAY_NAME_MESSAGES_EN);

export const signupPhoneSchema = createSignupPhoneSchema(SIGNUP_DISPLAY_NAME_MESSAGES_EN);

export const phoneSendOtpSchema = z.object({
  phone: z.string().trim().min(1, "Enter your phone number."),
  purpose: z.enum(["signup"]),
});

export const emailSendOtpSchema = z.object({
  email: emailFieldSchema,
  purpose: z.enum(["signup"]),
});

export const forgotPasswordSendOtpSchema = z.object({
  email: emailFieldSchema,
});

export const forgotPasswordResetSchema = z
  .object({
    email: emailFieldSchema,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit verification code."),
    password: z.string().min(8, "Password must be at least 8 characters."),
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export const loginSchema = z.object({
  identifier: z.string().min(1, "Enter your username."),
  password: z.string().min(1, "Enter your password."),
});

export const signupRequestSchema = signupSchema;

export const loginRequestSchema = loginSchema;

export const guestRequestSchema = z.object({});
