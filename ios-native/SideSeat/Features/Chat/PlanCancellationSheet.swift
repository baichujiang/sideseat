import SwiftUI
import Observation

@MainActor @Observable
final class PlanRebookingLaunch {
    static let shared = PlanRebookingLaunch()

    struct Scope: Equatable {
        let userID: String?
        let generation: UInt64
        let weeklyIntentEnabled: Bool

        @MainActor static func current(_ session: SessionStore) -> Self {
            Self(userID: session.currentUser?.id, generation: session.authorizationGeneration,
                 weeklyIntentEnabled: ActionToPlanV2Store.shared.isWeeklyIntentEnabled)
        }

        func allows(_ plan: NativePlanRequest, viewerID: String) -> Bool {
            weeklyIntentEnabled && userID == viewerID && !viewerID.isEmpty &&
                (plan.proposer.id == viewerID || plan.receiver.id == viewerID) &&
                (plan.status == "CANCELED" || plan.cancellation != nil)
        }
    }

    private var pending: (plan: NativePlanRequest, scope: Scope)?
    var pendingID: String? { pending?.plan.id }

    func prepare(_ plan: NativePlanRequest, viewerID: String, in scope: Scope) -> Bool {
        guard scope.allows(plan, viewerID: viewerID) else { return false }
        pending = (plan, scope)
        return true
    }

    func consume(in scope: Scope) -> NativePlanRequest? {
        guard let pending else { return nil }
        // A tab switch may finish after logout or a feature change. Never revive that draft.
        self.pending = nil
        guard pending.scope == scope else { return nil }
        return pending.plan
    }
}

/// Withdrawing a proposal and cancelling a confirmed plan use the same path
/// and id. Bind the request and retry key to what the person actually saw.
struct DirectPlanCancellationInput: Encodable, Sendable {
    let expectedStatus: String
    let reasonCode: String?
    let note: String

    init?(shown: NativePlanRequest, latest: NativePlanRequest?, reasonCode: String?, note: String) {
        guard shown.cancellation == nil, ["PENDING", "ACCEPTED"].contains(shown.status) else { return nil }
        if let latest {
            guard latest.cancellation == nil, latest.id == shown.id, latest.connectionId == shown.connectionId,
                  latest.status == shown.status else { return nil }
        }
        expectedStatus = shown.status
        self.reasonCode = reasonCode
        self.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func retryKey(for id: String) -> String {
        "cancel:\(id):\(expectedStatus):\(reasonCode ?? ""):\(note)"
    }
}

struct PlanCancellationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let plan: NativePlanRequest
    let issue: String?
    let submit: (String?, String) async -> Bool
    @State private var reason = ""
    @State private var note = ""
    @State private var submitting = false
    private var confirmed: Bool { plan.status == "ACCEPTED" }
    private var late: Bool { confirmed && (plan.startDate ?? .distantFuture).timeIntervalSinceNow < 7200 }
    static let reasons = ["SCHEDULE_CHANGED", "UNWELL", "SAFETY", "OTHER"]
    static func reasonLabel(_ code: String) -> String {
        AppLocalization.string(String.LocalizationValue(["SCHEDULE_CHANGED": "Schedule changed", "UNWELL": "Not feeling well",
            "SAFETY": "Not comfortable meeting", "OTHER": "Other reason"][code] ?? "Other reason"))
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(plan.title).font(.headline)
                    if let start = plan.startDate { Text(start, format: .dateTime.month().day().hour().minute()) }
                    Text(confirmed ? "This removes the plan from both calendars and notifies the other person. Your chat stays available." : "The other person will be notified. Any previously confirmed time stays unchanged.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if late {
                    Section {
                        Label("They may already be preparing or on their way. Please choose a reason.", systemImage: "exclamationmark.circle")
                            .foregroundStyle(.orange)
                    }
                }
                Section {
                    Picker(late ? "Reason (required)" : "Reason (optional)", selection: $reason) {
                        Text("Choose a reason").tag("")
                        ForEach(Self.reasons, id: \.self) { Text(Self.reasonLabel($0)).tag($0) }
                    }.accessibilityIdentifier("plan-cancel-reason")
                    TextField("Add a note (optional)", text: $note, axis: .vertical)
                        .lineLimit(2...4).accessibilityIdentifier("plan-cancel-note")
                        .onChange(of: note) { if note.count > 240 { note = String(note.prefix(240)) } }
                    Text("Your reason and note are shared with the other person.").font(.caption).foregroundStyle(.secondary)
                }
                if let issue { Section { Text(AppLocalization.string(String.LocalizationValue(issue))).foregroundStyle(.red) } }
                Section {
                    Button(role: .destructive) {
                        submitting = true
                        Task {
                            let success = await submit(reason.isEmpty ? nil : reason, note)
                            submitting = false
                            if success { dismiss() }
                        }
                    } label: {
                        HStack { Text(confirmed ? "Confirm cancellation" : "Confirm withdrawal"); if submitting { ProgressView() } }
                    }
                    .disabled(submitting || (late && reason.isEmpty))
                    .accessibilityIdentifier("plan-cancel-confirm")
                }
            }
            .navigationTitle(confirmed ? "Cancel plan" : "Withdraw proposal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Label("Keep plan", systemImage: "xmark").labelStyle(.iconOnly) }
                        .disabled(submitting)
                }
            }
            .interactiveDismissDisabled(submitting)
        }
    }
}

struct NativeCancellationNotice: Decodable, Identifiable {
    let id: String
    let actorName: String
    let wasConfirmed: Bool
    let plan: NativePlanRequest
    var summary: String {
        let action = AppLocalization.string(wasConfirmed ? "canceled the plan" : "withdrew the proposal")
        let time = plan.startDate?.formatted(date: .abbreviated, time: .shortened) ?? ""
        return "\(actorName) \(action)\n\(plan.title)\n\(time)"
    }
}

@MainActor @Observable
final class PlanCancellationNoticeStore {
    private(set) var current: NativeCancellationNotice?
    private var owner: PlanLogin?
    private var loadID: UUID?
    private let defaults: UserDefaults
    private var pendingAcknowledgments: Set<String> = []

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func reset() {
        current = nil
        owner = nil
        loadID = nil
        pendingAcknowledgments.removeAll()
    }

    func visibleNotice(using session: SessionStore) -> NativeCancellationNotice? {
        owner == PlanLogin(session) ? current : nil
    }

    func refresh(using session: SessionStore) async {
        guard !Task.isCancelled else { return }
        let login = PlanLogin(session)
        if owner != login { reset() }
        guard session.canMakeAuthenticatedRequests, let userID = login.userID, loadID == nil else { return }
        let storageKey = "plan-cancellation-acks.\(userID)"
        if owner == nil {
            owner = login
            pendingAcknowledgments = Set(defaults.stringArray(forKey: storageKey) ?? [])
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-cancellation-notice"),
               !defaults.bool(forKey: "ui-cancel-notice-ack"), current == nil,
               let plan = UITestingChatFixtures.directPage(connectionID: "ui-connection").messages.compactMap(\.planRequest).first {
                current = NativeCancellationNotice(id: "ui-cancel-notice", actorName: "米娜", wasConfirmed: true, plan: plan)
            }
            return
        }
        #endif
        let requestID = UUID()
        loadID = requestID
        defer { if loadID == requestID { loadID = nil } }
        func isCurrent() -> Bool {
            !Task.isCancelled && loadID == requestID && owner == login && PlanLogin(session) == login
        }
        do {
            for id in pendingAcknowledgments {
                struct Ack: Decodable { let acknowledged: Bool }
                guard isCurrent() else { return }
                do {
                    let result: APIEnvelope<Ack> = try await session.sendAuthorized("api/v1/me/plan-cancellations/\(id)", method: .patch)
                    guard isCurrent() else { return }
                    if result.data.acknowledged { pendingAcknowledgments.remove(id) }
                } catch let APIClientError.server(status, _) where status == 404 {
                    guard isCurrent() else { return }
                    pendingAcknowledgments.remove(id)
                } catch { /* Retry on resume; keep locally acknowledged notices hidden. */ }
            }
            guard isCurrent() else { return }
            defaults.set(Array(pendingAcknowledgments), forKey: storageKey)
            struct Payload: Decodable { let notices: [NativeCancellationNotice] }
            let response: APIEnvelope<Payload> = try await session.sendAuthorized("api/v1/me/plan-cancellations")
            guard isCurrent() else { return }
            if current == nil {
                current = response.data.notices.first { !pendingAcknowledgments.contains($0.id) }
                if current != nil {
                    await HomeScheduleCache.shared.clear()
                    guard isCurrent() else { return }
                    NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
                    NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
                    NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
                }
            }
        } catch { /* Persistent server notices will be fetched on the next foreground refresh. */ }
    }
    @discardableResult
    func acknowledge(using session: SessionStore, noticeID: String? = nil) -> Bool {
        guard let current = visibleNotice(using: session), let userID = owner?.userID,
              noticeID == nil || noticeID == current.id else { return false }
        self.current = nil
        #if DEBUG
        if current.id == "ui-cancel-notice" {
            defaults.set(true, forKey: "ui-cancel-notice-ack")
            return true
        }
        #endif
        pendingAcknowledgments.insert(current.id)
        defaults.set(Array(pendingAcknowledgments), forKey: "plan-cancellation-acks.\(userID)")
        Task { await refresh(using: session) }
        return true
    }
}
