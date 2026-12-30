import Foundation

struct NativeHomeSchedule: Codable, Sendable {
    let window: NativeHomeScheduleWindow
    let classBlocks: [NativeHomeClassBlock]
    let studyEntries: [NativeHomeStudyEntry]
    let companionOptions: [NativeHomeCompanionOption]
    let initialCalendarCategories: [NativeHomeCalendarCategory]

    func mergingSubscriptionEntries(_ incoming: [NativeHomeStudyEntry]) -> NativeHomeSchedule {
        var entriesByID: [String: NativeHomeStudyEntry] = [:]
        for entry in studyEntries {
            entriesByID[entry.id] = entry
        }
        for entry in incoming where entry.id.hasPrefix("icsfeed:") {
            entriesByID[entry.id] = entry
        }
        return NativeHomeSchedule(
            window: window,
            classBlocks: classBlocks,
            studyEntries: entriesByID.values.sorted { $0.startISO < $1.startISO },
            companionOptions: companionOptions,
            initialCalendarCategories: initialCalendarCategories
        )
    }

    func matchingSubscriptions(from previous: NativeHomeSchedule) -> Set<String> {
        Set(initialCalendarCategories.compactMap { category -> String? in
            guard let url = category.subscriptionURL,
                  previous.initialCalendarCategories.contains(where: {
                      $0.id == category.id && $0.subscriptionURL == url
                  }) else { return nil }
            return category.id
        })
    }

    /// The reminder-only request contains no ICS data. Keep already loaded
    /// feeds only while the newest category list confirms their identity.
    func reminderSnapshot(for range: DateInterval, preservingFeedsFrom page: NativeHomeSchedule) -> NativeHomeSchedule? {
        guard let start = Date.sideSeatISO8601(window.start), let end = Date.sideSeatISO8601(window.end),
              start <= range.start, end >= range.end else { return nil }
        let reusable = matchingSubscriptions(from: page)
        guard !reusable.isEmpty else { return self }
        return mergingSubscriptionEntries(page.studyEntries.filter { entry in
            guard let id = entry.categoryId else { return false }
            return reusable.contains(id) && entry.id.hasPrefix("icsfeed:\(id):")
        })
    }

    /// Keep the displayed window and its ordinary entries. A supplemental read
    /// can revoke a feed, but its own events must not replace the visible month.
    func retainingSubscriptions(_ allowed: Set<String>) -> NativeHomeSchedule {
        NativeHomeSchedule(
            window: window, classBlocks: classBlocks,
            studyEntries: studyEntries.filter { !$0.id.hasPrefix("icsfeed:") || allowed.contains($0.id) },
            companionOptions: companionOptions, initialCalendarCategories: initialCalendarCategories
        )
    }

    func usingReminderClasses(_ blocks: [NativeHomeClassBlock]?) -> NativeHomeSchedule {
        guard let blocks else { return self }
        return NativeHomeSchedule(
            window: window, classBlocks: blocks, studyEntries: studyEntries,
            companionOptions: companionOptions, initialCalendarCategories: initialCalendarCategories
        )
    }

    /// Reuse an unavailable feed only while its category and URL still match.
    /// Keep a bounded reminder horizon outside the page, never in the visible agenda.
    func savedSubscriptionEntries(
        from previous: NativeHomeSchedule?, failedIDs: Set<String>, in range: DateInterval,
        confirmedFeeds: Set<String>? = nil, now: Date = Date()
    ) -> (visible: [NativeHomeStudyEntry], upcoming: [NativeHomeStudyEntry], overflow: [NativeHomeStudyEntry]) {
        guard let previous else { return ([], [], []) }
        var reusable = matchingSubscriptions(from: previous)
        // Reject changed sources before they can consume the nearest 48 slots.
        if let confirmedFeeds { reusable.formIntersection(confirmedFeeds) }
        guard !reusable.isEmpty else { return ([], [], []) }

        let calendar = Calendar.sideSeatBerlin
        let today = calendar.startOfDay(for: now)
        let horizon = calendar.date(byAdding: .day, value: CalendarReminderPlanner.horizonDays, to: now) ?? now
        var visible: [NativeHomeStudyEntry] = []
        var upcoming: [(entry: NativeHomeStudyEntry, priority: (Date, String))] = []
        for entry in previous.studyEntries {
            guard let id = entry.categoryId, reusable.contains(id), entry.id.hasPrefix("icsfeed:\(id):"),
                  let start = Date.sideSeatISO8601(entry.startISO), let end = Date.sideSeatISO8601(entry.endISO),
                  end > start else { continue }
            if start < range.end && end > range.start {
                if failedIDs.contains(id) { visible.append(entry) }
            } else if start >= today && end > now && start <= horizon {
                // Match the notification budget. An ongoing event can fill an unused
                // cache slot but must never evict a future alert. The owner prefix
                // is common to all these events, so it cannot affect this ordering.
                let reminder = CalendarReminderPlanner.eventCandidate(
                    for: entry, start: start, end: end, prefix: "", now: now, calendar: calendar
                )
                upcoming.append((entry, reminder?.priority ?? (.distantFuture, entry.startISO)))
            }
        }
        let ordered = upcoming.sorted { $0.priority < $1.priority }.map(\.entry)
        let limit = CalendarReminderPlanner.maximumPendingCount
        // A subsequent reminder-only read can still disqualify an entire feed.
        // Keep alternatives until that read finishes, never in the disk cache.
        let overflow = reusable.count > 1 ? Array(ordered.dropFirst(limit)) : []
        return (visible, Array(ordered.prefix(limit)), overflow)
    }

    func items(on date: Date, calendar: Calendar = .sideSeatBerlin) -> [HomeAgendaItem] {
        guard
            let dayStart = calendar.dateInterval(of: .day, for: date)?.start,
            let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart)
        else { return [] }

        let eventItems = studyEntries.compactMap { entry -> HomeAgendaItem? in
            guard let item = eventAgendaItem(entry), item.start < dayEnd, item.end > dayStart else {
                return nil
            }
            return item
        }

        let weekday = HomeWeekday(calendar.component(.weekday, from: dayStart))
        let courseItems = classBlocks.compactMap { block -> HomeAgendaItem? in
            guard block.weekday == weekday.rawValue else { return nil }
            return courseAgendaItem(block, on: dayStart, calendar: calendar)
        }

        return Self.sorted(eventItems + courseItems)
    }

    /// Builds the calendar's read model once per schedule refresh. Week paging then
    /// performs O(1) day lookups instead of reparsing every event on every drag frame.
    func indexedItemsByDay(calendar: Calendar = .sideSeatBerlin) -> [Date: [HomeAgendaItem]] {
        var result: [Date: [HomeAgendaItem]] = [:]

        for entry in studyEntries {
            guard let item = eventAgendaItem(entry) else { continue }
            var day = calendar.startOfDay(for: item.start)
            while day < item.end {
                guard let nextDay = calendar.date(byAdding: .day, value: 1, to: day) else { break }
                if item.start < nextDay, item.end > day {
                    result[day, default: []].append(item)
                }
                day = nextDay
            }
        }

        let configuredStart = Date.sideSeatISO8601(window.start).map { calendar.startOfDay(for: $0) }
        let configuredEnd = Date.sideSeatISO8601(window.end).map { calendar.startOfDay(for: $0) }
        let fallbackStart = result.keys.min() ?? calendar.startOfDay(for: Date())
        let fallbackEnd = result.keys.max().flatMap {
            calendar.date(byAdding: .day, value: 1, to: $0)
        } ?? calendar.date(byAdding: .day, value: 1, to: fallbackStart) ?? fallbackStart

        var day = configuredStart ?? fallbackStart
        let end = configuredEnd ?? fallbackEnd
        while day < end {
            let weekday = HomeWeekday(calendar.component(.weekday, from: day))
            for block in classBlocks where block.weekday == weekday.rawValue {
                if let item = courseAgendaItem(block, on: day, calendar: calendar) {
                    result[day, default: []].append(item)
                }
            }
            guard let nextDay = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            day = nextDay
        }

        for day in result.keys {
            result[day] = Self.sorted(result[day] ?? [])
        }
        return result
    }

    func participantNames(for entry: NativeHomeStudyEntry) -> [String] {
        entry.eventParticipants.map { participant in
            guard let id = participant.userId,
                  let current = companionOptions.first(where: { $0.id == id }),
                  let handle = current.handle,
                  current.hasNamesake(in: companionOptions) else { return participant.name }
            return "\(current.name) \(handle)"
        }
    }

    private func eventAgendaItem(_ entry: NativeHomeStudyEntry) -> HomeAgendaItem? {
        guard
            let start = Date.sideSeatISO8601(entry.startISO),
            let end = Date.sideSeatISO8601(entry.endISO),
            end > start
        else { return nil }

        let planIdentity = entry.planProjectionIdentity
        let source: HomeAgendaItem.Source = entry.id.hasPrefix("icsfeed:")
            ? .subscription
            : planIdentity == nil && entry.timePollToken == nil ? .event : .plan

        return HomeAgendaItem(
            id: entry.id,
            title: entry.title,
            start: start,
            end: end,
            location: entry.location,
            note: entry.note,
            colorHex: entry.categoryColor,
            categoryName: entry.categoryName,
            repeatRule: entry.repeatRule,
            repeatUntil: entry.repeatUntilISO.flatMap(Date.sideSeatISO8601),
            source: source,
            withLabel: entry.withLabel,
            participantNames: source == .event ? participantNames(for: entry) : entry.eventParticipants.map(\.name),
            discoverActivityID: entry.discoverActivityId,
            planCommitmentID: planIdentity?.commitmentID,
            planConnectionID: planIdentity?.connectionID,
            planRevisionID: planIdentity?.revisionID,
            timePollToken: entry.timePollToken
        )
    }

    private func courseAgendaItem(
        _ block: NativeHomeClassBlock,
        on day: Date,
        calendar: Calendar
    ) -> HomeAgendaItem? {
        guard let interval = block.interval(on: day, calendar: calendar) else { return nil }
        let title = block.courseCode.map { "\($0) · \(block.courseName)" } ?? block.courseName
        return HomeAgendaItem(
            id: "course-\(block.courseId)-\(day.timeIntervalSince1970)-\(block.startMinute)",
            title: title,
            start: interval.start,
            end: interval.end,
            location: block.location,
            note: nil,
            colorHex: block.categoryColor,
            categoryName: nil,
            repeatRule: NativeCalendarRepeatRule.weekly.rawValue,
            repeatUntil: nil,
            source: .course
        )
    }

    private static func sorted(_ items: [HomeAgendaItem]) -> [HomeAgendaItem] {
        items.sorted {
            if $0.start == $1.start { return $0.title < $1.title }
            return $0.start < $1.start
        }
    }

    func agendaSections(
        startingAt startDate: Date,
        dayCount: Int = HomeAgendaWindow.defaultDayCount,
        calendar: Calendar = .sideSeatBerlin
    ) -> [HomeAgendaSection] {
        HomeAgendaWindow.sections(
            schedule: self,
            startingAt: startDate,
            dayCount: dayCount,
            calendar: calendar
        )
    }
}

struct HomeAgendaSection: Identifiable, Hashable, Sendable {
    let day: Date
    let items: [HomeAgendaItem]

    var id: Date { day }
}

enum HomeAgendaWindow {
    static let defaultDayCount = 14

    static func sections(
        schedule: NativeHomeSchedule,
        startingAt startDate: Date,
        dayCount: Int = defaultDayCount,
        calendar: Calendar = .sideSeatBerlin
    ) -> [HomeAgendaSection] {
        let start = calendar.startOfDay(for: startDate)
        return (0..<max(1, dayCount)).compactMap { offset in
            guard let day = calendar.date(byAdding: .day, value: offset, to: start) else {
                return nil
            }
            let items = schedule.items(on: day, calendar: calendar)
            guard !items.isEmpty else { return nil }
            return HomeAgendaSection(day: day, items: items)
        }
    }
}

struct NativeHomeScheduleWindow: Codable, Sendable {
    let start: String
    let end: String
    let timeZone: String
}

struct NativeHomeSubscriptionSchedule: Codable, Sendable {
    struct Source: Codable, Sendable {
        let id: String
        let icsSubscriptionUrl: String
    }

    let studyEntries: [NativeHomeStudyEntry]
    let failedCategoryIds: [String]?
    let sources: [Source]?
    let sourceChangeDetected: Bool?
    var truncatedCategoryIds: [String]? = nil

    /// Two requests can straddle a source edit on another device. Only use
    /// rows (including cached rows) from the exact calendar that was requested.
    func matchingFeeds(in categories: [NativeHomeCalendarCategory]) -> Set<String> {
        Set(categories.compactMap { category -> String? in
            guard let url = category.subscriptionURL else { return nil }
            if let sources, !sources.contains(where: {
                $0.id == category.id && $0.icsSubscriptionUrl == url
            }) { return nil }
            return category.id
        })
    }
}

struct NativeHomeClassBlock: Codable, Equatable, Sendable {
    let courseId: String
    let courseName: String
    let courseCode: String?
    let weekday: String
    let startMinute: Int
    let endMinute: Int
    let location: String?
    let categoryColor: String?
    var lectureStartDate: String?
    var lectureEndDate: String?

    /// Weekly slots use the same local clock readings as the calendar grid.
    func interval(on day: Date, calendar: Calendar) -> DateInterval? {
        if lectureStartDate != nil || lectureEndDate != nil {
            let parts = calendar.dateComponents([.year, .month, .day], from: day)
            let key = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
            if let lectureStartDate, key < lectureStartDate { return nil }
            if let lectureEndDate, key > lectureEndDate { return nil }
        }
        guard let start = CalendarTimelineClock.date(on: day, minute: startMinute, calendar: calendar),
              let end = CalendarTimelineClock.date(on: day, minute: endMinute, calendar: calendar),
              end > start else { return nil }
        return DateInterval(start: start, end: end)
    }
}

struct NativeHomeStudyEntry: Codable, Hashable, Sendable {
    struct PlanProjectionIdentity: Equatable, Sendable {
        let commitmentID: String?
        let connectionID: String
        let revisionID: String?
    }

    let id: String
    let title: String
    let location: String?
    let withLabel: String?
    let note: String?
    let repeatRule: String
    let repeatUntilISO: String?
    let eventParticipants: [NativeHomeEventParticipant]
    let startISO: String
    let endISO: String
    let categoryId: String?
    let categoryColor: String?
    let categoryName: String?
    let discoverActivityId: String?
    let planCommitmentId: String?
    let planConnectionId: String?
    let planRevisionId: String?
    let timePollToken: String?
    let editRevision: String?

    init(
        id: String,
        title: String,
        location: String?,
        withLabel: String?,
        note: String?,
        repeatRule: String,
        repeatUntilISO: String?,
        eventParticipants: [NativeHomeEventParticipant],
        startISO: String,
        endISO: String,
        categoryId: String?,
        categoryColor: String?,
        categoryName: String?,
        discoverActivityId: String?,
        planCommitmentId: String? = nil,
        planConnectionId: String? = nil,
        planRevisionId: String? = nil,
        timePollToken: String? = nil,
        editRevision: String? = nil
    ) {
        self.id = id
        self.title = title
        self.location = location
        self.withLabel = withLabel
        self.note = note
        self.repeatRule = repeatRule
        self.repeatUntilISO = repeatUntilISO
        self.eventParticipants = eventParticipants
        self.startISO = startISO
        self.endISO = endISO
        self.categoryId = categoryId
        self.categoryColor = categoryColor
        self.categoryName = categoryName
        self.discoverActivityId = discoverActivityId
        self.planCommitmentId = planCommitmentId
        self.planConnectionId = planConnectionId
        self.planRevisionId = planRevisionId
        self.timePollToken = timePollToken
        self.editRevision = editRevision
    }

    var planProjectionIdentity: PlanProjectionIdentity? {
        let commitmentID = normalizedIdentifier(planCommitmentId)
        let connectionID = normalizedIdentifier(planConnectionId)
        let revisionID = normalizedIdentifier(planRevisionId)
        guard let connectionID, commitmentID != nil || revisionID != nil else { return nil }
        return PlanProjectionIdentity(
            commitmentID: commitmentID,
            connectionID: connectionID,
            revisionID: revisionID
        )
    }

    private func normalizedIdentifier(_ value: String?) -> String? {
        guard let value else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

struct NativeHomeEventParticipant: Codable, Hashable, Sendable {
    let userId: String?
    let name: String
}

struct NativeHomeCalendarCategory: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let color: String
    let presetKey: String?
    let icsSubscriptionUrl: String?

    var subscriptionURL: String? {
        guard let url = icsSubscriptionUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
              !url.isEmpty else { return nil }
        return url
    }

    var displayName: String { CalendarCategoryDisplayName.resolve(name: name, presetKey: presetKey) }
}

struct NativeHomeCompanionOption: Codable, Hashable, Identifiable, Sendable {
    let id: String
    let name: String
    let avatarUrl: String?
    var username: String?

    var handle: String? {
        guard let value = username?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value.hasPrefix("@") ? value : "@\(value)"
    }

    func hasNamesake(in options: [Self]) -> Bool {
        options.contains { $0.id != id && $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }
    }
}

struct HomeAgendaItem: Identifiable, Hashable, Sendable {
    enum Source: Hashable, Sendable {
        case event
        case plan
        case subscription
        case course
    }

    enum Context: Hashable, Sendable {
        case personal
        case plan
        case shared
        case publicPlan
        case subscription
        case course
    }

    let id: String
    let title: String
    let start: Date
    let end: Date
    let location: String?
    let note: String?
    let colorHex: String?
    let categoryName: String?
    let repeatRule: String
    let repeatUntil: Date?
    let source: Source
    let withLabel: String?
    let participantNames: [String]
    let discoverActivityID: String?
    let planCommitmentID: String?
    let planConnectionID: String?
    let planRevisionID: String?
    let timePollToken: String?

    init(
        id: String,
        title: String,
        start: Date,
        end: Date,
        location: String?,
        note: String? = nil,
        colorHex: String?,
        categoryName: String? = nil,
        repeatRule: String = NativeCalendarRepeatRule.none.rawValue,
        repeatUntil: Date? = nil,
        source: Source,
        withLabel: String? = nil,
        participantNames: [String] = [],
        discoverActivityID: String? = nil,
        planCommitmentID: String? = nil,
        planConnectionID: String? = nil,
        planRevisionID: String? = nil,
        timePollToken: String? = nil
    ) {
        self.id = id
        self.title = title
        self.start = start
        self.end = end
        self.location = location
        self.note = note
        self.colorHex = colorHex
        self.categoryName = categoryName
        self.repeatRule = repeatRule
        self.repeatUntil = repeatUntil
        self.source = source
        self.withLabel = withLabel
        self.participantNames = participantNames
        self.discoverActivityID = discoverActivityID
        self.planCommitmentID = planCommitmentID
        self.planConnectionID = planConnectionID
        self.planRevisionID = planRevisionID
        self.timePollToken = timePollToken
    }

    var context: Context {
        switch source {
        case .course:
            return .course
        case .subscription:
            return .subscription
        case .plan:
            return .plan
        case .event:
            if discoverActivityID != nil { return .publicPlan }
            return .personal
        }
    }

    var isPlanProjection: Bool {
        source == .plan && (timePollToken != nil || (planConnectionID != nil && (planCommitmentID != nil || planRevisionID != nil)))
    }

    var isUserEditableEvent: Bool {
        source == .event && context == .personal
    }

    var canonicalPlanRoute: AppRoute? {
        if let timePollToken { return .timePoll(token: timePollToken) }
        guard isPlanProjection,
              let planConnectionID,
              let focusID = planCommitmentID ?? planRevisionID
        else { return nil }
        return .plan(
            connectionID: planConnectionID,
            commitmentID: focusID,
            revisionID: planRevisionID
        )
    }

    var isSocial: Bool {
        context == .plan || context == .shared || context == .publicPlan
    }

    /// Matches Web `isLongOrAllDayTimedMinutes` — long blocks belong in the all-day band.
    func isAllDayStyle(on day: Date, calendar: Calendar = .sideSeatBerlin) -> Bool {
        CalendarAllDayStyle.contains(start: start, end: end, on: day, calendar: calendar)
    }
}

enum CalendarAllDayStyle {
    static func contains(
        start: Date,
        end: Date,
        on day: Date,
        calendar: Calendar = .sideSeatBerlin
    ) -> Bool {
        let dayStart = calendar.startOfDay(for: day)
        guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return false }
        guard start < dayEnd, end > dayStart else { return false }

        let clippedStart = max(start, dayStart)
        let clippedEnd = min(end, dayEnd)
        let startMinute = CalendarTimelineClock.minute(of: clippedStart, calendar: calendar)
        let endMinute = clippedEnd == dayEnd ? 1_440 : CalendarTimelineClock.minute(of: clippedEnd, calendar: calendar)
        guard endMinute > startMinute else { return false }

        let duration = endMinute - startMinute
        if duration >= 21 * 60 { return true }
        if startMinute <= 3 * 60, endMinute >= 22 * 60 + 45 { return true }
        return duration >= 24 * 60 - 120
    }
}

enum HomeWeekday: String, Sendable {
    case sunday = "SUN"
    case monday = "MON"
    case tuesday = "TUE"
    case wednesday = "WED"
    case thursday = "THU"
    case friday = "FRI"
    case saturday = "SAT"

    init(_ calendarWeekday: Int) {
        self = switch calendarWeekday {
        case 1: .sunday
        case 2: .monday
        case 3: .tuesday
        case 4: .wednesday
        case 5: .thursday
        case 6: .friday
        default: .saturday
        }
    }
}

extension Calendar {
    static var sideSeatBerlin: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "en_US_POSIX")
        calendar.timeZone = TimeZone(identifier: "Europe/Berlin")!
        calendar.firstWeekday = 2
        return calendar
    }
}

#if DEBUG
extension NativeHomeSchedule {
    static func uiTestingFixture(now: Date) -> NativeHomeSchedule {
        let end = Calendar.sideSeatBerlin.date(byAdding: .hour, value: 1, to: now) ?? now
        let planStart = Calendar.sideSeatBerlin.date(byAdding: .hour, value: 2, to: now) ?? now
        let planEnd = Calendar.sideSeatBerlin.date(byAdding: .minute, value: 75, to: planStart) ?? planStart
        let tomorrowStart = Calendar.sideSeatBerlin.date(byAdding: .day, value: 1, to: now) ?? now
        let tomorrowEnd = Calendar.sideSeatBerlin.date(byAdding: .hour, value: 1, to: tomorrowStart) ?? tomorrowStart
        return NativeHomeSchedule(
            window: NativeHomeScheduleWindow(
                start: now.ISO8601Format(),
                end: end.ISO8601Format(),
                timeZone: "Europe/Berlin"
            ),
            classBlocks: [],
            studyEntries: [
                NativeHomeStudyEntry(
                    id: "ui-recurring-event",
                    title: "Weekly planning",
                    location: "Library",
                    withLabel: nil,
                    note: nil,
                    repeatRule: "WEEKLY",
                    repeatUntilISO: Calendar.sideSeatBerlin.date(byAdding: .month, value: 1, to: now)?.ISO8601Format(),
                    eventParticipants: [],
                    startISO: now.ISO8601Format(),
                    endISO: end.ISO8601Format(),
                    categoryId: "ui-test-category",
                    categoryColor: "#7C3AED",
                    categoryName: "Study",
                    discoverActivityId: nil
                ),
                NativeHomeStudyEntry(
                    id: "ui-plan-projection",
                    title: "Coffee meetup",
                    location: "Campus cafe",
                    withLabel: "Test Peer",
                    note: nil,
                    repeatRule: "NONE",
                    repeatUntilISO: nil,
                    eventParticipants: [
                        NativeHomeEventParticipant(userId: "ui-test-peer", name: "Test Peer"),
                        NativeHomeEventParticipant(userId: "ui-test-peer-2", name: "Mina")
                    ],
                    startISO: planStart.ISO8601Format(),
                    endISO: planEnd.ISO8601Format(),
                    categoryId: nil,
                    categoryColor: "#0F766E",
                    categoryName: nil,
                    discoverActivityId: nil,
                    planCommitmentId: "ui-plan-commitment",
                    planConnectionId: "ui-connection",
                    planRevisionId: "ui-plan-revision"
                ),
                NativeHomeStudyEntry(
                    id: "ui-tomorrow-event",
                    title: "Tomorrow review",
                    location: "Study room",
                    withLabel: nil,
                    note: nil,
                    repeatRule: "NONE",
                    repeatUntilISO: nil,
                    eventParticipants: [],
                    startISO: tomorrowStart.ISO8601Format(),
                    endISO: tomorrowEnd.ISO8601Format(),
                    categoryId: "ui-test-category",
                    categoryColor: "#7C3AED",
                    categoryName: "Study",
                    discoverActivityId: nil
                )
            ],
            companionOptions: [
                NativeHomeCompanionOption(
                    id: "ui-test-peer",
                    name: "Test Peer",
                    avatarUrl: nil
                )
            ],
            initialCalendarCategories: [
                NativeHomeCalendarCategory(
                    id: "ui-test-category",
                    name: "Study",
                    color: "#7C3AED",
                    presetKey: nil,
                    icsSubscriptionUrl: nil
                )
            ]
        )
    }

    static func uiTestingEventDotOverflowFixture(now: Date) -> NativeHomeSchedule {
        let base = uiTestingFixture(now: now)
        let calendar = Calendar.sideSeatBerlin
        let dayStart = calendar.startOfDay(for: now)
        let colors = ["#2563EB", "#0F766E", "#C2410C", "#9333EA", "#16A34A"]
        let entries = colors.enumerated().compactMap { index, color -> NativeHomeStudyEntry? in
            guard
                let start = calendar.date(byAdding: .hour, value: 8 + index * 2, to: dayStart),
                let end = calendar.date(byAdding: .minute, value: 45, to: start)
            else { return nil }

            return NativeHomeStudyEntry(
                id: "ui-dot-overflow-\(index)",
                title: "Calendar item \(index + 1)",
                location: nil,
                withLabel: nil,
                note: nil,
                repeatRule: "NONE",
                repeatUntilISO: nil,
                eventParticipants: [],
                startISO: start.ISO8601Format(),
                endISO: end.ISO8601Format(),
                categoryId: nil,
                categoryColor: color,
                categoryName: nil,
                discoverActivityId: nil
            )
        }

        return NativeHomeSchedule(
            window: base.window,
            classBlocks: base.classBlocks,
            studyEntries: entries + base.studyEntries.filter { $0.id == "ui-tomorrow-event" },
            companionOptions: base.companionOptions,
            initialCalendarCategories: base.initialCalendarCategories
        )
    }

    static func uiTestingAllDayFixture(now: Date) -> NativeHomeSchedule {
        let base = uiTestingFixture(now: now)
        let calendar = Calendar.sideSeatBerlin
        let start = calendar.startOfDay(for: now)
        let end = calendar.date(byAdding: .day, value: 2, to: start) ?? start.addingTimeInterval(48 * 3_600)
        let allDay = NativeHomeStudyEntry(
            id: "icsfeed:ui-all-day:0",
            title: "Reading week",
            location: nil,
            withLabel: nil,
            note: "Imported all-day subscription",
            repeatRule: "NONE",
            repeatUntilISO: nil,
            eventParticipants: [],
            startISO: start.ISO8601Format(),
            endISO: end.ISO8601Format(),
            categoryId: "external",
            categoryColor: "#16A34A",
            categoryName: "External",
            discoverActivityId: nil
        )
        return NativeHomeSchedule(
            window: base.window,
            classBlocks: base.classBlocks,
            studyEntries: base.studyEntries + [allDay],
            companionOptions: base.companionOptions,
            initialCalendarCategories: base.initialCalendarCategories
        )
    }

    /// Deliberately exceeds a realistic student calendar: 59 days with one event
    /// in every half-hour slot. Used to catch paging work that scales with event count.
    static func uiTestingDenseFixture(now: Date) -> NativeHomeSchedule {
        let calendar = Calendar.sideSeatBerlin
        let focusDay = calendar.startOfDay(for: now)
        let windowStart = calendar.date(byAdding: .day, value: -14, to: focusDay) ?? focusDay
        let windowEnd = calendar.date(byAdding: .day, value: 45, to: focusDay) ?? focusDay
        let colors = ["#2563EB", "#0F766E", "#9333EA", "#C2410C"]
        var entries: [NativeHomeStudyEntry] = []
        entries.reserveCapacity(59 * 48)

        for dayOffset in -14..<45 {
            guard let day = calendar.date(byAdding: .day, value: dayOffset, to: focusDay) else {
                continue
            }
            for slot in 0..<48 {
                guard
                    let start = calendar.date(byAdding: .minute, value: slot * 30, to: day),
                    let end = calendar.date(byAdding: .minute, value: 30, to: start)
                else { continue }
                entries.append(
                    NativeHomeStudyEntry(
                        id: "ui-dense-\(dayOffset)-\(slot)",
                        title: "Busy \(slot + 1)",
                        location: slot.isMultiple(of: 3) ? "Campus" : nil,
                        withLabel: nil,
                        note: nil,
                        repeatRule: "NONE",
                        repeatUntilISO: nil,
                        eventParticipants: [],
                        startISO: start.ISO8601Format(),
                        endISO: end.ISO8601Format(),
                        categoryId: "ui-dense-category",
                        categoryColor: colors[slot % colors.count],
                        categoryName: "Stress test",
                        discoverActivityId: nil
                    )
                )
            }
        }

        return NativeHomeSchedule(
            window: NativeHomeScheduleWindow(
                start: windowStart.ISO8601Format(),
                end: windowEnd.ISO8601Format(),
                timeZone: "Europe/Berlin"
            ),
            classBlocks: [],
            studyEntries: entries,
            companionOptions: [],
            initialCalendarCategories: [
                NativeHomeCalendarCategory(
                    id: "ui-dense-category",
                    name: "Stress test",
                    color: colors[0],
                    presetKey: nil,
                    icsSubscriptionUrl: nil
                )
            ]
        )
    }
}
#endif

private extension Date {
    static let sideSeatFractionalISO8601 = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    static let sideSeatStandardISO8601 = Date.ISO8601FormatStyle()

    static func sideSeatISO8601(_ value: String) -> Date? {
        if let date = try? Date(value, strategy: sideSeatFractionalISO8601) {
            return date
        }
        return try? Date(value, strategy: sideSeatStandardISO8601)
    }
}
