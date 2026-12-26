import SwiftUI

struct PlanSafetyMenu: View {
    @Environment(SessionStore.self) private var session
    @State private var showingReport = false
    @State private var confirmingBlock = false
    @State private var working = false
    @State private var notice: String?
    @State private var reported = false
    @State private var pendingRequest: Request?
    @State private var requestKey = UUID().uuidString
    let token: String
    let onBlocked: () -> Void

    private struct Request: Encodable, Equatable, Sendable {
        let action: String
        var reason: String?
        var details: String?
    }

    private struct Result: Decodable, Sendable { let action: String }

    var body: some View {
        Menu {
            Button("Report organizer", systemImage: "flag") { showingReport = true }
                .accessibilityIdentifier("plan-report")
            Button("Block organizer", systemImage: "hand.raised", role: .destructive) { confirmingBlock = true }
                .accessibilityIdentifier("plan-block")
        } label: {
            if working { ProgressView() }
            else { Label("Safety", systemImage: "ellipsis").labelStyle(.iconOnly) }
        }
        .disabled(working)
        .accessibilityIdentifier("plan-safety")
        .sheet(isPresented: $showingReport, onDismiss: {
            if reported { reported = false; notice = AppLocalization.string("Report sent") }
        }) {
            ChatReportSheet(title: AppLocalization.string("Report organizer")) { reason, details in
                let failure = await send(Request(action: "REPORT", reason: reason.rawValue, details: details.isEmpty ? nil : details))
                reported = failure == nil
                return failure
            }
        }
        .confirmationDialog("Block organizer", isPresented: $confirmingBlock, titleVisibility: .visible) {
            Button("Block organizer", role: .destructive) {
                Task {
                    if let issue = await send(Request(action: "BLOCK")) {
                        notice = issue
                    } else {
                        onBlocked()
                        for name in [Notification.Name.sideSeatPlansNeedsRefresh, .sideSeatCalendarNeedsRefresh,
                                     .sideSeatInboxNeedsRefresh, .sideSeatTogetherNeedsRefresh] {
                            NotificationCenter.default.post(name: name, object: nil)
                        }
                    }
                }
            }
        } message: {
            Text("Blocking ends contact and may cancel shared plans for everyone.")
        }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button("OK") { notice = nil }
        }
    }

    private func send(_ request: Request) async -> String? {
        working = true
        defer { working = false }
        if pendingRequest != request {
            pendingRequest = request
            requestKey = UUID().uuidString
        }
        do {
            let response: APIEnvelope<Result> = try await session.sendAuthorized(
                "api/v1/time-polls/\(token)/safety", method: .post, body: request, idempotencyKey: requestKey)
            guard response.data.action == request.action else { throw URLError(.badServerResponse) }
            pendingRequest = nil
            return nil
        } catch { return error.localizedDescription }
    }
}
