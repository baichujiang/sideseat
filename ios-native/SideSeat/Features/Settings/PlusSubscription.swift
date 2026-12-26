import Foundation
import Observation
import StoreKit

struct PlusOffer: Decodable, Sendable {
    let productId: String
    let appAccountToken: UUID
    let purchasingEnabled: Bool
    let subscriptionExpiresAt: String?
    let environment: String?
    var purchaseEnvironment: String? = nil

    func canUseHistory(_ previousAccount: UUID?) -> Bool {
        previousAccount == appAccountToken
    }

    static let monthlyID = "app.sideseat.plus.monthly"

    var hasActiveSubscription: Bool {
        guard let subscriptionExpiresAt else { return false }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let end = formatter.date(from: subscriptionExpiresAt) ?? ISO8601DateFormatter().date(from: subscriptionExpiresAt)
        return (end ?? .distantPast) > Date()
    }

    var acceptsNewPurchase: Bool { purchasingEnabled && productId == Self.monthlyID }
}

extension Notification.Name {
    static let sideSeatSubscriptionUpdated = Notification.Name("SideSeat.subscription.updated")
}

/// A verified transaction remains unfinished until the API binds it to the correct account.
@MainActor
enum PlusTransactionDelivery {
    static func listen(using session: SessionStore) async {
        guard session.canMakeAuthenticatedRequests else { return }
        let epoch = session.authorizationGeneration
        async let pending: Void = retryUnfinished(using: session, epoch: epoch)
        for await update in Transaction.updates {
            guard !Task.isCancelled, epoch == session.authorizationGeneration else { break }
            await recover(update, session: session)
        }
        await pending
    }

    private static func retryUnfinished(using session: SessionStore, epoch: UInt64) async {
        for await update in Transaction.unfinished {
            guard !Task.isCancelled, epoch == session.authorizationGeneration else { break }
            await recover(update, session: session)
        }
    }

    private static func recover(_ result: VerificationResult<Transaction>, session: SessionStore) async {
        guard case .verified(let transaction) = result, transaction.productID == PlusOffer.monthlyID else { return }
        do {
            _ = try await deliver(result, using: session)
        } catch {
            // Keep the transaction for the next recovery attempt. Never expose a signed payload in logs.
            NotificationCenter.default.post(name: .sideSeatSubscriptionUpdated, object: nil,
                userInfo: ["pendingDelivery": true])
        }
    }

    @discardableResult
    static func deliver(_ result: VerificationResult<Transaction>, using session: SessionStore) async throws -> NativeMembership {
        guard case .verified(let transaction) = result, transaction.productID == PlusOffer.monthlyID,
              transaction.appAccountToken != nil else { throw StoreKitError.notAvailableInStorefront }
        let epoch = session.authorizationGeneration
        let response: APIEnvelope<NativeMembership> = try await session.sendAuthorized(
            "api/v1/me/membership/transactions", method: .post,
            body: NativeStoreKitAcknowledgeRequest(signedTransaction: result.jwsRepresentation))
        guard epoch == session.authorizationGeneration,
              response.data.storeKit?.appAccountToken == transaction.appAccountToken else {
            throw SessionError.authenticationRequired
        }
        await transaction.finish()
        NotificationCenter.default.post(name: .sideSeatSubscriptionUpdated, object: nil)
        return response.data
    }
}

@MainActor
@Observable
final class PlusSubscription {
    private(set) var product: Product?
    private(set) var working = false
    private(set) var message: String?
    private(set) var loadingProduct = false

    func refresh(_ offer: PlusOffer?) async {
        guard let offer, offer.acceptsNewPurchase else { product = nil; return }
        guard !loadingProduct else { return }
        loadingProduct = true
        defer { loadingProduct = false }
        do {
            let products = try await Product.products(for: [offer.productId])
            product = products.first { item in
                guard item.id == PlusOffer.monthlyID, item.type == .autoRenewable, !item.isFamilyShareable,
                      let period = item.subscription?.subscriptionPeriod else { return false }
                return period.value == 1 && period.unit == .month
            }
        } catch {
            product = nil
        }
    }

    func purchase(offer: PlusOffer, using session: SessionStore, store: MembershipStore) async {
        guard !working, offer.acceptsNewPurchase, let product, product.id == offer.productId else { return }
        working = true
        message = nil
        defer { working = false }
        let epoch = session.authorizationGeneration
        do {
            // An expired chain can keep its original transaction identifier on resubscription.
            if let history = await Transaction.latest(for: product.id) {
                guard case .verified(let prior) = history, offer.canUseHistory(prior.appAccountToken) else {
                    message = AppLocalization.string("Sign in to the SideSeat account you used to subscribe.")
                    return
                }
                if prior.revocationDate == nil, let end = prior.expirationDate, end > Date() {
                    let confirmed = try await PlusTransactionDelivery.deliver(history, using: session)
                    guard epoch == session.authorizationGeneration else { return }
                    store.applyVerifiedMembership(confirmed)
                    if confirmed.storeKit?.hasActiveSubscription != true {
                        message = AppLocalization.string("No active Plus subscription was found.")
                    }
                    return
                }
            }
            guard case .verified(let app) = try await AppTransaction.shared,
                  (app.environment == .production && offer.purchaseEnvironment == "Production")
                  || (app.environment == .sandbox && offer.purchaseEnvironment == "Sandbox") else {
                message = AppLocalization.string("Subscriptions are currently unavailable.")
                return
            }
            // Recheck the kill switch after a long-lived sheet or a return from Settings.
            let latest: APIEnvelope<NativeMembership> = try await session.sendAuthorized("api/v1/me/membership")
            guard epoch == session.authorizationGeneration else { return }
            store.applyVerifiedMembership(latest.data)
            guard !latest.data.isPlus else { return }
            guard let fresh = latest.data.storeKit, fresh.acceptsNewPurchase,
                  fresh.appAccountToken == offer.appAccountToken,
                  fresh.purchaseEnvironment == offer.purchaseEnvironment else {
                message = AppLocalization.string("Subscriptions are currently unavailable.")
                return
            }
            let result = try await product.purchase(options: [.appAccountToken(fresh.appAccountToken)])
            guard epoch == session.authorizationGeneration else { return }
            switch result {
            case .success(let verification):
                do {
                    let confirmed = try await PlusTransactionDelivery.deliver(verification, using: session)
                    guard session.authorizationGeneration == epoch else { return }
                    store.applyVerifiedMembership(confirmed)
                    if confirmed.storeKit?.hasActiveSubscription != true {
                        message = AppLocalization.string("No active Plus subscription was found.")
                    }
                } catch {
                    message = deliveryMessage(error)
                }
            case .pending:
                message = AppLocalization.string("Purchase is pending approval. We’ll finish it when StoreKit confirms.")
            case .userCancelled: break
            @unknown default:
                message = AppLocalization.string("Purchase couldn’t be completed.")
            }
        } catch StoreKitError.userCancelled {
            return
        } catch {
            message = AppLocalization.string("Purchase couldn’t be completed.")
        }
    }

    func restore(using session: SessionStore, store: MembershipStore) async {
        guard !working else { return }
        working = true
        message = nil
        defer { working = false }
        let epoch = session.authorizationGeneration
        do {
            try await AppStore.sync()
            for await update in Transaction.currentEntitlements {
                guard epoch == session.authorizationGeneration else { return }
                guard case .verified(let transaction) = update, transaction.productID == PlusOffer.monthlyID else { continue }
                let confirmed = try await PlusTransactionDelivery.deliver(update, using: session)
                guard session.authorizationGeneration == epoch else { return }
                store.applyVerifiedMembership(confirmed)
                message = AppLocalization.string(confirmed.storeKit?.hasActiveSubscription == true
                    ? "Purchase restored." : "No active Plus subscription was found.")
                return
            }
            message = AppLocalization.string("No active Plus subscription was found.")
        } catch StoreKitError.userCancelled {
            return
        } catch {
            message = deliveryMessage(error)
        }
    }

    private func deliveryMessage(_ error: Error) -> String {
        if case APIClientError.server(409, _) = error {
            return AppLocalization.string("Sign in to the SideSeat account you used to subscribe.")
        }
        return AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases.")
    }
}
