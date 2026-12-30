import Foundation
import Observation

#if DEBUG
private var usesCourseFixture: Bool {
    let process = ProcessInfo.processInfo
    guard process.arguments.contains("--ui-testing-authenticated") else { return false }
    #if targetEnvironment(simulator)
    if process.arguments.contains("--ui-testing-courses-live"),
       let app = try? AppEnvironment.load(from: .main),
       let local = AppEnvironment.debugAPIBaseURLOverride(
           deployment: app.deployment, arguments: process.arguments, environment: process.environment
       ), app.apiBaseURL == local {
        return false
    }
    #endif
    return true
}
#endif

// Capture the row as shown, before the confirmation prompt dismisses or a refresh completes.
struct CourseSelection: Equatable {
    let id: String
    let generation: UInt64
    let revision: String?

    @MainActor
    init(_ course: NativeCourseSummary, using session: SessionStore) {
        id = course.id
        generation = session.authorizationGeneration
        revision = course.viewer.enrollmentRevision
    }
}

extension Notification.Name {
    static let sideSeatCoursesNeedsRefresh = Notification.Name("sideSeatCoursesNeedsRefresh")
}

private enum CourseChangeIssue {
    static var changed: String {
        AppLocalization.string("This course has changed. Check its current details before trying again.")
    }

    static func recoveryMessage(_ error: Error) -> String? {
        let apiError = error as? APIClientError
        if let status = apiError?.statusCode, [404, 409, 422].contains(status) {
            if case .server(_, let payload) = apiError,
               payload.message == "A current version of this course is already active." {
                return error.localizedDescription
            }
            return changed
        }
        guard apiError?.shouldPreserveIdempotencyKey == true || error is CancellationError else { return nil }
        return AppLocalization.string("We could not confirm the change. Check your courses before trying again.")
    }
}

@MainActor
@Observable
final class CourseListStore {
    private(set) var payload: NativeCourseList?
    private(set) var isLoading = false
    private(set) var mutatingCourseID: String?
    private(set) var issue: String?
    private var latestRequestID: UUID?
    private var removedDuringSearch: Set<String> = []
    private var generation: UInt64?
    private let notifications: NotificationCenter

    init(notifications: NotificationCenter = .default) {
        self.notifications = notifications
    }

    func load(
        using session: SessionStore,
        scope: NativeCourseScope,
        school: String?,
        query: String
    ) async {
        let requestID = UUID()
        latestRequestID = requestID
        removedDuringSearch.removeAll()
        let login = session.authorizationGeneration
        if generation != login {
            payload = nil
            generation = login
        }
        if payload?.scope != scope
            || payload?.query != query
            || (school != nil && payload?.school != school)
        {
            payload = nil
        }
        isLoading = true
        issue = nil
        defer {
            if latestRequestID == requestID {
                isLoading = false
                removedDuringSearch.removeAll()
            }
        }

        #if DEBUG
        if usesCourseFixture {
            let fixture = NativeCourseList.uiTestingFixture
            guard latestRequestID == requestID else { return }
            let showsEmptyFixture = ProcessInfo.processInfo.arguments.contains("--ui-testing-empty-courses")
            let fixtureCourses = fixture.courses.map { course in
                guard scope == .archived else { return course }
                return NativeCourseSummary(
                    id: course.id,
                    code: course.code,
                    name: course.name,
                    instructorSummary: course.instructorSummary,
                    school: course.school,
                    semesterLabel: "WS 2025/26",
                    memberCount: course.memberCount,
                    viewer: NativeCourseViewerState(
                        enrolled: false,
                        saved: false,
                        canRestore: true
                    ),
                    sessions: course.sessions,
                    communitySubmitted: course.communitySubmitted
                )
            }
            payload = NativeCourseList(
                school: school ?? fixture.school,
                semesterLabel: fixture.semesterLabel,
                scope: scope,
                query: query,
                schools: fixture.schools,
                courses: !showsEmptyFixture
                    && (query.isEmpty || fixtureCourses.contains {
                        $0.name.localizedCaseInsensitiveContains(query)
                            || $0.code?.localizedCaseInsensitiveContains(query) == true
                    })
                    ? fixtureCourses
                    : [],
                nextCursor: nil,
                semesterReview: fixture.semesterReview
            )
            return
        }
        #endif

        do {
            var queryItems = [
                URLQueryItem(name: "scope", value: scope.rawValue),
                URLQueryItem(name: "limit", value: "30")
            ]
            if let school { queryItems.append(URLQueryItem(name: "school", value: school)) }
            if !query.isEmpty { queryItems.append(URLQueryItem(name: "q", value: query)) }
            let response: APIEnvelope<NativeCourseList> = try await session.sendAuthorized(
                "api/v1/courses",
                queryItems: queryItems
            )
            guard latestRequestID == requestID, session.authorizationGeneration == login else { return }
            payload = scope == .archived ? excluding(removedDuringSearch, from: response.data) : response.data
        } catch is CancellationError {
            return
        } catch {
            guard latestRequestID == requestID, session.authorizationGeneration == login else { return }
            issue = error.localizedDescription
        }
    }

    func restoreArchivedCourse(_ courseID: String, using session: SessionStore) async -> Bool {
        await mutateArchivedCourse(courseID, method: .post, using: session)
    }

    func removeArchivedCourse(
        _ courseID: String, using session: SessionStore, selection: CourseSelection? = nil
    ) async -> Bool {
        guard payload?.scope == .archived,
              let course = payload?.courses.first(where: { $0.id == courseID }) else { return false }
        if let selection, selection != CourseSelection(course, using: session) {
            issue = CourseChangeIssue.changed
            return false
        }
        return await mutateArchivedCourse(
            courseID,
            method: .delete,
            pathSuffix: "archive",
            revision: course.viewer.enrollmentRevision,
            using: session
        )
    }

    private func mutateArchivedCourse(
        _ courseID: String,
        method: HTTPMethod,
        pathSuffix: String = "enrollment",
        revision: String? = nil,
        using session: SessionStore
    ) async -> Bool {
        let login = session.authorizationGeneration
        guard generation == login, mutatingCourseID == nil else { return false }
        mutatingCourseID = courseID
        issue = nil
        defer { mutatingCourseID = nil }

        #if DEBUG
        if usesCourseFixture {
            removeCourseFromPayload(courseID)
            return true
        }
        #endif

        do {
            let _: APIEnvelope<LooseMutationResponse> = try await session.sendAuthorized(
                "api/v1/courses/\(courseID)/\(pathSuffix)",
                method: method,
                idempotencyKey: UUID().uuidString,
                courseRevision: revision
            )
            guard session.authorizationGeneration == login else { return false }
            removeCourseFromPayload(courseID)
            if method == .post { notifications.post(name: .sideSeatCalendarNeedsRefresh, object: nil) }
            return true
        } catch {
            guard session.authorizationGeneration == login else { return false }
            guard let message = CourseChangeIssue.recoveryMessage(error) else {
                if payload?.scope == .archived { issue = error.localizedDescription }
                return false
            }
            notifications.post(name: .sideSeatCoursesNeedsRefresh, object: nil)
            notifications.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
            guard let current = payload, current.scope == .archived else { return false }
            payload = nil
            await load(using: session, scope: .archived, school: nil, query: current.query)
            if session.authorizationGeneration == login, payload?.scope == .archived, payload?.query == current.query {
                issue = message
            }
            return false
        }
    }

    private func removeCourseFromPayload(_ courseID: String) {
        // The user can restore a row while the next search is in flight.
        if isLoading { removedDuringSearch.insert(courseID) }
        if let payload, payload.scope == .archived {
            self.payload = excluding([courseID], from: payload)
        }
    }

    private func excluding(_ ids: Set<String>, from payload: NativeCourseList) -> NativeCourseList {
        guard !ids.isEmpty else { return payload }
        return NativeCourseList(
            school: payload.school,
            semesterLabel: payload.semesterLabel,
            scope: payload.scope,
            query: payload.query,
            schools: payload.schools,
            courses: payload.courses.filter { !ids.contains($0.id) },
            nextCursor: payload.nextCursor,
            semesterReview: payload.semesterReview
        )
    }
}

@MainActor
@Observable
final class CourseSemesterReviewStore {
    private(set) var review: NativeCourseSemesterReview?
    private(set) var selectedCourseIDs: Set<String> = []
    private(set) var isLoading = false
    private(set) var isSaving = false
    private(set) var issue: String?

    private var generation: UInt64?
    private var previousReview: NativeCourseSemesterReview?
    private var pending: (semester: String, ids: [String], key: String)?
    private var confirmedSemester: String?
    private let notifications: NotificationCenter

    init(notifications: NotificationCenter = .default) {
        self.notifications = notifications
    }

    var canConfirm: Bool {
        !isLoading && !isSaving && review?.required == true && review?.courses.isEmpty == false
    }

    func load(using session: SessionStore) async {
        guard !isLoading, !isSaving else { return }
        await read(using: session)
    }

    private func read(using session: SessionStore) async {
        let login = session.authorizationGeneration
        guard generation == nil || generation == login else { return }
        generation = login
        review = nil
        isLoading = true
        issue = nil
        defer { isLoading = false }

        #if DEBUG
        if usesCourseFixture {
            let course = NativeCourseList.uiTestingFixture.courses[0]
            let fixture = NativeCourseSemesterReview(
                semesterLabel: "SS 2026",
                required: true,
                courseCount: 1,
                courses: [
                    NativeCourseSemesterReviewCourse(
                        id: course.id,
                        code: course.code,
                        name: course.name,
                        school: course.school,
                        previousSemesterLabel: "WS 2025/26",
                        activeUntil: "2026-03-31T21:59:59Z",
                        sessions: course.sessions
                    )
                ]
            )
            review = fixture
            selectedCourseIDs = Set(fixture.courses.map(\.id))
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCourseSemesterReview> = try await session.sendAuthorized(
                "api/v1/courses/semester-review"
            )
            guard session.authorizationGeneration == login else { return }
            let current = response.data
            if current.required && (current.courses.isEmpty || current.semesterLabel == confirmedSemester) {
                throw APIClientError.invalidResponse
            }
            let candidates = Set(current.courses.map(\.id))
            if let previousReview, previousReview.semesterLabel == current.semesterLabel {
                let added = candidates.subtracting(previousReview.courses.map(\.id))
                selectedCourseIDs = selectedCourseIDs.intersection(candidates).union(added)
            } else {
                selectedCourseIDs = candidates
                pending = nil
            }
            if !current.required {
                selectedCourseIDs = []
                pending = nil
                if previousReview == nil {
                    notifications.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
                }
            }
            previousReview = current
            review = current
        } catch {
            guard session.authorizationGeneration == login else { return }
            issue = previousReview == nil ? error.localizedDescription :
                AppLocalization.string("Check the semester review again. This will not submit your choices again.")
        }
    }

    func toggle(_ courseID: String) {
        guard canConfirm, review?.courses.contains(where: { $0.id == courseID }) == true else { return }
        if selectedCourseIDs.contains(courseID) {
            selectedCourseIDs.remove(courseID)
        } else {
            selectedCourseIDs.insert(courseID)
        }
    }

    func confirm(using session: SessionStore) async -> Bool {
        let login = session.authorizationGeneration
        guard generation == login, canConfirm, let current = review else { return false }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if usesCourseFixture {
            review = nil
            return true
        }
        #endif

        let ids = selectedCourseIDs.sorted()
        let key = pending.flatMap {
            $0.semester == current.semesterLabel && $0.ids == ids ? $0.key : nil
        } ?? UUID().uuidString
        pending = (current.semesterLabel, ids, key)
        do {
            let response: APIEnvelope<NativeCourseSemesterReviewResult> = try await session.sendAuthorized(
                "api/v1/courses/semester-review",
                method: .post,
                body: NativeCourseSemesterReviewRequest(courseIds: ids, expectedSemesterLabel: current.semesterLabel),
                idempotencyKey: key
            )
            guard session.authorizationGeneration == login else { return false }
            confirmedSemester = response.data.semesterLabel
            pending = nil
        } catch {
            guard session.authorizationGeneration == login else { return false }
            guard CourseChangeIssue.recoveryMessage(error) != nil else {
                pending = nil
                issue = error.localizedDescription
                return false
            }
            if let status = (error as? APIClientError)?.statusCode, [409, 422].contains(status) {
                pending = nil
            }
        }
        notifications.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
        // Completed reviews can still contain archived rows. Only required determines completion.
        await read(using: session)
        guard session.authorizationGeneration == login else { return false }
        if review == nil {
            notifications.post(name: .sideSeatCoursesNeedsRefresh, object: nil)
        } else if review?.required == true {
            issue = AppLocalization.string("Semester review is still required. Check your choices before confirming.")
        }
        return review?.required == false
    }
}

@MainActor
@Observable
final class CourseManualAddStore {
    private(set) var isSaving = false
    private(set) var issue: String?

    func create(
        name: String,
        code: String,
        using session: SessionStore
    ) async -> String? {
        guard !isSaving else { return nil }
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.count >= 2 else {
            issue = AppLocalization.string( "Enter the course name.")
            return nil
        }

        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if usesCourseFixture {
            return "ui-community-course"
        }
        #endif

        do {
            let response: APIEnvelope<NativeCourseManualCreateResult> = try await session.sendAuthorized(
                "api/v1/courses/manual",
                method: .post,
                body: NativeCourseManualCreateRequest(name: name, code: code),
                idempotencyKey: UUID().uuidString
            )
            NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
            return response.data.courseId
        } catch APIClientError.server(status: 409, payload: let payload)
            where payload.field == "name" || payload.field == "code" {
            issue = payload.field == "name"
                ? AppLocalization.string("A course with this name may already exist. Check the course catalog before adding it.")
                : AppLocalization.string("A course with this code may already exist. Check the course catalog before adding it.")
            return nil
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }
}

@MainActor
@Observable
final class CourseDetailStore {
    private(set) var verifiedStatus: String?
    private(set) var detail: NativeCourseDetail?
    private(set) var isLoading = false
    private(set) var isMutating = false
    private(set) var issue: String?

    private var latestRequestID: UUID?
    private var awaitingConfirmedDetail = false
    private var loadedCourseID: String?
    private var generation: UInt64?
    private let notifications: NotificationCenter

    init(notifications: NotificationCenter = .default) {
        self.notifications = notifications
    }

    func load(courseID: String, using session: SessionStore) async {
        let login = session.authorizationGeneration
        if loadedCourseID != courseID || generation != login {
            detail = nil
            awaitingConfirmedDetail = false
            loadedCourseID = courseID
            generation = login
        }
        // A post-mutation refresh must supersede an earlier pull-to-refresh.
        verifiedStatus = nil
        let requestID = UUID()
        latestRequestID = requestID
        isLoading = true
        issue = nil
        defer {
            if latestRequestID == requestID { isLoading = false }
        }

        #if DEBUG
        if usesCourseFixture {
            detail = .uiTestingFixture
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCourseDetail> = try await session.sendAuthorized(
                "api/v1/courses/\(courseID)"
            )
            guard latestRequestID == requestID, session.authorizationGeneration == login else { return }
            guard response.data.course.id == courseID else { throw APIClientError.invalidResponse }
            detail = response.data
            awaitingConfirmedDetail = false
        } catch {
            guard latestRequestID == requestID, session.authorizationGeneration == login else { return }
            // A confirmed or ambiguous write makes the old actions unsafe until a fresh read.
            if awaitingConfirmedDetail {
                detail = nil
                issue = AppLocalization.string("Your change may have been saved. Try again to reload the course without resubmitting.")
            } else {
                issue = error.localizedDescription
            }
        }
    }

    func setSaved(
        _ saved: Bool, courseID: String, using session: SessionStore, selection: CourseSelection? = nil
    ) async -> Bool {
        guard let viewer = detail?.course.viewer, !viewer.enrolled, viewer.saved != saved else { return false }
        return await mutate(
            path: "api/v1/courses/\(courseID)/saved",
            method: saved ? .post : .delete,
            body: nil,
            selection: selection,
            courseID: courseID,
            using: session
        )
    }

    func setEnrolled(
        _ enrolled: Bool, courseID: String, using session: SessionStore, selection: CourseSelection? = nil
    ) async -> Bool {
        guard let course = detail?.course, course.viewer.enrolled != enrolled else { return false }
        return await mutate(
            path: "api/v1/courses/\(courseID)/enrollment",
            method: enrolled ? .post : .delete,
            body: nil,
            selection: selection,
            revision: enrolled ? nil : course.viewer.enrollmentRevision,
            courseID: courseID,
            using: session
        )
    }

    func applySchedule(
        _ variant: NativeCourseScheduleVariant,
        courseID: String,
        using session: SessionStore,
        selection: CourseSelection? = nil
    ) async -> Bool {
        guard let detail, detail.course.viewer.enrolled,
              detail.officialScheduleVariants.contains(where: {
                  $0.fingerprint == variant.fingerprint && $0.sessions == variant.sessions
              }) else { return false }
        return await mutate(
            path: "api/v1/courses/\(courseID)/schedule",
            method: .patch,
            body: NativeCourseScheduleRequest(variantFingerprint: variant.fingerprint),
            selection: selection,
            revision: detail.course.viewer.enrollmentRevision,
            expectedSessions: variant.sessions,
            courseID: courseID,
            using: session
        )
    }

    private func mutate(
        path: String,
        method: HTTPMethod,
        body: (any Encodable & Sendable)?,
        selection: CourseSelection? = nil,
        revision: String? = nil,
        expectedSessions: [NativeCourseSession]? = nil,
        courseID: String,
        using session: SessionStore
    ) async -> Bool {
        let login = session.authorizationGeneration
        guard !isMutating, !awaitingConfirmedDetail, let course = detail?.course,
              loadedCourseID == courseID, generation == login else { return false }
        verifiedStatus = nil
        if let selection, selection != CourseSelection(course, using: session) {
            issue = CourseChangeIssue.changed
            return false
        }
        isMutating = true
        issue = nil
        defer { isMutating = false }

        #if DEBUG
        if usesCourseFixture {
            applyUITestingMutation(path: path, method: method)
            return true
        }
        #endif

        var recoveryMessage: String?
        var receiptMissing = false
        do {
            let response: APIEnvelope<LooseMutationResponse> = try await session.sendAuthorized(
                path,
                method: method,
                body: body,
                idempotencyKey: UUID().uuidString,
                courseRevision: revision
            )
            guard response.data.courseId == courseID else { throw APIClientError.invalidResponse }
        } catch {
            guard session.authorizationGeneration == login else { return false }
            guard let message = CourseChangeIssue.recoveryMessage(error) else {
                if loadedCourseID == courseID { issue = error.localizedDescription }
                return false
            }
            recoveryMessage = message
            receiptMissing = ![404, 409, 422].contains((error as? APIClientError)?.statusCode ?? 0)
        }

        // The user may already be back on the course list when the write completes.
        guard session.authorizationGeneration == login else { return false }
        notifications.post(name: .sideSeatCoursesNeedsRefresh, object: nil)
        if !path.hasSuffix("/saved") || recoveryMessage != nil {
            notifications.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
        }
        guard loadedCourseID == courseID else { return false }
        // Never resubmit the write with a newer revision on behalf of the user.
        awaitingConfirmedDetail = true
        await load(courseID: courseID, using: session)
        if let recoveryMessage, loadedCourseID == courseID, session.authorizationGeneration == login, let detail {
            // A readback verifies the current state, not which device wrote it.
            if receiptMissing,
               path.hasSuffix("/enrollment"), detail.course.viewer.enrolled == (method == .post) {
                verifiedStatus = detail.course.viewer.enrolled
                    ? AppLocalization.string("Checked your courses. You’re enrolled.")
                    : AppLocalization.string("Checked your courses. You’re no longer enrolled.")
            } else if receiptMissing, let expectedSessions,
                      detail.membership?.sessions == expectedSessions {
                verifiedStatus = AppLocalization.string("Your current timetable matches this selection.")
            } else {
                issue = recoveryMessage
            }
        }
        return recoveryMessage == nil
    }

    #if DEBUG
    private func applyUITestingMutation(path: String, method: HTTPMethod) {
        guard let current = detail else { return }
        let course = current.course

        if path.hasSuffix("/enrollment") {
            let enrolled = method == .post
            detail = NativeCourseDetail(
                course: NativeCourseSummary(
                    id: course.id,
                    code: course.code,
                    name: course.name,
                    instructorSummary: course.instructorSummary,
                    school: course.school,
                    semesterLabel: course.semesterLabel,
                    memberCount: max(0, course.memberCount + (enrolled ? 1 : -1)),
                    viewer: NativeCourseViewerState(enrolled: enrolled, saved: course.viewer.saved),
                    sessions: course.sessions,
                    officialScheduleSyncedAt: course.officialScheduleSyncedAt
                ),
                membership: enrolled
                    ? NativeCourseMembership(id: "ui-membership", intentions: [], sessions: [])
                    : nil,
                officialScheduleVariants: current.officialScheduleVariants,
                members: current.members,
                chat: NativeCourseChatState(
                    available: enrolled,
                    unreadCount: enrolled ? 2 : 0
                )
            )
            return
        }

        if path.hasSuffix("/saved") {
            let saved = method == .post
            detail = NativeCourseDetail(
                course: NativeCourseSummary(
                    id: course.id,
                    code: course.code,
                    name: course.name,
                    instructorSummary: course.instructorSummary,
                    school: course.school,
                    semesterLabel: course.semesterLabel,
                    memberCount: course.memberCount,
                    viewer: NativeCourseViewerState(enrolled: course.viewer.enrolled, saved: saved),
                    sessions: course.sessions,
                    officialScheduleSyncedAt: course.officialScheduleSyncedAt
                ),
                membership: current.membership,
                officialScheduleVariants: current.officialScheduleVariants,
                members: current.members,
                chat: current.chat
            )
            return
        }

        if path.hasSuffix("/schedule"), let membership = current.membership {
            let sessions = current.officialScheduleVariants.first?.sessions ?? membership.sessions
            detail = NativeCourseDetail(
                course: course,
                membership: NativeCourseMembership(
                    id: membership.id,
                    intentions: membership.intentions,
                    sessions: sessions
                ),
                officialScheduleVariants: current.officialScheduleVariants,
                members: current.members,
                chat: current.chat
            )
        }
    }
    #endif
}

private struct LooseMutationResponse: Decodable, Sendable {
    let courseId: String
}
