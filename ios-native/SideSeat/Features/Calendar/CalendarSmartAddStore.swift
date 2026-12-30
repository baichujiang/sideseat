import CryptoKit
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

    @ObservationIgnored private weak var owner: SessionStore?
    private var generation: UInt64?
    private var userID: String?
    private var checkKey: String?
    private(set) var missingReceipt: String?
    var checkingReceipt: Bool { checkKey != nil }
    var previewLocked: Bool { isSaving || checkingReceipt }

    // Dismiss only this preview. A later exact match must still check the old receipt.
    func abandonMissingBatch(_ key: String) {
        guard !isSaving, missingReceipt == key else { return }
        discard()
    }

    // One protected record per unresolved batch. Neither the calendar text nor the
    // account ID is persisted. Keep checking regardless of device-clock changes.
    @MainActor
    final class Recovery {
        fileprivate struct Attempt: Codable {
            let key: UUID
            let created: Date
            init(key: UUID = UUID()) {
                self.key = key
                created = Date()
            }
        }

        fileprivate struct Digest: Hashable {
            let account: String
            let batch: String
        }

        private let directory: URL?
        private let scope: String
        private var entries: [Digest: Attempt] = [:]
        fileprivate var inFlight: Set<Digest> = []

        init(directory: URL? = nil, scope: String = "") {
            self.directory = directory
            self.scope = scope
        }

        private func hash(_ input: Data) -> String {
            SHA256.hash(data: input).map { String(format: "%02x", $0) }.joined()
        }

        private func accountDigest(_ userID: String) -> String {
            hash(Data("\(scope)\0\(userID)".utf8))
        }

        func forget(userID: String) {
            let account = accountDigest(userID)
            entries = entries.filter { $0.key.account != account }
            // Only our dedicated, account-specific subdirectory can be removed.
            if let directory {
                try? FileManager.default.removeItem(at: directory.appending(path: account, directoryHint: .isDirectory))
            }
        }

        fileprivate func digest(of request: NativeCalendarEventBatchRequest, userID: String) throws -> Digest {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            var input = Data("\(scope)\0\(userID)\0".utf8)
            input.append(try encoder.encode(request))
            return Digest(account: accountDigest(userID), batch: hash(input))
        }

        private func folder(_ digest: Digest) -> URL? {
            directory?.appending(path: digest.account, directoryHint: .isDirectory)
        }

        fileprivate func previous(_ digest: Digest) throws -> Attempt? {
            guard let directory = folder(digest) else { return entries[digest] }
            let data: Data
            do {
                data = try Data(contentsOf: directory.appending(path: digest.batch))
            } catch CocoaError.fileReadNoSuchFile {
                return nil
            }
            if let attempt = try? JSONDecoder().decode(Attempt.self, from: data) { return attempt }
            // An unreadable key cannot authorize another write. A replacement
            // also goes through a read-only check and explicit confirmation.
            return try start(digest)
        }

        fileprivate func start(_ digest: Digest, key: UUID = UUID()) throws -> Attempt {
            let attempt = Attempt(key: key)
            if var directory = folder(digest) {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try directory.setResourceValues(values)
                try JSONEncoder().encode(attempt).write(
                    to: directory.appending(path: digest.batch), options: [.atomic, .completeFileProtection]
                )
            } else {
                entries[digest] = attempt
            }
            return attempt
        }

        fileprivate func retire(_ digest: Digest, key: UUID) throws {
            guard try previous(digest)?.key == key else { return }
            if let directory = folder(digest) {
                try FileManager.default.removeItem(at: directory.appending(path: digest.batch))
            } else {
                entries.removeValue(forKey: digest)
            }
        }
    }

    #if DEBUG
    static var usesLocalSmartAPI: Bool {
        #if targetEnvironment(simulator)
        let process = ProcessInfo.processInfo
        guard process.arguments.contains("--ui-testing-calendar-smart-live"),
              let app = try? AppEnvironment.load(from: .main),
              let local = AppEnvironment.debugAPIBaseURLOverride(
                  deployment: app.deployment, arguments: process.arguments, environment: process.environment
              ) else { return false }
        return app.apiBaseURL == local
        #else
        return false
        #endif
    }

    private var usesSmartFixture: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") && !Self.usesLocalSmartAPI
    }
    #endif

    private func sameLogin(_ session: SessionStore) -> Bool {
        owner === session && generation == session.authorizationGeneration && userID == session.currentUser?.id
    }

    private func discard() {
        owner = nil
        drafts = []
        originalText = ""
        checkKey = nil
        missingReceipt = nil
        issue = nil
    }

    func parse(text: String, locale: String, using session: SessionStore, referenceTime: Date = Date(), allowDashScope: Bool = false) async {
        guard !isParsing, !previewLocked else { return }
        let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            issue = AppLocalization.string( "Describe at least one event.")
            return
        }

        guard normalized.utf16.count <= CalendarImageInput.maximumTextLength else {
            issue = AppLocalization.string("Keep the input within 2,000 characters. Shorten the text or import a smaller part of the image.")
            return
        }

        guard !Task.isCancelled else { return }
        owner = session
        generation = session.authorizationGeneration
        userID = session.currentUser?.id
        checkKey = nil
        missingReceipt = nil
        isParsing = true
        issue = nil
        drafts = []
        originalText = normalized
        defer {
            isParsing = false
            if !sameLogin(session) || Task.isCancelled {
                discard()
            } else if !drafts.isEmpty {
                refreshStatus()
            }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule-dense") {
            drafts = NativeCalendarNaturalDraft.uiTestingDenseFixtures
            return
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule")
            || usesSmartFixture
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
        guard !previewLocked, let index = drafts.firstIndex(where: { $0.id == draftID }) else { return }
        drafts[index].categoryId = categoryID
        refreshStatus()
    }

    func updateDraft(_ draft: NativeCalendarNaturalDraft) {
        guard !previewLocked, let index = drafts.firstIndex(where: { $0.id == draft.id }) else { return }
        drafts[index] = draft
        refreshStatus()
    }

    func removeDraft(withID draftID: UUID) {
        guard !previewLocked else { return }
        drafts.removeAll { $0.id == draftID }
        refreshStatus()
    }

    private var unconfirmedMessage: String {
        AppLocalization.string("These events may already be in your calendar. Checking the result will not add them again.")
    }

    private var batch: NativeCalendarEventBatchRequest {
        NativeCalendarEventBatchRequest(events: drafts.map(\.eventRequest))
    }

    private func refreshStatus() {
        checkKey = nil
        missingReceipt = nil
        issue = nil
        guard let owner, sameLogin(owner), let userID, !drafts.isEmpty else { return }
        let recovery = owner.calendarBatchRecovery
        do {
            let digest = try recovery.digest(of: batch, userID: userID)
            checkKey = try recovery.previous(digest)?.key.uuidString
            if checkingReceipt {
                // A receipt key is created only after the whole preview passes validation.
                // Its digest includes the account, API and both exact UTC instants.
                for index in drafts.indices where drafts[index].needsClockReview {
                    drafts[index].confirmedClock = true
                }
                issue = unconfirmedMessage
            }
        } catch {
            issue = AppLocalization.string("Cannot check the last save on this device. Try again before adding events.")
        }
    }

    func save(using session: SessionStore, confirming: String? = nil) async -> Bool {
        guard !drafts.isEmpty, !isParsing, !isSaving, !Task.isCancelled else { return false }
        guard sameLogin(session), let userID else {
            discard()
            return false
        }
        guard drafts.count <= 10 else {
            issue = AppLocalization.string("Keep up to 10 events in one preview.")
            return false
        }
        if let message = drafts.lazy.compactMap(\.validationIssue).first {
            issue = message
            return false
        }
        isSaving = true
        issue = nil
        defer {
            isSaving = false
            if !sameLogin(session) { discard() }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule")
            || ProcessInfo.processInfo.arguments.contains("--ui-testing-smart-schedule-dense")
            || usesSmartFixture {
            return true
        }
        #endif

        let recovery = session.calendarBatchRecovery
        let request = batch
        do {
            let digest = try recovery.digest(of: request, userID: userID)
            guard recovery.inFlight.insert(digest).inserted else {
                refreshStatus()
                issue = unconfirmedMessage
                return false
            }
            defer { recovery.inFlight.remove(digest) }
            let previous = try recovery.previous(digest)
            if let confirming, confirming != missingReceipt || confirming != previous?.key.uuidString {
                issue = unconfirmedMessage
                return false
            }
            // Another sheet might already have retired the on-disk record.
            // A tap on "Check" must remain read-only even in that case.
            let knownKey = checkKey.flatMap(UUID.init(uuidString:))
            let replayOnly = (previous != nil || knownKey != nil) && confirming == nil
            missingReceipt = nil
            let attempt = try previous ?? recovery.start(digest, key: knownKey ?? UUID())
            let key = attempt.key.uuidString
            do {
                let result = try await session.submitCalendarBatch(
                    request, key: key, replayOnly: replayOnly
                )
                guard result.events == request.events.count, result.count == request.events.count else {
                    throw APIClientError.invalidResponse
                }
            } catch APIClient.CalendarImportReceiptError.missing {
                guard sameLogin(session), !Task.isCancelled else { return false }
                checkKey = key
                missingReceipt = key
                issue = AppLocalization.string("No receipt was found. Check your calendar before adding these events again.")
                return false
            } catch {
                guard sameLogin(session) else { return false }
                if previous == nil, !replayOnly, case APIClientError.server(let status, _) = error,
                   status == 422 || status == 429 {
                    try recovery.retire(digest, key: attempt.key)
                    issue = status == 429
                        ? AppLocalization.string("Too many saves. Wait a minute before adding these events.")
                        : AppLocalization.string("Check the dates, times and calendars for all events before saving.")
                } else {
                    checkKey = key
                    issue = Self.friendlyIssue(from: error)
                    if !needsSignIn { issue = unconfirmedMessage }
                }
                return false
            }
            guard sameLogin(session) else { return false }
            checkKey = key
            guard !Task.isCancelled else {
                issue = unconfirmedMessage
                return false
            }
            try recovery.retire(digest, key: attempt.key)
            checkKey = nil
            return true
        } catch {
            issue = AppLocalization.string("Cannot check the last save on this device. Try again before adding events.")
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
