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

@MainActor
@Observable
final class PlansStore {
    private(set) var plans: [NativePlanRequest] = []
    private let refresh = PlanListRefresh()
    var isLoading: Bool { refresh.isLoading }
    private(set) var hasLoaded = false
    private(set) var issue: String?
    private(set) var mutatingOutcomeID: String?

    func load(using session: SessionStore) async {
        await refresh.run { await self.readPlans(using: session) }
    }

    private func readPlans(using session: SessionStore) async {
        let generation = session.authorizationGeneration
        issue = nil
        defer {
            if generation == session.authorizationGeneration && !Task.isCancelled { hasLoaded = true }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
            && !ProcessInfo.processInfo.arguments.contains("--ui-testing-time-poll-live") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plan-navigation") {
                plans = UITestingChatFixtures.planNavigationPage(connectionID: "ui-connection").messages.compactMap(\.planRequest)
                return
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-plans-loading") {
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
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
            let response: APIEnvelope<NativePlansListPayload> = try await session.sendAuthorized("api/v1/plans")
            guard generation == session.authorizationGeneration, !Task.isCancelled else { return }
            plans = response.data.plans
        } catch is CancellationError {
            return
        } catch {
            guard generation == session.authorizationGeneration, !Task.isCancelled else { return }
            issue = error.localizedDescription
        }
    }

    func recordOutcome(
        _ value: String,
        for planID: String,
        using session: SessionStore
    ) async {
        guard mutatingOutcomeID == nil else { return }
        mutatingOutcomeID = planID
        issue = nil
        defer { mutatingOutcomeID = nil }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            plans = plans.map {
                $0.id == planID ? $0.replacingViewerOutcome(with: value) : $0
            }
            NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
            return
        }
        #endif
        do {
            let body = NativePlanOutcomeRequest(value: value)
            let _: APIEnvelope<NativePlanOutcomeEnvelope> = try await session.sendAuthorized(
                "api/v1/plans/\(planID)/outcome",
                method: .post,
                body: body,
                idempotencyKey: UUID().uuidString
            )
            await load(using: session)
            NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
        } catch { issue = error.localizedDescription }
    }

    func recordMeetAgain(_ value: String, for planID: String, using session: SessionStore) async {
        guard mutatingOutcomeID == nil else { return }
        mutatingOutcomeID = planID
        issue = nil
        defer { mutatingOutcomeID = nil }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            plans = plans.map { $0.id == planID ? $0.replacingViewerMeetAgain(with: value) : $0 }
            return
        }
        #endif
        do {
            let _: APIEnvelope<NativePlanMeetAgainEnvelope> = try await session.sendAuthorized(
                "api/v1/plans/\(planID)/meet-again", method: .post,
                body: NativePlanMeetAgainRequest(value: value), idempotencyKey: UUID().uuidString
            )
            await load(using: session)
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
        } catch { issue = error.localizedDescription }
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
