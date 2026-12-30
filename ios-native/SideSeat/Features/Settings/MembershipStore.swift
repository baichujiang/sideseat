import Foundation
import Observation

struct NativeMembership: Decodable, Sendable {
    let tier: String
    let plusExpiresAt: String?
    let alreadyRedeemed: Bool?
    var storeKit: PlusOffer? = nil

    var expirationDate: Date? {
        guard let plusExpiresAt else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: plusExpiresAt) ?? ISO8601DateFormatter().date(from: plusExpiresAt)
    }

    var isPlus: Bool { hasPlus(at: Date()) }

    func hasPlus(at date: Date) -> Bool {
        tier == "PLUS" && (expirationDate ?? .distantPast) > date
    }

    var includesGift: Bool {
        guard isPlus, let expirationDate, let storeKit else { return false }
        if storeKit.subscriptionExpiresAt == nil { return true }
        guard let end = storeKit.subscriptionEnd else { return false }
        return expirationDate > end
    }

    var displayName: String { isPlus ? "Plus" : AppLocalization.string("Free membership") }
}

@MainActor
@Observable
final class MembershipStore {
    private(set) var membership: NativeMembership? {
        didSet { scheduleExpiry() }
    }
    private var revision: UInt64 = 0
    @ObservationIgnored private var expiryTask: Task<Void, Never>?

    deinit { expiryTask?.cancel() }

    // isPlus depends on the clock. Invalidate its readers once at the deadline
    // without replacing verified data, advancing revision or starting a purchase.
    private func scheduleExpiry() {
        expiryTask?.cancel()
        expiryTask = nil
        guard let membership, membership.tier == "PLUS",
              let expiry = membership.expirationDate, expiry > Date() else { return }
        expiryTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(max(0, expiry.timeIntervalSinceNow)), tolerance: .zero)
            } catch { return }
            guard !Task.isCancelled, let self else { return }
            if expiry > Date() {
                // A backwards wall-clock change moved the deadline.
                self.scheduleExpiry()
                return
            }
            self.withMutation(keyPath: \.membership) {}
        }
    }

    // A GET that started before Apple delivery must not overwrite its newer projection.
    func applyVerifiedMembership(_ updated: NativeMembership) {
        revision &+= 1
        updated.storeKit?.reconcileApproval()
        membership = updated
        issue = nil
    }

    @discardableResult
    func receiveDelivery(_ notification: Notification, epoch: UInt64) -> PlusDeliveryUpdate? {
        guard let event = notification.object as? PlusDeliveryUpdate, event.epoch == epoch else { return nil }
        // Unfinished purchases belong to the App Store account and may predate this login.
        let current = membership?.storeKit?.appAccountToken
        if let updated = event.membership {
            guard updated.storeKit?.appAccountToken == event.appAccountToken else { return nil }
            if let current, current != event.appAccountToken { return nil }
            applyVerifiedMembership(updated)
        } else if current != event.appAccountToken {
            return nil
        }
        return event
    }

    private(set) var isLoading = false
    private(set) var isRedeeming = false
    private(set) var issue: String?
    private(set) var confirmation: String?

    /// Only a response applied by this read may authorize a purchase. An
    /// earlier free membership can stay visible while the network is down.
    @discardableResult
    func load(using session: SessionStore) async -> Bool {
        guard !isLoading, !isRedeeming, !Task.isCancelled else { return false }
        let epoch = session.authorizationGeneration
        let baseline = revision
        isLoading = true
        defer { isLoading = false }
        #if DEBUG
        // The simulated login has no API credentials, like the other UI fixtures.
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"),
           !ProcessInfo.processInfo.arguments.contains("--ui-testing-time-poll-live") {
            let plus = ProcessInfo.processInfo.arguments.contains("--ui-testing-plus-member")
            let expired = ProcessInfo.processInfo.arguments.contains("--ui-testing-plus-expired")
            membership = NativeMembership(tier: plus || expired ? "PLUS" : "FREE",
                plusExpiresAt: plus || expired ? ISO8601DateFormatter().string(from: Date().addingTimeInterval(expired ? -60 : 86400)) : nil, alreadyRedeemed: nil)
            issue = nil
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeMembership> = try await session.sendAuthorized("api/v1/me/membership")
            guard !Task.isCancelled, epoch == session.authorizationGeneration, revision == baseline else { return false }
            applyVerifiedMembership(response.data)
            return true
        } catch {
            guard !Task.isCancelled, epoch == session.authorizationGeneration, revision == baseline else { return false }
            issue = AppLocalization.string(String.LocalizationValue(error.localizedDescription))
            return false
        }
    }

    func redeem(_ code: String, using session: SessionStore) async -> Bool {
        guard !isRedeeming, !isLoading else { return false }
        isRedeeming = true
        issue = nil
        confirmation = nil
        defer { isRedeeming = false }
        struct Request: Encodable { let code: String }
        do {
            let response: APIEnvelope<NativeMembership> = try await session.sendAuthorized(
                "api/v1/me/membership/redeem", method: .post,
                body: Request(code: code.trimmingCharacters(in: .whitespacesAndNewlines))
            )
            membership = response.data
            confirmation = AppLocalization.string(response.data.alreadyRedeemed == true
                ? "You have already redeemed this invitation code."
                : "Invitation redeemed. Your Plus membership is active.")
            return true
        } catch {
            if case APIClientError.server(_, let payload) = error, payload.field == "code" {
                issue = AppLocalization.string("This invitation code is invalid, expired, or fully redeemed.")
            } else { issue = AppLocalization.string(String.LocalizationValue(error.localizedDescription)) }
            return false
        }
    }
}
