import Foundation
import Observation

extension NativeHomeStudyEntry {
    /// Keep the revision captured when editing began, including on a second
    /// request that confirms how to preserve out-of-range exceptions.
    func calendarEditQuery(scope: String) -> [URLQueryItem] {
        var query = [URLQueryItem(name: "scope", value: scope)]
        if let editRevision {
            query.append(URLQueryItem(name: "editRevision", value: editRevision))
        }
        return query
    }
}

struct NativeCalendarEventRequest: Encodable, Sendable {
    let title: String
    let location: String
    let note: String
    let startAt: String
    let endAt: String
    let withUserIds: [String]
    let repeatRule: String
    let repeatUntil: String
    let categoryId: String?

    enum CodingKeys: String, CodingKey {
        case title, location, note, startAt, endAt, withUserIds, repeatUntil, categoryId
        case repeatRule = "repeat"
    }
}

struct CalendarCreateResult: Decodable, Sendable {
    let count: Int
}

/// Freeze the selected companions, recurrence scope and revisions across a receipt check.
/// A check must never rebuild the request from the current form or a newer schedule.
struct CalendarEventCommand: Encodable, Sendable {
    let eventID: String?
    let editRevision: String?
    let body: NativeCalendarEventRequest?
    let scope: String
    let detachRevision: String?

    init(event: NativeHomeStudyEntry?, body: NativeCalendarEventRequest?, scope: String, detachRevision: String? = nil) {
        self.eventID = event?.id
        self.editRevision = event?.editRevision
        self.body = body
        self.scope = scope
        self.detachRevision = detachRevision
    }

    var path: String { "api/v1/calendar/events" + (eventID.map { "/" + $0 } ?? "") }
    var method: HTTPMethod { eventID == nil ? .post : (body == nil ? .delete : .patch) }

    var query: [URLQueryItem] {
        guard eventID != nil else { return [] }
        var result = [URLQueryItem(name: "scope", value: scope)]
        if let editRevision { result.append(URLQueryItem(name: "editRevision", value: editRevision)) }
        if method == .patch && scope != "this" {
            result.append(URLQueryItem(name: "exceptions", value: detachRevision == nil ? "review" : "detach"))
            if let detachRevision { result.append(URLQueryItem(name: "revision", value: detachRevision)) }
        }
        return result
    }
}

@MainActor
@Observable
final class CalendarEventSubmission {
    @ObservationIgnored private weak var owner: SessionStore?
    private var generation: UInt64?
    private var userID: String?
    private(set) var isSaving = false
    private(set) var pending: CalendarEventCommand?
    private var key: UUID?
    private(set) var missingReceipt: UUID?

    func bind(using session: SessionStore) {
        guard generation == nil else { return }
        owner = session
        generation = session.authorizationGeneration
        userID = session.currentUser?.id
    }

    func isCurrent(_ session: SessionStore) -> Bool {
        owner === session && session.authorizationGeneration == generation
            && userID != nil && userID == session.currentUser?.id
    }

    func refreshedContacts(using session: SessionStore) async -> [NativeHomeCompanionOption]? {
        struct Contacts: Decodable, Sendable {
            let companionOptions: [NativeHomeCompanionOption]
        }
        guard isCurrent(session) else { return nil }
        let start = Date()
        let response: APIEnvelope<Contacts>? = try? await session.sendAuthorized(
            "api/v1/home/schedule",
            queryItems: [
                URLQueryItem(name: "windowStart", value: start.ISO8601Format()),
                URLQueryItem(name: "windowEnd", value: start.addingTimeInterval(3600).ISO8601Format()),
            ]
        )
        return isCurrent(session) ? response?.data.companionOptions : nil
    }

    private func reset() {
        key = nil
        pending = nil
        missingReceipt = nil
    }

    /// Shortcuts have no editor to hold a draft. After an uncertain write, check the
    /// frozen command once. A missing receipt must still be confirmed by the user.
    func submitQuick(
        _ command: CalendarEventCommand? = nil, using session: SessionStore, confirming: UUID? = nil
    ) async throws -> Bool {
        guard !isSaving, command == nil || pending == nil else { return false }
        let saved = try await submit(command, using: session, confirming: confirming)
        guard !saved, command != nil || confirming != nil, pending != nil, missingReceipt == nil else { return saved }
        return try await submit(using: session)
    }

    func submit(
        _ command: CalendarEventCommand? = nil, using session: SessionStore, confirming: UUID? = nil
    ) async throws -> Bool {
        guard !isSaving, !Task.isCancelled, isCurrent(session), let userID,
              (command == nil || pending == nil), let request = pending ?? command,
              request.eventID != nil || request.body != nil else { return false }
        let recovery = session.calendarBatchRecovery
        let digest = try recovery.digest(of: request, userID: userID)
        guard recovery.inFlight.insert(digest).inserted else { return false }
        defer { recovery.inFlight.remove(digest) }

        let previous = try recovery.previous(digest)
        if let confirming, confirming != missingReceipt || confirming != previous?.key { return false }
        let replayOnly = (previous != nil || pending != nil) && confirming == nil
        let attempt = try previous ?? recovery.start(digest, key: key ?? UUID())
        key = attempt.key
        missingReceipt = nil
        pending = request
        isSaving = true
        defer {
            isSaving = false
            if !isCurrent(session) { reset() }
        }

        do {
            switch request.method {
            case .post:
                let response: APIEnvelope<CalendarCreateResult> = try await session.sendAuthorized(
                    request.path, method: .post, body: request.body, idempotencyKey: attempt.key.uuidString,
                    calendarReplayOnly: replayOnly
                )
                guard response.data.count == 1 else { throw APIClientError.invalidResponse }
            case .patch:
                let response: APIEnvelope<CalendarUpdateResult> = try await session.sendAuthorized(
                    request.path, method: .patch, body: request.body, queryItems: request.query,
                    idempotencyKey: attempt.key.uuidString, calendarReplayOnly: replayOnly
                )
                guard !response.data.id.isEmpty else { throw APIClientError.invalidResponse }
            case .delete:
                let response: APIEnvelope<CalendarDeleteResult> = try await session.sendAuthorized(
                    request.path, method: .delete, queryItems: request.query,
                    idempotencyKey: attempt.key.uuidString, calendarReplayOnly: replayOnly
                )
                guard response.data.deleted > 0 else { throw APIClientError.invalidResponse }
            default:
                throw APIClientError.invalidResponse
            }
        } catch APIClient.CalendarImportReceiptError.missing {
            guard isCurrent(session), !Task.isCancelled, replayOnly else { return false }
            missingReceipt = attempt.key
            return false
        } catch {
            guard isCurrent(session) else { return false }
            // An error while looking up an old receipt cannot disprove the original write.
            if !replayOnly, case APIClientError.server(let status, let payload) = error,
               (400...499).contains(status), !payload.retryable || status == 429 {
                if previous == nil { try recovery.retire(digest, key: attempt.key) }
                reset()
                throw error
            }
            return false
        }

        guard isCurrent(session), !Task.isCancelled else { return false }
        try recovery.retire(digest, key: attempt.key)
        reset()
        return true
    }
}

struct CalendarEventTransfer: Equatable, Sendable {
    let title: String
    let location: String
    let note: String
    let duration: TimeInterval
    let participantIDs: [String]
    let categoryID: String?
    let repeatRule: String
    let repeatUntilISO: String?
    let originalStart: Date
    let originalEnd: Date
    private let originalStartISO: String
    private let originalEndISO: String

    init?(event: NativeHomeStudyEntry) {
        guard
            let start = CalendarEventTransfer.parseISO8601(event.startISO),
            let end = CalendarEventTransfer.parseISO8601(event.endISO),
            end > start
        else { return nil }

        title = event.title
        location = event.location ?? ""
        note = event.note ?? ""
        duration = max(5 * 60, end.timeIntervalSince(start))
        participantIDs = event.eventParticipants.compactMap(\.userId).sorted()
        categoryID = event.categoryId
        repeatRule = event.repeatRule
        repeatUntilISO = event.repeatUntilISO
        originalStart = start
        originalEnd = end
        originalStartISO = event.startISO
        originalEndISO = event.endISO
    }

    var duplicateStart: Date { originalEnd }
    var isRecurring: Bool { repeatRule != "NONE" }

    /// A pasted event has no prior choices. A resize only needs a new
    /// choice for an endpoint that actually moved into a repeated minute.
    func clockReviewRequest(startingAt start: Date, endingAt end: Date, asCopy: Bool) -> NativeCalendarEventRequest? {
        let clock = WallClockRange(
            existingStart: asCopy ? nil : originalStart,
            existingEnd: asCopy ? nil : originalEnd
        )
        guard clock.needsChoice(start, end, in: Calendar.sideSeatBerlin.timeZone) else { return nil }
        return request(startingAt: start, endingAt: end, repeatRule: asCopy ? "NONE" : repeatRule,
                       repeatUntil: asCopy || !isRecurring ? "" : (repeatUntilISO ?? ""))
    }

    func copyRequest(startingAt start: Date) -> NativeCalendarEventRequest {
        request(startingAt: start, repeatRule: "NONE", repeatUntil: "")
    }

    func moveRequest(startingAt start: Date) -> NativeCalendarEventRequest {
        request(
            startingAt: start,
            endingAt: start.addingTimeInterval(duration),
            repeatRule: repeatRule,
            repeatUntil: isRecurring ? (repeatUntilISO ?? "") : ""
        )
    }

    func timingRequest(
        startingAt start: Date,
        endingAt end: Date
    ) -> NativeCalendarEventRequest {
        request(
            startingAt: start,
            endingAt: end == originalEnd ? end : max(end, start.addingTimeInterval(5 * 60)),
            repeatRule: repeatRule,
            repeatUntil: isRecurring ? (repeatUntilISO ?? "") : ""
        )
    }

    private func request(
        startingAt start: Date,
        endingAt end: Date? = nil,
        repeatRule: String,
        repeatUntil: String
    ) -> NativeCalendarEventRequest {
        NativeCalendarEventRequest(
            title: title,
            location: location,
            note: note,
            startAt: CalendarEventTiming.editTimestamp(start, original: originalStartISO),
            endAt: CalendarEventTiming.editTimestamp(end ?? start.addingTimeInterval(duration), original: originalEndISO),
            withUserIds: participantIDs,
            repeatRule: repeatRule,
            repeatUntil: repeatUntil,
            categoryId: categoryID
        )
    }

    func plainText(locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        var dateStyle = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale)
        dateStyle.timeZone = timeZone
        var timeStyle = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
        timeStyle.timeZone = timeZone

        var lines = [
            title,
            "\(originalStart.formatted(dateStyle)) - \(originalEnd.formatted(timeStyle))",
        ]
        if !location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            lines.append(location)
        }
        if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            lines.append("")
            lines.append(note)
        }
        return lines.joined(separator: "\n")
    }

    private static func parseISO8601(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
