import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inspect } from "node:util";
import vm from "node:vm";
import ts from "typescript";
import { currentUserV1 } from "../../lib/api/v1/user-dto";
import { deriveNativeMVPReadiness } from "../../lib/api/v1/mvp-readiness";
import { DEFAULT_SCHOOL, normalizeSchoolCode, schoolOptions } from "../../lib/constants/schools";
import { DEGREE_LEVEL_LABELS } from "../../lib/constants/majors";
import { savedProfileAppearance } from "../../lib/profile/appearance";
import { usernameChangePolicyDto } from "../../lib/profile/username-change-policy";

// Execute the real route, image validator/upload, lifecycle reference checks
// and the shared GET/POST profile DTO/readiness projections.
// The VM only exposes explicitly substituted I/O: no real Prisma, fetch or Blob.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=", "base64");
const oldURL = "https://qa-unit.public.blob.vercel-storage.com/avatars/custom/owner_test/old.png";
const unrelatedURL = "https://qa-unit.public.blob.vercel-storage.com/avatars/custom/unrelated/keep.png";
const digest = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
type Mode = "rollback" | "commit-uncertain" | "delete-fails" | "queue-fails" | "success" | "replay" | "provider-ambiguous" | "profile-read-fails" | "cleanup-read-fails";
type Job = { id: string; url: string; store: string; attempts: number; availableAt: Date; lastError: string | null };
type Snapshot = { avatar: string; jobs: Job[] };
type RelationSelection = { orderBy?: Record<string, "asc" | "desc">; select?: Record<string, boolean> };
type ProfileService = {
  currentProfileDto: (profile: Record<string, unknown>, options: { blockedCount: number; locale: "en" }) => unknown;
  loadNativeCurrentProfile: (options: { user: { id: string }; locale: "en" }) => Promise<unknown>;
};

function scenario(mode: Mode) {
  const state = {
    avatar: oldURL, jobs: [] as Job[], objects: new Set([oldURL, unrelatedURL]),
    put: [] as string[], deleted: [] as string[], outsideQueue: [] as string[][],
    scopedQueries: [] as string[][], logs: [] as unknown[][], completeCalls: 0,
    originalError: Object.assign(new Error("injected transaction outcome for " + oldURL), { name: "OriginalTransactionError" }),
    cleanupError: Object.assign(new Error("injected cleanup unavailable"), { name: "CleanupUnavailable" }),
  };

  function load<T>(path: string, imports: Record<string, unknown>, functions?: string[]): T {
    const url = new URL(`../../${path}`, import.meta.url);
    let source = readFileSync(url, "utf8");
    if (functions) {
      // Execute these unchanged production functions and their actual pure
      // dependencies without initializing unrelated profile mutation services.
      const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
      source = parsed.statements.filter(statement =>
        (ts.isFunctionDeclaration(statement) && statement.name && functions.includes(statement.name.text))
        || (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
          && Object.hasOwn(imports, statement.moduleSpecifier.text)))
        .map(statement => statement.getText(parsed)).join("\n");
    }
    const compiled = ts.transpileModule(source, {
      fileName: path,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const loaded = { exports: {} };
    const context = vm.createContext({
      Buffer, Blob, File, FormData, Request, Response, URL, Date, Error, Set, Map,
      console: { error: (...args: unknown[]) => state.logs.push(args) },
    });
    const evaluate = vm.runInContext(`(function(require,module,exports){${compiled}\n})`, context, { filename: path });
    evaluate((name: string) => {
      assert.ok(Object.hasOwn(imports, name), `Unexpected test dependency: ${name}`);
      return imports[name];
    }, loaded, loaded.exports);
    return loaded.exports as T;
  }

  const savedLanguages = [
    { tag: "GERMAN", proficiency: "CONVERSATIONAL" },
    { tag: "ENGLISH", proficiency: "FLUENT" },
  ];
  const profileBase = {
    id: "owner_test", username: "owned_unit", nickname: "Owned profile", gender: "OTHER",
    email: null, phone: null, bio: "Keep my existing profile",
    school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "BACHELOR",
    major: "Computer Science", semester: 3, graduationYear: null,
    isGuest: false, onboardingComplete: true, verifiedStudent: true, studentVerificationStatus: "VERIFIED",
    usernameUpdatedAt: null, productTutorialDismissedAt: null,
    usernameChangeWindowStartedAt: null, usernameChangeCount: 0,
    profileAppearance: { theme: "classic", icon: "none", style: "classic", showMembershipBadge: true },
    wechatHandle: null, whatsappHandle: null, telegramHandle: null, instagramHandle: null,
    discoverByCourse: true, discoverByMajor: true, discoverBySemester: true,
    allowInvitationNotes: true, contactInfoOptIn: false, hideFromCourseMembers: false, hideFromDiscovery: false,
  };
  function relationRows(rows: Record<string, unknown>[], selection: RelationSelection) {
    const result = [...rows];
    for (const [field, direction] of Object.entries(selection.orderBy ?? {}).reverse()) {
      result.sort((a, b) => String(a[field]).localeCompare(String(b[field])) * (direction === "asc" ? 1 : -1));
    }
    return selection.select ? result.map(row => Object.fromEntries(Object.entries(row)
      .filter(([field]) => selection.select![field]))) : result;
  }
  function profileRow(avatarUrl: string, include: Record<string, RelationSelection> = {}) {
    const result: Record<string, unknown> = { ...profileBase, avatarUrl };
    // Prisma only returns a relation when requested; otherwise the real DTO
    // cannot project it. This is shared by the real GET loader and POST route.
    if (include.lifePhotos) result.lifePhotos = relationRows([], include.lifePhotos);
    if (include.userLanguages) result.userLanguages = relationRows(savedLanguages, include.userLanguages);
    return result;
  }
  function database(transaction = false, snapshot: Snapshot = state) {
    return {
      apiIdempotencyRecord: { deleteMany: async () => ({ count: 0 }) },
      user: {
        findUnique: async ({ select, include }: { select?: Record<string, boolean>; include?: Record<string, RelationSelection> }) => {
          if (mode === "profile-read-fails") throw state.originalError;
          const profile = profileRow(snapshot.avatar, include);
          return select ? Object.fromEntries(Object.entries(profile).filter(([field]) => select[field])) : profile;
        },
        update: async ({ data, include }: { data: { avatarUrl: string }; include?: Record<string, RelationSelection> }) => {
          assert.ok(transaction);
          snapshot.avatar = data.avatarUrl;
          return profileRow(snapshot.avatar, include);
        },
        findMany: async ({ where }: { where: { avatarUrl?: { in: string[] } } }) =>
          where.avatarUrl?.in.includes(state.avatar) ? [{ avatarUrl: state.avatar }] : [],
      },
      block: { count: async () => 0 },
      userLifePhoto: { findMany: async () => [] },
      classmatePostImage: { findMany: async () => [] },
      message: { findMany: async () => [] },
      userSchoolVerification: { findMany: async () => [] },
      mediaDeletionJob: {
        createMany: async ({ data }: { data: { url: string; store: string }[] }) => {
          if (!transaction) {
            state.outsideQueue.push(Array.from(data, row => row.url));
            if (mode === "queue-fails") throw state.cleanupError;
          }
          for (const row of data) {
            if (!snapshot.jobs.some(job => job.url === row.url)) snapshot.jobs.push({
              id: `job-${row.url}`, url: row.url, store: row.store,
              attempts: 0, availableAt: new Date(), lastError: null,
            });
          }
          return { count: data.length };
        },
        findMany: async ({ where, take }: { where: { url?: { in: string[] }; availableAt: { lte: Date } }; take: number }) => {
          assert.equal(transaction, false);
          assert.ok(Array.isArray(where.url?.in) && where.url.in.length === 1, "Broad deletion processing is forbidden");
          const urls = [...where.url.in];
          state.scopedQueries.push(urls);
          assert.ok(urls.every(url => url === oldURL || state.put.includes(url)));
          if (mode === "cleanup-read-fails") throw new Error("Cannot read job for " + urls[0] + " after saving " + state.avatar);
          return snapshot.jobs.filter(job => urls.includes(job.url) && job.availableAt <= where.availableAt.lte).slice(0, take);
        },
        deleteMany: async ({ where }: { where: { id: string } }) => {
          assert.equal(transaction, false);
          const before = state.jobs.length;
          state.jobs = state.jobs.filter(job => job.id !== where.id);
          return { count: before - state.jobs.length };
        },
        updateMany: async ({ where, data }: {
          where: { id: string };
          data: { attempts: { increment: number }; availableAt: Date; lastError: string };
        }) => {
          assert.equal(transaction, false);
          const job = state.jobs.find(job => job.id === where.id);
          assert.ok(job);
          job.attempts += data.attempts.increment;
          job.availableAt = data.availableAt;
          job.lastError = data.lastError;
          return { count: 1 };
        },
      },
    };
  }
  const db = {
    ...database(),
    async $transaction(operation: (tx: ReturnType<typeof database>) => Promise<unknown>) {
      const staged = { avatar: state.avatar, jobs: state.jobs.map(job => ({ ...job })) };
      const result = await operation(database(true, staged));
      state.avatar = staged.avatar;
      state.jobs = staged.jobs;
      if (mode === "commit-uncertain") throw state.originalError;
      return result;
    },
  };
  class MediaStorageUnavailableError extends Error {}
  class MediaUploadRateLimitError extends Error {}
  const storage = {
    mediaStoreConfigured: () => true,
    putStoredMedia: async (store: string, key: string, bytes: Buffer, contentType: string) => {
      assert.equal(store, "public");
      assert.ok(key.startsWith("avatars/custom/owner_test/"));
      assert.equal(contentType, "image/png");
      assert.equal(Buffer.compare(bytes, png), 0);
      const url = `https://qa-unit.public.blob.vercel-storage.com/${key}`;
      state.put.push(url);
      state.objects.add(url);
      if (mode === "provider-ambiguous") throw state.originalError;
      return { url };
    },
    deleteStoredMedia: async (store: string, url: string) => {
      assert.equal(store, "public");
      assert.ok(url === oldURL || state.put.includes(url));
      if (mode === "delete-fails") throw state.cleanupError;
      state.deleted.push(url);
      state.objects.delete(url);
    },
    listStoredMedia: () => { throw new Error("A test may not sweep/list unknown objects"); },
  };
  const lifecycle = load("lib/media/lifecycle.ts", {
    "server-only": {}, "@/lib/db/prisma": { prisma: db }, "@/lib/media/storage": storage,
  });
  const image = load("lib/media/native-image-upload.ts", {
    "server-only": {}, crypto, "@/lib/media/storage": storage,
    "@/lib/media/private-blob": { MediaStorageUnavailableError },
    "@/lib/media/upload-allowance": { consumeMediaUploadAllowance: async () => {} },
  });
  const avatars = load("lib/constants/avatars.ts", {});
  const profileService = load<ProfileService>("lib/api/v1/profile-service.ts", {
    "@/lib/api/v1/user-dto": { currentUserV1 },
    "@/lib/api/v1/mvp-readiness": { deriveNativeMVPReadiness },
    "@/lib/constants/schools": { DEFAULT_SCHOOL, normalizeSchoolCode, schoolOptions },
    "@/lib/constants/majors": { DEGREE_LEVEL_LABELS },
    "@/lib/profile/appearance": { savedProfileAppearance },
    "@/lib/profile/username-change-policy": { usernameChangePolicyDto },
    "@/lib/db/prisma": { prisma: db },
  }, ["schoolSummary", "currentProfileDto", "loadNativeCurrentProfile"]);
  const replayBody = { avatar: { url: oldURL }, profile: { id: "owner_test", avatarUrl: oldURL } };
  const route = load<{ POST: (request: Request) => Promise<Response> }>("app/api/v1/me/avatar/route.ts", {
    "@/lib/media/upload-allowance": { MediaUploadRateLimitError },
    "@/lib/media/private-blob": { MediaStorageUnavailableError },
    "@/lib/media/lifecycle": lifecycle,
    "@prisma/client": { Prisma: {} },
    "@/lib/api/v1/auth": { requireV1User: async () => ({ ok: true, user: { id: "owner_test" } }) },
    "@/lib/api/v1/http": {
      v1Success: (data: unknown, options: { status: number; headers?: Record<string, string> }) => Response.json({ data }, options),
      v1Error: (_request: Request, options: { status: number }) => Response.json({ error: options }, { status: options.status }),
    },
    "@/lib/api/v1/idempotency": {
      readIdempotencyKey: (request: Request) => request.headers.get("Idempotency-Key"),
      hashIdempotencyRequest: (value: unknown) => digest(JSON.stringify(value)),
      claimIdempotency: async () => mode === "replay" ? { kind: "replay", status: 201, body: replayBody } : { kind: "owner" },
      completeIdempotency: async () => {
        state.completeCalls++;
        if (["rollback", "delete-fails", "queue-fails"].includes(mode)) throw state.originalError;
      },
    },
    "@/lib/api/v1/rate-limit": {
      consumeV1RateLimit: async () => ({ allowed: true }), rateLimitHeaders: () => ({}), rateLimitSubject: (value: string) => value,
    },
    "@/lib/api/v1/profile-service": profileService,
    "@/lib/constants/avatars": avatars, "@/lib/db/prisma": { prisma: db }, "@/lib/media/native-image-upload": image,
  });
  return {
    state, replayBody,
    async freshGETProfile() {
      const result = await profileService.loadNativeCurrentProfile({ user: { id: "owner_test" }, locale: "en" });
      return JSON.parse(JSON.stringify(result)); // The same JSON boundary as the real GET route.
    },
    async run() {
      const form = new FormData();
      form.append("file", new File([png], "owned.png", { type: "image/png" }));
      return route.POST(new Request("http://unit.invalid/api/v1/me/avatar", {
        method: "POST", headers: { "Idempotency-Key": "unit-owned-key" }, body: form,
      }));
    },
  };
}

function originalErrorRetained(state: ReturnType<typeof scenario>["state"]) {
  assert.ok(state.logs.some(args => args[0] === "POST /api/v1/me/avatar"
    && (args[1] as { error?: string })?.error === state.originalError.name));
  assert.doesNotMatch(inspect(state.logs), /https?:\/\//);
  assert.ok(state.objects.has(unrelatedURL), "Unrelated media must remain untouched");
}

test("post-put rollback durably queues and deletes only the unreferenced new avatar outside the transaction", async () => {
  const { state, run } = scenario("rollback");
  assert.equal((await run()).status, 500);
  assert.equal(state.avatar, oldURL);
  assert.equal(state.put.length, 1);
  const [newURL] = state.put;
  assert.deepEqual(state.outsideQueue, [[newURL]]);
  assert.deepEqual(state.scopedQueries, [[newURL]]);
  assert.deepEqual(state.deleted, [newURL]);
  assert.ok(!state.objects.has(newURL));
  assert.ok(state.objects.has(oldURL));
  assert.equal(state.jobs.length, 0);
  originalErrorRetained(state);
});

test("an uncertain committed result preserves the in-use new avatar through the real reference check", async () => {
  const { state, run } = scenario("commit-uncertain");
  assert.equal((await run()).status, 500);
  const [newURL] = state.put;
  assert.equal(state.avatar, newURL);
  assert.ok(state.objects.has(newURL));
  assert.deepEqual(state.outsideQueue, [[newURL]]);
  assert.deepEqual(state.scopedQueries, [[newURL]]);
  assert.deepEqual(state.deleted, []);
  assert.deepEqual(state.jobs.map(job => job.url), [oldURL]);
  originalErrorRetained(state);
});

test("provider deletion failure retains the durable retry job and original route failure", async () => {
  const { state, run } = scenario("delete-fails");
  assert.equal((await run()).status, 500);
  const [newURL] = state.put;
  assert.equal(state.avatar, oldURL);
  assert.ok(state.objects.has(newURL));
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].url, newURL);
  assert.equal(state.jobs[0].attempts, 1);
  assert.ok(state.jobs[0].availableAt > new Date());
  assert.equal(state.jobs[0].lastError, "CleanupUnavailable");
  assert.deepEqual(state.scopedQueries, [[newURL]]);
  originalErrorRetained(state);
});

test("a cleanup enqueue failure does not replace the primary error or bypass reference checks", async () => {
  const { state, run } = scenario("queue-fails");
  assert.equal((await run()).status, 500);
  assert.deepEqual(state.outsideQueue, [[state.put[0]]]);
  assert.deepEqual(state.scopedQueries, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.avatar, oldURL);
  originalErrorRetained(state);
});

test("successful201 keeps the new avatar and cleans only the old avatar", async () => {
  const { state, run } = scenario("success");
  const response = await run();
  assert.equal(response.status, 201);
  const body = await response.json(), [newURL] = state.put;
  assert.equal(body.data.avatar.url, newURL);
  assert.equal(body.data.profile.avatarUrl, newURL);
  assert.equal(state.avatar, newURL);
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, [oldURL]);
  assert.ok(state.objects.has(newURL));
  assert.ok(state.objects.has(unrelatedURL));
  assert.equal(state.completeCalls, 1);
  assert.equal(state.logs.length, 0);
});

test("a cleanup lookup failure after commit keeps the 201 response and only the old photo queued", async () => {
  const { state, run } = scenario("cleanup-read-fails");
  const response = await run();
  assert.equal(response.status, 201);
  const { data } = await response.json();
  const [newURL] = state.put;
  assert.equal(data.avatar.url, newURL);
  assert.equal(data.profile.avatarUrl, newURL);
  assert.equal(state.avatar, newURL);
  assert.equal(state.completeCalls, 1);
  assert.deepEqual(state.scopedQueries, [[oldURL]]);
  assert.deepEqual(state.jobs.map(job => job.url), [oldURL]);
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, []);
  assert.deepEqual(state.objects, new Set([oldURL, unrelatedURL, newURL]));
  assert.ok(state.logs.length);
  assert.doesNotMatch(inspect(state.logs), /https?:\/\//);
});

test("replacing a URL owned by another user never queues that user's photo", async () => {
  const { state, run } = scenario("success");
  state.avatar = unrelatedURL;
  const response = await run();
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.equal(data.profile.avatarUrl, state.put[0]);
  assert.equal(state.avatar, state.put[0]);
  assert.equal(state.completeCalls, 1);
  assert.deepEqual(state.jobs, []);
  assert.deepEqual(state.scopedQueries, []);
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, []);
  assert.ok(state.objects.has(unrelatedURL));
  assert.doesNotMatch(inspect(state.logs), /https?:\/\//);
});

test("upload201 retains both saved language proficiencies and readiness exactly like a fresh profile GET", async () => {
  const { run, freshGETProfile } = scenario("success");
  const response = await run();
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.deepEqual(data.profile, await freshGETProfile());
  assert.deepEqual(data.profile.languages, [
    { tag: "ENGLISH", proficiency: "FLUENT" },
    { tag: "GERMAN", proficiency: "CONVERSATIONAL" },
  ]);
  assert.equal(data.profile.readiness.languagesComplete, true);
  assert.equal(data.profile.readiness.ready, true);
});

test("idempotency replay returns 201 with the current profile without uploading or queuing anything", async () => {
  const { state, run, replayBody, freshGETProfile } = scenario("replay");
  const response = await run();
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Idempotency-Replayed"), "true");
  const { data } = await response.json();
  assert.equal(data.avatar.url, replayBody.avatar.url);
  assert.deepEqual(data.profile, await freshGETProfile());
  assert.deepEqual(state.put, []);
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.avatar, oldURL);
  assert.equal(state.completeCalls, 0);
});

test("a stale avatar receipt cannot resurrect a replaced image or return the old profile", async () => {
  const { state, run } = scenario("replay");
  state.avatar = "p08";
  const response = await run();
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error.code, "STATE_CONFLICT");
  assert.equal(body.data, undefined);
  assert.equal(JSON.stringify(body).includes(oldURL), false);
  assert.equal(state.avatar, "p08");
  assert.deepEqual(state.put, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.completeCalls, 0);
});

test("a failed old-profile read cannot leave a concurrently started upload untracked", async () => {
  const { state, run } = scenario("profile-read-fails");
  assert.equal((await run()).status, 500);
  assert.deepEqual(state.put, []);
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.avatar, oldURL);
  originalErrorRetained(state);
});

test("a provider write that never returns its URL remains an explicit compensation limit", async () => {
  const { state, run } = scenario("provider-ambiguous");
  assert.equal((await run()).status, 500);
  assert.equal(state.put.length, 1);
  assert.ok(state.objects.has(state.put[0]));
  assert.deepEqual(state.outsideQueue, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.avatar, oldURL);
  originalErrorRetained(state);
});
