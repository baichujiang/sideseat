import Foundation
import Testing
@testable import SideSeat

@Suite("Same-person follow-up plans")
struct ConversationPlansTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func plan(_ id: String, status: String = "PENDING", receiver: String = "me",
                      hours: Double = 2, commitment: String? = nil, type: String = "STUDY",
                      connectionID: String = "chat") -> NativePlanRequest {
        let start = now.addingTimeInterval(hours * 3600)
        return NativePlanRequest(id: id, connectionId: connectionID, commitmentId: commitment,
            status: status, planType: type, title: "Library", location: "Campus", message: "Old note",
            startTime: start.ISO8601Format(), endTime: start.addingTimeInterval(3600).ISO8601Format(),
            proposer: NativePlanAuthor(id: receiver == "me" ? "peer" : "me", username: "author", nickname: nil, avatarUrl: nil),
            receiver: NativePlanAuthor(id: receiver, username: receiver, nickname: nil, avatarUrl: nil),
            counterOfId: nil, availabilityShareId: nil, scheduleShareLinkId: nil,
            meetAgainAvailable: false, createdAt: now.ISO8601Format(), updatedAt: now.ISO8601Format())
    }

    @MainActor
    private func historySession(_ transport: PlanHistoryTransport) async throws -> SessionStore {
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(deployment: .development, apiBaseURL: URL(string: "https://api.sideseat.test")!,
                                            bundleIdentifier: "app.sideseat.mobile.tests", appVersion: "1", buildNumber: "1"),
                transport: transport
            ),
            credentialStore: PlanHistoryCredentials(),
            device: NativeDevice(id: "history-fixture", name: "Test", appVersion: "1", platformVersion: "17")
        )
        await session.login(identifier: "me", password: "fixture")
        try #require(session.currentUser?.id == "me")
        return session
    }

    @MainActor
    @Test("History saves on different cards independently and ignores an earlier list response")
    func independentHistoryAnswers() async throws {
        let api = PlanHistoryTransport(["first", "second"].map { plan($0, status: "ACCEPTED", hours: -100_000) })
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        await api.hold("/api/v1/plans", as: "stale")
        let oldList = Task { await store.load(using: session) }
        try await api.waitFor("stale")
        await api.hold("/api/v1/plans/first/outcome", as: "slow")
        let first = Task { await store.recordOutcome("OCCURRED", for: "first", using: session) }
        try await api.waitFor("slow")
        await store.recordOutcome("DID_NOT_OCCUR", for: "second", using: session)
        await store.recordOutcome("DID_NOT_OCCUR", for: "first", using: session)
        #expect(store.plans.map(\.viewerOutcome) == [nil, "DID_NOT_OCCUR"])
        #expect(store.mutatingOutcomeIDs == ["first"])
        await api.release("slow")
        await first.value
        #expect(store.plans.map(\.viewerOutcome) == ["OCCURRED", "DID_NOT_OCCUR"])
        await api.release("stale")
        await oldList.value
        #expect(store.plans.map(\.viewerOutcome) == ["OCCURRED", "DID_NOT_OCCUR"])
        #expect(store.mutatingOutcomeIDs.isEmpty && store.issue == nil)
        let sent = await api.keys
        #expect(sent.count == 2)
    }

    @MainActor
    @Test("A retry uses the current private answer and another choice retires the old key")
    func historyUsesReturnedAnswer() async throws {
        let api = PlanHistoryTransport([plan("first", status: "ACCEPTED", hours: -100_000)])
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        await api.loseReceipt()
        await store.recordOutcome("OCCURRED", for: "first", using: session)
        #expect(store.issue == nil && store.plans.first?.viewerOutcome == nil)
        #expect(store.feedback(for: "first")?.issue != nil)
        await api.answer("DID_NOT_OCCUR")
        await store.recordOutcome("OCCURRED", for: "first", using: session)
        #expect(store.plans.first?.viewerOutcome == "DID_NOT_OCCUR")
        #expect(store.feedback(for: "first")?.issue == nil)
        await store.recordOutcome("OCCURRED", for: "first", using: session)
        #expect(store.plans.first?.viewerOutcome == "OCCURRED")
        await api.loseReceipt()
        await store.recordMeetAgain("YES", for: "first", using: session)
        await api.loseReceipt()
        await store.recordMeetAgain("NO", for: "first", using: session)
        await api.answer("WITHDRAWN")
        await store.recordMeetAgain("YES", for: "first", using: session)
        #expect(store.plans.first?.viewerMeetAgain == "WITHDRAWN")
        #expect(store.issue == nil)
        let keys = await api.keys
        try #require(keys.count == 6)
        #expect(keys[0] == keys[1])
        #expect(Set(keys).count == 5)
    }

    @MainActor
    @Test("Another card's save and refresh preserve a timeout until the failed card is reconciled")
    func independentHistoryFailures() async throws {
        let first = plan("first", status: "ACCEPTED", hours: -100_000)
        let second = plan("second", status: "ACCEPTED", hours: -100_000)
        let api = PlanHistoryTransport([first, second])
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        await api.hold("/api/v1/plans/second/outcome", as: "success")
        let saving = Task { await store.recordOutcome("OCCURRED", for: "second", using: session) }
        try await api.waitFor("success")
        await api.loseReceipt()
        await store.recordOutcome("DID_NOT_OCCUR", for: "first", using: session)
        let failed = store.feedback(for: "first")
        #expect(failed?.issue != nil && store.issue == nil)
        await api.release("success")
        await saving.value
        let confirmed = second.replacingViewerOutcome(with: "OCCURRED")
        await api.show([first, confirmed])
        await store.load(using: session)
        #expect(store.feedback(for: "first") == failed)
        #expect(store.feedback(for: "second")?.issue == nil)
        #expect(store.plans.map(\.viewerOutcome) == [nil, "OCCURRED"])
        await api.show([first.replacingViewerOutcome(with: "DID_NOT_OCCUR"), confirmed])
        await store.load(using: session)
        #expect(store.feedback(for: "first") == nil && store.issue == nil)
        #expect(store.plans.map(\.viewerOutcome) == ["DID_NOT_OCCUR", "OCCURRED"])

        // Another device changed the answer after we saw the timed-out save.
        // Re-selecting it now is a new intent, not a replay of the first write.
        await api.show([first.replacingViewerOutcome(with: "OCCURRED"), confirmed])
        await store.load(using: session)
        await store.recordOutcome("DID_NOT_OCCUR", for: "first", using: session)
        let keys = await api.keys
        #expect(keys.count == 3 && Set(keys).count == 3)
    }

    @MainActor
    @Test("Only a matching read started after the latest timeout can retire a retry key")
    func staleHistoryReadCannotRetireRetry() async throws {
        let row = plan("first", status: "ACCEPTED", hours: -100_000)
        let api = PlanHistoryTransport([row])
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        for label in ["beforeFirstAttempt", "beforeRetry"] {
            let previous = store.plans.first?.viewerOutcome
            await api.show([row.replacingViewerOutcome(with: "OCCURRED")])
            await api.hold("/api/v1/plans", as: label)
            let earlier = Task { await store.load(using: session) }
            try await api.waitFor(label)
            await api.loseReceipt()
            await store.recordOutcome("OCCURRED", for: "first", using: session)
            let failed = store.feedback(for: "first")
            await api.release(label)
            await earlier.value
            #expect(failed?.issue != nil && store.feedback(for: "first") == failed)
            #expect(store.plans.first?.viewerOutcome == previous)
            await api.show([row.replacingViewerOutcome(with: "DID_NOT_OCCUR")])
            await store.load(using: session)
        }
        await store.recordOutcome("OCCURRED", for: "first", using: session)
        let keys = await api.keys
        #expect(keys.count == 3 && Set(keys).count == 1)
    }

    @MainActor
    @Test("A read from an earlier timeout cannot consume the next failure of the same key")
    func retryNeedsItsOwnConfirmation() async throws {
        let row = plan("first", status: "ACCEPTED", hours: -100_000)
        let session = try await historySession(PlanHistoryTransport([row]))
        var attempts = PlanResponseAttempts()
        let key = attempts.key(for: row.id, kind: .outcome, value: "OCCURRED", session: session)
        attempts.failed(key, for: row.id, kind: .outcome, error: URLError(.timedOut))
        let first = attempts.unresolved
        let retry = attempts.key(for: row.id, kind: .outcome, value: "OCCURRED", session: session)
        #expect(retry == key && attempts.unresolved.isEmpty)
        attempts.failed(retry, for: row.id, kind: .outcome, error: URLError(.timedOut))
        let latest = attempts.unresolved
        let confirmed = row.replacingViewerOutcome(with: "OCCURRED")
        attempts.confirm([confirmed], since: first, using: session)
        #expect(!latest.isEmpty && attempts.unresolved == latest)
        attempts.confirm([row], since: latest, using: session)
        #expect(attempts.unresolved == latest)
        attempts.confirm([confirmed], since: latest, using: session)
        #expect(attempts.unresolved.isEmpty)
    }

    @MainActor
    @Test("A delayed acceptance of a private answer cannot roll a newer visible answer back")
    func lateHistoryConfirmation() async throws {
        let row = plan("first", status: "ACCEPTED", hours: -100_000)
        let api = PlanHistoryTransport([row])
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        await api.hold("/api/v1/plans/first/outcome", as: "old")
        let pending = Task { await store.recordOutcome("OCCURRED", for: "first", using: session) }
        try await api.waitFor("old")
        await api.show([row.replacingViewerOutcome(with: "DID_NOT_OCCUR")])
        await store.load(using: session)
        await api.release("old")
        await pending.value
        #expect(store.plans.first?.viewerOutcome == "DID_NOT_OCCUR")
        #expect(store.mutatingOutcomeIDs.isEmpty)
    }

    @MainActor
    @Test("A previous login cannot finish the other participant's save or refresh the same plan")
    func previousLoginCannotOverwriteHistory() async throws {
        let row = plan("same", status: "ACCEPTED", hours: -100_000)
        let api = PlanHistoryTransport([row])
        let session = try await historySession(api)
        let store = PlansStore()
        await store.load(using: session)
        await api.hold("/api/v1/plans", as: "list")
        let oldList = Task { await store.load(using: session) }
        try await api.waitFor("list")
        await api.hold("/api/v1/plans/same/outcome", as: "old")
        let oldWrite = Task { await store.recordOutcome("OCCURRED", for: "same", using: session) }
        try await api.waitFor("old")
        await session.login(identifier: "peer", password: "fixture")
        try #require(session.currentUser?.id == "peer")
        await api.show([row.replacingViewerOutcome(with: "DID_NOT_OCCUR")])
        await store.loadIfNeeded(using: session)
        #expect(store.plans.first?.viewerOutcome == "DID_NOT_OCCUR")
        await api.hold("/api/v1/plans/same/outcome", as: "new")
        let newWrite = Task { await store.recordOutcome("OCCURRED", for: "same", using: session) }
        try await api.waitFor("new")
        await api.release("old")
        await api.release("list")
        await oldWrite.value
        await oldList.value
        #expect(store.issue == nil && store.mutatingOutcomeIDs == ["same"])
        #expect(store.plans.first?.viewerOutcome == "DID_NOT_OCCUR")
        await api.release("new")
        await newWrite.value
        #expect(store.plans.first?.viewerOutcome == "OCCURRED")
        let keys = await api.keys
        #expect(Set(keys).count == 2)
    }

    @Test("Accepting a proposal invalidates its old withdrawal and starts a distinct cancellation")
    func staleWithdrawal() throws {
        let pending = plan("first", receiver: "peer")
        let accepted = plan("first", status: "ACCEPTED", receiver: "peer")
        let withdrawal = try #require(DirectPlanCancellationInput(shown: pending, latest: nil, reasonCode: nil, note: " Later "))
        #expect(DirectPlanCancellationInput(shown: pending, latest: accepted, reasonCode: nil, note: "Later") == nil)
        #expect(DirectPlanCancellationInput(shown: pending, latest: plan("another"), reasonCode: nil, note: "Later") == nil)
        #expect(DirectPlanCancellationInput(shown: plan("first", status: "CANCELED"), latest: nil, reasonCode: nil, note: "") == nil)
        let cancel = try #require(DirectPlanCancellationInput(shown: accepted, latest: accepted, reasonCode: nil, note: "Later"))
        #expect(withdrawal.retryKey(for: pending.id) != cancel.retryKey(for: accepted.id))
        #expect(withdrawal.note == "Later")
        for request in [withdrawal, cancel] {
            let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: String])
            #expect(json["expectedStatus"] == request.expectedStatus)
        }
    }

    @Test("An ended plan seeds a new invitation without reusing time, origin or requiring feedback")
    func repeatDraft() {
        let first = plan("first", status: "ACCEPTED", hours: -3, commitment: "old")
        let draft = NativePlanDraft(repeating: first)
        #expect(draft.title == "Library")
        #expect(draft.location == "Campus")
        #expect(draft.planType == "STUDY")
        #expect(draft.participantIds == ["peer", "me"])
        #expect(draft.startTime == nil && draft.endTime == nil && draft.origin == nil)
        #expect(draft.needsTimeSelection && draft.isRepeat)
        #expect(draft.suggestedDuration == 3600)
        #expect(first.viewerOutcome == nil && first.meetAgainAvailable == false)
    }

    @Test("New intentions preserve activity but never guess a category from a custom plan")
    func completedPlanIntention() {
        let known = CompletedPlanIntentDraft(plan: plan("known", status: "ACCEPTED", hours: -3))
        #expect(known.title == "Library" && known.topic == .study)
        let custom = CompletedPlanIntentDraft(plan: plan("custom", status: "ACCEPTED", hours: -3, type: "CUSTOM"))
        #expect(custom.title == "Library" && custom.topic == nil)
    }

    private func card(_ id: String, _ plan: NativePlanRequest, in connectionID: String = "chat") -> NativeDirectMessage {
        NativeDirectMessage(id: id, connectionId: connectionID,
                            sender: NativeChatAuthor(id: "peer", username: "test", nickname: nil, avatarUrl: nil),
                            type: "PLAN_REQUEST_CARD", body: nil, createdAt: now.ISO8601Format(),
                            planRequestId: plan.id, planRequest: plan)
    }

    @Test("Cancellation beats a stale active list, old selection and duplicate confirmed card")
    func canceledHeader() {
        let stale = plan("first", status: "ACCEPTED")
        let other = plan("next", status: "ACCEPTED", hours: 5)
        var canceled = stale
        canceled.cancellation = NativePlanCancellation(actorId: "peer", reasonCode: nil, note: nil,
                                                       canceledAt: now.ISO8601Format(), wasConfirmed: true)
        let header = ConversationPlanSelection.header(
            plans: [stale, other], messages: [card("cancel", canceled), card("stale", stale)],
            connectionID: "chat", selected: stale, focusedPlanID: nil, viewerID: "me", now: now)
        #expect(header.focused == canceled)
        #expect(header.groups.map(\.primary.id) == ["next"])
        #expect(PlanPresentation.conversation(canceled, viewerID: "me", now: now).status == .cancelled)
        let refocused = ConversationPlanSelection.header(
            plans: [other], messages: [card("replacement", canceled)], connectionID: "chat",
            selected: nil, focusedPlanID: stale.id, viewerID: "me", now: now)
        #expect(refocused.focused == canceled)
        #expect(refocused.groups.map(\.primary.id) == ["next"])
    }

    @Test("Withdrawing a new time preserves the confirmed time and other plan focus")
    func withdrawnRevisionHeader() {
        let original = plan("original", status: "ACCEPTED", commitment: "same")
        let pending = plan("new", commitment: "same")
        let withdrawn = plan("new", status: "CANCELED", commitment: "same")
        let header = ConversationPlanSelection.header(
            plans: [pending, original], messages: [card("withdrawn", withdrawn)], connectionID: "chat",
            selected: pending, focusedPlanID: original.id, viewerID: "me", now: now)
        #expect(header.focused == withdrawn)
        #expect(header.groups.flatMap(\.plans) == [original])
        let current = ConversationPlanSelection.header(
            plans: [pending, original], messages: [card("withdrawn", withdrawn)], connectionID: "chat",
            selected: original, focusedPlanID: nil, viewerID: "me", now: now)
        #expect(current.focused == original)
        #expect(current.groups.first?.primary == original)
    }

    @Test("Other conversations and nonterminal cards cannot cancel a listed plan")
    func scopedHeader() {
        let active = plan("same", status: "ACCEPTED")
        let pending = plan("same")
        let foreign = plan("same", status: "CANCELED", connectionID: "other")
        let header = ConversationPlanSelection.header(
            plans: [active, foreign], messages: [card("old", pending), card("wrongPlan", foreign),
                card("wrongThread", plan("same", status: "CANCELED"), in: "other")],
            connectionID: "chat", selected: pending, focusedPlanID: nil, viewerID: "me", now: now)
        #expect(header.groups.flatMap(\.plans) == [active])
        #expect(header.focused == active)
        let unselected = ConversationPlanSelection.header(
            plans: [active], messages: [card("notice", plan("same", status: "CANCELED"))],
            connectionID: "chat", selected: foreign, focusedPlanID: nil, viewerID: "me", now: now)
        #expect(unselected.groups.isEmpty && unselected.focused == nil)
    }

    @Test("An invitation needing my reply takes precedence over an earlier confirmed meet-up")
    func incomingFirst() {
        let list = [plan("confirmed", status: "ACCEPTED", hours: 1), plan("incoming", hours: 3), plan("outgoing", receiver: "peer", hours: 0.5)]
        #expect(ConversationPlanSelection.groups(list, viewerID: "me", now: now).map(\.primary.id) == ["incoming", "confirmed", "outgoing"])
    }

    @Test("The next confirmed meet-up precedes outgoing invitations")
    func confirmedFirst() {
        let list = [plan("later", status: "ACCEPTED", hours: 4), plan("outgoing", receiver: "peer"), plan("next", status: "ACCEPTED", hours: 1)]
        #expect(ConversationPlanSelection.groups(list, viewerID: "me", now: now).first?.primary.id == "next")
    }

    @Test("A current plan is available without any chat history or intention origin")
    func independentOfOrigin() {
        let current = plan("second", status: "ACCEPTED")
        #expect(current.origin == nil)
        #expect(ConversationPlanSelection.groups([current], viewerID: "me", now: now).first?.primary.title == "Library")
    }

    @Test("Ended, declined, canceled, superseded and stale pending proposals cannot become current")
    func terminalAndStale() {
        let list = [plan("ended", status: "ACCEPTED", hours: -3), plan("stale", hours: -1),
                    plan("declined", status: "DECLINED"), plan("canceled", status: "CANCELED"),
                    plan("old-revision", status: "SUPERSEDED"), plan("current", status: "ACCEPTED")]
        #expect(ConversationPlanSelection.groups(list, viewerID: "me", now: now).map(\.primary.id) == ["current"])
    }

    @Test("A reschedule invitation and the still-confirmed time stay in one group")
    func rescheduleGrouping() {
        let groups = ConversationPlanSelection.groups([
            plan("accepted", status: "ACCEPTED", commitment: "same"),
            plan("new-time", hours: 4, commitment: "same"),
            plan("separate", status: "ACCEPTED", hours: 5, commitment: "other"),
        ], viewerID: "me", now: now)
        #expect(groups.count == 2)
        #expect(groups[0].primary.id == "new-time")
        #expect(groups[0].plans.map(\.id) == ["new-time", "accepted"])
    }

    @Test("Simultaneous plans retain deterministic order")
    func stableOrder() {
        let list = [plan("b"), plan("a")]
        #expect(ConversationPlanSelection.groups(list, viewerID: "me", now: now).map(\.primary.id) == ["a", "b"])
    }
}

private actor PlanHistoryCredentials: CredentialStore {
    private var token: String?
    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

/// Captures each reply before the delay so a newer request can overtake it.
private actor PlanHistoryTransport: APITransport {
    private var rows: [NativePlanRequest]
    private var delays: [String: String] = [:]
    private var held: [String: CheckedContinuation<Void, Never>] = [:]
    private var nextAnswer: String?
    private var dropNext = false
    private(set) var keys: [String] = []

    init(_ rows: [NativePlanRequest]) { self.rows = rows }
    func hold(_ path: String, as label: String) { delays[path] = label }
    func show(_ rows: [NativePlanRequest]) { self.rows = rows }
    func answer(_ value: String) { nextAnswer = value }
    func loseReceipt() { dropNext = true }
    func release(_ label: String) { held.removeValue(forKey: label)?.resume() }
    func waitFor(_ label: String) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while held[label] == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        let path = url.path
        let json: String
        switch path {
        case "/api/v1/auth/login":
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
            guard let user = body?["identifier"] as? String else { throw URLError(.badURL) }
            json = #"{"user":{"id":"\#(user)","username":"test_001","nickname":"Test","gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"fixture","accessExpiresIn":900,"refreshToken":"fixture","refreshExpiresAt":"2030-01-01T00:00:00Z"}}"#
        case "/api/v1/plans":
            json = String(decoding: try JSONEncoder().encode(["plans": rows]), as: UTF8.self)
        default:
            let parts = path.split(separator: "/")
            guard path.hasPrefix("/api/v1/plans/"), parts.count == 5,
                  let key = request.value(forHTTPHeaderField: "Idempotency-Key"),
                  let value = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())["value"]
            else { throw URLError(.unsupportedURL) }
            keys.append(key)
            if dropNext { dropNext = false; throw URLError(.timedOut) }
            let field = parts[4] == "outcome" ? "outcome" : "meetAgain"
            json = #"{"\#(field)":{"planId":"\#(parts[3])","value":"\#(nextAnswer ?? value)","updatedAt":"2026-01-01T00:00:00Z"}}"#
            nextAnswer = nil
        }
        if let label = delays.removeValue(forKey: path) {
            await withCheckedContinuation { held[label] = $0 }
        }
        return (Data(#"{"data":\#(json)}"#.utf8), HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!)
    }
}
