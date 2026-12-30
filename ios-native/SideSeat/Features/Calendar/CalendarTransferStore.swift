import CryptoKit
import Foundation
import Observation

enum CalendarExportYearOptions {
    static let supportedYears = 2000 ... 2100
    static let defaultTimeZone = TimeZone(identifier: "Europe/Berlin") ?? .autoupdatingCurrent

    static func currentYear(
        on date: Date = .now,
        timeZone: TimeZone = defaultTimeZone
    ) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let year = calendar.component(.year, from: date)
        return min(max(year, supportedYears.lowerBound), supportedYears.upperBound)
    }
}

enum CalendarSubscriptionLink {
    static func validatedHTTPSURL(from rawValue: String) -> URL? {
        guard
            let components = URLComponents(string: rawValue),
            components.scheme?.lowercased() == "https",
            components.host?.isEmpty == false,
            components.user == nil,
            components.password == nil
        else {
            return nil
        }
        return components.url
    }

    static func appleCalendarURL(from subscriptionURL: URL) -> URL? {
        guard
            var components = URLComponents(url: subscriptionURL, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == "https",
            components.host?.isEmpty == false,
            components.user == nil,
            components.password == nil
        else {
            return nil
        }
        components.scheme = "webcal"
        return components.url
    }
}

@MainActor
@Observable
final class CalendarTransferStore {
    nonisolated static let maximumImportBytes = 512 * 1024

    #if DEBUG
    private var usesTransferFixture: Bool {
        let process = ProcessInfo.processInfo
        guard process.arguments.contains("--ui-testing-authenticated") else { return false }
        #if targetEnvironment(simulator)
        if process.arguments.contains("--ui-testing-calendar-transfer-live"),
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

    // The session owns unconfirmed attempts across sheet presentations.
    // File contents, names and URLs are never stored in the retry history.
    @MainActor @Observable final class Recovery {
        fileprivate var keys: [Data: String] = [:]
        // A dismissed sheet can leave an operation unconfirmed. Keep only
        // opaque request keys and target IDs for the lifetime of this login.
        fileprivate var creatingLink: String?
        fileprivate var revokingLinks: [String: String] = [:]
        fileprivate var writingConnection = false
    }

    struct MissingImport {
        let login: Recovery
        fileprivate let key: String
    }

    enum Operation { case importing, exporting }
    private(set) var operation: Operation?
    var isWorking: Bool { operation != nil }
    private(set) var message: String?
    private(set) var missingImport: MissingImport?

    func clearMessage() {
        message = nil
        missingImport = nil
    }

    func reportFileError(_ error: Error) {
        clearMessage()
        guard !(error is CancellationError), (error as? CocoaError)?.code != .userCancelled else { return }
        message = error.localizedDescription
    }

    func importICS(_ ics: String, using session: SessionStore) async -> Bool {
        await importICS(using: session, login: session.calendarImportRecovery) { ics }
    }

    func importICS(
        using session: SessionStore,
        login: Recovery,
        confirming: MissingImport? = nil,
        read: @MainActor () async throws -> String
    ) async -> Bool {
        guard !isWorking, login === session.calendarImportRecovery, !Task.isCancelled else { return false }
        operation = .importing
        clearMessage()
        defer { operation = nil }
        do {
            // Reserve the operation before Files or iCloud starts reading.
            let ics = try await read()
            guard login === session.calendarImportRecovery, !Task.isCancelled else { return false }
            let digest = Data(SHA256.hash(data: Data(ics.utf8)))
            let previous = login.keys[digest]
            if let confirming, confirming.login !== login || confirming.key != previous {
                message = AppLocalization.string("The file or import status changed. Choose the file again to start a new import.")
                return false
            }
            // A missing receipt is not evidence that the first request failed.
            // Reuse its key even on an explicitly confirmed write.
            let key = previous ?? UUID().uuidString
            let replayOnly = previous != nil && confirming == nil
            login.keys[digest] = key

            #if DEBUG
            if usesTransferFixture {
                login.keys.removeValue(forKey: digest)
                message = String(format: AppLocalization.string("Imported %lld events. Skipped %lld."), 1, 0)
                return true
            }
            #endif

            let result: NativeCalendarIcsImportResult
            do {
                result = try await session.submitCalendarImport(ics, key: key, replayOnly: replayOnly)
                guard result.hasValidCounts else { throw APIClientError.invalidResponse }
            } catch APIClient.CalendarImportReceiptError.missing {
                guard login === session.calendarImportRecovery, login.keys[digest] == key,
                      !Task.isCancelled else { return false }
                missingImport = MissingImport(login: login, key: key)
                message = AppLocalization.string("The previous import may have succeeded. Check your calendar first. Selecting the same file again may duplicate events.")
                return false
            } catch {
                guard login === session.calendarImportRecovery, !Task.isCancelled else { return false }
                // A failed lookup or confirmed retry cannot disprove the original write.
                if previous == nil, case APIClientError.server(let status, _) = error, status == 422 || status == 429 {
                    if login.keys[digest] == key { login.keys.removeValue(forKey: digest) }
                    message = status == 429
                        ? AppLocalization.string("Too many imports. Wait a minute, then select the file again.")
                        : AppLocalization.string("No events were imported. Check the file format, dates and event durations, then select the corrected file.")
                } else {
                    message = AppLocalization.string("The import may have succeeded. Keep the app open and stay signed in. Selecting the same file again will only check the result.")
                }
                return false
            }
            guard login === session.calendarImportRecovery, !Task.isCancelled else { return false }
            if login.keys[digest] == key { login.keys.removeValue(forKey: digest) }
            message = String(
                format: AppLocalization.string("Imported %lld events. Skipped %lld."),
                result.imported,
                result.skipped
            ) + (result.skipped > 0 ? "\n" + AppLocalization.string("Check the file for cancelled or unsupported events and entries beyond the 200-event limit.") : "")
            return true
        } catch {
            guard login === session.calendarImportRecovery, !Task.isCancelled else { return false }
            reportFileError(error)
            return false
        }
    }

    func prepareExport(year: Int, using session: SessionStore) async -> NativeCalendarIcsExport? {
        guard !isWorking, !Task.isCancelled else { return nil }
        let login = session.calendarImportRecovery
        operation = .exporting
        clearMessage()
        defer { operation = nil }

        #if DEBUG
        if usesTransferFixture {
            return NativeCalendarIcsExport(
                filename: "sideseat-schedule-\(year).ics",
                mediaType: "text/calendar; charset=utf-8",
                ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
            )
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarIcsExport> = try await session.sendAuthorized(
                "api/v1/calendar/export",
                queryItems: [URLQueryItem(name: "year", value: String(year))]
            )
            guard login === session.calendarImportRecovery, !Task.isCancelled else { return nil }
            guard response.data.matches(year: year) else { throw APIClientError.invalidResponse }
            return response.data
        } catch {
            guard login === session.calendarImportRecovery, !Task.isCancelled, !(error is CancellationError) else { return nil }
            message = String(format: AppLocalization.string("Could not export the calendar for %lld. Try again."), year)
            return nil
        }
    }

    func reportExportSaved() {
        message = AppLocalization.string( "Calendar exported.")
    }
}

@MainActor
@Observable
final class CalendarConnectionStore {
    private static let maximumConnections = 5
    @ObservationIgnored private weak var owner: SessionStore?
    private var login: CalendarTransferStore.Recovery?
    private var invalidated = false
    private var records: [NativeCalendarSubscriptionConnection] = []
    private var latestLink: (id: String, url: URL)?
    private(set) var isLoading = false
    private var issueConnectionID: String?
    private(set) var issue: String? {
        didSet { issueConnectionID = nil }
    }

    var listIssue: String? {
        if let id = issueConnectionID, needsRevocationCheck(id), connections.contains(where: { $0.id == id }) {
            return nil
        }
        return issue
    }
    private(set) var missingCreationKey: String?
    private var missingRevocations: [String: String] = [:]
    // A pull-to-refresh may finish after a local create or revoke.
    private var changedDuringLoad: Set<String> = []

    var connections: [NativeCalendarSubscriptionConnection] { currentLogin == nil ? [] : records }
    var isMutating: Bool { currentLogin?.writingConnection == true }
    var hasPendingCreation: Bool { currentLogin?.creatingLink != nil }
    var atLimit: Bool { connections.count >= Self.maximumConnections }
    var latestSubscriptionURL: URL? {
        guard let login = currentLogin, let latestLink, login.creatingLink == nil,
              login.revokingLinks[latestLink.id] == nil else { return nil }
        return latestLink.url
    }

    private var currentLogin: CalendarTransferStore.Recovery? {
        guard !invalidated, let owner, owner.currentUser != nil, login === owner.calendarImportRecovery else { return nil }
        return login
    }

    func isCurrent(_ session: SessionStore) -> Bool { owner === session && currentLogin != nil }

    private func bind(using session: SessionStore) -> CalendarTransferStore.Recovery? {
        guard !invalidated, session.currentUser != nil else { return nil }
        if login == nil {
            owner = session
            login = session.calendarImportRecovery
        }
        guard isCurrent(session) else {
            invalidate()
            return nil
        }
        return login
    }

    func invalidate() {
        invalidated = true
        login = nil
        latestLink = nil
        records = []
        issue = nil
        missingCreationKey = nil
        missingRevocations.removeAll()
    }

    var copyableConnection: NativeCalendarSubscriptionConnection? {
        guard latestSubscriptionURL != nil else { return nil }
        return records.first { $0.id == latestLink?.id }
    }

    func canUse(_ url: URL, using session: SessionStore) -> Bool {
        isCurrent(session) && latestSubscriptionURL == url
    }

    func needsRevocationCheck(_ id: String) -> Bool {
        guard let key = currentLogin?.revokingLinks[id] else { return false }
        return missingRevocations[id] != key
    }

    func revocationConfirmation(_ id: String) -> String? { missingRevocations[id] }

    private func removeConnection(_ id: String) {
        if isLoading { changedDuringLoad.insert(id) }
        records.removeAll { $0.id == id }
        if latestLink?.id == id { latestLink = nil }
        login?.revokingLinks.removeValue(forKey: id)
        missingRevocations.removeValue(forKey: id)
    }

    #if DEBUG
    static var liveLocalTest: Bool {
        #if targetEnvironment(simulator)
        let process = ProcessInfo.processInfo
        guard process.arguments.contains("--ui-testing-calendar-connections-live"),
              process.arguments.contains("--ui-testing-local-api"),
              let app = try? AppEnvironment.load(from: .main),
              let local = AppEnvironment.debugAPIBaseURLOverride(
                deployment: app.deployment, arguments: process.arguments, environment: process.environment
              ) else { return false }
        return app.apiBaseURL == local
        #else
        return false
        #endif
    }

    private static var usesFixture: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") && !liveLocalTest
    }
    #endif

    func load(using session: SessionStore) async {
        guard !isLoading, !Task.isCancelled, let login = bind(using: session) else { return }
        isLoading = true
        issue = nil
        defer {
            isLoading = false
            changedDuringLoad.removeAll()
        }

        #if DEBUG
        if Self.usesFixture { return }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarSubscriptionList> = try await session.sendAuthorized(
                "api/v1/calendar/subscriptions"
            )
            guard !Task.isCancelled, isCurrent(session) else { return }
            records = records.filter { changedDuringLoad.contains($0.id) }
                + response.data.connections.filter { !changedDuringLoad.contains($0.id) }
            let active = Set(records.map(\.id))
            if let latestLink, !active.contains(latestLink.id) { self.latestLink = nil }
            if !login.writingConnection {
                login.revokingLinks = login.revokingLinks.filter { active.contains($0.key) }
                missingRevocations = missingRevocations.filter { active.contains($0.key) }
            }
        } catch {
            guard isCurrent(session), !Task.isCancelled, changedDuringLoad.isEmpty else { return }
            issue = error.localizedDescription
        }
    }

    func create(using session: SessionStore, confirming: String? = nil) async -> URL? {
        guard !Task.isCancelled, let login = bind(using: session), !login.writingConnection else { return nil }
        let previous = login.creatingLink
        if let confirming, confirming != previous || confirming != missingCreationKey { return nil }
        let replayOnly = previous != nil && confirming == nil
        guard replayOnly || !atLimit else {
            issue = AppLocalization.string("You have 5 active links. Revoke one before adding another.")
            return nil
        }
        let key = previous ?? UUID().uuidString
        login.creatingLink = key
        login.writingConnection = true
        missingCreationKey = nil
        issue = nil
        defer { login.writingConnection = false }

        #if DEBUG
        if Self.usesFixture {
            let connection = NativeCalendarSubscriptionConnection(
                id: "ui-calendar-connection",
                label: "Apple Calendar",
                createdAt: "2026-08-29T18:00:00.000Z",
                lastAccessedAt: nil
            )
            return recordCreatedConnection(
                connection,
                subscriptionURL: "https://www.sideseat.de/api/public/calendar-subscriptions/ui-testing-token-abcdefghijklmnopqrstuvwxyz.ics"
            )
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarSubscriptionCreateResult> = try await session.sendAuthorized(
                "api/v1/calendar/subscriptions",
                method: .post,
                body: NativeCalendarSubscriptionCreateRequest(label: "Apple Calendar"),
                idempotencyKey: key, calendarReplayOnly: replayOnly
            )
            guard !Task.isCancelled, isCurrent(session) else { return nil }
            return recordCreatedConnection(response.data.connection, subscriptionURL: response.data.subscriptionUrl)
        } catch APIClient.CalendarImportReceiptError.missing {
            guard !Task.isCancelled, isCurrent(session), replayOnly else { return nil }
            missingCreationKey = key
            issue = AppLocalization.string("No receipt was found. Review active connections before creating another link.")
        } catch {
            guard isCurrent(session), !Task.isCancelled else { return nil }
            if case APIClientError.server(let status, let payload) = error, !payload.retryable {
                if replayOnly && status == 404 && payload.code == "NOT_FOUND" && payload.field == "linkId" {
                    login.creatingLink = nil
                    issue = AppLocalization.string("This calendar link has been revoked. Refresh your connections.")
                    return nil
                }
                if !replayOnly && status == 409 && payload.code == "INVALID_REQUEST" {
                    login.creatingLink = nil
                    issue = AppLocalization.string("You have 5 active links. Revoke one before adding another.")
                    return nil
                }
                if previous == nil && (status == 422 || status == 429) {
                    login.creatingLink = nil
                    issue = error.localizedDescription
                    return nil
                }
            }
            issue = AppLocalization.string("The link may already exist. Check its status to recover it without creating another.")
        }
        return nil
    }

    private func recordCreatedConnection(
        _ connection: NativeCalendarSubscriptionConnection,
        subscriptionURL: String
    ) -> URL? {
        guard !connection.id.isEmpty,
              let url = CalendarSubscriptionLink.validatedHTTPSURL(from: subscriptionURL),
              url.path.hasPrefix("/api/public/calendar-subscriptions/"),
              url.pathExtension == "ics" else {
            issue = AppLocalization.string(
                "The server returned an invalid calendar subscription link. Please try again."
            )
            return nil
        }
        if isLoading { changedDuringLoad.insert(connection.id) }
        records.removeAll { $0.id == connection.id }
        records.insert(connection, at: 0)
        login?.creatingLink = nil
        latestLink = (connection.id, url)
        return url
    }

    func revoke(
        _ connection: NativeCalendarSubscriptionConnection, using session: SessionStore, confirming: String? = nil
    ) async -> Bool {
        guard !Task.isCancelled, let login = bind(using: session), !login.writingConnection,
              records.contains(where: { $0.id == connection.id }) else { return false }
        let id = connection.id
        let previous = login.revokingLinks[id]
        if let confirming, confirming != previous || confirming != missingRevocations[id] { return false }
        let key = previous ?? UUID().uuidString
        let replayOnly = previous != nil && confirming == nil
        login.revokingLinks[id] = key
        login.writingConnection = true
        missingRevocations[id] = nil
        issue = nil
        defer { login.writingConnection = false }

        #if DEBUG
        if Self.usesFixture {
            removeConnection(id)
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarSubscriptionRevokeResult> = try await session.sendAuthorized(
                "api/v1/calendar/subscriptions/\(id)",
                method: .delete,
                idempotencyKey: key, calendarReplayOnly: replayOnly
            )
            guard !Task.isCancelled, isCurrent(session) else { return false }
            guard response.data.id == id, response.data.revoked else { throw APIClientError.invalidResponse }
            removeConnection(id)
            return true
        } catch APIClient.CalendarImportReceiptError.missing {
            guard isCurrent(session), !Task.isCancelled, replayOnly else { return false }
            missingRevocations[id] = key
            issue = AppLocalization.string("Revocation could not be confirmed. Review the connection before revoking it again.")
        } catch {
            guard isCurrent(session), !Task.isCancelled else { return false }
            if case APIClientError.server(404, let payload) = error, !payload.retryable,
               payload.code == "NOT_FOUND", payload.field == "linkId" {
                removeConnection(id)
                return true
            }
            issue = AppLocalization.string("Revocation is unconfirmed. Check the status of this connection.")
            issueConnectionID = id
        }
        return false
    }
}
