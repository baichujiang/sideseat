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

    var recurrenceSummary: String? {
        guard let rule = NativeCalendarRepeatRule(rawValue: repeatRule), rule != .none else { return nil }
        if repeatUntil.isEmpty {
            return "\(rule.localizedLabel) · \(AppLocalization.string("No end date"))"
        }
        guard let end = CalendarSmartDateParser.parse(repeatUntil) else { return rule.localizedLabel }
        let date = end.formatted(Date.FormatStyle(
            date: .abbreviated, time: .omitted, locale: AppLocalization.selectedLanguage.locale,
            calendar: .sideSeatBerlin, timeZone: Calendar.sideSeatBerlin.timeZone
        ))
        return "\(rule.localizedLabel) · \(AppLocalization.string("Repeat until")) \(date)"
    }

    var repeatedClockSummary: String? {
        let zone = Calendar.sideSeatBerlin.timeZone
        guard let start = CalendarSmartDateParser.parse(startAt),
              let end = CalendarSmartDateParser.parse(endAt),
              WallClock.repeated(start, in: zone) || WallClock.repeated(end, in: zone) else { return nil }
        return "\(CalendarChrome.reviewClock(start)) – \(CalendarChrome.reviewClock(end))"
    }

    var previewLabel: String {
        [title, repeatedClockSummary, recurrenceSummary].compactMap { $0 }.joined(separator: ", ")
    }

    var validationIssue: String? {
        if title.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 120 {
            return AppLocalization.string("Shorten the event title to 120 characters.")
        }
        if location.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 120 {
            return AppLocalization.string("Shorten the location to 120 characters.")
        }
        if note.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 500 {
            return AppLocalization.string("Shorten the notes to 500 characters.")
        }
        guard let start = CalendarSmartDateParser.parse(startAt),
              let end = CalendarSmartDateParser.parse(endAt),
              let rule = NativeCalendarRepeatRule(rawValue: repeatRule) else {
            return AppLocalization.string("Check the date before saving.")
        }
        if needsClockReview { return AppLocalization.string("Check the time and UTC offset before saving.") }
        let until = CalendarSmartDateParser.parse(repeatUntil)
        if !repeatUntil.isEmpty && until == nil { return AppLocalization.string("Check the date before saving.") }
        return CalendarEventFormValidation.issue(
            title: title, startAt: start, endAt: end, repeatRule: rule, repeatUntil: until ?? start,
            repeatHasEnd: until != nil
        )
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
