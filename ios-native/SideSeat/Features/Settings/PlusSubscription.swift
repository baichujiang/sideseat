import CryptoKit
import Foundation
import Network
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

    func requiresResubscriptionCheck(account: UUID?, expiresAt: Date?, now: Date = Date()) -> Bool {
        guard let account, !canUseHistory(account), let expiresAt else { return false }
        return expiresAt <= now
    }

    static let monthlyID = "app.sideseat.plus.monthly"

    var subscriptionEnd: Date? {
        guard let subscriptionExpiresAt else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: subscriptionExpiresAt) ?? ISO8601DateFormatter().date(from: subscriptionExpiresAt)
    }

    var hasActiveSubscription: Bool { (subscriptionEnd ?? .distantPast) > Date() }

    // One local hint per account and product. Never persist a receipt or grant access from it.
    private var approvalKey: String {
        let identity = appAccountToken.uuidString + "|" + productId
        return "sideseat.plus.pending." + Data(SHA256.hash(data: Data(identity.utf8))).base64EncodedString()
    }

    func approvalPending(in defaults: UserDefaults = .standard) -> Bool {
        !hasActiveSubscription && defaults.bool(forKey: approvalKey)
    }

    func setApprovalPending(_ pending: Bool, in defaults: UserDefaults = .standard) {
        if pending { defaults.set(true, forKey: approvalKey) }
        else { defaults.removeObject(forKey: approvalKey) }
    }

    func recordPendingApproval(_ result: Product.PurchaseResult) {
        if case .pending = result { setApprovalPending(true) }
    }

    func reconcileApproval(in defaults: UserDefaults = .standard) {
        if hasActiveSubscription { setApprovalPending(false, in: defaults) }
    }

    var acceptsNewPurchase: Bool { purchasingEnabled && productId == Self.monthlyID }
}

extension Notification.Name {
    static let sideSeatSubscriptionUpdated = Notification.Name("SideSeat.subscription.updated")
}

/// Scoped to the signed-in session. A delayed response must never update a different account.
struct PlusDeliveryUpdate: Sendable {
    let epoch: UInt64
    let appAccountToken: UUID
    let membership: NativeMembership?
}

struct PlusRecoveryPath {
    private var online = false

    mutating func shouldRetry(connected: Bool) -> Bool {
        defer { online = connected }
        return connected && !online
    }
}

/// A verified transaction remains unfinished until the API binds it to the correct account.
@MainActor
enum PlusTransactionDelivery {
    /// A cached account can start recovery before it has an access token.
    /// Only a pending delivery invokes sendAuthorized's shared token refresh.
    static func recoveryEpoch(for session: SessionStore) -> UInt64? {
        guard session.phase == .signedIn, session.currentUser != nil,
              session.canMakeAuthenticatedRequests || session.shouldAutomaticallyRetryConnection else { return nil }
        return session.authorizationGeneration
    }

    static func listen(using session: SessionStore) async {
        guard let epoch = recoveryEpoch(for: session) else { return }
        for await update in Transaction.updates {
            guard !Task.isCancelled, epoch == recoveryEpoch(for: session) else { break }
            await recover(update, session: session)
        }
    }

    /// The first online event runs a sweep on foreground entry. Subsequent
    /// sweeps require a real offline-to-online transition. Never poll StoreKit.
    static func recoverWhileActive(using session: SessionStore) async {
        guard let epoch = recoveryEpoch(for: session) else { return }
        let monitor = NWPathMonitor()
        let (paths, sender) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(2))
        monitor.pathUpdateHandler = { path in sender.yield(path.status == .satisfied) }
        monitor.start(queue: DispatchQueue(label: "app.sideseat.plus.network"))
        defer {
            monitor.cancel()
            sender.finish()
        }
        var state = PlusRecoveryPath()
        for await connected in paths {
            guard !Task.isCancelled, epoch == recoveryEpoch(for: session) else { break }
            if state.shouldRetry(connected: connected) {
                await retryUnfinished(using: session, epoch: epoch)
            }
        }
    }

    static func retryUnfinished(using session: SessionStore, epoch: UInt64) async {
        for await update in Transaction.unfinished {
            guard !Task.isCancelled, epoch == recoveryEpoch(for: session) else { break }
            await recover(update, session: session)
        }
    }

    private static func recover(_ result: VerificationResult<Transaction>, session: SessionStore) async {
        guard case .verified(let transaction) = result, transaction.productID == PlusOffer.monthlyID,
              let token = transaction.appAccountToken else { return }
        let epoch = session.authorizationGeneration
        do {
            _ = try await deliver(result, using: session)
        } catch {
            // Keep the transaction for the next recovery attempt. Never expose a signed payload in logs.
            guard !Task.isCancelled, epoch == session.authorizationGeneration else { return }
            if let status = (error as? APIClientError)?.statusCode, (400..<500).contains(status), status != 429 { return }
            NotificationCenter.default.post(name: .sideSeatSubscriptionUpdated,
                object: PlusDeliveryUpdate(epoch: epoch, appAccountToken: token, membership: nil))
        }
    }

    @discardableResult
    static func deliver(_ result: VerificationResult<Transaction>, using session: SessionStore) async throws -> NativeMembership {
        guard case .verified(let transaction) = result, transaction.productID == PlusOffer.monthlyID,
              let token = transaction.appAccountToken else { throw StoreKitError.notAvailableInStorefront }
        let epoch = session.authorizationGeneration
        let response: APIEnvelope<NativeMembership> = try await session.sendAuthorized(
            "api/v1/me/membership/transactions", method: .post,
            body: NativeStoreKitAcknowledgeRequest(signedTransaction: result.jwsRepresentation))
        guard epoch == session.authorizationGeneration,
              response.data.storeKit?.appAccountToken == token else {
            throw SessionError.authenticationRequired
        }
        response.data.storeKit?.reconcileApproval()
        await transaction.finish()
        guard epoch == session.authorizationGeneration else { throw SessionError.authenticationRequired }
        NotificationCenter.default.post(name: .sideSeatSubscriptionUpdated,
            object: PlusDeliveryUpdate(epoch: epoch, appAccountToken: token, membership: response.data))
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
    private var pendingAccount: UUID?

    func awaitingApproval(for offer: PlusOffer) -> Bool {
        pendingAccount == offer.appAccountToken && offer.productId == PlusOffer.monthlyID && !offer.hasActiveSubscription
    }

    func clearDeclinedRequest(_ offer: PlusOffer) {
        guard awaitingApproval(for: offer), !working else { return }
        offer.setApprovalPending(false)
        pendingAccount = nil
        message = nil
    }

    func receivedDelivery(_ event: PlusDeliveryUpdate) {
        if event.membership == nil {
            message = AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases.")
        } else {
            if event.membership?.storeKit?.hasActiveSubscription == true { pendingAccount = nil }
            message = nil
        }
    }

    func refresh(_ offer: PlusOffer?, loadProduct: Bool = true) async {
        offer?.reconcileApproval()
        pendingAccount = offer?.approvalPending() == true ? offer?.appAccountToken : nil
        guard let offer, loadProduct, offer.acceptsNewPurchase else { product = nil; return }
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

    func requestableProduct(for offer: PlusOffer) -> Product? {
        guard !working, !offer.approvalPending(), offer.acceptsNewPurchase,
              let product, product.id == offer.productId else { return nil }
        return product
    }

    func purchaseOffer(_ offer: PlusOffer, using session: SessionStore, store: MembershipStore) async -> PlusOffer? {
        let epoch = session.authorizationGeneration
        guard store.membership?.isPlus != true else { return nil }
        let refreshed = await store.load(using: session)
        guard !Task.isCancelled, epoch == session.authorizationGeneration, store.membership?.isPlus != true else { return nil }
        guard refreshed, let fresh = store.membership?.storeKit, fresh.acceptsNewPurchase,
              fresh.appAccountToken == offer.appAccountToken,
              fresh.purchaseEnvironment == offer.purchaseEnvironment else {
            if store.issue == nil { message = AppLocalization.string("Subscriptions are currently unavailable.") }
            return nil
        }
        guard !fresh.approvalPending() else { pendingAccount = fresh.appAccountToken; return nil }
        return fresh
    }

    func purchase(offer: PlusOffer, using session: SessionStore, store: MembershipStore) async {
        guard let product = requestableProduct(for: offer) else { return }
        working = true
        message = nil
        defer { working = false }
        let epoch = session.authorizationGeneration
        do {
            // An expired chain can keep its original transaction identifier on resubscription.
            if let history = await Transaction.latest(for: product.id) {
                guard epoch == session.authorizationGeneration else { return }
                guard case .verified(let prior) = history, prior.productID == product.id else {
                    message = AppLocalization.string("Subscriptions are currently unavailable.")
                    return
                }
                if !offer.canUseHistory(prior.appAccountToken) {
                    guard offer.requiresResubscriptionCheck(account: prior.appAccountToken, expiresAt: prior.expirationDate) else {
                        message = AppLocalization.string("Sign in to the SideSeat account you used to subscribe.")
                        return
                    }
                    // No old access is restored. Only the server can confirm Apple expiry and account deletion.
                    struct Permission: Decodable, Sendable { let canResubscribe: Bool }
                    do {
                        guard epoch == session.authorizationGeneration else { return }
                        let permission: APIEnvelope<Permission> = try await session.sendAuthorized(
                            "api/v1/me/membership/resubscription", method: .post,
                            body: NativeStoreKitAcknowledgeRequest(signedTransaction: history.jwsRepresentation))
                        guard epoch == session.authorizationGeneration, permission.data.canResubscribe else { return }
                    } catch {
                        guard epoch == session.authorizationGeneration else { return }
                        message = (error as? APIClientError)?.statusCode == 409
                            ? AppLocalization.string("Sign in to the SideSeat account you used to subscribe.")
                            : AppLocalization.string("Subscriptions are currently unavailable.")
                        return
                    }
                } else if prior.revocationDate == nil, let end = prior.expirationDate, end > Date() {
                    await finishPurchase(history, using: session, store: store)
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
            guard epoch == session.authorizationGeneration,
                  let fresh = await purchaseOffer(offer, using: session, store: store),
                  !Task.isCancelled, epoch == session.authorizationGeneration, store.membership?.isPlus != true else { return }
            let result = try await product.purchase(options: [.appAccountToken(fresh.appAccountToken)])
            // A switch during the Apple sheet must not attach this request to a new login.
            fresh.recordPendingApproval(result)
            guard epoch == session.authorizationGeneration else { return }
            switch result {
            case .success(let verification):
                await finishPurchase(verification, using: session, store: store)
            case .pending:
                if store.membership?.storeKit?.hasActiveSubscription == true { fresh.setApprovalPending(false) }
                else { pendingAccount = fresh.appAccountToken }
            case .userCancelled: break
            @unknown default:
                message = AppLocalization.string("Purchase couldn’t be completed.")
            }
        } catch StoreKitError.userCancelled {
            return
        } catch {
            guard epoch == session.authorizationGeneration else { return }
            message = AppLocalization.string("Purchase couldn’t be completed.")
        }
    }

    // Both a previous payment and a new StoreKit success have reached the
    // delivery stage. A server outage here must not suggest paying again.
    private func finishPurchase(_ verification: VerificationResult<Transaction>, using session: SessionStore,
                                store: MembershipStore, reportInactive: Bool = true) async {
        let epoch = session.authorizationGeneration
        do {
            let confirmed = try await PlusTransactionDelivery.deliver(verification, using: session)
            guard session.authorizationGeneration == epoch else { return }
            store.applyVerifiedMembership(confirmed)
            if confirmed.storeKit?.hasActiveSubscription == true {
                pendingAccount = nil
                message = nil
            } else if reportInactive {
                message = AppLocalization.string("No active Plus subscription was found.")
            }
        } catch {
            guard session.authorizationGeneration == epoch else { return }
            message = deliveryMessage(error)
        }
    }

    func checkPendingPurchase(_ offer: PlusOffer, using session: SessionStore, store: MembershipStore,
                              loadProduct: Bool) async {
        guard !working, !store.isLoading, !store.isRedeeming, awaitingApproval(for: offer),
              store.membership?.storeKit?.appAccountToken == offer.appAccountToken else { return }
        let epoch = session.authorizationGeneration
        working = true
        message = nil
        defer { working = false }
        // Approval can arrive while the app stays online but the first
        // delivery fails. Retry only verified local payments for this account.
        for await update in Transaction.unfinished {
            guard !Task.isCancelled, epoch == session.authorizationGeneration else { return }
            guard case .verified(let transaction) = update, transaction.productID == offer.productId,
                  transaction.appAccountToken == offer.appAccountToken else { continue }
            await finishPurchase(update, using: session, store: store, reportInactive: false)
            if store.membership?.storeKit?.hasActiveSubscription == true { return }
        }
        // Another device may already have delivered the approved purchase.
        guard !Task.isCancelled, epoch == session.authorizationGeneration,
              await store.load(using: session), epoch == session.authorizationGeneration else { return }
        let latest = store.membership?.storeKit
        if latest?.hasActiveSubscription == true { message = nil }
        await refresh(latest, loadProduct: loadProduct)
    }

    func restore(using session: SessionStore, store: MembershipStore) async {
        guard !working else { return }
        working = true
        message = nil
        defer { working = false }
        let epoch = session.authorizationGeneration
        do {
            try await AppStore.sync()
            var evidence = PlusRestoreEvidence()
            for await update in Transaction.currentEntitlements {
                guard epoch == session.authorizationGeneration else { return }
                if case .unverified(let transaction, _) = update {
                    evidence.recordUnverified(productID: transaction.productID)
                    continue
                }
                guard case .verified(let transaction) = update, transaction.productID == PlusOffer.monthlyID else { continue }
                let confirmed = try await PlusTransactionDelivery.deliver(update, using: session)
                guard session.authorizationGeneration == epoch else { return }
                store.applyVerifiedMembership(confirmed)
                if confirmed.storeKit?.hasActiveSubscription == true {
                    message = AppLocalization.string("Purchase restored.")
                    return
                }
            }
            guard epoch == session.authorizationGeneration else { return }
            message = evidence.message(pending: store.membership?.storeKit?.approvalPending() == true)
        } catch StoreKitError.userCancelled {
            return
        } catch {
            guard epoch == session.authorizationGeneration else { return }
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

struct PlusRestoreEvidence {
    private(set) var inconclusive = false

    mutating func recordUnverified(productID: String) {
        if productID == PlusOffer.monthlyID { inconclusive = true }
    }

    func message(pending: Bool) -> String? {
        if inconclusive {
            return AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases.")
        }
        if pending { return nil }
        return AppLocalization.string("No active Plus subscription was found.")
    }
}
