import Foundation
import Testing
@testable import SideSeat

@Suite("Courses")
struct CourseModelsTests {
    @Test("Decodes catalog and nullable membership contracts")
    func decodesContracts() throws {
        let list = try JSONDecoder().decode(
            APIEnvelope<NativeCourseList>.self,
            from: Data(
                #"{"data":{"school":"TUM","semesterLabel":"SS 2026","scope":"popular","query":"","schools":[{"code":"TUM","shortLabel":"TUM","name":"Technical University of Munich"}],"courses":[{"id":"course-1","code":"IN2346","name":"Deep Learning","instructorSummary":null,"school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":false,"saved":true},"sessions":[]}],"nextCursor":null,"semesterReview":{"semesterLabel":"SS 2026","required":true,"courseCount":1}}}"#.utf8
            )
        )
        #expect(list.data.courses.first?.viewer.saved == true)
        #expect(list.data.scope == .popular)
        #expect(list.data.semesterReview?.required == true)

        let detail = try JSONDecoder().decode(
            APIEnvelope<NativeCourseDetail>.self,
            from: Data(
                #"{"data":{"course":{"id":"course-1","code":"IN2346","name":"Deep Learning","instructorSummary":null,"school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":false,"saved":true},"sessions":[],"officialScheduleSyncedAt":null},"membership":null,"officialScheduleVariants":[],"members":[],"chat":{"available":false,"unreadCount":0}}}"#.utf8
            )
        )
        #expect(detail.data.membership == nil)
        #expect(detail.data.chat.available == false)
    }

    @Test("Decodes archived course restore state")
    func decodesArchivedRestoreState() throws {
        let list = try JSONDecoder().decode(
            APIEnvelope<NativeCourseList>.self,
            from: Data(
                #"{"data":{"school":"TUM","semesterLabel":"SS 2026","scope":"archived","query":"","schools":[],"courses":[{"id":"course-old","code":"IN2346","name":"Deep Learning","instructorSummary":null,"school":"LMU","semesterLabel":"WS 2025/26","memberCount":0,"viewer":{"enrolled":false,"saved":false,"canRestore":false,"restoreBlockReason":"SCHOOL_MISMATCH"},"sessions":[]}],"nextCursor":null,"semesterReview":null}}"#.utf8
            )
        )

        #expect(list.data.scope == .archived)
        #expect(list.data.courses.first?.viewer.canRestore == false)
        #expect(list.data.courses.first?.viewer.restoreBlockReason == "SCHOOL_MISMATCH")
    }

    @Test("Changing filters never presents stale courses when the new request fails")
    @MainActor
    func clearsStalePayloadAcrossFilters() async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())

        await store.load(using: session, scope: .popular, school: nil, query: "")
        #expect(store.payload?.scope == .popular)

        await transport.setFailingScopes([NativeCourseScope.enrolled.rawValue])
        await store.load(using: session, scope: .enrolled, school: nil, query: "")

        #expect(store.payload == nil)
        #expect(store.issue != nil)
    }

    @Test("Refreshing the same filter keeps visible courses when the request fails")
    @MainActor
    func preservesPayloadForSameFilterRefresh() async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())

        await store.load(using: session, scope: .popular, school: nil, query: "")
        await transport.setFailingScopes([NativeCourseScope.popular.rawValue])
        await store.load(using: session, scope: .popular, school: nil, query: "")

        #expect(store.payload?.scope == .popular)
        #expect(store.payload?.courses.map(\.id) == ["course-1"])
        #expect(store.issue != nil)
    }

    @Test("A slow course refresh cannot undo a confirmed withdrawal")
    @MainActor
    func leaveDuringRefresh() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        try #require(store.detail?.course.viewer.enrolled == true)

        await transport.holdNextResponse()
        let refresh = Task { await store.load(courseID: "course-1", using: session) }
        try await transport.waitForHeldResponse()
        #expect(await store.setEnrolled(false, courseID: "course-1", using: session))
        await transport.releaseResponse()
        await refresh.value

        #expect(store.detail?.course.viewer.enrolled == false)
        #expect(!store.isLoading)
        #expect(store.issue == nil)
    }

    @Test("An acknowledged withdrawal with a timed-out detail reload retries the read, not the withdrawal")
    @MainActor
    func confirmedWithdrawalReloadFailure() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        try #require(store.detail?.course.viewer.enrolled == true)

        await transport.failNextDetail()
        #expect(await store.setEnrolled(false, courseID: "course-1", using: session))
        #expect(store.detail == nil)
        #expect(store.issue != nil)
        #expect(!store.isMutating)
        await store.load(courseID: "course-1", using: session)
        #expect(store.detail?.course.viewer.enrolled == false)
        #expect(store.issue == nil)
        #expect(await transport.enrollmentWrites == 1)
    }

    @Test("Losing the join or leave response rechecks the enrollment without writing twice", arguments: [false, true])
    @MainActor
    func lostEnrollmentReceipt(join: Bool) async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await transport.setEnrolled(!join)
        await store.load(courseID: "course-1", using: session)
        try #require(store.detail?.course.viewer.enrolled == !join)
        await transport.loseNextWriteReceipt()
        _ = await store.setEnrolled(join, courseID: "course-1", using: session)
        #expect(store.detail?.course.viewer.enrolled == join)
        #expect(store.verifiedStatus != nil)
        #expect(store.issue == nil)
        #expect(await transport.enrollmentWrites == 1)
        let revision = await transport.lastRevision
        #expect(revision == (join ? nil : "revision-1"))
    }

    @Test("After losing an official timetable receipt, recover by reading only", arguments: [false, true])
    @MainActor
    func lostScheduleReceipt(readTimeout: Bool) async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        let variant = try #require(store.detail?.officialScheduleVariants.last)
        try #require(store.detail?.membership?.sessions != variant.sessions)
        await transport.loseNextWriteReceipt()
        if readTimeout { await transport.failNextDetail() }
        _ = await store.applySchedule(variant, courseID: "course-1", using: session)
        if readTimeout {
            #expect(store.detail == nil)
            #expect(store.issue != nil)
            await store.load(courseID: "course-1", using: session)
        }
        #expect(store.detail?.membership?.sessions == variant.sessions)
        if !readTimeout {
            #expect(store.verifiedStatus != nil)
            #expect(store.issue == nil)
        }
        #expect(await transport.lastRevision == "revision-1")
        #expect(await transport.scheduleWrites == 1)
    }

    @Test("An outdated official timetable cannot be applied after another device leaves the course")
    @MainActor
    func scheduleConflictRefreshesEnrollment() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        let variant = try #require(store.detail?.officialScheduleVariants.last)
        await transport.setEnrolled(false)
        #expect(await !store.applySchedule(variant, courseID: "course-1", using: session))
        #expect(store.detail?.course.viewer.enrolled == false)
        #expect(store.issue != nil)
        #expect(await !store.applySchedule(variant, courseID: "course-1", using: session))
        #expect(await transport.scheduleWrites == 1)
    }

    @Test("A 409 refreshes the new timetable, then only another explicit tap may replace it")
    @MainActor
    func scheduleConflictNeedsNewSelection() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        let before = try #require(store.detail)
        let oldConfirmation = CourseSelection(before.course, using: session)
        let variant = try #require(before.officialScheduleVariants.first)
        await transport.changeTimetableElsewhere()

        let accepted = await store.applySchedule(variant, courseID: "course-1", using: session)
        #expect(!accepted)
        #expect(await transport.scheduleWrites == 1)
        #expect(await transport.lastRevision == "revision-1")
        #expect(store.issue != nil)
        #expect(store.detail?.membership?.sessions == before.officialScheduleVariants.last?.sessions)
        let withdrawn = await store.setEnrolled(false, courseID: "course-1", using: session, selection: oldConfirmation)
        #expect(!withdrawn)
        #expect(await transport.enrollmentWrites == 0)

        #expect(await store.applySchedule(variant, courseID: "course-1", using: session))
        #expect(await transport.scheduleWrites == 2)
        #expect(await transport.lastRevision == "revision-2")
        #expect(store.detail?.membership?.sessions == variant.sessions)
        #expect(store.issue == nil)
    }

    @Test("An outdated archive deletion refreshes just the archive and does not retry the deletion")
    @MainActor
    func archiveRevisionConflict() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())
        await store.load(using: session, scope: .archived, school: nil, query: "Lab")
        try #require(store.payload?.courses.count == 2)
        await transport.restoreElsewhere()
        let removed = await store.removeArchivedCourse("course-1", using: session)
        #expect(!removed)
        #expect(await transport.archiveDeletes == 1)
        #expect(store.payload?.query == "Lab")
        #expect(store.payload?.courses.map(\.id) == ["course-2"])
        #expect(store.issue != nil)
    }

    @Test("Permanent archive removal carries the revision of the selected course")
    @MainActor
    func archiveRevision() async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())
        await store.load(using: session, scope: .archived, school: nil, query: "")
        #expect(await store.removeArchivedCourse("course-1", using: session))
        #expect(await transport.lastRevision == "archived-1")
    }

    @Test("A delayed withdrawal cannot reopen a course after switching to an unavailable course")
    @MainActor
    func withdrawalAfterCourseChange() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        await transport.holdNextResponse()
        let withdrawal = Task { await store.setEnrolled(false, courseID: "course-1", using: session) }
        try await transport.waitForHeldResponse()
        await store.load(courseID: "course-2", using: session)
        #expect(store.detail == nil)
        await transport.releaseResponse()
        _ = await withdrawal.value
        #expect(store.detail == nil)
        #expect(store.issue != nil)
    }

    #if DEBUG
    @Test("A delayed withdrawal confirmation from an earlier login cannot act on another account")
    @MainActor
    func withdrawalAfterLoginChange() async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseDetailStore(notifications: NotificationCenter())
        await store.load(courseID: "course-1", using: session)
        session.installUITestingSession()
        #expect(await !store.setEnrolled(false, courseID: "course-1", using: session))
        #expect(await transport.enrollmentWrites == 0)
    }
    #endif

    @Test("Confirmation arriving after a return to the course list invalidates both lists and calendar", arguments: [false, true])
    @MainActor
    func refreshAfterLeavingDetail(lostReceipt: Bool) async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let center = NotificationCenter()
        let store = CourseDetailStore(notifications: center)
        await store.load(courseID: "course-1", using: session)
        try #require(store.detail?.course.viewer.enrolled == true)
        if lostReceipt { await transport.loseNextWriteReceipt() }
        await confirmation("Reload calendar once") { calendar in
            await confirmation("Reload list once") { list in
                let observer = center.addObserver(forName: .sideSeatCoursesNeedsRefresh, object: nil, queue: nil) { _ in
                    list()
                }
                let calendarObserver = center.addObserver(forName: .sideSeatCalendarNeedsRefresh, object: nil, queue: nil) { _ in
                    calendar()
                }
                defer {
                    center.removeObserver(observer)
                    center.removeObserver(calendarObserver)
                }
                _ = await store.setEnrolled(false, courseID: "course-1", using: session)
            }
        }
        #expect(await transport.enrollmentWrites == 1)
    }

    @Test("A manual course conflict identifies the field to check in the catalog", arguments: ["name", "code"])
    @MainActor
    func catalogConflict(field: String) async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseManualAddStore()
        let result = await store.create(name: "Test Course", code: field, using: session)
        let expected = field == "name"
            ? AppLocalization.string("A course with this name may already exist. Check the course catalog before adding it.")
            : AppLocalization.string("A course with this code may already exist. Check the course catalog before adding it.")
        #expect(result == nil)
        #expect(store.issue == expected)
        #expect(!store.isSaving)
    }

    @Test("After semester submission, a read timeout can only retry the read", arguments: ["ok", "lost", "conflict"])
    @MainActor
    func semesterReadRetry(outcome: String) async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseSemesterReviewStore(notifications: NotificationCenter())
        await store.load(using: session)
        try #require(store.canConfirm)
        store.toggle("course-1")
        await transport.setReviewOutcome(outcome)
        await transport.holdNextResponse()
        let first = Task { await store.confirm(using: session) }
        try await transport.waitForHeldResponse()
        store.toggle("course-1")
        #expect(store.selectedCourseIDs.isEmpty)
        let duplicate = await store.confirm(using: session)
        #expect(!duplicate)
        await transport.releaseResponse()
        let completed = await first.value
        #expect(!completed)
        #expect(store.issue != nil)
        #expect(!store.canConfirm)
        #expect(store.review == nil)
        let unsafeRetry = await store.confirm(using: session)
        #expect(!unsafeRetry)
        await store.load(using: session)
        #expect(store.review?.required == false)
        #expect(store.review?.courses.count == 1)
        #expect(!store.canConfirm)
        #expect(await transport.reviewKeys.count == 1)
    }

    @Test("An ambiguous semester write keeps unchecked rows and its key until explicit resubmission")
    @MainActor
    func semesterPendingChoices() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseSemesterReviewStore(notifications: NotificationCenter())
        await store.load(using: session)
        store.toggle("course-1")
        await transport.setReviewOutcome("not-sent")
        let success = await store.confirm(using: session)
        #expect(!success)
        #expect(store.canConfirm)
        #expect(store.selectedCourseIDs.isEmpty)
        #expect(await transport.reviewKeys.count == 1)
        await transport.setReviewOutcome("confirmed")
        #expect(await store.confirm(using: session))
        let keys = await transport.reviewKeys
        #expect(keys.count == 2)
        #expect(keys.first == keys.last)
        #expect(!store.canConfirm)
    }

    #if DEBUG
    @Test("A semester draft is invalid after signing in as someone else")
    @MainActor
    func semesterLoginChange() async {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseSemesterReviewStore(notifications: NotificationCenter())
        await store.load(using: session)
        session.installUITestingSession()
        let submitted = await store.confirm(using: session)
        #expect(!submitted)
        #expect(await transport.reviewKeys.isEmpty)
    }
    #endif

    @Test("A delayed restore acknowledgement cannot remove a row in the enrolled results")
    @MainActor
    func restoreAfterScopeChange() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())
        await store.load(using: session, scope: .archived, school: nil, query: "")
        await transport.holdNextResponse()
        let restore = Task { await store.restoreArchivedCourse("course-1", using: session) }
        try await transport.waitForHeldResponse()
        await store.load(using: session, scope: .enrolled, school: nil, query: "")
        let before = store.payload?.courses.map(\.id)
        await transport.releaseResponse()
        #expect(await restore.value)
        #expect(before == ["course-1"])
        #expect(store.payload?.scope == .enrolled)
        #expect(store.payload?.courses.map(\.id) == before)
    }

    @Test("A late archive search omits restored courses and keeps other results")
    @MainActor
    func restoreDuringArchiveSearch() async throws {
        let transport = CourseListTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CourseListStore(notifications: NotificationCenter())
        await store.load(using: session, scope: .archived, school: nil, query: "")
        try #require(store.payload?.courses.first?.id == "course-1")

        await transport.holdNextResponse()
        let search = Task { await store.load(using: session, scope: .archived, school: nil, query: "Lab") }
        try await transport.waitForHeldResponse()
        #expect(await store.restoreArchivedCourse("course-1", using: session))
        await transport.releaseResponse()
        await search.value

        #expect(store.payload?.query == "Lab")
        #expect(store.payload?.courses.map(\.id) == ["course-2"])
        #expect(!store.isLoading)
    }

    @MainActor
    private func makeSession(transport: CourseListTestTransport) -> SessionStore {
        SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: CourseListMemoryCredentialStore(),
            device: NativeDevice(
                id: "course-list-device",
                name: "Test iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
    }
}

@Suite("Together weekly intentions")
struct WeeklyIntentModelsTests {
    @Test("Quarter-hour rounding stays on the absolute timeline through both Berlin clock changes")
    func roundsAcrossBothClockChanges() throws {
        let calendar = Calendar.sideSeatBerlin
        let parser = ISO8601DateFormatter()
        for (input, expected) in [
            ("2026-10-25T01:30:00Z", "2026-10-25T01:30:00Z"),
            ("2026-10-25T01:30:01Z", "2026-10-25T01:45:00Z"),
            ("2026-10-25T00:59:59Z", "2026-10-25T01:00:00Z"),
            ("2026-03-29T00:59:59Z", "2026-03-29T01:00:00Z")
        ] {
            let instant = try #require(parser.date(from: input))
            let rounded = NativeWeeklyIntentTimeRules.roundedUpToQuarterHour(instant, calendar: calendar)
            #expect(rounded == parser.date(from: expected))
            #expect(rounded >= instant)
        }
    }

    @Test("Legacy drafts decode and a repeated intention cannot silently skip a nonexistent minute")
    func reviewsRepeatedIntentions() throws {
        let parser = ISO8601DateFormatter()
        var calendar = Calendar.sideSeatBerlin
        calendar.firstWeekday = 2
        let zone = calendar.timeZone
        let original = try #require(parser.date(from: "2026-03-22T01:30:00Z"))
        let now = try #require(parser.date(from: "2026-03-20T08:00:00Z"))
        let drafts = NativeWeeklyIntentTimeRules.repeatedDrafts(
            from: [.init(startAt: original, endAt: original.addingTimeInterval(3600))],
            now: now, calendar: calendar
        )
        let gap = try #require(drafts.first)
        #expect(gap.clock.start.pending == parser.date(from: "2026-03-29T02:30:00Z"))
        #expect(gap.needsReview(in: zone))
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        let restored = try decoder.decode(WeeklyIntentWindowDraft.self, from: encoder.encode(gap))
        #expect(restored == gap)
        #expect(restored.needsReview(in: zone))
        let unresolved = NativeWeeklyIntentTimeRules.repeatedWindows(
            from: [.init(startAt: original, endAt: original.addingTimeInterval(3600))],
            now: now, calendar: calendar
        )
        #expect(unresolved.isEmpty)

        struct LegacyDraft: Encodable {
            let id: UUID
            let startAt: Date
            let endAt: Date
        }
        let second = try #require(parser.date(from: "2026-10-25T01:30:00Z"))
        var moved = WeeklyIntentWindowDraft(startAt: second.addingTimeInterval(-3600), endAt: second)
        moved.clock.start.confirm(second)
        moved.clock.end.confirm(second)
        moved.moveStart(to: second, in: zone)
        #expect(moved.endAt == second)
        #expect(!moved.needsReview(in: zone))
        #expect(!NativeWeeklyIntentTimeRules.hasValidExactWindows([moved.value], now: now))
        let pendingEnd = try #require(gap.clock.start.pending)
        _ = moved.clock.end.edit(pendingEnd, zone: zone)
        moved.moveStart(to: second.addingTimeInterval(3600))
        #expect(moved.needsReview(in: zone))
        let legacy = LegacyDraft(id: UUID(), startAt: second, endAt: second.addingTimeInterval(3600))
        var recovered = try decoder.decode(WeeklyIntentWindowDraft.self, from: encoder.encode(legacy))
        #expect(recovered.id == legacy.id)
        #expect(recovered.startAt == second)
        #expect(recovered.needsReview(in: zone))
        recovered.clock.start.confirm(second)
        let saved = try decoder.decode(WeeklyIntentWindowDraft.self, from: encoder.encode(recovered))
        #expect(!saved.needsReview(in: zone))
        #expect(saved.startAt == second)
    }

    @Test("Decodes the multi-intent collection and legacy singleton payloads")
    func decodesCollectionAndLegacyPayloads() throws {
        let first = intentJSON(id: "intent-1", topic: "STUDY")
        let second = intentJSON(id: "intent-2", topic: "FOOD")
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601

        let collection = try decoder.decode(
            NativeWeeklyIntentPayload.self,
            from: Data(#"{"intents":[\#(first),\#(second)],"intent":\#(first)}"#.utf8)
        )
        #expect(collection.intents.map(\.id) == ["intent-1", "intent-2"])
        #expect(collection.intent?.id == "intent-1")
        #expect(collection.intent?.effectiveTogetherMode == .sameActivity)
        #expect(collection.intent?.studyGoal == nil)

        let legacy = try decoder.decode(
            NativeWeeklyIntentPayload.self,
            from: Data(#"{"intent":\#(second)}"#.utf8)
        )
        #expect(legacy.intents.map(\.id) == ["intent-2"])
        #expect(legacy.intent?.id == "intent-2")
        #expect(legacy.expiredIntents.isEmpty)
        let expired = second.replacingOccurrences(of: "ACTIVE", with: "EXPIRED")
        let history = try decoder.decode(NativeWeeklyIntentPayload.self,
            from: Data(#"{"intents":[\#(first)],"expiredIntents":[\#(expired)]}"#.utf8))
        #expect(history.intents.map(\.id) == ["intent-1"])
        #expect(history.expiredIntents.map(\.id) == ["intent-2"])
        #expect(history.expiredIntents.first?.status == "EXPIRED")

    }

    @Test("Persistent intentions decode and remain available after 30 days")
    func persistentIntentionDoesNotExpire() throws {
        let json = intentJSON(id: "persistent", topic: "COFFEE")
            .replacingOccurrences(of: #""expiresAt":"2026-09-06T21:59:59Z""#, with: #""expiresAt":null"#)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let intent = try decoder.decode(NativeWeeklyIntent.self, from: Data(json.utf8))
        #expect(intent.expiresAt == nil)
        let later = intent.createdAt.addingTimeInterval(30 * 86400)
        #expect(TogetherIntentStatus(intent: intent, matchingEnabled: true,
            automaticMatchingEnabled: false, legacySessionActive: true, now: later) == .finding)
    }

    @Test("Keeps every upcoming time and presents them chronologically")
    func ordersRelevantTimeWindows() {
        let now = Date(timeIntervalSince1970: 10_000)
        let elapsed = NativeWeeklyIntentTimeWindow(
            startAt: now.addingTimeInterval(-7_200),
            endAt: now.addingTimeInterval(-3_600)
        )
        let later = NativeWeeklyIntentTimeWindow(
            startAt: now.addingTimeInterval(7_200),
            endAt: now.addingTimeInterval(10_800)
        )
        let sooner = NativeWeeklyIntentTimeWindow(
            startAt: now.addingTimeInterval(3_600),
            endAt: now.addingTimeInterval(5_400)
        )
        let intent = makeIntent(timeWindows: [later, elapsed, sooner])

        #expect(intent.relevantTimeWindows(now: now) == [sooner, later])
    }

    @Test("An edit keeps both Berlin fold occurrences and changes only future availability")
    func preservesStartedWindowsOnlyOnEdit() throws {
        typealias Rules = NativeWeeklyIntentTimeRules
        let now = try Date("2026-10-25T01:45:00Z", strategy: Date.ISO8601FormatStyle())
        func slot(_ offset: TimeInterval) -> NativeWeeklyIntentTimeWindow {
            let start = now.addingTimeInterval(offset)
            return .init(startAt: start, endAt: start.addingTimeInterval(3_600))
        }
        let ended = slot(-5_400)
        let ongoing = slot(-1_800)
        let future = slot(7_200)
        let intent = makeIntent(timeWindows: [future, ongoing, ended])
        let zone = Rules.timeZone(editing: intent)
        #expect(zone.identifier == "Europe/Berlin")
        let drafts = Rules.initialDrafts(editing: intent, now: now)
        #expect(drafts.map(\.value) == [ended, ongoing, future])
        #expect(!drafts.contains { $0.needsReview(in: zone) })
        #expect(Rules.hasValidExactWindows([ended, ongoing, slot(9_000)], editing: intent, now: now))
        #expect(!Rules.hasValidExactWindows([ended, ongoing, future], now: now))
        #expect(!Rules.hasValidExactWindows([ended], editing: intent, now: now))
        #expect(!Rules.hasValidExactWindows([slot(-1_799.999), future], editing: intent, now: now))
        let changedEnd = NativeWeeklyIntentTimeWindow(startAt: ongoing.startAt, endAt: ongoing.endAt.addingTimeInterval(0.001))
        #expect(!Rules.hasValidExactWindows([changedEnd, future], editing: intent, now: now))
        #expect(!Rules.hasValidExactWindows([ongoing, slot(900)], editing: intent, now: now))

        let last = makeIntent(timeWindows: [ongoing], status: "PAUSED")
        let only = Rules.initialDrafts(editing: last, now: now).map(\.value)
        #expect(only == [ongoing])
        #expect(Rules.hasValidExactWindows(only, editing: last, now: now))
        #expect(!Rules.hasValidExactWindows(only, editing: last, now: ongoing.endAt))
        let expired = makeIntent(timeWindows: [ongoing], status: "EXPIRED")
        #expect(!Rules.hasValidExactWindows(only, editing: expired, now: now))
    }

    @Test("Only an edit can keep yesterday's flexible start in the intention's original zone")
    func preservesFlexibleStartAcrossMidnight() throws {
        typealias Rules = NativeWeeklyIntentTimeRules
        // Still the 24th in UTC, already the 25th in Berlin.
        let now = try Date("2026-10-24T23:30:00Z", strategy: Date.ISO8601FormatStyle())
        var range = NativeIntentTimePreference(kind: "FLEXIBLE", startDate: "2026-10-24",
                                               endDate: "2026-10-25", period: "MORNING")
        var intent = makeIntent(timeWindows: [])
        intent.timePreference = range
        #expect(Rules.hasValidFlexiblePreference(range, editing: intent, now: now))
        let afterFold = try Date("2026-10-25T22:30:00Z", strategy: Date.ISO8601FormatStyle())
        #expect(Rules.hasValidFlexiblePreference(range, editing: intent, now: afterFold))
        #expect(!Rules.hasValidFlexiblePreference(range, editing: intent, now: afterFold.addingTimeInterval(1_800)))
        let midday = try Date("2026-10-25T12:00:00Z", strategy: Date.ISO8601FormatStyle())
        #expect(!Rules.hasValidFlexiblePreference(range, now: midday))
        range.period = "EVENING"
        range.endDate = "2026-10-26"
        #expect(Rules.hasValidFlexiblePreference(range, editing: intent, now: now))
        range.startDate = "2026-10-23"
        #expect(!Rules.hasValidFlexiblePreference(range, editing: intent, now: now))
        range.startDate = "2026-10-25"
        #expect(Rules.hasValidFlexiblePreference(range, editing: intent, now: now))
        range.startDate = "2026-10-24"
        range.endDate = "2026-10-24"
        #expect(!Rules.hasValidFlexiblePreference(range, editing: intent, now: now))
    }

    @Test("Edit retains the exact backend millisecond instants through draft storage and API encoding")
    func editPreservesWindowMilliseconds() throws {
        let start = "2026-10-25T01:15:00.001Z"
        let end = "2026-10-25T01:45:00.999Z"
        let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let window = try NativeWeeklyIntentTimeWindow(startAt: Date(start, strategy: style), endAt: Date(end, strategy: style))
        let intent = makeIntent(timeWindows: [window])
        let stored = try JSONEncoder().encode(NativeWeeklyIntentTimeRules.initialDrafts(editing: intent))
        let draft = try JSONDecoder().decode([WeeklyIntentWindowDraft].self, from: stored)
        let request = NativeWeeklyIntentEditRequest(
            expectedVersion: intent.version, topic: intent.topic, activityText: nil,
            sportTag: nil, sportOtherNote: nil, togetherMode: intent.effectiveTogetherMode,
            studyGoal: intent.studyGoal, courseId: nil, timeWindows: draft.map(\.value),
            timeZone: intent.timeZone, note: "Updated"
        )
        for strategy in [JSONEncoder.DateEncodingStrategy.deferredToDate, .iso8601] {
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = strategy
            let object = try #require(JSONSerialization.jsonObject(with: encoder.encode(request)) as? [String: Any])
            let windows = try #require(object["timeWindows"] as? [[String: String]])
            #expect(windows == [["startAt": start, "endAt": end]])
        }
    }

    @Test("A note-only edit preserves a translated sport title or a custom name matching a suggestion")
    func sportIdentitySurvivesEdits() {
        let football = makeIntent(timeWindows: [], topic: .sports, sportTag: .football)
        for text in ["Fußball", "足球", "Football"] {
            #expect(NativeSportInput.normalized(text, editing: football).tag == .football)
        }
        #expect(NativeSportInput.normalized("Tennis", editing: football).tag == .tennis)
        let custom = makeIntent(timeWindows: [], topic: .sports, sportTag: .other, sportOtherNote: "Tennis")
        let kept = NativeSportInput.normalized("Tennis", editing: custom)
        #expect(kept == NativeSportInput(tag: .other, otherNote: "Tennis"))
        #expect(NativeSportInput.normalized("Tennis").tag == .tennis)
        #expect(NativeSportInput.normalized("Basketball", editing: custom).tag == .basketball)
    }

    @Test("Edit explicitly clears course scope and preserves multiple times")
    func editEncodesNullableCourseAndAllWindows() throws {
        let now = Date(timeIntervalSince1970: 10_000)
        let request = NativeWeeklyIntentEditRequest(
            expectedVersion: 3,
            topic: .study,
            activityText: nil,
            sportTag: nil,
            sportOtherNote: nil,
            togetherMode: .parallel,
            studyGoal: "Review for the algorithms exam",
            courseId: nil,
            timeWindows: [
                NativeWeeklyIntentTimeWindow(
                    startAt: now.addingTimeInterval(3_600),
                    endAt: now.addingTimeInterval(7_200)
                ),
                NativeWeeklyIntentTimeWindow(
                    startAt: now.addingTimeInterval(10_800),
                    endAt: now.addingTimeInterval(14_400)
                ),
            ],
            timeZone: "Europe/Berlin",
            note: nil
        )
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let object = try #require(
            JSONSerialization.jsonObject(with: encoder.encode(request)) as? [String: Any]
        )

        #expect(object.keys.contains("courseId"))
        #expect(object["courseId"] is NSNull)
        #expect(object.keys.contains("sportTag"))
        #expect(object["sportTag"] is NSNull)
        #expect(object.keys.contains("sportOtherNote"))
        #expect(object["sportOtherNote"] is NSNull)
        #expect(object["togetherMode"] as? String == "PARALLEL")
        #expect(object["studyGoal"] as? String == "Review for the algorithms exam")
        #expect(object.keys.contains("activityText"))
        #expect(object["activityText"] is NSNull)
        #expect((object["timeWindows"] as? [[String: Any]])?.count == 2)
    }

    @Test("Study requests carry the mode and goal while other topics clear them")
    func normalizesTogetherDetailsForSubmission() throws {
        let study = NativeTogetherIntentDetails.normalized(
            topic: .study,
            togetherMode: .either,
            studyGoal: "  Write my thesis  "
        )
        #expect(study.togetherMode == .either)
        #expect(study.studyGoal == "Write my thesis")

        let sports = NativeTogetherIntentDetails.normalized(
            topic: .sports,
            togetherMode: .parallel,
            studyGoal: "This must not leak into sports"
        )
        #expect(sports.togetherMode == .sameActivity)
        #expect(sports.studyGoal == nil)

        let request = NativeWeeklyIntentCreateRequest(
            topic: .study,
            activityText: nil,
            sportTag: nil,
            sportOtherNote: nil,
            togetherMode: study.togetherMode,
            studyGoal: study.studyGoal,
            courseId: nil,
            timeWindows: [
                NativeWeeklyIntentTimeWindow(
                    startAt: Date(timeIntervalSince1970: 10_000),
                    endAt: Date(timeIntervalSince1970: 13_600)
                ),
            ],
            timeZone: "Europe/Berlin",
            note: nil
        )
        let object = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
        )
        #expect(object["togetherMode"] as? String == "EITHER")
        #expect(object["studyGoal"] as? String == "Write my thesis")

        let sportsEdit = NativeWeeklyIntentEditRequest(
            expectedVersion: 4,
            topic: .sports,
            activityText: nil,
            sportTag: .badminton,
            sportOtherNote: nil,
            togetherMode: sports.togetherMode,
            studyGoal: sports.studyGoal,
            courseId: nil,
            timeWindows: request.timeWindows,
            timeZone: request.timeZone,
            note: nil
        )
        let sportsObject = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(sportsEdit)) as? [String: Any]
        )
        #expect(sportsObject["togetherMode"] as? String == "SAME_ACTIVITY")
        #expect(sportsObject.keys.contains("studyGoal"))
        #expect(sportsObject["studyGoal"] is NSNull)
    }

    @Test("Sports use the backend wire value and display the specific activity")
    func encodesAndPresentsSpecificSport() throws {
        #expect(NativeSportTag.badminton.rawValue == "BADMINTON")
        #expect(NativeSportTag.tableTennis.rawValue == "TABLE_TENNIS")

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let payload = try decoder.decode(
            NativeWeeklyIntentPayload.self,
            from: Data(
                #"{"intent":{"id":"intent-sport","topic":"SPORTS","sportTag":"BADMINTON","sportOtherNote":null,"courseId":null,"course":null,"timeWindows":[{"startAt":"2026-09-01T10:00:00Z","endAt":"2026-09-01T11:00:00Z"}],"timeZone":"Europe/Berlin","note":null,"status":"ACTIVE","policyVersion":1,"version":1,"expiresAt":"2026-09-06T21:59:59Z","pausedAt":null,"endedAt":null,"createdAt":"2026-09-01T08:00:00Z","updatedAt":"2026-09-01T08:00:00Z"}}"#.utf8
            )
        )

        #expect(payload.intent?.sportTag == .badminton)
        #expect(payload.intent?.activityTitle == AppLocalization.string("Badminton"))
    }

    @Test("Known sport text maps to its tag without an other note")
    func normalizesKnownSportInput() {
        let input = NativeSportInput.normalized(
            "  \(NativeSportTag.badminton.title)\n"
        )

        #expect(input.tag == .badminton)
        #expect(input.otherNote == nil)
    }

    @Test("Custom sport text is trimmed and carried as an other sport")
    func normalizesCustomSportInput() {
        let input = NativeSportInput.normalized("  Ultimate frisbee\n")

        #expect(input.tag == .other)
        #expect(input.otherNote == "Ultimate frisbee")
    }

    @Test("Sport suggestions match localized titles and respect the result limit")
    func filtersAndLimitsSportSuggestions() {
        let localizedMatches = NativeSportInput.suggestions(
            matching: NativeSportTag.tableTennis.title,
            limit: 5
        )
        let limitedMatches = NativeSportInput.suggestions(matching: "ball", limit: 2)

        #expect(localizedMatches.contains(.tableTennis))
        #expect(limitedMatches.count == 2)
        #expect(limitedMatches.allSatisfy { $0 != .other })
    }

    @Test("Intention text lengths match the API for emoji and Chinese text", arguments: [60, 80, 160])
    func intentTextLengthMatchesAPI(limit: Int) {
        let emojiAtLimit = String(repeating: "📚", count: limit / 2)
        #expect(NativeWeeklyIntentSubmissionRules.normalizedTextLength(" \n\(emojiAtLimit)\n ") == limit)
        #expect(NativeWeeklyIntentSubmissionRules.normalizedTextLength(emojiAtLimit + "📚") == limit + 2)
        #expect(NativeWeeklyIntentSubmissionRules.normalizedTextLength(String(repeating: "学", count: limit)) == limit)
    }

    @Test("Only study intentions retain a normalized course ID")
    func normalizesCourseScopeByTopic() {
        #expect(
            NativeWeeklyIntentSubmissionRules.normalizedCourseID(
                topic: .sports,
                courseID: "  course-1  "
            ) == nil
        )
        #expect(
            NativeWeeklyIntentSubmissionRules.normalizedCourseID(
                topic: .study,
                courseID: "  course-1  "
            ) == "course-1"
        )
    }

    @Test("Time input rounds up to fifteen-minute boundaries")
    func roundsTimeUpToQuarterHour() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let aligned = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 9,
                    day: 1,
                    hour: 10,
                    minute: 30
                )
            )
        )
        let withSeconds = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 9,
                    day: 1,
                    hour: 10,
                    minute: 30,
                    second: 1
                )
            )
        )
        let expectedNextQuarter = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 9,
                    day: 1,
                    hour: 10,
                    minute: 45
                )
            )
        )

        #expect(
            NativeWeeklyIntentTimeRules.roundedUpToQuarterHour(
                aligned,
                calendar: calendar
            ) == aligned
        )
        #expect(
            NativeWeeklyIntentTimeRules.roundedUpToQuarterHour(
                withSeconds,
                calendar: calendar
            ) == expectedNextQuarter
        )
    }

    @Test("Default windows leave matching lead time and last thirty minutes")
    func providesThirtyMinuteEndTimes() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let unalignedStart = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 9,
                    day: 1,
                    hour: 10,
                    minute: 7
                )
            )
        )
        let expectedStart = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 9,
                    day: 1,
                    hour: 10,
                    minute: 45
                )
            )
        )
        let expectedEnd = expectedStart.addingTimeInterval(30 * 60)
        let window = NativeWeeklyIntentTimeRules.defaultWindow(startingAt: unalignedStart)

        #expect(window.startAt == expectedStart)
        #expect(window.endAt == expectedEnd)
        #expect(
            window.startAt.timeIntervalSince(unalignedStart) >=
                NativeWeeklyIntentTimeRules.minimumMatchingLeadTime
        )
        #expect(
            NativeWeeklyIntentTimeRules.minimumEnd(after: expectedStart) == expectedEnd
        )
    }

    @Test("Repeat an intention next week at its original local time, including older history and clock changes", arguments: [
        ("2026-09-30T16:00:00Z", "2026-10-02T08:00:00Z", "2026-10-07T16:00:00Z"),
        ("2026-09-11T09:00:00Z", "2026-10-02T08:00:00Z", "2026-10-09T09:00:00Z"),
        ("2026-12-30T17:00:00Z", "2027-01-01T10:00:00Z", "2027-01-06T17:00:00Z"),
        ("2026-03-25T17:00:00Z", "2026-03-27T10:00:00Z", "2026-04-01T16:00:00Z"),
        ("2026-10-21T16:00:00Z", "2026-10-23T08:00:00Z", "2026-10-28T17:00:00Z"),
    ])
    func repeatsIntentionNextWeek(_ dates: (String, String, String)) throws {
        let formatter = ISO8601DateFormatter()
        let start = try #require(formatter.date(from: dates.0))
        let now = try #require(formatter.date(from: dates.1))
        let expected = try #require(formatter.date(from: dates.2))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        calendar.firstWeekday = 2

        let repeated = NativeWeeklyIntentTimeRules.repeatedWindows(
            from: [.init(startAt: start, endAt: start.addingTimeInterval(90 * 60))],
            now: now, calendar: calendar
        )

        #expect(repeated == [.init(startAt: expected, endAt: expected.addingTimeInterval(90 * 60))])
    }

    @Test("Repeating multiple intention times retains their order, spacing and durations")
    func repeatsAllIntentionTimes() throws {
        let formatter = ISO8601DateFormatter()
        let first = try #require(formatter.date(from: "2026-09-30T16:00:00Z"))
        let second = try #require(formatter.date(from: "2026-10-02T17:00:00Z"))
        let now = try #require(formatter.date(from: "2026-10-03T08:00:00Z"))
        let nextFirst = try #require(formatter.date(from: "2026-10-07T16:00:00Z"))
        let nextSecond = try #require(formatter.date(from: "2026-10-09T17:00:00Z"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        calendar.firstWeekday = 2

        let repeated = NativeWeeklyIntentTimeRules.repeatedWindows(from: [
            .init(startAt: second, endAt: second.addingTimeInterval(120 * 60)),
            .init(startAt: first, endAt: first.addingTimeInterval(45 * 60)),
        ], now: now, calendar: calendar)

        #expect(repeated == [
            .init(startAt: nextFirst, endAt: nextFirst.addingTimeInterval(45 * 60)),
            .init(startAt: nextSecond, endAt: nextSecond.addingTimeInterval(120 * 60)),
        ])
    }

    @Test("Repeating an intention without exact times still defaults to next week")
    func repeatsWithoutAnOriginalTime() throws {
        let formatter = ISO8601DateFormatter()
        let now = try #require(formatter.date(from: "2026-10-02T08:00:00Z"))
        let expected = try #require(formatter.date(from: "2026-10-09T08:30:00Z"))
        let repeated = NativeWeeklyIntentTimeRules.repeatedWindows(from: [], now: now)

        #expect(repeated == [.init(startAt: expected, endAt: expected.addingTimeInterval(30 * 60))])
    }

    @Test("A single YES is saved privately and does not reveal the other decision")
    func recognizesPrivateSavedOpportunityState() throws {
        let opportunity = try JSONDecoder().decode(
            NativeMutualOpportunity.self,
            from: Data(
                #"{"id":"opportunity-1","policyVersion":"MUTUAL_OPPORTUNITY_V1","state":"DECIDED","viewerIntentId":"intent-1","topic":"SPORTS","sportTag":"BADMINTON","sportOtherNote":null,"course":null,"startsAt":"2026-09-01T10:00:00Z","endsAt":"2026-09-01T11:00:00Z","expiresAt":"2026-09-01T09:45:00Z","peer":{"displayName":"Mia","avatarUrl":null,"verifiedStudent":true,"major":null,"semester":null,"sharedLanguages":["ENGLISH"]},"viewerDecision":"YES","coordination":null,"version":2}"#.utf8
            )
        )

        #expect(opportunity.hasPrivateYes)
        #expect(!opportunity.needsViewerDecision)
        #expect(!opportunity.isReadyToCoordinate)
        #expect(opportunity.activityTitle == AppLocalization.string("Badminton"))
        #expect(opportunity.effectiveMatchKind == .exactActivity)
        #expect(opportunity.effectiveViewerTogetherMode == .sameActivity)
        #expect(opportunity.matchTitle == AppLocalization.string("Same activity"))
    }

    @Test("Shared-context opportunities keep both goals and explain the shared setting")
    func decodesSharedContextOpportunity() throws {
        let opportunity = try JSONDecoder().decode(
            NativeMutualOpportunity.self,
            from: Data(
                #"{"id":"opportunity-shared","policyVersion":"MUTUAL_OPPORTUNITY_V1","state":"NEEDS_DECISION","viewerIntentId":"intent-1","topic":"STUDY","sportTag":null,"sportOtherNote":null,"viewerTogetherMode":"PARALLEL","peerTogetherMode":"EITHER","viewerStudyGoal":"Write my thesis","peerStudyGoal":"Review for an exam","matchKind":"SHARED_CONTEXT","sharedContext":"PARALLEL_STUDY","course":null,"startsAt":"2026-09-01T10:00:00Z","endsAt":"2026-09-01T11:00:00Z","expiresAt":"2026-09-01T09:45:00Z","peer":{"displayName":"Mia","avatarUrl":null,"verifiedStudent":true,"major":null,"semester":null,"sharedLanguages":["ENGLISH"]},"viewerDecision":null,"coordination":null,"version":1}"#.utf8
            )
        )

        #expect(opportunity.effectiveMatchKind == .sharedContext)
        #expect(opportunity.viewerStudyGoal == "Write my thesis")
        #expect(opportunity.peerStudyGoal == "Review for an exam")
        #expect(opportunity.viewerStudyGoalTitle == "Write my thesis")
        #expect(opportunity.peerStudyGoalTitle == "Review for an exam")
        #expect(opportunity.effectiveViewerTogetherMode == .parallel)
        #expect(opportunity.effectivePeerTogetherMode == .either)
        #expect(opportunity.matchTitle == AppLocalization.string("Same-place match"))
        #expect(opportunity.matchContextTitle == AppLocalization.string("Library or study space"))
    }

    private func makeIntent(
        timeWindows: [NativeWeeklyIntentTimeWindow], status: String = "ACTIVE",
        topic: NativeWeeklyIntentTopic = .study, sportTag: NativeSportTag? = nil, sportOtherNote: String? = nil
    ) -> NativeWeeklyIntent {
        let now = Date(timeIntervalSince1970: 10_000)
        return NativeWeeklyIntent(
            id: "intent-1",
            topic: topic,
            activityText: nil,
            sportTag: sportTag,
            sportOtherNote: sportOtherNote,
            togetherMode: .sameActivity,
            studyGoal: "Review for an exam",
            courseId: nil,
            course: nil,
            timeWindows: timeWindows,
            timeZone: "Europe/Berlin",
            note: nil,
            status: status,
            policyVersion: 1,
            version: 1,
            expiresAt: now.addingTimeInterval(604_800),
            pausedAt: nil,
            endedAt: nil,
            createdAt: now,
            updatedAt: now
        )
    }

    private func intentJSON(id: String, topic: String) -> String {
        #"{"id":"\#(id)","topic":"\#(topic)","courseId":null,"course":null,"timeWindows":[{"startAt":"2026-09-01T10:00:00Z","endAt":"2026-09-01T11:00:00Z"}],"timeZone":"Europe/Berlin","note":null,"status":"ACTIVE","policyVersion":1,"version":1,"expiresAt":"2026-09-06T21:59:59Z","pausedAt":null,"endedAt":null,"createdAt":"2026-09-01T08:00:00Z","updatedAt":"2026-09-01T08:00:00Z"}"#
    }
}

@Suite("Together matching session")
struct TogetherMatchingSessionTests {
    @Test("Decodes idle, matching, expired, and the empty legacy projection")
    func decodesSessionStates() throws {
        let decoder = JSONDecoder()
        let idle = try decoder.decode(
            NativeTogetherMatchingSession.self,
            from: Data(
                #"{"state":"IDLE","startedAt":null,"matchingUntil":null,"stoppedAt":null,"version":0}"#.utf8
            )
        )
        #expect(idle.state == .idle)
        #expect(!idle.isMatching(at: Date(timeIntervalSince1970: 1)))

        let matching = try decoder.decode(
            NativeTogetherMatchingSession.self,
            from: Data(
                #"{"state":"MATCHING","startedAt":"2026-09-01T10:00:00Z","matchingUntil":"2026-09-03T10:00:00Z","stoppedAt":null,"version":1}"#.utf8
            )
        )
        #expect(matching.state == .matching)
        #expect(matching.isMatching(at: Date(timeIntervalSince1970: 1_788_257_400)))

        let expired = try decoder.decode(
            NativeTogetherMatchingSession.self,
            from: Data(
                #"{"state":"EXPIRED","startedAt":"2026-09-01T10:00:00Z","matchingUntil":"2026-09-03T10:00:00Z","stoppedAt":null,"version":2}"#.utf8
            )
        )
        #expect(expired.state == .expired)
        #expect(!expired.isMatching(at: Date(timeIntervalSince1970: 1_788_257_400)))

        let legacy = try decoder.decode(
            NativeTogetherMatchingSession.self,
            from: Data(#"{}"#.utf8)
        )
        #expect(legacy == .idle)
    }

    @Test("Shows days, hours, and minutes until the active session expires")
    func formatsRemainingTime() {
        let now = Date(timeIntervalSince1970: 2_000_000_000)
        let days = NativeTogetherMatchingSession(
            state: .matching,
            startedAt: now.ISO8601Format(),
            matchingUntil: now.addingTimeInterval(47 * 60 * 60 + 10).ISO8601Format(),
            stoppedAt: nil,
            version: 1
        )
        #expect(
            days.remainingText(at: now) == String(
                format: AppLocalization.string("1 day, %lld hours remaining"),
                Int64(23)
            )
        )

        let hours = NativeTogetherMatchingSession(
            state: .matching,
            startedAt: now.ISO8601Format(),
            matchingUntil: now.addingTimeInterval(8 * 60 * 60 + 59 * 60).ISO8601Format(),
            stoppedAt: nil,
            version: 1
        )
        #expect(
            hours.remainingText(at: now) == String(
                format: AppLocalization.string("%lld hours remaining"),
                Int64(8)
            )
        )

        let minutes = NativeTogetherMatchingSession(
            state: .matching,
            startedAt: now.ISO8601Format(),
            matchingUntil: now.addingTimeInterval(17 * 60 + 1).ISO8601Format(),
            stoppedAt: nil,
            version: 1
        )
        #expect(
            minutes.remainingText(at: now) == String(
                format: AppLocalization.string("%lld minutes remaining"),
                Int64(18)
            )
        )
        #expect(minutes.remainingText(at: now.addingTimeInterval(18 * 60)) == nil)
        #expect(minutes.hasExpired(at: now.addingTimeInterval(18 * 60)))
    }

    @Test("Countdown progress decreases and clamps to the active session")
    func calculatesRemainingFraction() {
        let now = Date(timeIntervalSince1970: 2_000_000_000)
        let session = NativeTogetherMatchingSession(
            state: .matching,
            startedAt: now.ISO8601Format(),
            matchingUntil: now.addingTimeInterval(48 * 60 * 60).ISO8601Format(),
            stoppedAt: nil,
            version: 1
        )

        #expect(session.remainingFraction(at: now) == 1)
        #expect(session.remainingFraction(at: now.addingTimeInterval(24 * 60 * 60)) == 0.5)
        #expect(session.remainingFraction(at: now.addingTimeInterval(48 * 60 * 60)) == nil)
    }

    @Test("Start and stop use bodyless idempotent requests")
    @MainActor
    func startAndStopRequests() async throws {
        let transport = TogetherMatchingSessionTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: TogetherMatchingMemoryCredentialStore(),
            device: NativeDevice(
                id: "matching-session-device",
                name: "Test iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")
        let store = TogetherMatchingSessionStore()

        await store.load(using: session)
        #expect(store.session.state == .idle)
        #expect(await store.start(using: session))
        #expect(store.session.state == .matching)
        #expect(await store.stop(using: session))
        #expect(store.session.state == .idle)

        let requests = await transport.matchingRequests()
        #expect(requests.map(\.method) == ["GET", "POST", "DELETE"])
        #expect(requests.map(\.bodyByteCount) == [0, 0, 0])
        #expect(requests[0].idempotencyKey == nil)
        #expect(requests[1].idempotencyKey?.isEmpty == false)
        #expect(requests[2].idempotencyKey?.isEmpty == false)
    }
}

private actor CourseListMemoryCredentialStore: CredentialStore {
    private var token: String?

    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private actor TogetherMatchingMemoryCredentialStore: CredentialStore {
    private var token: String?

    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private struct TogetherMatchingRequestRecord: Sendable {
    let method: String
    let bodyByteCount: Int
    let idempotencyKey: String?
}

private actor TogetherMatchingSessionTestTransport: APITransport {
    private var requests: [TogetherMatchingRequestRecord] = []

    func matchingRequests() -> [TogetherMatchingRequestRecord] {
        requests
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        switch request.url?.path {
        case "/api/v1/auth/login":
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"user":{"id":"user-1","username":"test_001","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-09-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/me/together-matching-session":
            let method = request.httpMethod ?? "GET"
            requests.append(
                TogetherMatchingRequestRecord(
                    method: method,
                    bodyByteCount: request.httpBody?.count ?? 0,
                    idempotencyKey: request.value(forHTTPHeaderField: "Idempotency-Key")
                )
            )
            let body: String
            switch method {
            case "POST":
                body = #"{"data":{"state":"MATCHING","startedAt":"2026-09-01T10:00:00Z","matchingUntil":"2026-09-03T10:00:00Z","stoppedAt":null,"version":1}}"#
            case "DELETE":
                body = #"{"data":{"state":"IDLE","startedAt":"2026-09-01T10:00:00Z","matchingUntil":"2026-09-03T10:00:00Z","stoppedAt":"2026-09-01T10:10:00Z","version":2}}"#
            default:
                body = #"{"data":{"state":"IDLE","startedAt":null,"matchingUntil":null,"stoppedAt":null,"version":0}}"#
            }
            return response(for: request, status: 200, body: body)
        default:
            return response(
                for: request,
                status: 404,
                body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":null,"retryable":false,"requestId":"request-1"}}"#
            )
        }
    }

    private func response(
        for request: URLRequest,
        status: Int,
        body: String
    ) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}

private actor CourseListTestTransport: APITransport {
    private var failingScopes: Set<String> = []
    private var enrolled = true
    private var failDetail = false
    private(set) var enrollmentWrites = 0
    private(set) var scheduleWrites = 0
    private(set) var lastRevision: String?
    private var dropNextReceipt = false
    private var selected = "early"
    private var revision = "revision-1"
    private var restored = false
    private(set) var archiveDeletes = 0
    private(set) var reviewKeys: [String] = []
    private var reviewRequired = true
    private var reviewOutcome = "confirmed"
    private var failReviewRead = false

    func setReviewOutcome(_ outcome: String) { reviewOutcome = outcome }


    func changeTimetableElsewhere() {
        selected = "late"
        revision = "revision-2"
    }

    func restoreElsewhere() { restored = true }

    func setEnrolled(_ value: Bool) { enrolled = value }
    func loseNextWriteReceipt() { dropNextReceipt = true }

    private func checkReceipt() throws {
        if dropNextReceipt {
            dropNextReceipt = false
            throw URLError(.networkConnectionLost)
        }
    }

    func failNextDetail() { failDetail = true }

    private var holdResponse = false
    private var heldResponse: CheckedContinuation<Void, Never>?

    func holdNextResponse() { holdResponse = true }

    private func pauseIfNeeded() async {
        guard holdResponse else { return }
        holdResponse = false
        await withCheckedContinuation { heldResponse = $0 }
    }

    func waitForHeldResponse() async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while heldResponse == nil {
            if ContinuousClock.now >= deadline {
                holdResponse = false
                throw URLError(.timedOut)
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func releaseResponse() {
        heldResponse?.resume()
        heldResponse = nil
    }


    func setFailingScopes(_ scopes: Set<String>) {
        failingScopes = scopes
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        switch request.url?.path {
        case "/api/v1/auth/login":
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"user":{"id":"user-1","username":"test_001","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/courses/semester-review":
            if request.httpMethod == "POST" {
                let payload = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                #expect(payload?["expectedSemesterLabel"] as? String == "SS 2026")
                reviewKeys.append(request.value(forHTTPHeaderField: "Idempotency-Key") ?? "")
                await pauseIfNeeded()
                if reviewOutcome == "not-sent" { throw URLError(.timedOut) }
                reviewRequired = false
                failReviewRead = reviewOutcome != "confirmed"
                if reviewOutcome == "lost" { throw URLError(.networkConnectionLost) }
                if reviewOutcome == "conflict" {
                    return response(for: request, status: 409, body: #"{"error":{"code":"INVALID_REQUEST","message":"Reload","field":null,"retryable":false,"requestId":"conflict"}}"#)
                }
                return response(for: request, status: 200, body: #"{"data":{"semesterLabel":"SS 2026","renewedCount":0,"archivedCount":1}}"#)
            }
            if failReviewRead {
                failReviewRead = false
                throw URLError(.timedOut)
            }
            let body = #"{"data":{"semesterLabel":"SS 2026","required":\#(reviewRequired),"courseCount":1,"courses":[{"id":"course-1","name":"Lab","school":"TUM","previousSemesterLabel":"WS 2025/26","activeUntil":"2026-03-31T21:59:59Z","sessions":[]}]}}"#
            return response(for: request, status: 200, body: body)
        case "/api/v1/courses/manual":
            let input = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
            let field = input["code"] ?? ""
            return response(for: request, status: 409, body: #"{"error":{"code":"INVALID_REQUEST","message":"Conflict","field":"\#(field)","retryable":false,"requestId":"conflict"}}"#)
        case "/api/v1/courses/course-1/archive":
            archiveDeletes += 1
            lastRevision = request.value(forHTTPHeaderField: "X-Course-Revision")
            if restored {
                return response(for: request, status: 409, body: #"{"error":{"code":"INVALID_REQUEST","message":"Reload","field":null,"retryable":false,"requestId":"conflict"}}"#)
            }
            return response(for: request, status: 200, body: #"{"data":{"courseId":"course-1"}}"#)
        case "/api/v1/courses/course-1/schedule":
            scheduleWrites += 1
            lastRevision = request.value(forHTTPHeaderField: "X-Course-Revision")
            guard enrolled, lastRevision == revision else {
                return response(for: request, status: 409, body: #"{"error":{"code":"INVALID_REQUEST","message":"Reload","field":null,"retryable":false,"requestId":"conflict"}}"#)
            }
            let input = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
            selected = input["variantFingerprint"] ?? "early"
            try checkReceipt()
            return response(for: request, status: 200, body: #"{"data":{"courseId":"course-1"}}"#)
        case "/api/v1/courses/course-1/enrollment":
            lastRevision = request.value(forHTTPHeaderField: "X-Course-Revision")
            enrollmentWrites += 1
            enrolled = request.httpMethod == "POST"
            await pauseIfNeeded()
            try checkReceipt()
            return response(for: request, status: 200, body: #"{"data":{"courseId":"course-1"}}"#)
        case "/api/v1/courses/course-1":
            if failDetail {
                failDetail = false
                throw URLError(.timedOut)
            }
            let early = #"[{"weekday":"MON","startMinute":540,"endMinute":600,"location":"A"}]"#
            let late = #"[{"weekday":"THU","startMinute":840,"endMinute":900,"location":"B"}]"#
            let sessions = selected == "late" ? late : early
            let membership = enrolled ? #"{"id":"enrollment","intentions":[],"sessions":\#(sessions)}"# : "null"
            let body = #"{"data":{"course":{"id":"course-1","name":"Lab","school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":\#(enrolled),"saved":false,"enrollmentRevision":"\#(revision)"},"sessions":[]},"membership":\#(membership),"officialScheduleVariants":[{"label":"Early","fingerprint":"early","sessions":\#(early)},{"label":"Late","fingerprint":"late","sessions":\#(late)}],"members":[],"chat":{"available":false,"unreadCount":0}}}"#
            await pauseIfNeeded()
            return response(for: request, status: 200, body: body)
        case "/api/v1/courses":
            let components = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)
            let scope = components?.queryItems?.first(where: { $0.name == "scope" })?.value ?? "popular"
            if scope == "archived" {
                let query = components?.queryItems?.first(where: { $0.name == "q" })?.value ?? ""
                let firstRow = restored ? "" : #"{"id":"course-1","name":"Lab I","school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":false,"saved":false,"canRestore":true,"enrollmentRevision":"archived-1"},"sessions":[]},"#
                let body = #"{"data":{"school":"TUM","semesterLabel":"SS 2026","scope":"archived","query":"\#(query)","schools":[],"courses":[\#(firstRow){"id":"course-2","name":"Lab II","school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":false,"saved":false,"canRestore":true},"sessions":[]}]}}"#
                await pauseIfNeeded()
                return response(for: request, status: 200, body: body)
            }
            if failingScopes.contains(scope) {
                return response(
                    for: request,
                    status: 503,
                    body: #"{"error":{"code":"UNAVAILABLE","message":"Try again","field":null,"retryable":true,"requestId":"request-1"}}"#
                )
            }
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"school":"TUM","semesterLabel":"SS 2026","scope":"\#(scope)","query":"","schools":[],"courses":[{"id":"course-1","code":"IN2346","name":"Deep Learning","instructorSummary":null,"school":"TUM","semesterLabel":"SS 2026","memberCount":3,"viewer":{"enrolled":\#(scope == "enrolled" && enrolled),"saved":false},"sessions":[]}],"nextCursor":null,"semesterReview":null}}"#
            )
        default:
            return response(
                for: request,
                status: 404,
                body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":null,"retryable":false,"requestId":"request-1"}}"#
            )
        }
    }

    private func response(
        for request: URLRequest,
        status: Int,
        body: String
    ) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}
