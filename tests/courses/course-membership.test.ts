import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  activeCourseMembershipWhere,
  courseMembershipActiveUntil,
  courseMembershipActiveUntilForSemester,
  isCourseMembershipActive,
} from "../../lib/courses/active-membership";
import { getCurrentSemesterDateRange, getCurrentSemesterLabel } from "../../lib/constants/semester";
import {
  courseIdentityKey,
  normalizeCourseIdentityCode,
} from "../../lib/courses/course-identity";
import { archivedCourseRestoreBlockReason } from "../../lib/courses/archived-course";

describe("course social identity", () => {
  it("normalizes code formatting without merging different schools", () => {
    assert.equal(normalizeCourseIdentityCode(" in  0001 "), "IN0001");
    assert.equal(
      courseIdentityKey({ id: "summer", school: "TUM", code: "IN 0001" }),
      courseIdentityKey({ id: "winter", school: "tum", code: "in0001" }),
    );
    assert.notEqual(
      courseIdentityKey({ id: "tum", school: "TUM", code: "IN0001" }),
      courseIdentityKey({ id: "lmu", school: "LMU", code: "IN0001" }),
    );
  });

  it("keeps a membership current through the end of its academic term", () => {
    const now = new Date("2026-08-04T10:00:00Z");
    const summer = courseMembershipActiveUntilForSemester("SS 2026", now);
    assert.equal(summer.toISOString(), "2026-09-30T21:59:59.999Z");

    const winter = courseMembershipActiveUntilForSemester("WS 2026/27", now);
    assert.equal(winter.toISOString(), "2027-03-31T21:59:59.999Z");

    const historical = courseMembershipActiveUntilForSemester("SS 2025", now);
    assert.deepEqual(historical, summer);
  });

  for (const zone of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kathmandu"]) {
    it("changes enrolment, matching and archive dates at Berlin midnight on a " + zone + " server", () => {
      const previous = process.env.TZ;
      try {
        process.env.TZ = zone;
        for (const [instant, oldTerm, newTerm, nextEnd] of [
          ["2026-03-31T22:00:00Z", "WS 2025/26", "SS 2026", "2026-09-30T21:59:59.999Z"],
          ["2026-09-30T22:00:00Z", "SS 2026", "WS 2026/27", "2027-03-31T21:59:59.999Z"],
        ]) {
          const boundary = new Date(instant);
          const last = new Date(boundary.getTime() - 1);
          assert.equal(getCurrentSemesterLabel(last), oldTerm);
          assert.equal(getCurrentSemesterLabel(boundary), newTerm);
          assert.deepEqual(getCurrentSemesterDateRange(last).end, last);
          assert.deepEqual(getCurrentSemesterDateRange(boundary), { start: boundary, end: new Date(nextEnd) });
          const membership = { activeUntil: courseMembershipActiveUntil(last) };
          assert.equal(isCourseMembershipActive(membership, last), true);
          assert.equal(isCourseMembershipActive(membership, boundary), false);
          assert.deepEqual(activeCourseMembershipWhere(boundary).OR, [
            { activeUntil: null }, { activeUntil: { gte: boundary } },
          ]);
          assert.equal(courseMembershipActiveUntilForSemester(oldTerm, boundary).toISOString(), nextEnd);
          assert.equal(courseMembershipActiveUntilForSemester(newTerm, last).toISOString(), nextEnd);
        }
        assert.equal(getCurrentSemesterLabel(new Date("2026-12-31T23:00Z")), "WS 2026/27");
        assert.equal(courseMembershipActiveUntil(new Date("2027-01-01T10:00Z")).toISOString(), "2027-03-31T21:59:59.999Z");
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    });
  }

  it("treats expired memberships as inactive", () => {
    const now = new Date("2026-08-04T12:00:00.000Z");
    assert.equal(
      isCourseMembershipActive(
        { activeUntil: new Date("2026-08-05T12:00:00.000Z") },
        now,
      ),
      true,
    );
    assert.equal(
      isCourseMembershipActive(
        { activeUntil: new Date("2026-08-03T12:00:00.000Z") },
        now,
      ),
      false,
    );
  });

  it("only restores archived courses for the current school without an active equivalent", () => {
    const course = { id: "old", school: "TUM", code: "IN 0001" };
    assert.equal(
      archivedCourseRestoreBlockReason({
        userSchool: "Technical University of Munich",
        course,
        activeCourseIdentities: new Set(),
      }),
      null,
    );
    assert.equal(
      archivedCourseRestoreBlockReason({
        userSchool: "LMU",
        course,
        activeCourseIdentities: new Set(),
      }),
      "SCHOOL_MISMATCH",
    );
    assert.equal(
      archivedCourseRestoreBlockReason({
        userSchool: "TUM",
        course,
        activeCourseIdentities: new Set([courseIdentityKey(course)]),
      }),
      "ACTIVE_EQUIVALENT",
    );
  });
});
