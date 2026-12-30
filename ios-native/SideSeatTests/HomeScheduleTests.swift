import Foundation
import Testing
import UserNotifications
@testable import SideSeat

@Suite("Home schedule")
struct HomeScheduleTests {
    @Test("Lecture boundaries apply to the daily view, calendar index and reminders across the Berlin clock change")
    func lecturePeriodBoundaries() throws {
        let calendar = Calendar.sideSeatBerlin
        let block = try JSONDecoder().decode(NativeHomeClassBlock.self, from: Data("""
        {"courseId":"lab","courseName":"Lab","weekday":"MON","startMinute":600,"endMinute":660,
         "lectureStartDate":"2026-03-23","lectureEndDate":"2026-03-30"}
        """.utf8))
        let schedule = NativeHomeSchedule(
            window: .init(start: "2026-03-15T23:00:00Z", end: "2026-04-06T22:00:00Z", timeZone: "Europe/Berlin"),
            classBlocks: [block], studyEntries: [], companionOptions: [], initialCalendarCategories: []
        )
        let first = try #require(ISO8601DateFormatter().date(from: "2026-03-15T23:00:00Z"))
        let index = schedule.indexedItemsByDay()
        for week in 0...3 {
            let day = try #require(calendar.date(byAdding: .day, value: 7 * week, to: first))
            let count = (1...2).contains(week) ? 1 : 0
            #expect(schedule.items(on: day).count == count)
            #expect((index[day]?.count ?? 0) == count)
        }
        let reminders = CalendarReminderPlanner.candidates(for: schedule, userID: "current", now: first)
        #expect(reminders.map { $0.eventStart.ISO8601Format() } == ["2026-03-23T09:00:00Z", "2026-03-30T08:00:00Z"])
    }

    @Test("Combines weekday courses and events that cross midnight")
    func dailyAgenda() throws {
        let calendar = Calendar.sideSeatBerlin
        let monday = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 7, day: 13, hour: 12))
        )
        let eventStart = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 7, day: 13, hour: 23, minute: 30))
        )
        let eventEnd = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 7, day: 14, hour: 0, minute: 30))
        )
        let tuesday = try #require(calendar.date(byAdding: .day, value: 1, to: monday))
        let schedule = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [
                NativeHomeClassBlock(
                    courseId: "course-1",
                    courseName: "Algorithms",
                    courseCode: "IN0001",
                    weekday: "MON",
                    startMinute: 9 * 60,
                    endMinute: 10 * 60,
                    location: "Room 1",
                    categoryColor: nil
                )
            ],
            studyEntries: [
                NativeHomeStudyEntry(
                    id: "event-1",
                    title: "Late study",
                    location: nil,
                    withLabel: nil,
                    note: nil,
                    repeatRule: "NONE",
                    repeatUntilISO: nil,
                    eventParticipants: [],
                    startISO: eventStart.ISO8601Format(),
                    endISO: eventEnd.ISO8601Format(),
                    categoryId: nil,
                    categoryColor: "#2563EB",
                    categoryName: nil,
                    discoverActivityId: nil
                )
            ],
            companionOptions: [],
            initialCalendarCategories: []
        )

        let mondayItems = schedule.items(on: monday, calendar: calendar)
        let tuesdayItems = schedule.items(on: tuesday, calendar: calendar)
        let indexedItems = schedule.indexedItemsByDay(calendar: calendar)

        #expect(mondayItems.map(\.id).contains("event-1"))
        #expect(mondayItems.contains { $0.source == .course })
        #expect(tuesdayItems.map(\.id) == ["event-1"])
        #expect(indexedItems[calendar.startOfDay(for: monday)]?.map(\.id) == mondayItems.map(\.id))
        #expect(indexedItems[calendar.startOfDay(for: tuesday)]?.map(\.id) == tuesdayItems.map(\.id))
    }

    @Test("Sunday courses keep their Berlin wall times in the agenda, index and reminders")
    func courseWallTimeOnClockChanges() throws {
        let calendar = Calendar.sideSeatBerlin
        for (day, offset) in [("2026-03-29", "+02:00"), ("2026-10-25", "+01:00")] {
            let start = try #require(ISO8601DateFormatter().date(from: "\(day)T09:30:00\(offset)"))
            let end = try #require(ISO8601DateFormatter().date(from: "\(day)T11:00:00\(offset)"))
            let midnight = calendar.startOfDay(for: start)
            let tomorrow = try #require(calendar.date(byAdding: .day, value: 1, to: midnight))
            let schedule = NativeHomeSchedule(
                window: .init(start: midnight.ISO8601Format(), end: tomorrow.ISO8601Format(), timeZone: "Europe/Berlin"),
                classBlocks: [
                    .init(courseId: "lab", courseName: "Lab", courseCode: nil, weekday: "SUN",
                          startMinute: 570, endMinute: 660, location: nil, categoryColor: nil)
                ],
                studyEntries: [], companionOptions: [], initialCalendarCategories: []
            )

            let item = try #require(schedule.items(on: midnight).first)
            #expect(item.start == start)
            #expect(item.end == end)
            #expect(schedule.indexedItemsByDay()[midnight]?.first?.start == start)
            let reminder = try #require(CalendarReminderPlanner.candidates(for: schedule, userID: "current", now: midnight).first)
            #expect(reminder.eventStart == start)
            #expect(reminder.fireDate == start.addingTimeInterval(-15 * 60))
        }
    }

    @Test("Clock changes do not move a timed event into the all-day band or change its reminder policy")
    func allDayWallTimeOnClockChanges() throws {
        let calendar = Calendar.sideSeatBerlin
        for (startISO, endISO, allDay) in [
            ("2026-03-29T00:20:00+01:00", "2026-03-29T21:30:00+02:00", true),
            ("2026-10-25T00:20:00+02:00", "2026-10-25T20:30:00+01:00", false)
        ] {
            let start = try #require(ISO8601DateFormatter().date(from: startISO))
            let end = try #require(ISO8601DateFormatter().date(from: endISO))
            let midnight = calendar.startOfDay(for: start)
            let morning = try #require(calendar.date(bySettingHour: 9, minute: 0, second: 0, of: start))
            let schedule = reminderSchedule(entries: [entry(id: "field-trip", start: start, end: end)])
            let item = try #require(schedule.items(on: midnight).first)
            #expect(item.isAllDayStyle(on: midnight) == allDay)
            let reminder = try #require(CalendarReminderPlanner.candidates(for: schedule, userID: "current", now: midnight).first)
            #expect(reminder.isAllDay == allDay)
            #expect(reminder.fireDate == (allDay ? morning : start.addingTimeInterval(-15 * 60)))
        }
    }

    @Test("Repeated-hour reminders keep both instants and weekly courses never invent a missing time")
    func reminderClockGapAndFold() throws {
        let calendar = Calendar.sideSeatBerlin
        let first = try #require(ISO8601DateFormatter().date(from: "2026-10-25T02:45:00+02:00"))
        let second = first.addingTimeInterval(3_600)
        let schedule = reminderSchedule(entries: [first, second].map {
            entry(id: $0.ISO8601Format(), start: $0, end: $0.addingTimeInterval(900))
        })
        let candidates = CalendarReminderPlanner.candidates(for: schedule, userID: "current", now: calendar.startOfDay(for: first))
        #expect(candidates.compactMap { $0.triggerComponents.date } == [first, second].map { $0.addingTimeInterval(-900) })

        let block = NativeHomeClassBlock(courseId: "lab", courseName: "Lab", courseCode: nil,
                                         weekday: "SUN", startMinute: 165, endMinute: 210, location: nil, categoryColor: nil)
        #expect(block.interval(on: first, calendar: calendar)?.start == first)
        let spring = try #require(ISO8601DateFormatter().date(from: "2026-03-29T00:00:00+01:00"))
        #expect(block.interval(on: spring, calendar: calendar) == nil)
    }

    @Test("Loading another month preserves upcoming reminders, but a move or cancellation clears the old one")
    func reminderPagingAndReconciliation() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-04-04T08:00:00Z"))
        let start = now.addingTimeInterval(86_400)
        let event = entry(id: "campus", start: start, end: start.addingTimeInterval(3_600))
        let candidate = try #require(CalendarReminderPlanner.candidates(
            for: reminderSchedule(entries: [event]), userID: "current", now: now
        ).first)
        let pending = [candidate.identifier: candidate.fireDate, "other-notification": start]
        func page(day: Date, entries: [NativeHomeStudyEntry] = []) -> NativeHomeSchedule {
            NativeHomeSchedule(
                window: .init(start: day.ISO8601Format(), end: day.addingTimeInterval(86_400).ISO8601Format(),
                              timeZone: "Europe/Berlin"),
                classBlocks: [], studyEntries: entries, companionOptions: [], initialCalendarCategories: []
            )
        }
        let later = start.addingTimeInterval(10 * 86_400)
        let paged = page(day: later, entries: [entry(id: "later", start: later, end: later.addingTimeInterval(900))])
        let limited = CalendarReminderPlanner.changes(for: paged, userID: "current", pending: pending, now: now, limit: 1)
        #expect(limited.remove.isEmpty)
        #expect(limited.add.isEmpty)
        #expect(CalendarReminderPlanner.changes(for: page(day: start), userID: "current", pending: pending, now: now).remove == [candidate.identifier])

        let moved = page(day: later, entries: [entry(id: "campus", start: later, end: later.addingTimeInterval(900))])
        let changes = CalendarReminderPlanner.changes(for: moved, userID: "current", pending: pending, now: now)
        #expect(changes.remove == [candidate.identifier])
        #expect(changes.add.map(\.eventStart) == [later])
    }

    @Test("Paging only retains known personal events for the same owner, never discarded classes")
    func reminderOwnerAndCourseChanges() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-04-04T08:00:00Z"))
        let start = now.addingTimeInterval(86_400)
        let far = now.addingTimeInterval(90 * 86_400)
        let window = NativeHomeScheduleWindow(start: far.ISO8601Format(),
                                              end: far.addingTimeInterval(86_400).ISO8601Format(),
                                              timeZone: "Europe/Berlin")
        func page(at minute: Int?, entries: [NativeHomeStudyEntry] = []) -> NativeHomeSchedule {
            let blocks = minute.map {
                [NativeHomeClassBlock(courseId: "private-lab", courseName: "Lab", courseCode: nil,
                                      weekday: "SUN", startMinute: $0, endMinute: $0 + 60,
                                      location: nil, categoryColor: nil)]
            }
            return NativeHomeSchedule(window: window, classBlocks: blocks ?? [], studyEntries: entries,
                                      companionOptions: [], initialCalendarCategories: [])
        }
        let source = page(at: 570, entries: [entry(id: "personal", start: start, end: start.addingTimeInterval(900))])
        let first = CalendarReminderPlanner.candidates(for: source, userID: "previous-owner", now: now)
        let personalID = try #require(first.first { $0.title == "personal" }?.identifier)
        let classIDs = Set(first.filter { $0.title == "Lab" }.map(\.identifier))
        try #require(!classIDs.isEmpty)
        #expect(first.allSatisfy { !$0.identifier.contains("previous-owner") && !$0.identifier.contains("private-lab") })

        var pending = Dictionary(uniqueKeysWithValues: first.map { ($0.identifier, $0.fireDate) })
        let legacy = CalendarReminderPlanner.notificationPrefix + "abc.\(Int(start.timeIntervalSince1970))"
        pending[legacy] = start
        let changedOwner = CalendarReminderPlanner.changes(for: page(at: nil), userID: "next-owner",
                                                          pending: pending, now: now)
        #expect(Set(changedOwner.remove) == Set(pending.keys))
        #expect(changedOwner.add.isEmpty)
        for minute in [nil, 600] as [Int?] {
            let sameOwner = CalendarReminderPlanner.changes(for: page(at: minute), userID: "previous-owner",
                                                           pending: pending, now: now)
            #expect(Set(sameOwner.remove) == classIDs.union([legacy]))
            #expect(!sameOwner.remove.contains(personalID))
            #expect(sameOwner.add.count == (minute == nil ? 0 : classIDs.count))
            #expect(sameOwner.add.allSatisfy { CalendarTimelineClock.minute(of: $0.eventStart) == 600 })
        }
    }

    @Test("Switching back before a distant page loads keeps the last viewport without a refresh loop")
    @MainActor
    func pageBackDuringLoad() async throws {
        let transport = HomePagingTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .homeStartupTest
        )
        session.installUITestingSession()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("home-page-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: file)
        let store = HomeScheduleStore(cache: cache, reminders: nil)
        let first = try #require(ISO8601DateFormatter().date(from: "2026-02-01T10:00:00Z"))
        let distant = try #require(ISO8601DateFormatter().date(from: "2026-08-03T11:00:00Z"))
        await store.load(using: session, around: first)
        let load = Task { await store.ensureCovers(distant, using: session) }
        try await transport.waitForSecondRequest()
        for _ in 0..<8 { await store.ensureCovers(first, using: session) }
        await transport.release()
        await load.value
        #expect(store.loadedWindow?.contains(first) == true)
        await store.ensureCovers(first, using: session)
        #expect(store.loadedWindow?.contains(distant) == false)
        #expect(!store.isLoading)
        #expect(await transport.count == 3)
        await cache.clear()
    }

    @Test("An interrupted page load hands off to the latest live viewport", arguments: [0, 90])
    @MainActor
    func cancelledPageHandsOffToLiveViewport(daysLater: Int) async throws {
        let transport = HomePagingTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .homeStartupTest
        )
        session.installUITestingSession()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("home-cancel-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: file)
        let store = HomeScheduleStore(cache: cache, reminders: nil)
        let first = try #require(ISO8601DateFormatter().date(from: "2026-02-01T10:00:00Z"))
        let second = first.addingTimeInterval(90 * 86400)
        let latest = second.addingTimeInterval(Double(daysLater) * 86400)
        await store.load(using: session, around: first)
        let load = Task { await store.ensureCovers(second, using: session) }
        try await transport.waitForSecondRequest()
        load.cancel()
        for _ in 0..<4 { await store.ensureCovers(latest, using: session) }
        await transport.release()
        await load.value
        #expect(store.loadedWindow?.contains(latest) == true)
        #expect(store.subscriptionIssue == nil)
        #expect(!store.isLoading)
        #expect(await transport.count == 3)
        await cache.clear()
    }

    @Test("An outgoing calendar cannot replay its queued month under the next account")
    @MainActor
    func queuedPageCannotCrossLogin() async throws {
        let transport = HomePagingTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .homeStartupTest
        )
        await session.login(identifier: "cached_home_user", password: "example")
        let priorID = try #require(session.currentUser?.id)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("home-owner-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: file)
        let oldView = HomeScheduleStore(cache: cache, reminders: nil)
        let today = try #require(ISO8601DateFormatter().date(from: "2026-02-01T10:00:00Z"))
        await oldView.load(using: session, around: today)
        let interrupted = Task {
            await oldView.ensureCovers(today.addingTimeInterval(90 * 86400), using: session)
        }
        try await transport.waitForSecondRequest()
        await oldView.ensureCovers(today.addingTimeInterval(180 * 86400), using: session)
        interrupted.cancel()

        session.installUITestingSession()
        let newView = HomeScheduleStore(cache: cache, reminders: nil)
        await newView.load(using: session, around: today)
        await transport.release()
        await interrupted.value
        let currentID = try #require(session.currentUser?.id)
        #expect(currentID != priorID)
        #expect(await transport.count == 3)
        let saved = await cache.load(for: currentID)
        #expect(saved?.windowStart == newView.loadedWindow?.start)
        #expect(saved?.windowEnd == newView.loadedWindow?.end)
        await cache.clear()
    }

    @Test("Turning off alerts still removes withdrawn subscriptions without adding or disturbing other reminders")
    @MainActor
    func deniedPermissionStillCleansSubscriptions() async throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-07-12T10:00:00Z"))
        let start = now.addingTimeInterval(3600)
        let end = start.addingTimeInterval(1800)
        let removed = entry(id: "icsfeed:feed:1:0", start: start, end: end, categoryID: "feed")
        let personal = entry(id: "personal", start: start, end: end)
        let new = entry(id: "new", start: end, end: end.addingTimeInterval(1800))
        let original = CalendarReminderPlanner.candidates(
            for: reminderSchedule(entries: [removed, personal]), userID: "current", now: now
        )
        let personalID = try #require(original.first { $0.title == personal.id }?.identifier)
        var pending = Dictionary(uniqueKeysWithValues: original.map { ($0.identifier, $0.fireDate) })
        pending["other-notification"] = start
        let changes = CalendarReminderPlanner.changes(
            for: reminderSchedule(entries: [personal, new]), userID: "current", pending: pending, now: now
        )
        #expect(changes.add.count == 2)
        let additions = await CalendarReminderScheduler.authorizedAdditions(
            for: changes,
            remove: { ids in for id in ids { pending.removeValue(forKey: id) } },
            authorization: {
                #expect(Set(pending.keys) == [personalID, "other-notification"])
                return .denied
            }
        )
        #expect(additions.isEmpty)
        #expect(Set(pending.keys) == [personalID, "other-notification"])
    }

    @Test("Sign-out clears a pending notification even if its add completes late")
    @MainActor
    func reminderLogoutDuringAdd() async {
        let updates = CalendarReminderUpdates()
        var pending: [String] = []
        var gate: CheckedContinuation<Void, Never>?
        let add = Task {
            await updates.perform {
                await withCheckedContinuation { gate = $0 }
                pending.append("old-account")
            }
        }
        while gate == nil { await Task.yield() }
        Task { gate?.resume() }
        await updates.perform { pending.removeAll() }
        await add.value
        #expect(pending.isEmpty)
    }

    @Test("Dense calendar fixture fills every half-hour slot across the loaded window")
    func denseCalendarFixture() throws {
        let calendar = Calendar.sideSeatBerlin
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 7, hour: 12))
        )
        let schedule = NativeHomeSchedule.uiTestingDenseFixture(now: now)
        let indexedItems = schedule.indexedItemsByDay(calendar: calendar)

        #expect(schedule.studyEntries.count == 59 * 48)
        #expect(indexedItems.count == 59)
        #expect(indexedItems.values.allSatisfy { $0.count == 48 })
    }

    @Test("An ICS timeout keeps only the same active feeds, their reminders and disk cache")
    @MainActor
    func subscriptionRefreshFailure() async throws {
        try await checkSubscriptionRecovery(partial: false)
    }

    @Test("A failed feed recovers from cache while successful empty and updated feeds replace it")
    @MainActor
    func subscriptionPartialFailure() async throws {
        try await checkSubscriptionRecovery(partial: true)
    }

    @MainActor
    private func checkSubscriptionRecovery(partial: Bool) async throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-07-12T10:00:00Z"))
        let start = now.addingTimeInterval(3600)
        let end = start.addingTimeInterval(3600)
        let range = DateInterval(start: now.addingTimeInterval(-14 * 86400), end: now.addingTimeInterval(45 * 86400))
        let window = NativeHomeScheduleWindow(
            start: range.start.ISO8601Format(), end: range.end.ISO8601Format(), timeZone: "Europe/Berlin"
        )
        func category(_ id: String, path: String? = nil) -> NativeHomeCalendarCategory {
            .init(id: id, name: id, color: "#123456", presetKey: nil, icsSubscriptionUrl: "https://example.test/\(path ?? id)")
        }
        let stable = ["slow", "empty", "updated"].map { category($0) }
        let oldFeeds = stable + [category("removed"), category("changed")]
        let previous = NativeHomeSchedule(
            window: window, classBlocks: [],
            studyEntries: oldFeeds.map {
                entry(id: "icsfeed:\($0.id):1:0", start: start, end: end, categoryID: $0.id)
            } + [entry(id: "old-primary", start: start, end: end)],
            companionOptions: [], initialCalendarCategories: oldFeeds
        )
        let latest = NativeHomeSchedule(
            window: window, classBlocks: [], studyEntries: [entry(id: "primary", start: start, end: end)],
            companionOptions: [], initialCalendarCategories: stable + [category("changed", path: "other")]
        )
        let updated = entry(id: "icsfeed:updated:2:0", start: start, end: end, categoryID: "updated")
        let transport = HomeSubscriptionTransport(primary: latest, partial: partial ? updated : nil)
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .homeStartupTest
        )
        session.installUITestingSession()
        let userID = try #require(session.currentUser?.id)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("home-ics-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: file)
        await cache.save(schedule: previous, window: range, userID: userID, savedAt: now)
        let store = HomeScheduleStore(cache: cache, reminders: nil)
        await store.load(using: session, around: now)
        let expected = ["primary", "icsfeed:slow:1:0"] + (partial ? [updated.id] : ["icsfeed:empty:1:0", "icsfeed:updated:1:0"])
        let refreshed = try #require(store.schedule)
        #expect(store.issue == nil)
        #expect(store.subscriptionIssue != nil)
        #expect(refreshed.studyEntries.map(\.id).sorted() == expected.sorted())
        let saved = await cache.load(for: userID)
        #expect(saved?.schedule.studyEntries == refreshed.studyEntries)
        let slow = try #require(CalendarReminderPlanner.candidates(for: previous, userID: userID, now: now)
            .first { $0.title == "icsfeed:slow:1:0" })
        let pending = [slow.identifier: slow.fireDate]
        let changes = CalendarReminderPlanner.changes(for: refreshed, userID: userID, pending: pending, now: now)
        #expect(!changes.remove.contains(slow.identifier))

        // A later authoritative empty response (including older servers) must clear the saved feed.
        await transport.recover()
        await store.load(using: session, around: now)
        let recovered = try #require(store.schedule)
        #expect(store.subscriptionIssue == nil)
        #expect(recovered.studyEntries == latest.studyEntries)
        let cleared = CalendarReminderPlanner.changes(for: recovered, userID: userID, pending: pending, now: now)
        #expect(cleared.remove.contains(slow.identifier))
        await cache.clear()
    }

    @Test("An upcoming subscription survives a distant page, relaunch and failed return refresh")
    @MainActor
    func subscriptionRecoveryAcrossPages() async throws {
        let now = Date()
        let distant = now.addingTimeInterval(90 * 86400)
        let category = NativeHomeCalendarCategory(
            id: "feed", name: "Course", color: "#123456", presetKey: nil, icsSubscriptionUrl: "https://example.test/ics"
        )
        let item = entry(id: "icsfeed:feed:1:0", start: now.addingTimeInterval(3600),
                         end: now.addingTimeInterval(7200), categoryID: "feed")
        func page(at day: Date, entries: [NativeHomeStudyEntry] = []) -> NativeHomeSchedule {
            NativeHomeSchedule(
                window: .init(start: day.addingTimeInterval(-86400).ISO8601Format(),
                              end: day.addingTimeInterval(86400).ISO8601Format(), timeZone: "Europe/Berlin"),
                classBlocks: [], studyEntries: entries, companionOptions: [], initialCalendarCategories: [category]
            )
        }
        let transport = HomeSubscriptionTransport(primary: page(at: distant), partial: nil)
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .homeStartupTest
        )
        session.installUITestingSession()
        let userID = try #require(session.currentUser?.id)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("home-ics-page-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: file)
        let range = DateInterval(start: now.addingTimeInterval(-86400), end: now.addingTimeInterval(86400))
        await cache.save(schedule: page(at: now, entries: [item]), window: range, userID: userID, savedAt: now)
        // The old cache format has no upcomingSubscriptions field.
        let original = try Data(contentsOf: file)
        #expect(!String(decoding: original, as: UTF8.self).contains("upcomingSubscriptions"))
        let store = HomeScheduleStore(cache: cache, reminders: nil)
        await store.load(using: session, around: distant)
        #expect(store.schedule?.studyEntries.isEmpty == true)
        let saved = await cache.load(for: userID)
        #expect(saved?.upcomingSubscriptions == [item])
        #expect(await cache.load(for: "different-account") == nil)

        await transport.setPage(page(at: now))
        let restarted = HomeScheduleStore(cache: cache, reminders: nil)
        await restarted.load(using: session, around: now)
        #expect(restarted.subscriptionIssue != nil)
        #expect(restarted.schedule?.studyEntries == [item])
        await transport.recover()
        await restarted.load(using: session, around: now)
        #expect(restarted.schedule?.studyEntries.isEmpty == true)
        let cleared = await cache.load(for: userID)
        #expect(cleared?.upcomingSubscriptions == nil)
        await cache.clear()
    }

    @Test("Subscription overflow is bounded and unsubscribing or changing the URL removes distant reminders")
    func subscriptionReminderCleanup() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-07-12T10:00:00Z"))
        let distant = now.addingTimeInterval(90 * 86400)
        let range = DateInterval(start: distant, duration: 86400)
        let feed = NativeHomeCalendarCategory(
            id: "feed", name: "Course", color: "#123456", presetKey: nil, icsSubscriptionUrl: "https://example.test/ics"
        )
        let changed = NativeHomeCalendarCategory(
            id: feed.id, name: feed.name, color: feed.color, presetKey: nil, icsSubscriptionUrl: "https://example.test/other"
        )
        func page(_ categories: [NativeHomeCalendarCategory], entries: [NativeHomeStudyEntry] = []) -> NativeHomeSchedule {
            NativeHomeSchedule(
                window: .init(start: range.start.ISO8601Format(), end: range.end.ISO8601Format(), timeZone: "Europe/Berlin"),
                classBlocks: [], studyEntries: entries, companionOptions: [], initialCalendarCategories: categories
            )
        }
        let subscriptions = (1...55).map { hour -> NativeHomeStudyEntry in
            let start = now.addingTimeInterval(Double(hour) * 3600)
            return entry(id: "icsfeed:feed:\(hour):0", start: start, end: start.addingTimeInterval(1200), categoryID: "feed")
        }
        let previous = page([feed], entries: Array(subscriptions.reversed()))
        let retained = page([feed]).savedSubscriptionEntries(from: previous, failedIDs: [], in: range, now: now)
        #expect(retained.visible.isEmpty)
        #expect(retained.upcoming == Array(subscriptions.prefix(CalendarReminderPlanner.maximumPendingCount)))
        let personal = entry(id: "personal", start: now.addingTimeInterval(3600), end: now.addingTimeInterval(7200))
        let reminders = CalendarReminderPlanner.candidates(
            for: page([feed], entries: [subscriptions[0], personal]), userID: "current", now: now
        )
        let subscription = try #require(reminders.first { $0.title == subscriptions[0].id })
        let personalID = try #require(reminders.first { $0.title == personal.id }?.identifier)
        let pending = Dictionary(uniqueKeysWithValues: reminders.map { ($0.identifier, $0.fireDate) })
        for next in [page([]), page([changed])] {
            let saved = next.savedSubscriptionEntries(from: previous, failedIDs: [feed.id], in: range, now: now)
            #expect(saved.upcoming.isEmpty)
            let changes = CalendarReminderPlanner.changes(for: next, userID: "current", pending: pending, now: now)
            #expect(changes.remove == [subscription.identifier])
            #expect(!changes.remove.contains(personalID))
        }
    }

    @Test("Paging a dense feed keeps pending reminders by fire time, including before all-day reminders")
    func subscriptionPagingUsesReminderOrder() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-07-12T10:00:00Z"))
        let range = DateInterval(start: now.addingTimeInterval(90 * 86400), duration: 86400)
        let page = NativeHomeSchedule(
            window: .init(start: range.start.ISO8601Format(), end: range.end.ISO8601Format(), timeZone: "Europe/Berlin"),
            classBlocks: [], studyEntries: [], companionOptions: [],
            initialCalendarCategories: [
                .init(id: "feed", name: "Course", color: "#123456", presetKey: nil, icsSubscriptionUrl: "https://example.test/ics")
            ]
        )
        func subscription(_ id: String, _ start: Date, duration: TimeInterval = 1800) -> NativeHomeStudyEntry {
            entry(id: "icsfeed:feed:\(id):0", start: start, end: start.addingTimeInterval(duration), categoryID: "feed")
        }
        let count = CalendarReminderPlanner.maximumPendingCount
        let upcoming = (1..<count).map { subscription(String($0), now.addingTimeInterval(Double($0) * 3600)) }
        let ongoing = subscription("started", now.addingTimeInterval(-900))
        let later = subscription("last", now.addingTimeInterval(48 * 3600))
        let midnight = try #require(ISO8601DateFormatter().date(from: "2026-07-15T00:00:00+02:00"))
        let early = subscription("lecture", midnight.addingTimeInterval(8 * 3600))
        let holiday = subscription("holiday", midnight, duration: 86400)
        for extra in [[ongoing, later], [holiday, early]] {
            let previous = page.mergingSubscriptionEntries(upcoming + extra)
            let planned = CalendarReminderPlanner.candidates(for: previous, userID: "current", now: now)
            let pending = Dictionary(uniqueKeysWithValues: planned.map { ($0.identifier, $0.fireDate) })
            let retained = page.savedSubscriptionEntries(from: previous, failedIDs: [], in: range, now: now)
            let changes = CalendarReminderPlanner.changes(
                for: page.mergingSubscriptionEntries(retained.upcoming), userID: "current", pending: pending, now: now
            )
            #expect(planned.count == count)
            #expect(retained.upcoming.count == count)
            #expect(changes.remove.isEmpty)
            #expect(changes.add == planned)
        }
    }

    @Test("Merges synthetic subscription entries and marks them read-only")
    func subscriptionEntries() throws {
        let calendar = Calendar.sideSeatBerlin
        let day = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 7, day: 17, hour: 10))
        )
        let end = try #require(calendar.date(byAdding: .hour, value: 1, to: day))
        let base = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [],
            studyEntries: [],
            companionOptions: [],
            initialCalendarCategories: []
        )
        let subscription = NativeHomeStudyEntry(
            id: "icsfeed:calendar-1:1:0",
            title: "Subscribed lecture",
            location: "Online",
            withLabel: nil,
            note: nil,
            repeatRule: "NONE",
            repeatUntilISO: nil,
            eventParticipants: [],
            startISO: day.ISO8601Format(),
            endISO: end.ISO8601Format(),
            categoryId: "calendar-1",
            categoryColor: "#16A34A",
            categoryName: "External",
            discoverActivityId: nil
        )
        let untrustedStoredEntry = NativeHomeStudyEntry(
            id: "database-event",
            title: "Must not be merged",
            location: nil,
            withLabel: nil,
            note: nil,
            repeatRule: "NONE",
            repeatUntilISO: nil,
            eventParticipants: [],
            startISO: day.ISO8601Format(),
            endISO: end.ISO8601Format(),
            categoryId: nil,
            categoryColor: nil,
            categoryName: nil,
            discoverActivityId: nil
        )

        let merged = base.mergingSubscriptionEntries([subscription, untrustedStoredEntry])
        let items = merged.items(on: day, calendar: calendar)

        #expect(merged.studyEntries.map(\.id) == [subscription.id])
        #expect(items.count == 1)
        #expect(items.first?.source == .subscription)
    }

    @Test("Preserves participant metadata without upgrading ordinary events to Plans")
    func socialContext() throws {
        let calendar = Calendar.sideSeatBerlin
        let start = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 3, hour: 17))
        )
        let end = try #require(calendar.date(byAdding: .hour, value: 1, to: start))
        let shared = entry(
            id: "shared",
            start: start,
            end: end,
            withLabel: "Mina",
            participants: [NativeHomeEventParticipant(userId: "mina", name: "Mina")]
        )
        let plan = entry(
            id: "plan",
            start: start,
            end: end,
            participants: [NativeHomeEventParticipant(userId: "mina", name: "Mina")],
            discoverActivityID: "activity-1"
        )
        let schedule = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [],
            studyEntries: [shared, plan],
            companionOptions: [],
            initialCalendarCategories: []
        )

        let items = schedule.items(on: start, calendar: calendar)
        let sharedItem = try #require(items.first { $0.id == "shared" })
        let planItem = try #require(items.first { $0.id == "plan" })

        #expect(sharedItem.context == .personal)
        #expect(sharedItem.participantNames == ["Mina"])
        #expect(planItem.context == .publicPlan)
        #expect(planItem.discoverActivityID == "activity-1")
    }

    @Test("Preserves event metadata required by the read-only detail")
    func eventDetailMetadata() throws {
        let calendar = Calendar.sideSeatBerlin
        let start = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 9, day: 7, hour: 9))
        )
        let end = try #require(calendar.date(byAdding: .minute, value: 90, to: start))
        let repeatUntil = try #require(calendar.date(byAdding: .month, value: 2, to: start))
        let schedule = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [],
            studyEntries: [
                NativeHomeStudyEntry(
                    id: "weekly-study",
                    title: "Weekly study",
                    location: "Library",
                    withLabel: nil,
                    note: "Review chapter four",
                    repeatRule: "WEEKLY",
                    repeatUntilISO: repeatUntil.ISO8601Format(),
                    eventParticipants: [],
                    startISO: start.ISO8601Format(),
                    endISO: end.ISO8601Format(),
                    categoryId: "study",
                    categoryColor: "#7C3AED",
                    categoryName: "Study",
                    discoverActivityId: nil
                )
            ],
            companionOptions: [],
            initialCalendarCategories: []
        )

        let item = try #require(schedule.items(on: start, calendar: calendar).first)

        #expect(item.note == "Review chapter four")
        #expect(item.categoryName == "Study")
        #expect(item.repeatRule == "WEEKLY")
        #expect(item.repeatUntil == repeatUntil)
    }

    @Test("Builds a sparse 14-day agenda and keeps cross-day continuations")
    func multiDayAgenda() throws {
        let calendar = Calendar.sideSeatBerlin
        let start = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 3, hour: 12))
        )
        let lateStart = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 3, hour: 23, minute: 30))
        )
        let lateEnd = try #require(calendar.date(byAdding: .hour, value: 2, to: lateStart))
        let dayThree = try #require(calendar.date(byAdding: .day, value: 3, to: start))
        let dayThreeEnd = try #require(calendar.date(byAdding: .hour, value: 1, to: dayThree))
        let outside = try #require(calendar.date(byAdding: .day, value: 14, to: start))
        let outsideEnd = try #require(calendar.date(byAdding: .hour, value: 1, to: outside))
        let schedule = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [],
            studyEntries: [
                entry(id: "late", start: lateStart, end: lateEnd),
                entry(id: "day-three", start: dayThree, end: dayThreeEnd),
                entry(id: "outside", start: outside, end: outsideEnd),
            ],
            companionOptions: [],
            initialCalendarCategories: []
        )

        let sections = schedule.agendaSections(startingAt: start, calendar: calendar)

        #expect(sections.count == 3)
        #expect(sections[0].items.map(\.id) == ["late"])
        #expect(sections[1].items.map(\.id) == ["late"])
        #expect(sections[2].items.map(\.id) == ["day-three"])
        #expect(!sections.flatMap(\.items).contains(where: { $0.id == "outside" }))
    }

    @Test("Plans local event and course reminders 15 minutes before start")
    func calendarReminderPlanning() throws {
        let calendar = Calendar.sideSeatBerlin
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 5, hour: 8))
        )
        let eventStart = try #require(calendar.date(byAdding: .hour, value: 2, to: now))
        let eventEnd = try #require(calendar.date(byAdding: .hour, value: 1, to: eventStart))
        let schedule = NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [
                NativeHomeClassBlock(
                    courseId: "course-1",
                    courseName: "Algorithms",
                    courseCode: "IN0001",
                    weekday: "WED",
                    startMinute: 11 * 60,
                    endMinute: 12 * 60,
                    location: "Room 1",
                    categoryColor: nil
                )
            ],
            studyEntries: [
                entry(id: "event-1", start: eventStart, end: eventEnd)
            ],
            companionOptions: [],
            initialCalendarCategories: []
        )

        let reminders = CalendarReminderPlanner.candidates(
            for: schedule,
            userID: "current",
            now: now,
            calendar: calendar
        )
        let eventReminder = try #require(reminders.first { $0.title == "event-1" })
        let courseReminder = try #require(reminders.first { $0.title == "IN0001 · Algorithms" })

        #expect(eventReminder.fireDate == eventStart.addingTimeInterval(-15 * 60))
        #expect(courseReminder.location == "Room 1")
        #expect(reminders.allSatisfy {
            $0.identifier.hasPrefix(CalendarReminderPlanner.notificationPrefix)
        })
    }

    @Test("Drops elapsed reminders, keeps nearest entries, and replaces identifiers after a move")
    func calendarReminderReconciliationInputs() throws {
        let calendar = Calendar.sideSeatBerlin
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 5, hour: 8))
        )
        let pastStart = try #require(calendar.date(byAdding: .minute, value: 10, to: now))
        let firstStart = try #require(calendar.date(byAdding: .hour, value: 1, to: now))
        let secondStart = try #require(calendar.date(byAdding: .hour, value: 2, to: now))
        let movedStart = try #require(calendar.date(byAdding: .minute, value: 30, to: secondStart))
        let schedule = reminderSchedule(
            entries: [
                entry(id: "past", start: pastStart, end: pastStart.addingTimeInterval(3_600)),
                entry(id: "first", start: firstStart, end: firstStart.addingTimeInterval(3_600)),
                entry(id: "second", start: secondStart, end: secondStart.addingTimeInterval(3_600)),
            ]
        )

        let limited = CalendarReminderPlanner.candidates(
            for: schedule,
            userID: "current",
            now: now,
            calendar: calendar,
            limit: 1
        )
        let originalSecond = try #require(
            CalendarReminderPlanner.candidates(for: schedule, userID: "current", now: now, calendar: calendar)
                .first { $0.title == "second" }
        )
        let moved = reminderSchedule(
            entries: [entry(id: "second", start: movedStart, end: movedStart.addingTimeInterval(3_600))]
        )
        let movedSecond = try #require(
            CalendarReminderPlanner.candidates(for: moved, userID: "current", now: now, calendar: calendar).first
        )

        #expect(limited.map(\.title) == ["first"])
        #expect(!limited.contains { $0.title == "past" })
        #expect(originalSecond.identifier != movedSecond.identifier)
    }

    @Test("Schedules all-day events at nine on their Berlin calendar day")
    func allDayReminderPlanning() throws {
        let calendar = Calendar.sideSeatBerlin
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 10, day: 24, hour: 12))
        )
        let start = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 10, day: 25))
        )
        let end = try #require(calendar.date(byAdding: .day, value: 2, to: start))
        let schedule = reminderSchedule(entries: [entry(id: "reading-week", start: start, end: end)])

        let reminder = try #require(
            CalendarReminderPlanner.candidates(
                for: schedule,
                userID: "current",
                now: now,
                calendar: calendar
            ).first
        )
        let expected = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 10, day: 25, hour: 9))
        )

        #expect(reminder.fireDate == expected)
        #expect(reminder.isAllDay)
    }

    @Test("Offline startup restores the saved schedule without a home API request")
    @MainActor
    func offlineStartupUsesSavedSchedule() async throws {
        let focus = Date(timeIntervalSince1970: 1_786_000_000)
        let fixture = NativeHomeSchedule.uiTestingFixture(now: focus)
        let fileURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("sideseat-home-startup-\(UUID().uuidString).json")
        let cache = HomeScheduleCache(fileURL: fileURL)
        let window = DateInterval(
            start: focus.addingTimeInterval(-14 * 86_400),
            end: focus.addingTimeInterval(45 * 86_400)
        )
        await cache.save(
            schedule: fixture,
            window: window,
            userID: "cached-home-user",
            savedAt: focus
        )
        let credentials = HomeStartupCredentialStore(
            token: "cached-refresh",
            user: .homeStartupTest
        )
        let transport = HomeStartupOfflineTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .homeStartupTest, transport: transport),
            credentialStore: credentials,
            device: .homeStartupTest
        )
        await session.restoreSession()
        let store = HomeScheduleStore(cache: cache, reminders: nil)

        await store.load(using: session, around: focus)

        #expect(store.schedule?.studyEntries.map(\.id) == fixture.studyEntries.map(\.id))
        #expect(!store.isLoading)
        #expect(store.subscriptionIssue != nil)
        #expect(await transport.homeRequestCount == 0)
        await cache.clear()
    }

    @Test("Month grid uses six Monday-first weeks")
    func monthGridUsesMondayFirstSixWeekWindow() throws {
        let calendar = Calendar.sideSeatBerlin
        let august = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 22))
        )

        let days = HomeMonthGrid.visibleDays(containing: august, calendar: calendar)
        let first = try #require(days.first)
        let last = try #require(days.last)

        #expect(days.count == 42)
        #expect(calendar.component(.weekday, from: first) == calendar.firstWeekday)
        #expect(calendar.dateComponents([.year, .month, .day], from: first) == DateComponents(year: 2026, month: 7, day: 27))
        #expect(calendar.dateComponents([.year, .month, .day], from: last) == DateComponents(year: 2026, month: 9, day: 6))
        #expect(HomeMonthGrid.daysInMonth(containing: august, calendar: calendar).count == 31)
    }

    @Test("Month paging clamps the selected day")
    func monthPagingClampsSelectedDay() throws {
        let calendar = Calendar.sideSeatBerlin
        let january31 = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 1, day: 31))
        )
        let february = HomeMonthGrid.shiftedSelection(january31, by: 1, calendar: calendar)

        #expect(
            calendar.dateComponents([.year, .month, .day], from: february)
                == DateComponents(year: 2026, month: 2, day: 28)
        )
    }

    @Test("Calendar event markers summarize overflow after three events")
    func calendarEventMarkersSummarizeOverflow() {
        #expect(CalendarEventMarkerLayout.visibleDotCount(for: 0) == 0)
        #expect(CalendarEventMarkerLayout.visibleDotCount(for: 1) == 1)
        #expect(CalendarEventMarkerLayout.visibleDotCount(for: 3) == 3)
        #expect(CalendarEventMarkerLayout.overflowCount(for: 3) == nil)
        #expect(CalendarEventMarkerLayout.visibleDotCount(for: 4) == 2)
        #expect(CalendarEventMarkerLayout.overflowCount(for: 4) == 2)
        #expect(CalendarEventMarkerLayout.visibleDotCount(for: 5) == 2)
        #expect(CalendarEventMarkerLayout.overflowCount(for: 5) == 3)
    }

    private func reminderSchedule(entries: [NativeHomeStudyEntry]) -> NativeHomeSchedule {
        NativeHomeSchedule(
            window: NativeHomeScheduleWindow(start: "", end: "", timeZone: "Europe/Berlin"),
            classBlocks: [],
            studyEntries: entries,
            companionOptions: [],
            initialCalendarCategories: []
        )
    }

    private func entry(
        id: String,
        start: Date,
        end: Date,
        withLabel: String? = nil,
        participants: [NativeHomeEventParticipant] = [],
        discoverActivityID: String? = nil,
        categoryID: String? = nil
    ) -> NativeHomeStudyEntry {
        NativeHomeStudyEntry(
            id: id,
            title: id,
            location: nil,
            withLabel: withLabel,
            note: nil,
            repeatRule: "NONE",
            repeatUntilISO: nil,
            eventParticipants: participants,
            startISO: start.ISO8601Format(),
            endISO: end.ISO8601Format(),
            categoryId: categoryID,
            categoryColor: nil,
            categoryName: nil,
            discoverActivityId: discoverActivityID
        )
    }
}

private actor HomeSubscriptionTransport: APITransport {
    private var primary: NativeHomeSchedule
    let partial: NativeHomeStudyEntry?
    private var recovered = false

    init(primary: NativeHomeSchedule, partial: NativeHomeStudyEntry?) {
        self.primary = primary
        self.partial = partial
    }

    func recover() { recovered = true }
    func setPage(_ page: NativeHomeSchedule) { primary = page }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                             headerFields: ["Content-Type": "application/json"])
        else { throw URLError(.badURL) }
        let data: Data
        switch url.path {
        case "/api/v1/home/schedule":
            data = try JSONEncoder().encode(primary)
        case "/api/v1/home/schedule/ics-subscriptions":
            if recovered {
                data = Data(#"{"studyEntries":[]}"#.utf8)
            } else if let partial {
                let entries = try JSONEncoder().encode([partial])
                data = Data(#"{"failedCategoryIds":["slow","changed"],"studyEntries":"#.utf8) + entries + Data("}".utf8)
            } else {
                throw URLError(.timedOut)
            }
        default:
            throw URLError(.badURL)
        }
        return (Data(#"{"data":"#.utf8) + data + Data("}".utf8), response)
    }
}

private actor HomePagingTransport: APITransport {
    private(set) var count = 0
    private var gate: CheckedContinuation<Void, Never>?

    func waitForSecondRequest() async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while gate == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func release() {
        gate?.resume()
        gate = nil
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if let url = request.url, url.path == "/api/v1/auth/login",
           let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                          headerFields: ["Content-Type": "application/json"]) {
            let user = try JSONEncoder().encode(CurrentUser.homeStartupTest)
            let tokens = #","tokens":{"accessToken":"fake","accessExpiresIn":900,"refreshToken":"fake","refreshExpiresAt":"2027-01-01T00:00:00Z"}}}"#
            return (Data(#"{"data":{"user":"#.utf8) + user + Data(tokens.utf8), response)
        }
        guard let url = request.url, url.path == "/api/v1/home/schedule",
              let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let start = query.first(where: { $0.name == "windowStart" })?.value,
              let end = query.first(where: { $0.name == "windowEnd" })?.value,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                             headerFields: ["Content-Type": "application/json"])
        else { throw URLError(.badURL) }
        count += 1
        if count == 2 { await withCheckedContinuation { gate = $0 } }
        try Task.checkCancellation()
        let body = #"{"data":{"window":{"start":"\#(start)","end":"\#(end)","timeZone":"Europe/Berlin"},"classBlocks":[],"studyEntries":[],"companionOptions":[],"initialCalendarCategories":[]}}"#
        return (Data(body.utf8), response)
    }
}

private actor HomeStartupCredentialStore: CredentialStore {
    private var token: String?
    private var user: CurrentUser?

    init(token: String?, user: CurrentUser?) {
        self.token = token
        self.user = user
    }

    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func cachedUser() async throws -> CurrentUser? { user }
    func saveCachedUser(_ user: CurrentUser) async throws { self.user = user }
    func clear() {
        token = nil
        user = nil
    }
}

private actor HomeStartupOfflineTransport: APITransport {
    private(set) var homeRequestCount = 0

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if request.url?.path.contains("/api/v1/home/") == true {
            homeRequestCount += 1
        }
        throw URLError(.notConnectedToInternet)
    }
}

private extension AppEnvironment {
    static let homeStartupTest = AppEnvironment(
        deployment: .development,
        apiBaseURL: URL(string: "https://api.sideseat.test")!,
        bundleIdentifier: "app.sideseat.mobile.home-startup-tests",
        appVersion: "1.0.0",
        buildNumber: "1"
    )
}

private extension NativeDevice {
    static let homeStartupTest = NativeDevice(
        id: "home-device",
        name: "Test iPhone",
        appVersion: "1.0.0",
        platformVersion: "26.5"
    )
}

private extension CurrentUser {
    static let homeStartupTest = CurrentUser(
        id: "cached-home-user",
        username: "cached_home_user",
        nickname: "Cached Student",
        email: nil,
        phone: nil,
        avatarUrl: nil,
        tagline: nil,
        school: "TUM",
        studentStatus: "CURRENT_STUDENT",
        degreeLevel: nil,
        major: nil,
        semester: nil,
        graduationYear: nil,
        gender: "UNSPECIFIED",
        onboardingComplete: true,
        isGuest: false,
        verifiedStudent: true,
        studentVerificationStatus: "VERIFIED",
        usernameUpdatedAt: nil,
        productTutorialDismissedAt: "2026-01-01T00:00:00.000Z",
        locale: "en"
    )
}
