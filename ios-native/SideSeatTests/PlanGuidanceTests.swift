import Foundation
import Testing
@testable import SideSeat

struct PlanGuidanceTests {
    @MainActor
    @Test("A canceled Plan seeds one intention only in the originating login with weekly intentions enabled")
    func rebookingIsBoundToLoginAndFeature() {
        let plan = NativePlanRequest(
            id: "canceled", connectionId: "chat", status: "CANCELED", planType: "STUDY",
            title: "Study", location: nil, message: nil,
            startTime: "2030-01-02T10:00:00Z", endTime: "2030-01-02T11:00:00Z",
            proposer: .init(id: "a", username: "a", nickname: nil, avatarUrl: nil),
            receiver: .init(id: "b", username: "b", nickname: nil, avatarUrl: nil),
            counterOfId: nil, availabilityShareId: nil, scheduleShareLinkId: nil,
            createdAt: "2030-01-01T10:00:00Z", updatedAt: "2030-01-01T11:00:00Z"
        )
        let launch = PlanRebookingLaunch()
        let original = PlanRebookingLaunch.Scope(userID: "a", generation: 1, weeklyIntentEnabled: true)
        let disabled = PlanRebookingLaunch.Scope(userID: "a", generation: 1, weeklyIntentEnabled: false)
        let peer = PlanRebookingLaunch.Scope(userID: "b", generation: 1, weeklyIntentEnabled: true)
        let signedOut = PlanRebookingLaunch.Scope(userID: nil, generation: 2, weeklyIntentEnabled: true)
        let signedInAgain = PlanRebookingLaunch.Scope(userID: "a", generation: 3, weeklyIntentEnabled: true)

        #expect(!launch.prepare(plan, viewerID: "a", in: disabled))
        #expect(!launch.prepare(plan, viewerID: "a", in: peer))
        #expect(!launch.prepare(plan, viewerID: "a", in: signedOut))
        #expect(launch.pendingID == nil)
        for changed in [disabled, peer, signedOut, signedInAgain] {
            #expect(launch.prepare(plan, viewerID: "a", in: original))
            #expect(launch.pendingID == plan.id)
            #expect(launch.consume(in: changed) == nil)
            #expect(launch.consume(in: original) == nil)
        }
        #expect(launch.prepare(plan, viewerID: "b", in: peer))
        #expect(launch.consume(in: peer) == plan)
        #expect(launch.consume(in: peer) == nil)
    }

    @MainActor
    @Test("List changes during a read coalesce into one fresh read before weekly previews")
    func refreshWhileReading() async {
        let refresh = PlanListRefresh()
        var reads: [Int] = []
        let first = await refresh.run {
            reads.append(1)
            let duplicate = await refresh.run { reads.append(2) }
            let latest = await refresh.run { reads.append(3) }
            #expect(!duplicate && !latest)
            #expect(refresh.isLoading)
            #expect(reads == [1])
        }
        #expect(first && !refresh.isLoading)
        #expect(reads == [1, 3])
        await refresh.run { reads.append(4) }
        #expect(reads == [1, 3, 4])
    }

    private func item(_ changes: [String: Any] = [:]) throws -> NativeTimePollList.Item {
        var json: [String: Any] = ["token": "plan", "title": "Dinner", "timeZone": "Europe/Berlin", "dates": ["2030-01-02"],
            "updatedAt": "2030-01-01T12:00:00Z", "shareUrl": "https://www.sideseat.de/time-polls/plan",
            "phase": "COLLECTING", "isOwner": true, "didRespond": false, "respondedCount": 0, "planningMode": "COLLECT"]
        json.merge(changes) { _, new in new }
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(NativeTimePollList.Item.self, from: JSONSerialization.data(withJSONObject: json))
    }
    private let now = Date(timeIntervalSince1970: 1_000)

    @Test("Organizer guidance recommends filling first, then sharing and choosing a time")
    func organizerJourney() throws {
        #expect(try item().nextStep(at: now) == .fillAvailability)
        #expect(try item(["didRespond": true, "respondedCount": 1]).nextStep(at: now) == .shareAvailability)
        #expect(try item(["didRespond": true, "respondedCount": 2]).nextStep(at: now) == .chooseTime)
        #expect(try item(["didRespond": false, "respondedCount": 1]).nextStep(at: now) == .fillAvailability)
    }
    @Test("A participant who filled in waits for an invitation rather than being asked to repeat")
    func participantJourney() throws {
        #expect(try item(["isOwner": false]).nextStep(at: now) == .fillAvailability)
        #expect(try item(["isOwner": false, "didRespond": true]).nextStep(at: now) == .waitForOrganizer)
        let pending = try item(["phase": "INVITING", "isOwner": false, "isIncluded": true, "myInvitationStatus": "INVITED"])
        #expect(pending.nextStep(at: now) == .confirm)
        #expect(pending.nextStep(at: now).needsYou)
        for status in ["ACCEPTED"] {
            #expect(try item(["phase": "INVITING", "isOwner": false, "myInvitationStatus": status]).nextStep(at: now) == .waitForReplies)
        }
        #expect(try item(["phase": "INVITING", "isOwner": false, "myInvitationStatus": "DECLINED"]).nextStep(at: now) == .declined)
    }
    @Test("Open fixed invitations use expected count, collected invitations use the actual roster")
    func actualConfirmationTarget() throws {
        #expect(try item(["phase": "INVITING", "planningMode": "FIXED", "invitedCount": 1, "expectedCount": 5]).confirmationTarget == 5)
        #expect(try item(["phase": "INVITING", "invitedCount": 2, "expectedCount": 5]).confirmationTarget == 2)
    }
    @Test("Unlimited invitations remain open on the plan overview")
    func unlimitedOverview() throws {
        let plan = try item(["phase": "INVITING", "planningMode": "FIXED", "invitedCount": 25,
                             "expectedCount": NSNull(), "isOwner": false, "isIncluded": false])
        #expect(plan.hasUnlimitedLink)
        #expect(plan.nextStep(at: now) == .confirm)
    }
    @Test("Terminal and elapsed plans do not ask for input")
    func closedPlans() throws {
        for phase in ["CANCELLED", "EXPIRED"] {
            #expect(try item(["phase": phase]).nextStep(at: now) == .viewPlan)
        }
        #expect(try item(["phase": "INVITING", "myInvitationStatus": "INVITED", "expiresAt": "1970-01-01T00:01:00Z"]).nextStep(at: now) == .viewPlan)
    }
}
