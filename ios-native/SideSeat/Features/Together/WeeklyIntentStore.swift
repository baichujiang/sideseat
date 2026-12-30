import Foundation
import Observation

/// Lives only as long as a single intention editor. A failed edit B must not
/// discard the key for A if the user goes back to A after losing its receipt.
@MainActor
final class IntentionSaveAttempts {
    private struct Submission: Hashable {
        let epoch: UInt64
        let owner: String?
        let path: String
        let body: Data
    }

    private var pending: [Submission: (key: String, started: Date)] = [:]

    func key(for payload: any Encodable, path: String, session: SessionStore, now: Date = Date()) throws -> String? {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = .sortedKeys
        let signature = Submission(
            epoch: session.authorizationGeneration, owner: session.currentUser?.id,
            path: path, body: try encoder.encode(payload)
        )
        if let attempt = pending[signature] {
            return now.timeIntervalSince(attempt.started) < 86_400 ? attempt.key : nil
        }
        let key = UUID().uuidString
        pending[signature] = (key, now)
        return key
    }

    func acknowledge() { pending.removeAll() }
}

@MainActor
@Observable
final class WeeklyIntentStore {
    private(set) var intents: [NativeWeeklyIntent] = []
    private(set) var expiredIntents: [NativeWeeklyIntent] = []
    private(set) var isLoading = false
    private(set) var hasLoaded = false
    private(set) var isCreating = false
    private(set) var mutatingIDs: Set<String> = []
    private(set) var issue: String?
    private(set) var lastSavedIntentID: String?
    @ObservationIgnored private var currentRead: UUID?

    #if DEBUG
    private struct LocalFixtureSnapshot {
        var intents: [NativeWeeklyIntent]
        var expiredIntents: [NativeWeeklyIntent]
        var createdCount = 0
    }
    // Separate page stores read the same process-local fixture backend.
    private static var localFixtureSnapshot: LocalFixtureSnapshot?
    private var usesLocalFixtures: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        return arguments.contains("--ui-testing-intent-card-states")
            || arguments.contains("--ui-testing-weekly-intent")
    }
    #endif

    var isMutating: Bool { isCreating || !mutatingIDs.isEmpty }

    func load(using session: SessionStore) async {
        guard !isLoading else { return }
        await refresh(using: session)
    }

    // A write needs its own readback even if a pre-write GET is stalled.
    // The superseded response must not restore an ended or paused intention.
    private func refresh(using session: SessionStore) async {
        let read = UUID()
        currentRead = read
        isLoading = true
        issue = nil
        defer {
            if currentRead == read {
                currentRead = nil
                isLoading = false
            }
        }

        #if DEBUG
        if usesLocalFixtures {
            if Self.localFixtureSnapshot == nil {
                if ProcessInfo.processInfo.arguments.contains("--ui-testing-expired-intention") {
                    expiredIntents = [Self.cardFixture(id: "ui-intent-expired", topic: .coffee,
                        title: "Coffee after class", status: "EXPIRED", published: true)]
                } else if ProcessInfo.processInfo.arguments.contains("--ui-testing-intent-card-states") {
                    intents = [
                        Self.cardFixture(id: "ui-intent-coffee", topic: .coffee, title: "Coffee after class", published: true),
                        Self.cardFixture(id: "ui-intent-sports", topic: .sports, title: "", status: "PAUSED", published: true),
                        Self.cardFixture(id: "ui-intent-study", topic: .study, title: "Library study", published: false),
                    ]
                } else if ProcessInfo.processInfo.arguments.contains("--ui-testing-discovery-published") {
                    intents = [NativeWeeklyIntent(id: "ui-published-intent", topic: .coffee, activityText: AppLocalization.string("Coffee"),
                        sportTag: nil, sportOtherNote: nil, togetherMode: .sameActivity, studyGoal: nil,
                        courseId: nil, course: nil, timeWindows: [], timeZone: "Europe/Berlin", note: nil,
                        status: "ACTIVE", policyVersion: 1, version: 1, expiresAt: nil,
                        pausedAt: nil, endedAt: nil, createdAt: Date(), updatedAt: Date(),
                        timePreference: NativeIntentTimePreference(kind: "UNDECIDED"), automaticMatching: true, exploreVisible: true)]
                }
                Self.localFixtureSnapshot = LocalFixtureSnapshot(intents: intents, expiredIntents: expiredIntents)
            }
            if let snapshot = Self.localFixtureSnapshot {
                intents = snapshot.intents
                expiredIntents = snapshot.expiredIntents
            }
            hasLoaded = true
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeWeeklyIntentPayload> = try await session.sendAuthorized(
                "api/v1/me/weekly-intents"
            )
            guard currentRead == read else { return }
            intents = response.data.intents
            expiredIntents = response.data.expiredIntents
            hasLoaded = true
        } catch is CancellationError {
            return
        } catch {
            guard currentRead == read else { return }
            issue = error.localizedDescription
        }
    }

    func save(
        intent existingIntent: NativeWeeklyIntent?,
        topic: NativeWeeklyIntentTopic,
        activityText: String,
        sportTag: NativeSportTag?,
        sportOtherNote: String,
        togetherMode: NativeTogetherMode,
        studyGoal: String,
        courseId: String?,
        timeWindows: [NativeWeeklyIntentTimeWindow],
        timePreference: NativeIntentTimePreference? = nil,
        automaticMatching: Bool = false,
        exploreVisible: Bool? = nil,
        note: String,
        attempts: IntentionSaveAttempts,
        using session: SessionStore
    ) async -> Bool {
        if let existingIntent {
            guard !mutatingIDs.contains(existingIntent.id) else { return false }
            mutatingIDs.insert(existingIntent.id)
        } else {
            guard !isCreating else { return false }
            isCreating = true
        }
        issue = nil
        defer {
            if let existingIntent {
                mutatingIDs.remove(existingIntent.id)
            } else {
                isCreating = false
            }
        }

        let trimmedNote = NativeWeeklyIntentSubmissionRules.submittedText(note)
        let trimmedActivityText = NativeWeeklyIntentSubmissionRules.submittedText(activityText)
        let submittedActivityText: String? = topic == .study || topic == .sports
            ? nil
            : trimmedActivityText.isEmpty ? nil : trimmedActivityText
        let trimmedSportOtherNote = NativeWeeklyIntentSubmissionRules.submittedText(sportOtherNote)
        let submittedSportTag = topic == .sports ? sportTag : nil
        let submittedSportOtherNote = submittedSportTag == .other && !trimmedSportOtherNote.isEmpty
            ? trimmedSportOtherNote
            : nil
        let submittedTogetherDetails = NativeTogetherIntentDetails.normalized(
            topic: topic,
            togetherMode: togetherMode,
            studyGoal: NativeWeeklyIntentSubmissionRules.submittedText(studyGoal)
        )
        let submittedCourseID = NativeWeeklyIntentSubmissionRules.normalizedCourseID(
            topic: topic,
            courseID: courseId
        )

        #if DEBUG
        if usesLocalFixtures {
            let id: String
            if let existingIntent {
                id = existingIntent.id
            } else {
                var snapshot = Self.localFixtureSnapshot ?? LocalFixtureSnapshot(intents: intents, expiredIntents: expiredIntents)
                snapshot.createdCount += 1
                Self.localFixtureSnapshot = snapshot
                id = snapshot.createdCount == 1 ? "ui-intent-created" : "ui-intent-created-\(snapshot.createdCount)"
            }
            let now = Date()
            let existingCourse = existingIntent?.courseId == submittedCourseID ? existingIntent?.course : nil
            let fixtureCourse = NativeCourseList.uiTestingFixture.courses.first { $0.id == submittedCourseID }
            let submittedCourse = existingCourse ?? fixtureCourse.map {
                NativeWeeklyIntentCourse(id: $0.id, code: $0.code, name: $0.name)
            }
            upsert(NativeWeeklyIntent(
                id: id, topic: topic, activityText: submittedActivityText,
                sportTag: submittedSportTag, sportOtherNote: submittedSportOtherNote,
                togetherMode: submittedTogetherDetails.togetherMode, studyGoal: submittedTogetherDetails.studyGoal,
                courseId: submittedCourseID,
                course: submittedCourse,
                timeWindows: timeWindows, timeZone: existingIntent?.timeZone ?? TimeZone.current.identifier,
                note: trimmedNote.isEmpty ? nil : trimmedNote,
                status: existingIntent?.status ?? "ACTIVE", policyVersion: existingIntent?.policyVersion ?? 1,
                version: (existingIntent?.version ?? 0) + 1, expiresAt: existingIntent?.expiresAt,
                pausedAt: existingIntent?.pausedAt, endedAt: existingIntent?.endedAt,
                createdAt: existingIntent?.createdAt ?? now, updatedAt: now,
                timePreference: timePreference,
                automaticMatching: existingIntent.map { $0.automaticMatching == true } ?? automaticMatching,
                exploreVisible: exploreVisible ?? existingIntent?.exploreVisible ?? false
            ))
            lastSavedIntentID = id
            return true
        }
        #endif

        let epoch = session.authorizationGeneration
        do {
            let path: String
            let payload: any Encodable & Sendable
            if let existingIntent {
                path = "api/v1/me/weekly-intents/\(existingIntent.id)"
                // A form edit does not opt a paused intention back into
                // automatic matching, even when the global feature is on.
                payload = NativeWeeklyIntentEditRequest(
                    expectedVersion: existingIntent.version,
                    topic: topic, activityText: submittedActivityText,
                    sportTag: submittedSportTag, sportOtherNote: submittedSportOtherNote,
                    togetherMode: submittedTogetherDetails.togetherMode, studyGoal: submittedTogetherDetails.studyGoal,
                    courseId: submittedCourseID, timeWindows: timeWindows,
                    timeZone: existingIntent.timeZone,
                    note: trimmedNote.isEmpty ? nil : trimmedNote, timePreference: timePreference,
                    automaticMatching: nil, exploreVisible: exploreVisible
                )
            } else {
                path = "api/v1/me/weekly-intents"
                payload = NativeWeeklyIntentCreateRequest(
                    topic: topic, activityText: submittedActivityText,
                    sportTag: submittedSportTag, sportOtherNote: submittedSportOtherNote,
                    togetherMode: submittedTogetherDetails.togetherMode, studyGoal: submittedTogetherDetails.studyGoal,
                    courseId: submittedCourseID, timeWindows: timeWindows,
                    timeZone: TimeZone.current.identifier,
                    note: trimmedNote.isEmpty ? nil : trimmedNote, timePreference: timePreference,
                    automaticMatching: automaticMatching ? true : nil, exploreVisible: exploreVisible
                )
            }
            guard let key = try attempts.key(for: payload, path: path, session: session) else {
                issue = AppLocalization.string("The retry window has expired. Check your intentions before submitting again.")
                return false
            }
            let response: APIEnvelope<NativeWeeklyIntentPayload> = try await session.sendAuthorized(
                path, method: existingIntent == nil ? .post : .patch, body: payload, idempotencyKey: key
            )
            guard epoch == session.authorizationGeneration else { return false }
            attempts.acknowledge()
            if let changedIntent = response.data.intent {
                upsert(changedIntent)
                lastSavedIntentID = changedIntent.id
            }
            await refresh(using: session)
            return epoch == session.authorizationGeneration
        } catch {
            guard epoch == session.authorizationGeneration else { return false }
            issue = error.localizedDescription
            return false
        }
    }

    func setPaused(
        _ paused: Bool,
        intent: NativeWeeklyIntent,
        automaticMatching: Bool = false,
        using session: SessionStore
    ) async -> Bool {
        guard !mutatingIDs.contains(intent.id) else { return false }
        mutatingIDs.insert(intent.id)
        issue = nil
        defer { mutatingIDs.remove(intent.id) }
        #if DEBUG
        if usesLocalFixtures {
            let now = Date()
            upsert(NativeWeeklyIntent(
                id: intent.id, topic: intent.topic, activityText: intent.activityText,
                sportTag: intent.sportTag, sportOtherNote: intent.sportOtherNote,
                togetherMode: intent.togetherMode, studyGoal: intent.studyGoal,
                courseId: intent.courseId, course: intent.course,
                timeWindows: intent.timeWindows, timeZone: intent.timeZone, note: intent.note,
                status: paused ? "PAUSED" : "ACTIVE", policyVersion: intent.policyVersion,
                version: intent.version + 1, expiresAt: intent.expiresAt,
                pausedAt: paused ? now : nil, endedAt: intent.endedAt,
                createdAt: intent.createdAt, updatedAt: now, timePreference: intent.timePreference,
                automaticMatching: (!paused && automaticMatching) || intent.automaticMatching == true,
                exploreVisible: intent.exploreVisible
            ))
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeWeeklyIntentPayload> = try await session.sendAuthorized(
                "api/v1/me/weekly-intents/\(intent.id)",
                method: .patch,
                body: NativeWeeklyIntentStateRequest(
                    action: paused ? "PAUSE" : "RESUME",
                    expectedVersion: intent.version,
                    automaticMatching: !paused && automaticMatching ? true : nil
                ),
                idempotencyKey: UUID().uuidString
            )
            if let changedIntent = response.data.intent {
                upsert(changedIntent)
            }
            await refresh(using: session)
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    func end(
        _ intent: NativeWeeklyIntent,
        using session: SessionStore
    ) async -> Bool {
        guard !mutatingIDs.contains(intent.id) else { return false }
        mutatingIDs.insert(intent.id)
        issue = nil
        defer { mutatingIDs.remove(intent.id) }
        #if DEBUG
        if usesLocalFixtures {
            if let snapshot = Self.localFixtureSnapshot {
                intents = snapshot.intents
                expiredIntents = snapshot.expiredIntents
            }
            intents.removeAll { $0.id == intent.id }
            Self.localFixtureSnapshot?.intents = intents
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeWeeklyIntentPayload> = try await session.sendAuthorized(
                "api/v1/me/weekly-intents/\(intent.id)",
                method: .delete,
                body: NativeWeeklyIntentEndRequest(expectedVersion: intent.version),
                idempotencyKey: UUID().uuidString
            )
            if let changedIntent = response.data.intent, changedIntent.status == "ENDED" {
                intents.removeAll { $0.id == changedIntent.id }
            } else {
                intents.removeAll { $0.id == intent.id }
            }
            await refresh(using: session)
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    #if DEBUG
    private static func cardFixture(id: String, topic: NativeWeeklyIntentTopic, title: String,
                                    status: String = "ACTIVE", published: Bool, exploreVisible: Bool = false) -> NativeWeeklyIntent {
        let now = Date()
        return NativeWeeklyIntent(id: id, topic: topic, activityText: topic == .coffee ? title : nil,
            sportTag: topic == .sports ? .badminton : nil, sportOtherNote: nil,
            togetherMode: .sameActivity, studyGoal: topic == .study ? title : nil,
            courseId: nil, course: nil,
            timeWindows: topic == .coffee ? [NativeWeeklyIntentTimeWindow(startAt: now.addingTimeInterval(status == "EXPIRED" ? -93600 : 86400), endAt: now.addingTimeInterval(status == "EXPIRED" ? -86400 : 93600))] : [],
            timeZone: "Europe/Berlin", note: nil, status: status, policyVersion: 1, version: 1,
            expiresAt: nil, pausedAt: status == "PAUSED" ? now : nil,
            endedAt: nil, createdAt: now, updatedAt: now,
            timePreference: NativeIntentTimePreference(kind: topic == .coffee ? "EXACT" : "UNDECIDED"),
            automaticMatching: published, exploreVisible: exploreVisible)
    }
    #endif

    private func upsert(_ intent: NativeWeeklyIntent) {
        #if DEBUG
        if usesLocalFixtures, let snapshot = Self.localFixtureSnapshot {
            intents = snapshot.intents
            expiredIntents = snapshot.expiredIntents
        }
        #endif
        if intent.status == "ENDED" || intent.status == "EXPIRED" {
            intents.removeAll { $0.id == intent.id }
        } else if let index = intents.firstIndex(where: { $0.id == intent.id }) {
            intents[index] = intent
        } else {
            intents.insert(intent, at: 0)
        }
        #if DEBUG
        if usesLocalFixtures {
            Self.localFixtureSnapshot?.intents = intents
            Self.localFixtureSnapshot?.expiredIntents = expiredIntents
        }
        #endif
    }
}

@MainActor
@Observable
final class TogetherMatchingSessionStore {
    private(set) var session: NativeTogetherMatchingSession = .idle
    private(set) var hasLoaded = false
    private(set) var isLoading = false
    private(set) var isMutating = false
    private(set) var issue: String?

    func load(using userSession: SessionStore) async {
        guard !isLoading else { return }
        isLoading = true
        issue = nil
        defer {
            isLoading = false
            hasLoaded = true
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-together-matching-active") {
            let now = Date()
            session = NativeTogetherMatchingSession(
                state: .matching,
                startedAt: now.ISO8601Format(),
                matchingUntil: now.addingTimeInterval(48 * 60 * 60).ISO8601Format(),
                stoppedAt: nil,
                version: 1
            )
            return
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-together-matching") {
            session = .idle
            return
        }
        #endif

        _ = await refreshSession(using: userSession)
    }

    func start(using userSession: SessionStore) async -> Bool {
        guard !isMutating else { return false }
        isMutating = true
        issue = nil
        defer {
            isMutating = false
            hasLoaded = true
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-together-matching") {
            let now = Date()
            session = NativeTogetherMatchingSession(
                state: .matching,
                startedAt: now.ISO8601Format(),
                matchingUntil: now.addingTimeInterval(48 * 60 * 60).ISO8601Format(),
                stoppedAt: nil,
                version: session.version + 1
            )
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeTogetherMatchingSession> =
                try await userSession.sendAuthorized(
                    "api/v1/me/together-matching-session",
                    method: .post,
                    idempotencyKey: UUID().uuidString
                )
            session = response.data
            return true
        } catch is CancellationError {
            // The server may have accepted the write before its response was
            // cancelled. Read the state once; never replay the start mutation.
            guard !Task.isCancelled else { return false }
            let refreshed = await refreshSession(using: userSession)
            return refreshed && session.isMatching(at: Date())
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    func stop(using userSession: SessionStore) async -> Bool {
        guard !isMutating else { return false }
        isMutating = true
        issue = nil
        defer {
            isMutating = false
            hasLoaded = true
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-together-matching") {
            session = NativeTogetherMatchingSession(
                state: .idle,
                startedAt: session.startedAt,
                matchingUntil: session.matchingUntil,
                stoppedAt: Date().ISO8601Format(),
                version: session.version + 1
            )
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeTogetherMatchingSession> =
                try await userSession.sendAuthorized(
                    "api/v1/me/together-matching-session",
                    method: .delete,
                    idempotencyKey: UUID().uuidString
                )
            session = response.data
            return true
        } catch is CancellationError {
            guard !Task.isCancelled else { return false }
            let refreshed = await refreshSession(using: userSession)
            return refreshed && !session.isMatching(at: Date())
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    private func refreshSession(using userSession: SessionStore) async -> Bool {
        let version = session.version
        do {
            let response: APIEnvelope<NativeTogetherMatchingSession> =
                try await userSession.sendAuthorized("api/v1/me/together-matching-session")
            // A successful start or stop can overtake a prior load. A delayed
            // status read must not undo the action the user just confirmed.
            guard version == session.version else { return false }
            session = response.data
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard version == session.version else { return false }
            issue = error.localizedDescription
            return false
        }
    }
}
