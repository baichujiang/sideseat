import Foundation

struct NativeCalendarNaturalParseRequest: Encodable, Sendable {
    let text: String
    let locale: String
    var allowDashScope: Bool = false
}

struct NativeCalendarNaturalDraft: Decodable, Identifiable, Sendable {
    let id = UUID()
    var title: String
    var location: String
    var note: String
    var startAt: String
    var endAt: String
    var repeatRule: String
    var repeatUntil: String
    var categoryId: String?
    var categoryPreset: String?
    // Local confirmation is intentionally absent from the wire format.
    var confirmedClock = false

    var needsClockReview: Bool {
        guard !confirmedClock else { return false }
        let zone = Calendar.sideSeatBerlin.timeZone
        return [startAt, endAt].contains { raw in
            guard let date = ISO8601DateFormatter().date(from: raw) ?? Self.fractionalDate(raw) else { return true }
            return WallClock.repeated(date, in: zone)
        }
    }

    private static func fractionalDate(_ raw: String) -> Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: raw)
    }

    enum CodingKeys: String, CodingKey {
        case title, location, note, startAt, endAt, repeatUntil, categoryId, categoryPreset
        case repeatRule = "repeat"
    }

    var eventRequest: NativeCalendarEventRequest {
        NativeCalendarEventRequest(
            title: title,
            location: location,
            note: note,
            startAt: startAt,
            endAt: endAt,
            withUserIds: [],
            repeatRule: repeatRule,
            repeatUntil: repeatUntil,
            categoryId: categoryId
        )
    }
}

struct NativeCalendarNaturalParseResult: Decodable, Sendable {
    let events: [NativeCalendarNaturalDraft]
    let warnings: [String]
}

struct NativeCalendarEventBatchRequest: Encodable, Sendable {
    let events: [NativeCalendarEventRequest]
}

struct NativeCalendarEventBatchResult: Decodable, Sendable {
    let count: Int
    let events: Int
}
