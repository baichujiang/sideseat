import Foundation
import Observation

/// Keep a single list read in flight. A mutation, push or foreground event
/// during that read must be represented by a fresh read after it completes.
@MainActor
@Observable
final class PlanListRefresh {
    private(set) var isLoading = false
    @ObservationIgnored private var pending: (@MainActor () async -> Void)?

    @discardableResult
    func run(_ read: @escaping @MainActor () async -> Void) async -> Bool {
        guard !Task.isCancelled else { return false }
        if isLoading {
            pending = read
            return false
        }
        isLoading = true
        defer { isLoading = false }
        await read()
        while let next = pending {
            pending = nil
            // A disappearing view may have cancelled the first caller. Do not
            // let that cancellation absorb a refresh from its replacement.
            await Task { await next() }.value
        }
        return true
    }
}

struct PlanLogin: Equatable {
    let sessionID: ObjectIdentifier
    let generation: UInt64
    let userID: String?

    @MainActor init(_ session: SessionStore) {
        sessionID = ObjectIdentifier(session)
        generation = session.authorizationGeneration
        userID = session.currentUser?.id
    }
}

/// Only a retry of the latest unanswered choice can reuse its receipt.
/// Choosing A again after B is a new write, even if the first A timed out.
@MainActor
struct PlanResponseAttempts {
    enum Kind: String { case outcome, meetAgain = "meet-again" }

    struct Field: Hashable {
        let planID: String
        let kind: Kind

        func unchanged(from original: NativePlanRequest, to current: NativePlanRequest) -> Bool {
            current.isOutcomeEligible() && current.cancellation == nil &&
                current.viewerOutcome == original.viewerOutcome &&
                (kind == .outcome || current.viewerMeetAgain == original.viewerMeetAgain)
        }
    }
    private struct Attempt {
        let value: String
        let key: String
        var failure: UUID?
    }
    private var login: PlanLogin?
    private var pending: [Field: Attempt] = [:]
    var unresolved: [Field: UUID] { pending.compactMapValues(\.failure) }

    mutating func key(for planID: String, kind: Kind, value: String, session: SessionStore) -> String {
        let current = PlanLogin(session)
        if login != current {
            login = current
            pending.removeAll()
        }
        let field = Field(planID: planID, kind: kind)
        let previous = pending[field]
        let key = previous.flatMap { $0.value == value ? $0.key : nil } ?? UUID().uuidString
        pending[field] = Attempt(value: value, key: key)
        return key
    }

    static func submit(_ value: String, kind: Kind, for planID: String, key: String,
                       using session: SessionStore) async throws -> NativePlanOutcome {
        let path = "api/v1/plans/\(planID)/\(kind.rawValue)"
        let receipt: NativePlanOutcome
        switch kind {
        case .outcome:
            let response: APIEnvelope<NativePlanOutcomeEnvelope> = try await session.sendAuthorized(
                path, method: .post, body: NativePlanOutcomeRequest(value: value), idempotencyKey: key
            )
            receipt = response.data.outcome
        case .meetAgain:
            let response: APIEnvelope<NativePlanMeetAgainEnvelope> = try await session.sendAuthorized(
                path, method: .post, body: NativePlanMeetAgainRequest(value: value), idempotencyKey: key
            )
            receipt = response.data.meetAgain
        }
        guard receipt.planId == planID else { throw APIClientError.invalidResponse }
        return receipt
    }

    mutating func failed(_ key: String, for planID: String, kind: Kind, error: Error) {
        let field = Field(planID: planID, kind: kind)
        guard pending[field]?.key == key else { return }
        if let error = error as? APIClientError, !error.shouldPreserveIdempotencyKey {
            pending[field] = nil
        } else {
            pending[field]?.failure = UUID()
        }
    }

    /// Take the snapshot before starting the GET. Even a retry with the same
    /// key has a distinct failure, which a read started earlier cannot settle.
    mutating func confirm(_ plans: [NativePlanRequest], since snapshot: [Field: UUID], using session: SessionStore) {
        guard login == PlanLogin(session) else { return }
        for (field, failure) in snapshot {
            guard let attempt = pending[field], attempt.failure == failure,
                  let plan = plans.first(where: { $0.id == field.planID }) else { continue }
            let answer = field.kind == .outcome ? plan.viewerOutcome : plan.viewerMeetAgain
            if answer == attempt.value { pending[field] = nil }
        }
    }

    mutating func finish(_ key: String, for planID: String, kind: Kind) {
        let field = Field(planID: planID, kind: kind)
        if pending[field]?.key == key { pending[field] = nil }
    }
}

@MainActor
@Observable
final class PlansStore {
    private(set) var plans: [NativePlanRequest] = []
    private var refresh = PlanListRefresh()
    var isLoading: Bool { refresh.isLoading }
    private(set) var hasLoaded = false
    private(set) var issue: String?
    private(set) var mutatingOutcomeIDs: Set<String> = []
    // A very quick response can arrive between two SwiftUI frames. Report
    // each completion explicitly, even when a retry repeats the same error.
    struct ResponseFeedback: Equatable {
        let id = UUID()
        let issue: String?
    }
    private var feedback: [PlanResponseAttempts.Field: ResponseFeedback] = [:]
    func feedback(for planID: String, kind: PlanResponseAttempts.Kind = .outcome) -> ResponseFeedback? {
        feedback[.init(planID: planID, kind: kind)]
    }

    @ObservationIgnored private var owner: PlanLogin?
    @ObservationIgnored private var readID: UUID?
    @ObservationIgnored private var attempts = PlanResponseAttempts()

    func loadIfNeeded(using session: SessionStore) async {
        if !hasLoaded || owner != PlanLogin(session) { await load(using: session) }
    }

    func load(using session: SessionStore) async {
        guard !Task.isCancelled else { return }
        let login = PlanLogin(session)
        if login != owner {
            owner = login
            plans = []
            hasLoaded = false
            issue = nil
            mutatingOutcomeIDs.removeAll()
            feedback.removeAll()
            attempts = PlanResponseAttempts()
            refresh = PlanListRefresh()
        }
        let id = UUID()
        readID = id
        await refresh.run { await self.readPlans(using: session, login: login, id: id) }
    }

    private func readPlans(using session: SessionStore, login: PlanLogin, id: UUID) async {
        func isCurrent() -> Bool {
            readID == id && owner == login && PlanLogin(session) == login && !Task.isCancelled
        }
        guard isCurrent() else { return }
        issue = nil
        defer { if isCurrent() { hasLoaded = true } }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
            && !ProcessInfo.processInfo.arguments.contains("--ui-testing-time-poll-live") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plan-navigation") {
                plans = UITestingChatFixtures.planNavigationPage(connectionID: "ui-connection").messages.compactMap(\.planRequest)
                return
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-loading") {
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
                guard isCurrent() else { return }
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-error") {
                plans = []; issue = "UI test: plans unavailable"; return
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-empty") {
                plans = []; return
            }
            let formatter = ISO8601DateFormatter()
            let usesCardLayoutFixture = ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-waiting-rail")
            let calendar = Calendar.autoupdatingCurrent
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: Date()))!
            // Stable daytime examples make height budgets and screenshots independent of test-run time.
            let pendingStart = usesCardLayoutFixture
                ? calendar.date(byAdding: .hour, value: 14, to: tomorrow)!
                : Date().addingTimeInterval(24 * 60 * 60)
            let acceptedStart = usesCardLayoutFixture
                ? calendar.date(byAdding: .hour, value: 18,
                                to: calendar.date(byAdding: .day, value: 1, to: tomorrow)!)!
                : Date().addingTimeInterval(48 * 60 * 60)
            let completedStart = Date().addingTimeInterval(-2 * 60 * 60)
            plans = [
                NativePlanRequest(
                    id: "ui-plan-1",
                    connectionId: "ui-connection",
                    status: "PENDING",
                    planType: "STUDY",
                    title: "Library study",
                    location: "Central Library",
                    message: "Bring notes",
                    startTime: formatter.string(from: pendingStart),
                    endTime: formatter.string(from: pendingStart.addingTimeInterval(60 * 60)),
                    proposer: NativePlanAuthor(id: "ui-peer", username: "test_002", nickname: "Mina", avatarUrl: nil),
                    receiver: NativePlanAuthor(id: "ui-test-user", username: "test_001", nickname: "Test User", avatarUrl: nil),
                    counterOfId: nil,
                    availabilityShareId: nil,
                    scheduleShareLinkId: nil,
                    createdAt: formatter.string(from: Date()),
                    updatedAt: formatter.string(from: Date())
                ),
                NativePlanRequest(
                    id: "ui-plan-accepted",
                    connectionId: "ui-connection",
                    status: "ACCEPTED",
                    planType: "CUSTOM",
                    title: "Dinner in town",
                    location: "Maxvorstadt",
                    message: nil,
                    startTime: formatter.string(from: acceptedStart),
                    endTime: formatter.string(from: acceptedStart.addingTimeInterval(90 * 60)),
                    proposer: NativePlanAuthor(id: "ui-test-user", username: "test_001", nickname: "Test User", avatarUrl: nil),
                    receiver: NativePlanAuthor(id: "ui-peer", username: "test_002", nickname: "Mina", avatarUrl: nil),
                    counterOfId: nil,
                    availabilityShareId: nil,
                    scheduleShareLinkId: nil,
                    createdAt: formatter.string(from: Date()),
                    updatedAt: formatter.string(from: Date())
                ),
                NativePlanRequest(
                    id: "ui-plan-completed",
                    connectionId: "ui-connection",
                    commitmentId: "ui-plan-completed-commitment",
                    status: "ACCEPTED",
                    planType: "CUSTOM",
                    title: "Coffee after class",
                    location: "Campus café",
                    message: nil,
                    startTime: formatter.string(from: completedStart),
                    endTime: formatter.string(from: completedStart.addingTimeInterval(60 * 60)),
                    proposer: NativePlanAuthor(id: "ui-test-user", username: "test_001", nickname: "Test User", avatarUrl: nil),
                    receiver: NativePlanAuthor(id: "ui-peer", username: "test_002", nickname: "Mina", avatarUrl: nil),
                    counterOfId: nil,
                    availabilityShareId: nil,
                    scheduleShareLinkId: nil,
                    meetAgainAvailable: true,
                    createdAt: formatter.string(from: completedStart),
                    updatedAt: formatter.string(from: Date())
                )
            ]
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-mixed-waiting") {
                // Earlier outgoing proposal verifies that incoming responses still take priority.
                var outgoing = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(plans[1])) as! [String: Any]
                outgoing["id"] = "ui-plan-outgoing"
                outgoing["status"] = "PENDING"
                outgoing["title"] = "Coffee after class"
                outgoing["planType"] = "COFFEE"
                outgoing["location"] = "Campus café"
                outgoing["startTime"] = formatter.string(from: pendingStart.addingTimeInterval(-3600))
                outgoing["endTime"] = formatter.string(from: pendingStart)
                plans.append(try! JSONDecoder().decode(NativePlanRequest.self,
                    from: JSONSerialization.data(withJSONObject: outgoing)))
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-date-groups") {
                let calendar = Calendar.autoupdatingCurrent
                let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: Date()))!
                for hour in [10, 14] {
                    var item = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(plans[1])) as! [String: Any]
                    let start = calendar.date(byAdding: .hour, value: hour, to: tomorrow)!
                    item["id"] = "ui-plan-tomorrow-\(hour)"
                    item["title"] = hour == 10 ? "Morning coffee" : "Library study"
                    item["location"] = hour == 10 ? "Campus café" : "Central Library · Reading room on the second floor"
                    item["startTime"] = formatter.string(from: start)
                    item["endTime"] = formatter.string(from: start.addingTimeInterval(3600))
                    plans.append(try! JSONDecoder().decode(NativePlanRequest.self,
                        from: JSONSerialization.data(withJSONObject: item)))
                }
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plan-cancel") ||
               ProcessInfo.processInfo.arguments.contains("--ui-testing-cancellation-notice") {
                let fixture = UITestingChatFixtures.directPage(connectionID: "ui-connection")
                if let original = fixture.messages.compactMap(\.planRequest).first(where: { $0.id == "ui-plan-1" }) {
                    plans[0] = UITestingChatFixtures.canceledPlan ?? original
                }
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-waiting-rail"),
               let outgoing = plans.first(where: { $0.id == "ui-plan-outgoing" }) {
                for index in 1...3 {
                    var item = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(outgoing)) as! [String: Any]
                    item["id"] = "ui-plan-outgoing-\(index)"
                    item["title"] = ["期中复习小组", "周末一起去徒步", "周五一起吃饭"][index - 1]
                    plans.append(try! JSONDecoder().decode(NativePlanRequest.self,
                        from: JSONSerialization.data(withJSONObject: item)))
                }
                var incoming = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(plans[0])) as! [String: Any]
                incoming["id"] = "ui-plan-incoming-extra"
                incoming["title"] = "研讨课后一起整理复习笔记，准备下周的小组展示"
                plans.append(try! JSONDecoder().decode(NativePlanRequest.self,
                    from: JSONSerialization.data(withJSONObject: incoming)))
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-long-list") {
                plans = plans.flatMap { plan in
                    (0..<8).map { index in
                        if index == 0 { return plan }
                        // Offline fixture copies only; never invokes an API mutation.
                        var json = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(plan)) as! [String: Any]
                        json["id"] = "\(plan.id)-\(index)"
                        json["title"] = "\(plan.title) \(index)"
                        return try! JSONDecoder().decode(NativePlanRequest.self, from: JSONSerialization.data(withJSONObject: json))
                    }
                }
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-no-incoming") {
                plans.removeAll { $0.status == "PENDING" && $0.receiver.id == "ui-test-user" }
            }
            return
        }
        #endif

        do {
            let unresolved = attempts.unresolved
            let response: APIEnvelope<NativePlansListPayload> = try await session.sendAuthorized("api/v1/plans")
            guard isCurrent() else { return }
            let updated = response.data.plans
            attempts.confirm(updated, since: unresolved, using: session)
            feedback = feedback.filter { field, _ in
                guard let original = plans.first(where: { $0.id == field.planID }),
                      let current = updated.first(where: { $0.id == field.planID }) else { return false }
                return field.unchanged(from: original, to: current)
            }
            plans = updated
        } catch is CancellationError {
            return
        } catch {
            guard isCurrent() else { return }
            issue = error.localizedDescription
        }
    }

    func recordOutcome(_ value: String, for planID: String, using session: SessionStore) async {
        await record(value, kind: .outcome, for: planID, using: session)
    }

    func recordMeetAgain(_ value: String, for planID: String, using session: SessionStore) async {
        await record(value, kind: .meetAgain, for: planID, using: session)
    }

    private func record(_ value: String, kind: PlanResponseAttempts.Kind,
                        for planID: String, using session: SessionStore) async {
        let login = PlanLogin(session)
        guard owner == login, let original = plans.first(where: { $0.id == planID }),
              mutatingOutcomeIDs.insert(planID).inserted else { return }
        let field = PlanResponseAttempts.Field(planID: planID, kind: kind)
        feedback[field] = nil
        defer {
            if owner == login { mutatingOutcomeIDs.remove(planID) }
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            plans = plans.map { plan in
                guard plan.id == planID else { return plan }
                return kind == .outcome ? plan.replacingViewerOutcome(with: value) : plan.replacingViewerMeetAgain(with: value)
            }
            if kind == .outcome { NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil) }
            return
        }
        #endif

        let key = attempts.key(for: planID, kind: kind, value: value, session: session)
        do {
            let receipt = try await PlanResponseAttempts.submit(value, kind: kind, for: planID, key: key, using: session)
            guard owner == login, login == PlanLogin(session) else { return }
            attempts.finish(key, for: planID, kind: kind)
            // A read already underway can contain a pre-write snapshot. Apply
            // the returned value now, then refresh all visible Plan surfaces.
            readID = nil
            if let index = plans.firstIndex(where: { $0.id == planID }) {
                let current = plans[index]
                // A different answer may have arrived from another device
                // while this receipt was delayed. Reconcile it on the next read.
                if field.unchanged(from: original, to: current) {
                    plans[index] = kind == .outcome
                        ? current.replacingViewerOutcome(with: receipt.value)
                        : current.replacingViewerMeetAgain(with: receipt.value)
                }
                feedback[field] = ResponseFeedback(issue: nil)
            }
            if kind == .outcome { NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil) }
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
        } catch {
            guard owner == login, login == PlanLogin(session) else { return }
            attempts.failed(key, for: planID, kind: kind, error: error)
            // Reads started before the failure cannot confirm this attempt or
            // replace the last known answer and dismiss the card's error.
            readID = nil
            guard !(error is CancellationError), !Task.isCancelled,
                  let current = plans.first(where: { $0.id == planID }) else { return }
            // An answer already refreshed from another surface supersedes
            // this attempt. A timeout on an unrelated card must stay visible.
            feedback[field] = ResponseFeedback(issue: field.unchanged(from: original, to: current)
                                               ? error.localizedDescription : nil)
        }
    }
}

struct NativeSmallGroupSignals: Decodable, Hashable, Sendable {
    let verifiedStudent: Bool
    let school: String?
    let sharedLanguages: [String]
    let topic: String
    let meetingPreference: String?
}

struct NativeSmallGroupOpportunity: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let topic: String
    let title: String
    let description: String?
    let startAt: String
    let endAt: String
    let location: String?
    let responseDeadline: String
    let status: String
    let responseStatus: String
    let limitedSignals: NativeSmallGroupSignals
    let groupChatId: String?
}

private struct NativeSmallGroupListPayload: Decodable, Sendable {
    let opportunities: [NativeSmallGroupOpportunity]
}

private struct NativeSmallGroupResponseRequest: Encodable, Sendable { let status: String }
private struct NativeSmallGroupResponsePayload: Decodable, Sendable {
    let status: String
    let groupChatId: String?
}

@MainActor
@Observable
final class SmallGroupPilotStore {
    private(set) var opportunities: [NativeSmallGroupOpportunity] = []
    private(set) var isLoading = false
    private(set) var mutatingID: String?
    private(set) var issue: String?

    func load(using session: SessionStore) async {
        isLoading = true
        issue = nil
        defer { isLoading = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            opportunities = []
            return
        }
        #endif
        do {
            let response: APIEnvelope<NativeSmallGroupListPayload> = try await session.sendAuthorized(
                "api/v1/social-group-opportunities"
            )
            opportunities = response.data.opportunities
        } catch { issue = error.localizedDescription }
    }

    func respond(
        _ status: String,
        to opportunity: NativeSmallGroupOpportunity,
        using session: SessionStore
    ) async -> String? {
        guard mutatingID == nil else { return nil }
        mutatingID = opportunity.id
        issue = nil
        defer { mutatingID = nil }
        do {
            let response: APIEnvelope<NativeSmallGroupResponsePayload> = try await session.sendAuthorized(
                "api/v1/social-group-opportunities/\(opportunity.id)/response",
                method: .post,
                body: NativeSmallGroupResponseRequest(status: status),
                idempotencyKey: UUID().uuidString
            )
            await load(using: session)
            return response.data.groupChatId
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }
}
