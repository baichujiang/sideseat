import Foundation
import Testing
@testable import SideSeat

@Suite("Shared plan presentation preserves separate contracts")
struct PlanPresentationTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func chat(status: String = "PENDING", receiver: String = "me", hours: Double = 2,
                      reschedule: Bool = false) -> NativePlanRequest {
        let start = now.addingTimeInterval(hours * 3600)
        return NativePlanRequest(id: "revision", connectionId: "conversation",
            commitmentId: reschedule ? "commitment" : nil, status: status,
            planType: "STUDY", title: "Study", location: "Library", message: nil,
            startTime: start.ISO8601Format(), endTime: start.addingTimeInterval(3600).ISO8601Format(),
            proposer: .init(id: receiver == "me" ? "peer" : "me", username: "host", nickname: nil, avatarUrl: nil),
            receiver: .init(id: receiver, username: receiver, nickname: nil, avatarUrl: nil),
            counterOfId: reschedule ? "previous" : nil, availabilityShareId: nil, scheduleShareLinkId: nil,
            createdAt: now.ISO8601Format(), updatedAt: now.ISO8601Format())
    }

    private func manual(_ phase: String = "INVITING", owner: Bool = false,
                        reply: String? = "INVITED", included: Bool = true,
                        fixed: Bool = false, occupied: Int = 1, end: Date? = nil) -> PlanPresentation {
        .manual(phase: phase, isOwner: owner, didRespond: true, respondedCount: 2,
                myStatus: reply, isIncluded: included, fixed: fixed, occupied: occupied, target: 2,
                start: now.addingTimeInterval(3600), end: end ?? now.addingTimeInterval(7200), now: now)
    }

    @Test("The same pending invitation has the same status and next step across plan types")
    func pendingEquivalence() {
        let bilateral = PlanPresentation.conversation(chat(), viewerID: "me", now: now)
        #expect(bilateral.status == manual().status)
        #expect(bilateral.nextStep == manual().nextStep)
        #expect(bilateral.nextStep == .confirm)
    }

    @Test("The sender, accepting participant, declined participant and excluded participant see different tasks")
    func roles() {
        #expect(manual(owner: true).nextStep == .publishPlan)
        #expect(manual(owner: true).nextStep.needsYou)
        #expect(manual(owner: true, fixed: true).nextStep == .publishPlan)
        #expect(manual(reply: "ACCEPTED").nextStep == .waitForReplies)
        #expect(manual(reply: "DECLINED", included: false).nextStep == .declined)
        #expect(manual(reply: nil, included: false).nextStep == .notIncluded)
        #expect(!manual(reply: "DECLINED").nextStep.needsYou)
        #expect(PlanPresentation.conversation(chat(receiver: "peer"), viewerID: "me", now: now).nextStep == .waitForReplies)
    }

    @Test("An open invitation offers explicit confirmation, while unselected collection respondents cannot join")
    func fixedAndRosterRemainDistinct() {
        #expect(manual(reply: nil, included: false, fixed: true).nextStep == .confirm)
        #expect(manual(reply: nil, included: false).nextStep == .notIncluded)
    }

    @Test("Reserved invitation places control open-link guidance before and after publication")
    func openLinkCapacityGuidance() {
        for phase in ["INVITING", "CONFIRMED"] {
            for status: String? in [nil, "SHARED", "DECLINED"] {
                let full = manual(phase, reply: status, included: false, fixed: true, occupied: 2)
                #expect(full.nextStep == .notIncluded && !full.nextStep.needsYou)
                #expect(full.detail == AppLocalization.string("This plan is full. Contact the organizer."))
                #expect(full.cardStatusTitle != AppLocalization.string("Your confirmation needed"))
                #expect(manual(phase, reply: status, included: false, fixed: true, occupied: 1).nextStep == .confirm)
            }
            #expect(manual(phase, reply: "INVITED", fixed: true, occupied: 2).nextStep == .confirm)
            #expect(manual(phase, reply: "ACCEPTED", fixed: true, occupied: 2).nextStep
                == (phase == "INVITING" ? .waitForReplies : .viewCalendar))
            #expect(manual(phase, owner: true, fixed: true, occupied: 2).nextStep
                == (phase == "INVITING" ? .publishPlan : .viewCalendar))
            #expect(manual(phase, reply: "DECLINED", included: false, occupied: 1).nextStep == .declined)
            #expect(manual(phase, reply: nil, included: false, occupied: 1).nextStep == .notIncluded)
        }
    }

    @Test("Overview capacity uses selected invitations even when only the organizer has accepted")
    func overviewReservedCapacity() throws {
        for phase in ["INVITING", "CONFIRMED"] {
            for occupied in [1, 2] {
                let payload: [String: Any] = [
                    "token": "plan", "title": "Dinner", "timeZone": "Europe/Berlin", "dates": [],
                    "updatedAt": now.ISO8601Format(), "shareUrl": "https://www.sideseat.de/time-polls/plan",
                    "phase": phase, "planningMode": "FIXED", "expectedCount": 2,
                    "acceptedCount": 1, "invitedCount": occupied, "isOwner": false, "isIncluded": false,
                    "chosenStart": now.addingTimeInterval(3600).ISO8601Format(),
                    "chosenEnd": now.addingTimeInterval(7200).ISO8601Format(),
                ]
                let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
                let item = try decoder.decode(NativeTimePollList.Item.self, from: JSONSerialization.data(withJSONObject: payload))
                #expect(item.presentation(at: now).nextStep == (occupied == 2 ? .notIncluded : .confirm))
            }
        }
    }

    @Test("Only confirmed participants get Calendar guidance; elapsed time never creates attendance feedback for manual plans")
    func calendarAndFeedbackBoundary() {
        #expect(manual("CONFIRMED", reply: "ACCEPTED").nextStep == .viewCalendar)
        #expect(manual("CONFIRMED", reply: nil, included: false).nextStep == .notIncluded)
        let ended = manual("CONFIRMED", end: now.addingTimeInterval(-1))
        #expect(ended.status == .ended && ended.nextStep == .viewPlan)
        let bilateral = PlanPresentation.conversation(chat(status: "ACCEPTED", hours: -3), viewerID: "me", now: now)
        #expect(bilateral.status == .ended && bilateral.nextStep == .recordOutcome)
    }

    @Test("Published plans distinguish accepted, pending, declined, and link participants")
    func publishedAttendance() {
        #expect(manual("CONFIRMED", owner: true).nextStep == .viewCalendar)
        #expect(manual("CONFIRMED", reply: "INVITED").nextStep == .confirm)
        #expect(manual("CONFIRMED", reply: "DECLINED").nextStep == .declined)
        #expect(manual("CONFIRMED", reply: nil, included: false, fixed: true).nextStep == .confirm)
        #expect(manual("CONFIRMED", reply: "ACCEPTED").nextStep == .viewCalendar)
    }

    @Test("Rescheduling retains the existing confirmed-time rule and never changes the persisted invitation")
    func rescheduleKeepsContract() {
        let proposal = chat(reschedule: true)
        let display = PlanPresentation.conversation(proposal, viewerID: "me", now: now)
        #expect(display.status == .awaitingConfirmation && display.nextStep == .confirm)
        #expect(display.detail == AppLocalization.string("The confirmed Plan stays unchanged until this new time is accepted."))
        #expect(proposal.status == "PENDING" && proposal.counterOfId == "previous")
    }

    @Test("Expired, cancelled and superseded plans never request confirmation")
    func terminalStates() {
        for phase in ["EXPIRED", "CANCELLED"] { #expect(!manual(phase).nextStep.needsYou) }
        for status in ["EXPIRED", "CANCELED", "DECLINED", "COUNTER_PROPOSED", "INVALIDATED"] {
            #expect(!PlanPresentation.conversation(chat(status: status), viewerID: "me", now: now).nextStep.needsYou)
        }
        #expect(PlanPresentation.conversation(chat(hours: -1), viewerID: "me", now: now).status == .expired)
    }
    @Test("Overview status names the viewer's task without changing the invitation lifecycle")
    func overviewPerspective() {
        let invited = manual()
        let accepted = manual(reply: "ACCEPTED")
        let owner = manual(owner: true)
        #expect(invited.cardStatusTitle == AppLocalization.string("Your confirmation needed"))
        #expect(invited.cardActionTitle == AppLocalization.string("Review invitation"))
        #expect(accepted.cardStatusTitle == AppLocalization.string("You've confirmed"))
        #expect(owner.cardStatusTitle == AppLocalization.string("Ready to send final plan"))
        #expect(invited.status == accepted.status && accepted.status == owner.status)
        #expect(invited.nextStep == .confirm && !accepted.nextStep.needsYou && owner.nextStep.needsYou)
    }

    @Test("Organizers fill their availability before share guidance; submitted organizers keep existing next steps")
    func organizerAvailabilityFirst() {
        func present(responded: Bool, count: Int) -> PlanPresentation {
            .manual(phase: "COLLECTING", isOwner: true, didRespond: responded, respondedCount: count,
                    myStatus: nil, isIncluded: true, fixed: false, occupied: 0, target: 0,
                    start: nil, end: nil, now: now)
        }
        for count in [0, 1, 2] {
            #expect(present(responded: false, count: count).nextStep == .fillAvailability)
        }
        let first = present(responded: false, count: 0)
        #expect(first.status == .findingTime)
        #expect(first.cardStatusTitle == AppLocalization.string("Your availability needed"))
        #expect(first.cardActionTitle == AppLocalization.string("Open timetable"))
        #expect(present(responded: true, count: 1).nextStep == .shareAvailability)
        #expect(present(responded: true, count: 2).nextStep == .chooseTime)
    }

    @Test("Compact dates retain cross-midnight and cross-year meaning")
    func overviewDates() throws {
        let start = try #require(ISO8601DateFormatter().date(from: "2026-12-31T22:30:00Z"))
        let end = start.addingTimeInterval(7200)
        let display = PlanOverviewTiming(start: start, end: end, timeZone: "Europe/Berlin", now: start,
                                         locale: Locale(identifier: "en_GB"))
        #expect(display.crossesDay)
        #expect(!display.dateText.contains("2026"))
        #expect(display.clockText?.contains("2027") == true)
        #expect(display.clockText?.contains("23:30") == true)
        #expect(display.clockText?.contains("01:30") == true)
        #expect(display.datePart(start, template: "MMMd") == "31 Dec")
        #expect(display.datePart(end, template: "MMMd") == "1 Jan")
        #expect(display.datePart(start, template: "jmm") == "23:30")
        #expect(display.datePart(end, template: "jmm") == "01:30")
        #expect(display.dayContext(start) == "Thu")
        #expect(display.dayContext(end) == "2027 Fri")
    }

    @Test("A same-day interval keeps one date and both complete endpoint clocks")
    func overviewSameDayEndpoints() throws {
        let start = try #require(ISO8601DateFormatter().date(from: "2026-10-28T17:00:00Z"))
        let end = start.addingTimeInterval(5400)
        let display = PlanOverviewTiming(start: start, end: end, timeZone: "Europe/Berlin", now: start,
                                         locale: Locale(identifier: "en_GB"))
        #expect(!display.crossesDay)
        #expect(display.datePart(start, template: "MMMd") == "28 Oct")
        #expect(display.dayContext(start) == "Wed")
        #expect(display.clockText == "18:00 – 19:30")
    }

    @Test("Candidate dates remain undecided rather than inventing an interval")
    func overviewCandidateDates() throws {
        let display = PlanOverviewTiming(start: nil, end: nil,
            candidateDates: ["2027-01-01", "2026-12-31"], timeZone: "Europe/Berlin", now: now,
            locale: Locale(identifier: "en_GB"))
        #expect(display.start == nil && display.end == nil && display.clockText == nil)
        #expect(!display.crossesDay)
        #expect(display.dateText.contains("31 Dec") && display.dateText.contains("1 Jan"))
        #expect(display.candidateDays.count == 2)
        #expect(display.datePart(try #require(display.candidateDays.first), template: "yMMMd") == "31 Dec 2026")
        #expect(display.datePart(try #require(display.candidateDays.last), template: "yMMMd") == "1 Jan 2027")
    }

    @Test("A compact candidate span retains the actual number of selectable dates")
    func overviewCandidateRangeAndActualCount() throws {
        let reference = try #require(ISO8601DateFormatter().date(from: "2026-10-25T12:00:00Z"))
        let dayKey = DateFormatter()
        dayKey.locale = Locale(identifier: "en_US_POSIX")
        dayKey.timeZone = TimeZone(identifier: "Europe/Berlin")
        dayKey.dateFormat = "yyyy-MM-dd"
        let week = (25...31).map { "2026-10-\($0)" }
        // DateIntervalFormatter uses an unspaced en dash in en_GB on iOS 17.
        for (language, month, ranges) in [
            ("en_GB", "Oct", ["25–31", "25 – 31"]), ("zh_Hans", "10月", ["25 – 31日"]), ("de_DE", "Okt", ["25.–31."])
        ] {
            var display = PlanOverviewTiming(start: nil, end: nil,
                candidateDates: week, timeZone: "Europe/Berlin", now: reference,
                locale: Locale(identifier: language))
            let fullRange = try #require(display.candidateRangeText)
            let normalizedRange = fullRange.replacingOccurrences(of: "\u{2009}", with: " ")
            #expect(ranges.contains(normalizedRange))
            #expect(display.candidateRangeContext == month)
            #expect(display.candidateDays.count == 7)
            #expect(display.candidateDays.map { dayKey.string(from: $0) } == week)
            #expect(display.dateText.hasPrefix(String(format: AppLocalization.string("%d dates · %@"), 7, "")))
            display.candidateDates = ["2026-10-31", "2026-10-25"]
            #expect(display.candidateRangeText == fullRange && display.candidateRangeContext == month)
            #expect(display.candidateDays.count == 2)
            #expect(display.candidateDays.map { dayKey.string(from: $0) } == ["2026-10-25", "2026-10-31"])
            #expect(display.dateText.hasPrefix(String(format: AppLocalization.string("%d dates · %@"), 2, "")))
            #expect(display.clockText == nil)
            display.candidateDates = ["2027-10-25", "2027-10-31"]
            #expect(display.candidateDays.map { dayKey.string(from: $0) } == ["2027-10-25", "2027-10-31"])
            #expect(display.candidateRangeContext?.contains("2027") == true)
            #expect(display.candidateRangeText == fullRange)
        }
    }

    @Test("Candidate ranges localize month boundaries and preserve both years")
    func overviewCandidateRangeLocalesAndYears() throws {
        let reference = try #require(ISO8601DateFormatter().date(from: "2026-10-25T12:00:00Z"))
        for (language, months, yearParts) in [
            ("en_GB", ["Oct", "Nov"], ["31 Dec 2026", "1 Jan 2027"]),
            ("zh_Hans", ["10月31日", "11月2日"], ["2026年12月31日", "2027年1月1日"]),
            ("de_DE", ["Okt.", "Nov."], ["31. Dez. 2026", "1. Jan. 2027"])
        ] {
            var display = PlanOverviewTiming(start: nil, end: nil,
                candidateDates: ["2026-11-02", "2026-10-31"], timeZone: "Europe/Berlin", now: reference,
                locale: Locale(identifier: language))
            let monthRange = try #require(display.candidateRangeText)
            for month in months { #expect(monthRange.contains(month)) }
            #expect(!monthRange.contains("2026"))
            #expect(display.candidateRangeContext == nil)
            display.candidateDates = ["2027-01-01", "2026-12-31"]
            let yearRange = try #require(display.candidateRangeText)
            for part in yearParts { #expect(yearRange.contains(part)) }
            #expect(display.candidateRangeContext == nil)
            #expect(display.candidateDays.count == 2 && display.clockText == nil)
        }
    }

    @Test("One candidate keeps its exact date label and no candidates have no range")
    func overviewCandidateRangeSingleAndMissing() throws {
        var display = PlanOverviewTiming(start: nil, end: nil, timeZone: "Europe/Berlin", now: now,
                                         locale: Locale(identifier: "en_GB"))
        #expect(display.candidateRangeText == nil)
        #expect(display.candidateRangeContext == nil)
        display.candidateDates = ["2027-01-01"]
        #expect(display.candidateRangeText == display.dateLabel(try #require(display.candidateDays.first)))
        #expect(display.candidateRangeContext == nil)
    }

    @Test("Only a different viewer zone needs an explicit overview zone; DST offsets remain visible")
    func overviewZones() throws {
        let start = try #require(ISO8601DateFormatter().date(from: "2026-10-24T23:30:00Z"))
        var display = PlanOverviewTiming(start: start, end: start.addingTimeInterval(10800),
            timeZone: "Europe/Berlin", now: start, locale: Locale(identifier: "en_GB"),
            viewerTimeZone: try #require(TimeZone(identifier: "Europe/Berlin")))
        #expect(display.zoneText == nil)
        display.viewerTimeZone = try #require(TimeZone(identifier: "UTC"))
        #expect(display.zoneText != nil)
        #expect(display.zoneText?.contains(" / ") == true)
        #expect(display.zoneText?.contains("Europe/Berlin") == false)
    }

    @Test("Activity ideas are separate from availability and attendance")
    func activityStageRoles() {
        let open = NativePlanActivity(topic: "Weekend", isOpen: true, selectedIdeaId: nil, ideaCount: 2, hasParticipated: true)
        func present(owner: Bool, activity: NativePlanActivity, phase: String = "COLLECTING") -> PlanPresentation {
            .manual(phase: phase, isOwner: owner, didRespond: false, respondedCount: 0, myStatus: nil,
                    isIncluded: owner, fixed: false, occupied: 0, target: 0, start: nil, end: nil, now: now, activity: activity)
        }
        #expect(present(owner: true, activity: open).nextStep == .fillAvailability)
        #expect(present(owner: true, activity: open).status == .choosingActivity)
        #expect(present(owner: false, activity: open).nextStep == .fillAvailability)
        #expect(present(owner: false, activity: open).nextStep.needsYou)
        let chosen = NativePlanActivity(topic: "Weekend", isOpen: false, selectedIdeaId: "idea", ideaCount: 2, hasParticipated: true)
        #expect(present(owner: false, activity: chosen).nextStep == .fillAvailability)
        #expect(present(owner: false, activity: open, phase: "EXPIRED").status == .expired)
    }

    @Test("An untouched participant and empty organizer get a clear first activity action")
    func activityStageFirstAction() {
        let empty = NativePlanActivity(topic: "Weekend", isOpen: true, selectedIdeaId: nil, ideaCount: 0, hasParticipated: false)
        for owner in [true, false] {
            let value = PlanPresentation.manual(phase: "COLLECTING", isOwner: owner, didRespond: false,
                respondedCount: 0, myStatus: nil, isIncluded: owner, fixed: false, occupied: 0, target: 0,
                start: nil, end: nil, now: now, activity: empty)
            #expect(value.nextStep == .fillAvailability)
            #expect(value.nextStep.needsYou)
        }
    }

    @Test("Activity interest never hides an outstanding availability task")
    func parallelActivityAndAvailability() {
        let activity = NativePlanActivity(topic: "Weekend", isOpen: true, selectedIdeaId: nil, ideaCount: 2, hasParticipated: true)
        func present(owner: Bool, responded: Bool, count: Int) -> PlanPresentation {
            .manual(phase: "COLLECTING", isOwner: owner, didRespond: responded, respondedCount: count,
                    myStatus: nil, isIncluded: owner, fixed: false, occupied: 0, target: 0,
                    start: nil, end: nil, now: now, activity: activity)
        }
        #expect(present(owner: false, responded: false, count: 1).nextStep == .fillAvailability)
        #expect(present(owner: false, responded: true, count: 1).nextStep == .waitForOrganizer)
        #expect(present(owner: true, responded: false, count: 1).nextStep == .fillAvailability)
        #expect(present(owner: true, responded: true, count: 1).nextStep == .shareAvailability)
        #expect(present(owner: true, responded: true, count: 2).nextStep == .chooseTime)
    }

    @Test("Set-time activity planning asks for ideas instead of availability or attendance")
    func fixedTimeActivityTasks() {
        let activity = NativePlanActivity(topic: "Weekend", isOpen: true, selectedIdeaId: nil, ideaCount: 0, hasParticipated: false)
        func present(_ owner: Bool) -> PlanPresentation {
            .manual(phase: "COLLECTING", isOwner: owner, didRespond: false, respondedCount: 0,
                    myStatus: nil, isIncluded: owner, fixed: true, occupied: 0, target: 3,
                    start: now.addingTimeInterval(3600), end: now.addingTimeInterval(7200), now: now, activity: activity)
        }
        #expect(present(true).nextStep == .chooseActivity)
        #expect(present(false).nextStep == .suggestActivity)
        #expect(present(false).status == .choosingActivity)
    }
}
