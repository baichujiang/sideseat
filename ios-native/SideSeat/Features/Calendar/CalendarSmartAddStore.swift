import Foundation
import Observation

@MainActor
@Observable
final class CalendarSmartAddStore {
    private(set) var drafts: [NativeCalendarNaturalDraft] = []
    private(set) var originalText = ""
    private(set) var isParsing = false
    private(set) var isSaving = false
    private(set) var issue: String?

    private struct BatchAttempt {
        let session: ObjectIdentifier
        let generation: UInt64
        let userID: String?
        let payload: Data
        let key = UUID().uuidString
    }
    @ObservationIgnored private var pendingBatch: BatchAttempt?

    func parse(text: String, locale: String, using session: SessionStore, referenceTime: Date = Date(), allowDashScope: Bool = false) async {
        guard !isParsing, !isSaving else { return }
        let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            issue = AppLocalization.string( "Describe at least one event.")
            return
        }

        guard normalized.utf16.count <= CalendarImageInput.maximumTextLength else {
            issue = AppLocalization.string("Keep the input within 2,000 characters. Shorten the text or import a smaller part of the image.")
            return
        }

        pendingBatch = nil
        isParsing = true
        issue = nil
        drafts = []
        originalText = normalized
        defer { isParsing = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule-dense") {
            drafts = NativeCalendarNaturalDraft.uiTestingDenseFixtures
            return
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule")
            || ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
        {
            drafts = [.uiTestingFixture]
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarNaturalParseResult> = try await session.sendAuthorized(
                "api/v1/calendar/parse-natural",
                method: .post,
                body: NativeCalendarNaturalParseRequest(text: normalized, locale: locale, allowDashScope: allowDashScope),
                idempotencyKey: UUID().uuidString
            )
            drafts = response.data.events
            if drafts.isEmpty {
                drafts = [CalendarSmartInputDefaults.shared.basicDraft(text: normalized, referenceTime: referenceTime)]
            }
        } catch {
            let message = Self.friendlyIssue(from: error)
            if Self.isAuthenticationIssue(message) || (error as? APIClientError)?.statusCode == 422 {
                issue = message
            } else if !Task.isCancelled {
                drafts = [CalendarSmartInputDefaults.shared.basicDraft(text: normalized, referenceTime: referenceTime)]
            }
        }
    }

    func setCategory(_ categoryID: String?, for draftID: UUID) {
        guard let index = drafts.firstIndex(where: { $0.id == draftID }) else { return }
        drafts[index].categoryId = categoryID
    }

    func updateDraft(_ draft: NativeCalendarNaturalDraft) {
        guard let index = drafts.firstIndex(where: { $0.id == draft.id }) else { return }
        drafts[index] = draft
        clearResolvedTimeWarning()
    }

    func removeDraft(withID draftID: UUID) {
        drafts.removeAll { $0.id == draftID }
        clearResolvedTimeWarning()
    }

    private func clearResolvedTimeWarning() {
        if issue == AppLocalization.string("Check the time and UTC offset before saving."),
           !drafts.contains(where: \.needsClockReview) {
            issue = nil
        }
    }

    func save(using session: SessionStore) async -> Bool {
        guard !drafts.isEmpty, !isParsing, !isSaving else { return false }
        guard !drafts.contains(where: \.needsClockReview) else {
            issue = AppLocalization.string("Check the time and UTC offset before saving.")
            return false
        }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule")
            || ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule-dense")
            || ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
        {
            return true
        }
        #endif

        do {
            // A lost response can follow a committed batch. Retry only the identical wire payload.
            let body = NativeCalendarEventBatchRequest(events: drafts.map(\.eventRequest))
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let payload = try encoder.encode(body)
            let attempt: BatchAttempt
            if let pendingBatch,
               pendingBatch.session == ObjectIdentifier(session),
               pendingBatch.generation == session.authorizationGeneration,
               pendingBatch.userID == session.currentUser?.id,
               pendingBatch.payload == payload {
                attempt = pendingBatch
            } else {
                attempt = BatchAttempt(session: ObjectIdentifier(session), generation: session.authorizationGeneration,
                                       userID: session.currentUser?.id, payload: payload)
                pendingBatch = attempt
            }
            let _: APIEnvelope<NativeCalendarEventBatchResult> = try await session.sendAuthorized(
                "api/v1/calendar/events/batch",
                method: .post,
                body: body,
                idempotencyKey: attempt.key
            )
            pendingBatch = nil
            return true
        } catch {
            issue = Self.friendlyIssue(from: error)
            return false
        }
    }

    var needsSignIn: Bool {
        Self.isAuthenticationIssue(issue)
    }

    private static func friendlyIssue(from error: Error) -> String {
        if error is SessionError {
            return AppLocalization.string( "Your session expired. Please sign in again.")
        }
        if let apiError = error as? APIClientError, apiError.isUnauthorized {
            return AppLocalization.string( "Your session expired. Please sign in again.")
        }
        let description = error.localizedDescription
        if isAuthenticationIssue(description) {
            return AppLocalization.string( "Your session expired. Please sign in again.")
        }
        return description
    }

    private static func isAuthenticationIssue(_ message: String?) -> Bool {
        guard let message else { return false }
        let lowered = message.lowercased()
        return lowered.contains("sign in")
            || lowered.contains("authentication")
            || message.contains("登录")
            || message.contains("登入")
            || message.contains("过期")
    }
}

private extension NativeCalendarNaturalDraft {
    static var uiTestingDenseFixtures: [Self] {
        let calendar = Calendar.sideSeatBerlin
        let firstDay = calendar.startOfDay(for: Date().addingTimeInterval(24 * 60 * 60))
        return (0..<3).flatMap { dayOffset in
            [9, 14].compactMap { hour in
                guard let day = calendar.date(byAdding: .day, value: dayOffset, to: firstDay),
                      let start = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day)
                else { return nil }
                return NativeCalendarNaturalDraft(
                    uiTestingTitle: "Focused study",
                    location: "",
                    note: "",
                    startAt: start.ISO8601Format(),
                    endAt: start.addingTimeInterval(3 * 60 * 60).ISO8601Format(),
                    repeatRule: "NONE",
                    repeatUntil: "",
                    categoryId: nil,
                    categoryPreset: "personal"
                )
            }
        }
    }

    static var uiTestingFixture: Self {
        let start = Date().addingTimeInterval(24 * 60 * 60)
        return NativeCalendarNaturalDraft(
            uiTestingTitle: "Library study",
            location: "Main Library",
            note: "",
            startAt: start.ISO8601Format(),
            endAt: start.addingTimeInterval(60 * 60).ISO8601Format(),
            repeatRule: "NONE",
            repeatUntil: "",
            categoryId: nil,
            categoryPreset: nil
        )
    }

    init(
        uiTestingTitle title: String,
        location: String,
        note: String,
        startAt: String,
        endAt: String,
        repeatRule: String,
        repeatUntil: String,
        categoryId: String?,
        categoryPreset: String?
    ) {
        self.title = title
        self.location = location
        self.note = note
        self.startAt = startAt
        self.endAt = endAt
        self.repeatRule = repeatRule
        self.repeatUntil = repeatUntil
        self.categoryId = categoryId
        self.categoryPreset = categoryPreset
    }
}
