import Foundation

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
