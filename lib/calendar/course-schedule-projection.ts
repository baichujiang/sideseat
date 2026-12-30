import type { Course, CourseSession } from "@prisma/client";
import { format } from "date-fns";
import { calendarCourseMirrorKeySet, isCanonicalCourseSlotMirrored } from "@/lib/calendar/calendar-course-mirror";
import { berlinScheduleDays, berlinTimeOnDateKey, scheduleDateKeyInBerlin } from "@/lib/calendar/schedule-berlin";
import { getClassScheduleDateRangeForSemester } from "@/lib/constants/vorlesungszeit";

type ScheduleMembership = {
  course: Pick<Course, "id" | "school" | "semesterLabel" | "name" | "code">;
  sessions: Pick<CourseSession, "weekday" | "startMinute" | "endMinute" | "location">[];
  activeUntil: Date | null;
};

/** Keep all current enrolments, including those outside the page being viewed.
 * The reminder planner uses these weekly blocks with its own time horizon. */
export function courseScheduleBlocks(
  memberships: ScheduleMembership[],
  mirrors: Array<{ courseScheduleMirrorKey: string | null }>,
) {
  const keys = calendarCourseMirrorKeySet(mirrors);
  return memberships.flatMap(({ course, sessions, activeUntil }) => {
    const period = getClassScheduleDateRangeForSemester(course);
    if (!period) return [];
    const lectureStartDate = format(period.start, "yyyy-MM-dd");
    const end = format(period.end, "yyyy-MM-dd");
    const expiry = activeUntil && scheduleDateKeyInBerlin(activeUntil);
    const lectureEndDate = expiry && expiry < end ? expiry : end;
    if (lectureEndDate < lectureStartDate) return [];
    return sessions
      .filter(s => !isCanonicalCourseSlotMirrored(keys, {
        courseId: course.id, weekday: s.weekday, startMinute: s.startMinute,
      }))
      .map(s => ({
        courseId: course.id, courseName: course.name, courseCode: course.code,
        weekday: s.weekday, startMinute: s.startMinute, endMinute: s.endMinute, location: s.location,
        lectureStartDate, lectureEndDate,
      }));
  });
}

/** Expand only the requested Berlin days for proposal and shared availability. */
export function* courseScheduleIntervals(
  blocks: ReturnType<typeof courseScheduleBlocks>, rangeStart: Date, rangeEnd: Date,
) {
  if (!blocks.length) return;
  for (const { dateKey, weekday } of berlinScheduleDays(rangeStart, rangeEnd)) {
    for (const block of blocks) {
      if (weekday !== block.weekday || dateKey < block.lectureStartDate || dateKey > block.lectureEndDate) continue;
      const start = berlinTimeOnDateKey(dateKey, block.startMinute);
      const end = berlinTimeOnDateKey(dateKey, block.endMinute);
      if (end > start && end > rangeStart && start < rangeEnd) yield { block, start, end };
    }
  }
}
