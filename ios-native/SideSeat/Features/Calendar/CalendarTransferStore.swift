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

// Only the pending subscription operation in this sheet may be retried.
// Never put a private URL in the idempotency header or defaults.
private struct CalendarRetryKey<Payload: Equatable> {
    private var pending: (epoch: UInt64, payload: Payload, key: String)?

    mutating func key(for payload: Payload, epoch: UInt64) -> String {
        if let pending, pending.epoch == epoch, pending.payload == payload {
            return pending.key
        }
        let key = UUID().uuidString
        pending = (epoch, payload, key)
        return key
    }

    mutating func reset() { pending = nil }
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
    @MainActor final class Recovery {
        fileprivate var keys: [Data: String] = [:]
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
    private(set) var connections: [NativeCalendarSubscriptionConnection] = []
    private(set) var isLoading = false
    private(set) var isMutating = false
    private(set) var issue: String?
    private(set) var latestSubscriptionURL: URL?
    private var creationRetry = CalendarRetryKey<String>()
    private var revocationRetry = CalendarRetryKey<String>()
    private var latestConnectionID: String?
    // A pull-to-refresh may finish after a local create or revoke.
    // Reconcile just the touched IDs, preserving the rest of the server list.
    private var changedDuringLoad: Set<String> = []

    private func clearLink() {
        latestConnectionID = nil
        latestSubscriptionURL = nil
    }

    private func removeConnection(_ id: String) {
        if isLoading { changedDuringLoad.insert(id) }
        connections.removeAll { $0.id == id }
        if latestConnectionID == id { clearLink() }
    }

    func clearIssue() {
        issue = nil
    }

    func load(using session: SessionStore) async {
        guard !isLoading, !isMutating else { return }
        let epoch = session.authorizationGeneration
        isLoading = true
        issue = nil
        defer {
            isLoading = false
            changedDuringLoad.removeAll()
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            connections = []
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarSubscriptionList> = try await session.sendAuthorized(
                "api/v1/calendar/subscriptions"
            )
            guard epoch == session.authorizationGeneration else { return }
            connections = connections.filter { changedDuringLoad.contains($0.id) }
                + response.data.connections.filter { !changedDuringLoad.contains($0.id) }
            if let latestConnectionID, !connections.contains(where: { $0.id == latestConnectionID }) {
                clearLink()
            }
        } catch {
            guard epoch == session.authorizationGeneration, changedDuringLoad.isEmpty else { return }
            issue = error.localizedDescription
        }
    }

    func create(using session: SessionStore) async -> URL? {
        guard !isMutating else { return nil }
        isMutating = true
        issue = nil
        defer { isMutating = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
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
                idempotencyKey: creationRetry.key(for: "Apple Calendar", epoch: session.authorizationGeneration)
            )
            creationRetry.reset()
            return recordCreatedConnection(
                response.data.connection,
                subscriptionURL: response.data.subscriptionUrl
            )
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }

    private func recordCreatedConnection(
        _ connection: NativeCalendarSubscriptionConnection,
        subscriptionURL: String
    ) -> URL? {
        guard let url = CalendarSubscriptionLink.validatedHTTPSURL(from: subscriptionURL) else {
            issue = AppLocalization.string(
                "The server returned an invalid calendar subscription link. Please try again."
            )
            return nil
        }
        if isLoading { changedDuringLoad.insert(connection.id) }
        connections.removeAll { $0.id == connection.id }
        connections.insert(connection, at: 0)
        latestConnectionID = connection.id
        latestSubscriptionURL = url
        return url
    }

    func revoke(_ connection: NativeCalendarSubscriptionConnection, using session: SessionStore) async -> Bool {
        guard !isMutating else { return false }
        isMutating = true
        issue = nil
        defer { isMutating = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            removeConnection(connection.id)
            return true
        }
        #endif

        do {
            let _: APIEnvelope<NativeCalendarSubscriptionRevokeResult> = try await session.sendAuthorized(
                "api/v1/calendar/subscriptions/\(connection.id)",
                method: .delete,
                idempotencyKey: revocationRetry.key(for: connection.id, epoch: session.authorizationGeneration)
            )
            revocationRetry.reset()
            creationRetry.reset()
            removeConnection(connection.id)
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }
}
