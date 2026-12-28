import Foundation
import Testing
@testable import SideSeat

@Suite("Wall clock choices")
struct WallClockTests {
    private let berlin = TimeZone(identifier: "Europe/Berlin")!
    private func date(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }

    @Test("The missing hour cannot produce a write and an ordinary edit recovers")
    func gap() {
        var clock = WallClockChoice()
        let old = date("2027-03-28T00:30:00Z")
        let gap = date("2027-03-28T02:30:00Z")
        #expect(clock.edit(gap, zone: berlin) == nil)
        #expect(clock.display(old, zone: berlin) == gap)
        #expect(clock.needsChoice(old, zone: berlin))
        let actual = clock.edit(date("2027-03-28T03:30:00Z"), zone: berlin)
        #expect(actual == date("2027-03-28T01:30:00Z"))
        #expect(clock.pending == nil)
    }

    @Test("Neither repeated hour is chosen implicitly for new input")
    func repeatedHour() {
        let local = date("2027-10-31T02:30:00Z")
        let first = date("2027-10-31T00:30:00Z")
        let last = date("2027-10-31T01:30:00Z")
        #expect(WallClock.instants(local, in: berlin) == [first, last])
        #expect(WallClock.offset(first, in: berlin) == "UTC+02:00")
        #expect(WallClock.offset(last, in: berlin) == "UTC+01:00")
        let format = DateFormatter()
        format.timeZone = berlin
        format.dateFormat = "HH:mm"
        #expect(WallClock.label(first, using: format) == "02:30 (UTC+02:00)")
        #expect(WallClock.label(last, using: format) == "02:30 (UTC+01:00)")
        #expect(WallClock.label(last.addingTimeInterval(3600), using: format) == "03:30")
        var state = WallClockRange()
        #expect(state.start.edit(local, zone: berlin) == nil)
        #expect(state.needsChoice(first, last, in: berlin))
        state.start.confirm(first)
        #expect(state.needsChoice(first, last, in: berlin))
        state.end.confirm(last)
        #expect(!state.needsChoice(first, last, in: berlin))
        #expect(state.start.edit(local.addingTimeInterval(300), zone: berlin) == nil)
        #expect(state.needsChoice(first, last, in: berlin))
    }

    @Test("Preserve the second occurrence and imported precision on an unrelated edit")
    func preserveOriginal() {
        let text = "2027-10-31T01:30:31.123Z"
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let last = parser.date(from: text)!
        let state = WallClockChoice(existing: last)
        #expect(!state.needsChoice(last, zone: berlin))
        #expect(WallClock.instants(state.display(last, zone: berlin), in: berlin).last == last)
        #expect(CalendarEventTiming.editTimestamp(last, original: text) == text)
    }

    @Test("Switching an occurrence retains both ordinary and already chosen endpoints")
    func keepEndWhenChoosingStart() {
        let first = date("2027-10-31T00:15:00Z")
        let second = date("2027-10-31T01:15:00Z")
        for end in [date("2027-10-31T02:15:00Z"), date("2027-10-31T01:30:00Z"),
                    date("2027-10-31T00:30:00Z")] {
            #expect(CalendarEventTiming.endPreservingDuration(oldStart: first, newStart: second, end: end) == end)
            #expect(CalendarEventTiming.endPreservingDuration(oldStart: second, newStart: first, end: end) == end)
        }
    }

    @Test("Offset-only edits retain imported fractions through the picker and payload")
    func keepImportedMilliseconds() {
        let first = date("2027-10-31T00:10:00Z").addingTimeInterval(0.813)
        let second = first.addingTimeInterval(3600)
        let end = second.addingTimeInterval(3600)
        let newStart = CalendarEventTiming.selectedTime(second, replacing: first, snapToGrid: true)
        #expect(newStart == second)
        #expect(CalendarEventTiming.endPreservingDuration(oldStart: first, newStart: newStart, end: end) == end)
        #expect(CalendarEventTiming.selectedTime(first, replacing: second, snapToGrid: true) == first)
        #expect(CalendarEventTiming.editTimestamp(newStart, original: "2027-10-31T00:10:00.813Z")
            == "2027-10-31T01:10:00.813Z")
        let moved = second.addingTimeInterval(60)
        #expect(CalendarEventTiming.selectedTime(moved, replacing: first, snapToGrid: true)
            == date("2027-10-31T01:10:00Z"))
        #expect(CalendarEventTiming.selectedTime(moved, replacing: first, snapToGrid: false) == moved)
    }

    @Test("Half-hour changes, negative offsets and a skipped date")
    func otherZones() {
        let lordHowe = TimeZone(identifier: "Australia/Lord_Howe")!
        let options = WallClock.instants(date("2027-04-04T01:45:00Z"), in: lordHowe)
        #expect(options.count == 2)
        #expect(options.last?.timeIntervalSince(options.first ?? .distantPast) == 1800)
        let ny = TimeZone(identifier: "America/New_York")!
        #expect(WallClock.instants(date("2027-03-14T02:17:00Z"), in: ny).isEmpty)
        #expect(WallClock.instants(date("2027-11-07T01:17:00Z"), in: ny).count == 2)
        let apia = TimeZone(identifier: "Pacific/Apia")!
        #expect(WallClock.instants(date("2011-12-30T12:00:00Z"), in: apia).isEmpty)
    }

    @Test("Smart previews require review of ambiguous times, not ordinary ones")
    func preview() {
        var draft = NativeCalendarNaturalDraft(
            title: "Berlin", location: "", note: "", startAt: "2027-10-31T00:30:00Z",
            endAt: "2027-10-31T03:30:00Z", repeatRule: "NONE", repeatUntil: "", categoryId: nil)
        #expect(draft.needsClockReview)
        draft.confirmedClock = true
        #expect(!draft.needsClockReview)
        draft.confirmedClock = false
        draft.startAt = "2027-10-31T02:11:23.456Z"
        #expect(!draft.needsClockReview)
    }
}
