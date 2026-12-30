import Foundation
import Observation

@MainActor
protocol HomeReminderScheduling: AnyObject {
    func synchronize(with schedule: NativeHomeSchedule, for userID: String) async
}

extension CalendarReminderScheduler: HomeReminderScheduling {}

@MainActor
@Observable
final class HomeScheduleStore {
    #if DEBUG
    static var usesEventFixtures: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("--ui-testing-authenticated") else { return false }
        #if targetEnvironment(simulator)
        guard arguments.contains("--ui-testing-calendar-event-live"),
              let environment = try? AppEnvironment.load(from: .main),
              let local = AppEnvironment.debugAPIBaseURLOverride(
                deployment: environment.deployment, arguments: arguments, environment: ProcessInfo.processInfo.environment
              ), local == environment.apiBaseURL else { return true }
        return false
        #else
        return true
        #endif
    }
    #endif

    private(set) var schedule: NativeHomeSchedule?
    private(set) var agendaItemsByDay: [Date: [HomeAgendaItem]] = [:]
    /// Berlin-local interval currently covered by `schedule` (inclusive start, exclusive end).
    private(set) var loadedWindow: DateInterval?
    private(set) var isLoading = false
    private(set) var issue: String?
    /// Soft warning when ICS subscription merge fails (local schedule still shown).
    private(set) var subscriptionIssue: String?
    private(set) var lastSyncedAt: Date?

    private let leadingDays = 14
    // The API's end is exclusive and aligned to Berlin midnight. Include the
    // last partial day, then let the planner apply the exact 45-day cutoff.
    private let trailingDays = CalendarReminderPlanner.horizonDays + 1
    private let foregroundRefreshAge: TimeInterval = 60
    /// Reload before the user reaches the hard edge of the loaded window.
    private let edgePaddingDays = 3
    private let cache: HomeScheduleCache
    private let reminders: (any HomeReminderScheduling)?
    @ObservationIgnored private(set) var reminderRefresh: Task<Void, Never>?
    private var reminderGeneration: UInt64 = 0
    private var restoredCacheForUserID: String?
    private var upcomingSubscriptions: [NativeHomeStudyEntry] = []

    private var scheduleWithReminders: NativeHomeSchedule? {
        upcomingSubscriptions.isEmpty ? schedule : schedule?.mergingSubscriptionEntries(upcomingSubscriptions)
    }
    private var pendingLoadFocus: (date: Date, forceRefresh: Bool)?

    init(cache: HomeScheduleCache = .shared, reminders: (any HomeReminderScheduling)? = CalendarReminderScheduler.shared) {
        self.cache = cache
        self.reminders = reminders
    }

    func load(using session: SessionStore, around focus: Date = Date()) async {
        guard !Task.isCancelled else { return }
        guard !isLoading else {
            pendingLoadFocus = (focus, true)
            return
        }
        isLoading = true
        defer {
            pendingLoadFocus = nil
            isLoading = false
        }
        let epoch = session.authorizationGeneration
        let userID = session.currentUser?.id
        await fetch(using: session, around: focus)
        var attempted = Task.isCancelled ? nil : focus
        while let next = pendingLoadFocus {
            pendingLoadFocus = nil
            if !next.forceRefresh && (covers(next.date) || next.date == attempted) { return }
            // The follow-up belongs to a newer viewport. Its request must not
            // inherit cancellation from the previous view's refresh task.
            attempted = next.date
            await Task {
                // A dismissed shell may still have a queued month when the next user logs in.
                guard epoch == session.authorizationGeneration, userID == session.currentUser?.id else { return }
                await self.fetch(using: session, around: next.date)
            }.value
        }
    }

    private func fetch(using session: SessionStore, around focus: Date) async {
        reminderGeneration &+= 1
        reminderRefresh?.cancel()
        reminderRefresh = nil
        issue = nil
        subscriptionIssue = nil

        let userID = session.currentUser?.id
        let epoch = session.authorizationGeneration
        func sameLogin() -> Bool {
            epoch == session.authorizationGeneration && userID == session.currentUser?.id
        }
        if restoredCacheForUserID != userID {
            schedule = nil
            upcomingSubscriptions = []
            agendaItemsByDay = [:]
            loadedWindow = nil
            lastSyncedAt = nil
            restoredCacheForUserID = userID
            if let userID, let cached = await cache.load(for: userID) {
                guard sameLogin(), lastSyncedAt == nil else { return }
                replaceSchedule(cached.schedule)
                loadedWindow = DateInterval(start: cached.windowStart, end: cached.windowEnd)
                lastSyncedAt = cached.savedAt
                upcomingSubscriptions = cached.upcomingSubscriptions ?? []
                if let scheduleWithReminders {
                    await reminders?.synchronize(
                        with: scheduleWithReminders.usingReminderClasses(cached.reminderClassBlocks), for: userID
                    )
                }
            }
            guard sameLogin() else { return }
        }

        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        if Self.usesEventFixtures
            || arguments.contains("--ui-testing-slow-cached-launch")
            || arguments.contains("--ui-testing-offline-cached-launch")
        {
            let fixture: NativeHomeSchedule
            if arguments.contains("--ui-testing-dense-calendar") {
                fixture = NativeHomeSchedule.uiTestingDenseFixture(now: focus)
            } else if arguments.contains("--ui-testing-calendar-dot-overflow") {
                fixture = NativeHomeSchedule.uiTestingEventDotOverflowFixture(now: focus)
            } else if arguments.contains("--ui-testing-all-day-calendar") {
                fixture = NativeHomeSchedule.uiTestingAllDayFixture(now: focus)
            } else {
                fixture = NativeHomeSchedule.uiTestingFixture(now: focus)
            }
            replaceSchedule(fixture)
            let calendar = Calendar.sideSeatBerlin
            let day = calendar.startOfDay(for: focus)
            if
                let start = calendar.date(byAdding: .day, value: -leadingDays, to: day),
                let end = calendar.date(byAdding: .day, value: trailingDays, to: day)
            {
                loadedWindow = DateInterval(start: start, end: end)
            }
            lastSyncedAt = Date()
            return
        }
        #endif

        guard session.canMakeAuthenticatedRequests else {
            if session.isOffline {
                subscriptionIssue = schedule == nil
                    ? AppLocalization.string("Connect to load your calendar.")
                    : AppLocalization.string("Showing saved schedule. Pull to refresh.")
            }
            return
        }

        let calendar = Calendar.sideSeatBerlin
        let day = calendar.startOfDay(for: focus)
        guard
            let start = calendar.date(byAdding: .day, value: -leadingDays, to: day),
            let end = calendar.date(byAdding: .day, value: trailingDays, to: day)
        else {
            issue = AppLocalization.string( "The schedule window could not be created.")
            return
        }

        do {
            let response: APIEnvelope<NativeHomeSchedule> = try await session.sendAuthorized(
                "api/v1/home/schedule",
                queryItems: [
                    URLQueryItem(name: "windowStart", value: start.ISO8601Format()),
                    URLQueryItem(name: "windowEnd", value: end.ISO8601Format()),
                ]
            )
            guard sameLogin() else { return }
            let refreshedWindow = DateInterval(start: start, end: end)
            var refreshedSchedule = response.data
            var overflow: [NativeHomeStudyEntry] = []
            let feedIDs = Set(response.data.initialCalendarCategories.compactMap { category in
                category.subscriptionURL == nil ? nil : category.id
            })
            if !feedIDs.isEmpty {
                var entries: [NativeHomeStudyEntry] = []
                var matching = feedIDs
                var changed = false
                var truncated = false
                let failedIDs: Set<String>
                do {
                    let subscriptions: APIEnvelope<NativeHomeSubscriptionSchedule> = try await session.sendAuthorized(
                        "api/v1/home/schedule/ics-subscriptions",
                        queryItems: [
                            URLQueryItem(name: "windowStart", value: start.ISO8601Format()),
                            URLQueryItem(name: "windowEnd", value: end.ISO8601Format()),
                        ]
                    )
                    let result = subscriptions.data
                    matching = result.matchingFeeds(in: response.data.initialCalendarCategories)
                    changed = result.sourceChangeDetected == true || matching != feedIDs
                        || (result.sources?.count ?? feedIDs.count) != feedIDs.count
                    failedIDs = matching.intersection(result.failedCategoryIds ?? [])
                    truncated = !matching.isDisjoint(with: result.truncatedCategoryIds ?? [])
                    entries = result.studyEntries.filter { entry in
                        guard let id = entry.categoryId else { return false }
                        return matching.contains(id) && !failedIDs.contains(id)
                            && entry.id.hasPrefix("icsfeed:\(id):")
                    }
                } catch {
                    failedIDs = feedIDs
                }
                guard sameLogin() else { return }
                if changed {
                    subscriptionIssue = AppLocalization.string("A calendar subscription changed. Pull to refresh.")
                } else if !failedIDs.isEmpty {
                    subscriptionIssue = AppLocalization.string("Calendar subscriptions could not be refreshed.")
                } else if truncated {
                    subscriptionIssue = AppLocalization.string(
                        "Some subscriptions have more than 400 events. Open the original calendar to see all events."
                    )
                }
                let saved = response.data.savedSubscriptionEntries(
                    from: scheduleWithReminders, failedIDs: failedIDs, in: refreshedWindow, confirmedFeeds: matching
                )
                upcomingSubscriptions = saved.upcoming
                overflow = saved.overflow
                refreshedSchedule = response.data.mergingSubscriptionEntries(saved.visible + entries)
            } else {
                upcomingSubscriptions = []
            }

            replaceSchedule(refreshedSchedule)
            loadedWindow = refreshedWindow
            lastSyncedAt = Date()
            if let userID, let scheduleWithReminders {
                await reminders?.synchronize(with: scheduleWithReminders, for: userID)
                guard sameLogin() else { return }
                await cache.save(
                    schedule: refreshedSchedule,
                    window: refreshedWindow,
                    userID: userID,
                    savedAt: lastSyncedAt ?? Date(),
                    upcomingSubscriptions: upcomingSubscriptions
                )
                guard sameLogin(), !Task.isCancelled else { return }
                reconcileUpcomingIfNeeded(page: scheduleWithReminders, window: refreshedWindow,
                                           overflow: overflow, using: session, userID: userID)
            }
        } catch {
            guard sameLogin() else { return }
            if schedule == nil {
                issue = error.localizedDescription
            } else {
                subscriptionIssue = AppLocalization.string( "Showing saved schedule. Pull to refresh.")
            }
        }
    }

    /// A far page cannot tell us whether a series was deleted in its entirety,
    /// or which near events should inherit slots freed by a course withdrawal.
    /// Never replace the visible page or its cache with this reminder-only read.
    private func reconcileUpcomingIfNeeded(
        page: NativeHomeSchedule, window: DateInterval, overflow: [NativeHomeStudyEntry],
        using session: SessionStore, userID: String
    ) {
        let calendar = Calendar.sideSeatBerlin
        let today = calendar.startOfDay(for: Date())
        guard let reminders, let end = calendar.date(byAdding: .day, value: trailingDays, to: today),
              window.start > today || window.end < end else { return }
        let generation = reminderGeneration
        let epoch = session.authorizationGeneration
        reminderRefresh = Task { [weak self] in
            guard !Task.isCancelled, session.authorizationGeneration == epoch, session.currentUser?.id == userID else { return }
            let response: APIEnvelope<NativeHomeSchedule>? = try? await session.sendAuthorized(
                "api/v1/home/schedule",
                queryItems: [
                    URLQueryItem(name: "windowStart", value: today.ISO8601Format()),
                    URLQueryItem(name: "windowEnd", value: end.ISO8601Format()),
                ]
            )
            guard let self, !Task.isCancelled, self.reminderGeneration == generation,
                  session.authorizationGeneration == epoch, session.currentUser?.id == userID,
                  let current = self.schedule, let savedAt = self.lastSyncedAt,
                  var upcoming = response?.data.reminderSnapshot(
                    for: DateInterval(start: today, end: end), preservingFeedsFrom: page
                  ) else { return }

            // The snapshot includes every still-valid feed entry from the page,
            // including those outside the upcoming window. Drop revoked sources
            // from both layers so even an offline restart cannot register them.
            let allowed = Set(upcoming.studyEntries.lazy.filter { $0.id.hasPrefix("icsfeed:") }.map(\.id))
            let filtered = current.retainingSubscriptions(allowed)
            let oldEntries = self.upcomingSubscriptions
            self.upcomingSubscriptions.removeAll { !allowed.contains($0.id) }
            if self.upcomingSubscriptions.count < oldEntries.count, !overflow.isEmpty {
                let active = upcoming.matchingSubscriptions(from: page)
                let slots = CalendarReminderPlanner.maximumPendingCount - self.upcomingSubscriptions.count
                let replacements = Array(overflow.lazy.filter { entry in
                    guard let id = entry.categoryId else { return false }
                    return active.contains(id)
                }.prefix(slots))
                self.upcomingSubscriptions += replacements
                upcoming = upcoming.mergingSubscriptionEntries(replacements)
            }
            let changedPage = filtered.studyEntries.count != current.studyEntries.count
            if changedPage { self.replaceSchedule(filtered) }
            let classes: [NativeHomeClassBlock]? = current.classBlocks == upcoming.classBlocks ? nil : upcoming.classBlocks
            if changedPage || self.upcomingSubscriptions != oldEntries || classes != nil {
                await self.cache.updateReminders(
                    for: userID, savedAt: savedAt, retaining: allowed, classBlocks: classes,
                    upcoming: self.upcomingSubscriptions
                )
                guard !Task.isCancelled, self.reminderGeneration == generation,
                      session.authorizationGeneration == epoch, session.currentUser?.id == userID else { return }
            }
            await reminders.synchronize(with: upcoming, for: userID)
        }
    }

    /// Refreshes after foreground activation without repeatedly fetching during quick tab changes.
    func refreshIfStale(using session: SessionStore, around focus: Date = Date()) async {
        guard !isLoading else { return }
        if let lastSyncedAt, Date().timeIntervalSince(lastSyncedAt) < foregroundRefreshAge {
            return
        }
        await load(using: session, around: focus)
    }

    /// Loads (or reloads) when `date` is outside the comfortable interior of `loadedWindow`.
    func ensureCovers(_ date: Date, using session: SessionStore) async {
        guard !Task.isCancelled else { return }
        // A pending page can replace the currently visible window. Check the
        // latest viewport against the new response, even if it is covered now.
        if isLoading {
            pendingLoadFocus = (date, pendingLoadFocus?.forceRefresh == true)
            return
        }
        if !covers(date) { await load(using: session, around: date) }
    }

    private func covers(_ date: Date) -> Bool {
        let calendar = Calendar.sideSeatBerlin
        let day = calendar.startOfDay(for: date)
        guard let window = loadedWindow,
              let safeStart = calendar.date(byAdding: .day, value: edgePaddingDays, to: window.start),
              let safeEnd = calendar.date(byAdding: .day, value: -edgePaddingDays, to: window.end)
        else { return false }
        return day >= safeStart && day < safeEnd
    }

    #if DEBUG
    /// Applies an in-memory move for hermetic UI tests (no network).
    func applyUITestingMove(
        eventID: String,
        start: Date,
        end: Date,
        detachSeries: Bool
    ) {
        guard
            ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"),
            let schedule,
            let index = schedule.studyEntries.firstIndex(where: { $0.id == eventID })
        else { return }

        let old = schedule.studyEntries[index]
        var entries = schedule.studyEntries
        entries[index] = NativeHomeStudyEntry(
            id: old.id,
            title: old.title,
            location: old.location,
            withLabel: old.withLabel,
            note: old.note,
            repeatRule: detachSeries ? "NONE" : old.repeatRule,
            repeatUntilISO: detachSeries ? nil : old.repeatUntilISO,
            eventParticipants: old.eventParticipants,
            startISO: start.ISO8601Format(),
            endISO: end.ISO8601Format(),
            categoryId: old.categoryId,
            categoryColor: old.categoryColor,
            categoryName: old.categoryName,
            discoverActivityId: old.discoverActivityId
        )
        replaceSchedule(NativeHomeSchedule(
            window: schedule.window,
            classBlocks: schedule.classBlocks,
            studyEntries: entries,
            companionOptions: schedule.companionOptions,
            initialCalendarCategories: schedule.initialCalendarCategories
        ))
    }

    /// Removes an in-memory event for hermetic context-menu deletion tests.
    func applyUITestingDelete(eventID: String) {
        guard
            ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"),
            let schedule,
            schedule.studyEntries.contains(where: { $0.id == eventID })
        else { return }

        replaceSchedule(NativeHomeSchedule(
            window: schedule.window,
            classBlocks: schedule.classBlocks,
            studyEntries: schedule.studyEntries.filter { $0.id != eventID },
            companionOptions: schedule.companionOptions,
            initialCalendarCategories: schedule.initialCalendarCategories
        ))
    }

    /// Inserts an in-memory event for hermetic UI tests (paste / duplicate).
    func applyUITestingCreate(from transfer: CalendarEventTransfer, at start: Date) {
        guard
            ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"),
            let schedule
        else { return }

        let end = start.addingTimeInterval(transfer.duration)
        var entries = schedule.studyEntries
        entries.append(
            NativeHomeStudyEntry(
                id: "ui-created-\(UUID().uuidString)",
                title: transfer.title,
                location: transfer.location.isEmpty ? nil : transfer.location,
                withLabel: nil,
                note: transfer.note.isEmpty ? nil : transfer.note,
                repeatRule: "NONE",
                repeatUntilISO: nil,
                eventParticipants: transfer.participantIDs.map {
                    NativeHomeEventParticipant(userId: $0, name: $0)
                },
                startISO: start.ISO8601Format(),
                endISO: end.ISO8601Format(),
                categoryId: transfer.categoryID,
                categoryColor: schedule.studyEntries.first(where: { $0.categoryId == transfer.categoryID })?.categoryColor
                    ?? schedule.initialCalendarCategories.first(where: { $0.id == transfer.categoryID })?.color,
                categoryName: schedule.initialCalendarCategories.first(where: { $0.id == transfer.categoryID })?.name,
                discoverActivityId: nil
            )
        )
        replaceSchedule(NativeHomeSchedule(
            window: schedule.window,
            classBlocks: schedule.classBlocks,
            studyEntries: entries.sorted { $0.startISO < $1.startISO },
            companionOptions: schedule.companionOptions,
            initialCalendarCategories: schedule.initialCalendarCategories
        ))
    }
    #endif

    private func replaceSchedule(_ next: NativeHomeSchedule) {
        schedule = next
        agendaItemsByDay = next.indexedItemsByDay()
    }
}

struct CachedHomeSchedule: Codable, Sendable {
    let userID: String
    let savedAt: Date
    let windowStart: Date
    let windowEnd: Date
    let schedule: NativeHomeSchedule
    // Optional so caches created before cross-page subscription recovery still load.
    let upcomingSubscriptions: [NativeHomeStudyEntry]?
    // nil means no override. An empty list means the last class was withdrawn.
    let reminderClassBlocks: [NativeHomeClassBlock]?
}

actor HomeScheduleCache {
    static let shared = HomeScheduleCache()

    private let fileManager: FileManager
    private let fileURL: URL

    init(fileManager: FileManager = .default, fileURL: URL? = nil) {
        self.fileManager = fileManager
        let base = fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        self.fileURL = fileURL ?? base
            .appendingPathComponent("SideSeat", isDirectory: true)
            .appendingPathComponent("home-schedule-v1.json", isDirectory: false)
    }

    func load(for userID: String) -> CachedHomeSchedule? {
        do {
            let data = try Data(contentsOf: fileURL)
            let cached = try JSONDecoder().decode(CachedHomeSchedule.self, from: data)
            return cached.userID == userID ? cached : nil
        } catch {
            return nil
        }
    }

    func save(
        schedule: NativeHomeSchedule,
        window: DateInterval,
        userID: String,
        savedAt: Date,
        upcomingSubscriptions: [NativeHomeStudyEntry] = [],
        reminderClassBlocks: [NativeHomeClassBlock]? = nil
    ) {
        let cached = CachedHomeSchedule(
            userID: userID,
            savedAt: savedAt,
            windowStart: window.start,
            windowEnd: window.end,
            schedule: schedule,
            upcomingSubscriptions: upcomingSubscriptions.isEmpty ? nil : upcomingSubscriptions,
            reminderClassBlocks: reminderClassBlocks
        )
        do {
            try fileManager.createDirectory(
                at: fileURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            try JSONEncoder().encode(cached).write(to: fileURL, options: .atomic)
        } catch {
            // Cache persistence must never block a successful server refresh.
        }
    }

    /// Read, compare and update on this actor without suspending. A delayed
    /// response cannot recreate a cleared cache or overwrite a newer page.
    func updateReminders(
        for userID: String, savedAt: Date, retaining allowed: Set<String>, classBlocks: [NativeHomeClassBlock]?,
        upcoming: [NativeHomeStudyEntry]? = nil
    ) {
        guard !Task.isCancelled, let cached = load(for: userID), cached.savedAt == savedAt else { return }
        save(
            schedule: cached.schedule.retainingSubscriptions(allowed),
            window: DateInterval(start: cached.windowStart, end: cached.windowEnd),
            userID: userID, savedAt: savedAt,
            upcomingSubscriptions: upcoming ?? (cached.upcomingSubscriptions ?? []).filter { allowed.contains($0.id) },
            reminderClassBlocks: classBlocks
        )
    }

    func clear() {
        try? fileManager.removeItem(at: fileURL)
    }
}
