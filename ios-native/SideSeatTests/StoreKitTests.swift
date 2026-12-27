import Foundation
import Testing
@testable import SideSeat

@Suite("StoreKit")
struct StoreKitTests {
    @Test("Exposes the fixed consumable product IDs")
    func productIDs() {
        #expect(StoreKitProductIDs.all == [
            "app.sideseat.support.tier1",
            "app.sideseat.support.tier3",
            "app.sideseat.support.tier5"
        ])
        #expect(StoreKitProductIDs.finishPath == "app")
    }
}

import StoreKit
import StoreKitTest

private final class SideSeatStoreKitBundle {}

@Suite("Plus subscription", .serialized)
struct PlusSubscriptionTests {
    @Test("Current and old membership responses remain distinct from the optional tip catalog")
    func membership() throws {
        let decoder = JSONDecoder()
        let old = try decoder.decode(NativeMembership.self, from: Data(#"{"tier":"FREE","plusExpiresAt":null}"#.utf8))
        #expect(old.storeKit == nil)
        #expect(!old.isPlus)
        let data = Data(#"{"tier":"PLUS","plusExpiresAt":"2099-12-01T10:00:00.000Z","storeKit":{"productId":"app.sideseat.plus.monthly","appAccountToken":"ab42d674-130f-4684-8ddd-8bda43d2808e","purchasingEnabled":false,"subscriptionExpiresAt":null,"environment":null}}"#.utf8)
        let value = try decoder.decode(NativeMembership.self, from: data)
        #expect(value.isPlus)
        #expect(value.storeKit?.acceptsNewPurchase == false)
        #expect(value.storeKit?.hasActiveSubscription == false, "A gift cannot confirm a restored purchase")
        #expect(!StoreKitProductIDs.all.contains(PlusOffer.monthlyID))
        let wrongProduct = PlusOffer(productId: StoreKitProductIDs.all[0], appAccountToken: UUID(),
                                     purchasingEnabled: true, subscriptionExpiresAt: nil, environment: nil)
        #expect(!wrongProduct.acceptsNewPurchase)
        let account = try #require(value.storeKit)
        #expect(account.canUseHistory(account.appAccountToken))
        #expect(!account.canUseHistory(UUID()), "Another account's subscription cannot be restored directly")
        #expect(!account.canUseHistory(nil))
    }

    @Test("Recovery runs when active or reconnected without replaying duplicate path events")
    func onlineRecovery() {
        var path = PlusRecoveryPath()
        let attempts = [false, true, true, false, true].map { path.shouldRetry(connected: $0) }
        #expect(attempts == [false, true, false, false, true])
        var foreground = PlusRecoveryPath()
        let first = foreground.shouldRetry(connected: true)
        #expect(first)
    }

    @MainActor
    @Test("An offline cached login starts recovery and keeps the same task through token refresh")
    func offlineRecovery() async throws {
        let transport = PlusReconnectTransport()
        let credentials = EphemeralCredentialStore()
        await credentials.save(refreshToken: "cached-refresh")
        try await credentials.saveCachedUser(JSONDecoder().decode(CurrentUser.self, from: Data(PlusReconnectTransport.user.utf8)))
        let session = SessionStore(
            apiClient: APIClient(environment: .developmentFallback, transport: transport),
            credentialStore: credentials, device: .current
        )
        #expect(PlusTransactionDelivery.recoveryEpoch(for: session) == nil)
        await session.restoreSession()
        #expect(session.isOffline && !session.canMakeAuthenticatedRequests)
        let epoch = try #require(PlusTransactionDelivery.recoveryEpoch(for: session))
        #expect(epoch == session.authorizationGeneration)

        // A pending write can refresh its credentials without manual re-login.
        let response: APIEnvelope<NativeMembership> = try await session.sendAuthorized(
            "api/v1/me/membership/transactions", method: .post,
            body: NativeStoreKitAcknowledgeRequest(signedTransaction: "local-test-only"))
        #expect(response.data.isPlus)
        #expect(await transport.refreshes == 2)
        #expect(session.canMakeAuthenticatedRequests && !session.isOffline)
        #expect(PlusTransactionDelivery.recoveryEpoch(for: session) == epoch)
        session.installUITestingSignedOutState()
        #expect(PlusTransactionDelivery.recoveryEpoch(for: session) == nil)
        session.installUITestingSession()
        #expect(PlusTransactionDelivery.recoveryEpoch(for: session) != epoch)
    }

    @MainActor
    @Test("Delayed delivery cannot update a signed-out session or a different membership")
    func deliveryEpoch() {
        let store = MembershipStore()
        let token = UUID()
        func member(_ id: UUID, _ paid: Bool) -> NativeMembership {
            NativeMembership(tier: paid ? "PLUS" : "FREE", plusExpiresAt: paid ? "2099-12-01T10:00:00Z" : nil,
                             alreadyRedeemed: nil, storeKit: PlusOffer(productId: PlusOffer.monthlyID,
                             appAccountToken: id, purchasingEnabled: true, subscriptionExpiresAt: nil, environment: nil))
        }
        func notify(_ id: UUID, _ generation: UInt64) -> Notification {
            Notification(name: .sideSeatSubscriptionUpdated, object: PlusDeliveryUpdate(epoch: generation, appAccountToken: id, membership: member(id, true)))
        }
        store.applyVerifiedMembership(member(token, false))
        let wrongAccount = store.receiveDelivery(notify(UUID(), 1), epoch: 1)
        let stale = store.receiveDelivery(notify(token, 1), epoch: 2)
        #expect(wrongAccount == nil && stale == nil)
        #expect(store.membership?.isPlus == false)
        func failure(_ id: UUID) -> Notification {
            Notification(name: .sideSeatSubscriptionUpdated, object: PlusDeliveryUpdate(epoch: 2, appAccountToken: id, membership: nil))
        }
        let pending = failure(token)
        let unrelated = store.receiveDelivery(failure(UUID()), epoch: 2)
        let unknown = MembershipStore().receiveDelivery(pending, epoch: 2)
        #expect(unrelated == nil && unknown == nil)
        #expect(store.receiveDelivery(pending, epoch: 2) != nil)
        #expect(store.membership?.isPlus == false)
        store.receiveDelivery(notify(token, 2), epoch: 2)
        #expect(store.membership?.isPlus == true)
    }

    @Test("Only an expired transaction for a different account may ask the server about a new purchase")
    func expiredPurchase() {
        let now = Date()
        let token = UUID()
        let offer = PlusOffer(productId: PlusOffer.monthlyID, appAccountToken: token, purchasingEnabled: true,
                              subscriptionExpiresAt: nil, environment: nil)
        #expect(!offer.requiresResubscriptionCheck(account: nil, expiresAt: now, now: now))
        #expect(!offer.requiresResubscriptionCheck(account: token, expiresAt: now, now: now))
        #expect(!offer.requiresResubscriptionCheck(account: UUID(), expiresAt: nil, now: now))
        #expect(!offer.requiresResubscriptionCheck(account: UUID(), expiresAt: now.addingTimeInterval(1), now: now))
        #expect(offer.requiresResubscriptionCheck(account: UUID(), expiresAt: now, now: now))
    }

    @Test("Weekly preview uses local dates, preserves a midnight boundary and opens the Plans tab")
    @MainActor
    func weeklyDraft() throws {
        let json = #"{"plans":[{"sourceId":"reference","sourceToken":"source","title":"Study","location":null,"timeZone":"Europe/Berlin","dates":["2027-03-28","2027-03-30"],"startMinute":540,"endMinute":1440,"occurrenceDate":"2027-03-28","status":"PREVIEW","isPlus":false,"draftReady":false}]}"#
        let list = try JSONDecoder().decode(WeeklyPlanList.self, from: Data(json.utf8))
        let draft = try #require(list.plans.first)
        #expect(draft.status == .preview && !draft.draftReady)
        #expect(draft.timeLabel == "09:00 – 24:00")
        #expect(draft.dateSummary.contains("28") && draft.dateSummary.contains("30"))
        let router = DeepLinkRouter()
        router.handleNotificationURL("/web/plans")
        #expect(router.pendingTab == .plans && router.pendingRoute == nil)
        #expect(router.pendingWeeklyPlan != nil)
        #expect(router.pendingWeeklyPlan?.sourceID == nil)
        #expect(list.readyDraft(for: nil) == nil)
        let notice = ForegroundPushNotice(title: "", body: "", url: "/web/plans", userInfo: ["kind": "weekly_plan_ready"])
        #expect(notice.isPlanUpdate && !notice.updatesCalendar)
    }

    @MainActor @Test("Weekly reminders resolve only the latest matching draft in the signed-in organizer's list")
    func weeklyReminderSelection() throws {
        let router = DeepLinkRouter()
        let first = "first-series"
        let second = "second-series"
        func draft(_ id: String, plus: Bool = true, ready: Bool = true) -> WeeklyPlanDraft {
            WeeklyPlanDraft(sourceId: id, sourceToken: "private-" + id, title: "Study", location: nil,
                            timeZone: "Europe/Berlin", dates: ["2027-03-28"], startMinute: 540,
                            endMinute: 600, occurrenceDate: "2027-03-28", status: .active, isPlus: plus, draftReady: ready)
        }
        let list = WeeklyPlanList(plans: [draft(first), draft(second), draft("expired", plus: false), draft("done", ready: false)])
        router.handleNotificationURL("/web/plans?sourceId=" + first)
        let stale = try #require(router.pendingWeeklyPlan)
        let notice = ForegroundPushNotice(title: "", body: "", url: "/web/plans?sourceId=" + second,
                                          userInfo: ["kind": "weekly_plan_ready", "sourceId": second])
        let url = try #require(notice.navigationURL)
        #expect(!url.contains("private-"))
        router.handleNotificationURL(url)
        #expect(router.consumePendingTab() == .plans)
        #expect(router.consumePendingRoute() == nil)
        router.finishWeeklyPlanLink(stale)
        let link = try #require(router.pendingWeeklyPlan)
        #expect(link.sourceID == second)
        #expect(list.readyDraft(for: link.sourceID)?.sourceToken == "private-second-series")
        #expect(WeeklyPlanList(plans: []).readyDraft(for: link.sourceID) == nil)
        #expect(list.readyDraft(for: "private-second-series") == nil)
        #expect(list.readyDraft(for: "expired") == nil)
        #expect(list.readyDraft(for: "done") == nil)
        router.finishWeeklyPlanLink(link)
        #expect(router.pendingWeeklyPlan == nil)
        router.handleNotificationURL("/web/plans?sourceId=a&sourceId=b")
        #expect(router.pendingWeeklyPlan?.sourceID == nil)
        router.handleNotificationURL("/web/plans?sourceId=bad%2Fpath")
        #expect(router.pendingWeeklyPlan?.sourceID == nil)
        router.handleNotificationURL("https://www.sideseat.de/web/plans?sourceId=" + first)
        #expect(router.pendingWeeklyPlan?.sourceID == first)
        router.handleAppPath("/home")
        #expect(router.pendingWeeklyPlan == nil)
        router.handleNotificationURL(url)
        router.reset()
        #expect(router.pendingWeeklyPlan == nil)
    }

    #if targetEnvironment(simulator)
    @Test("A monthly purchase stays unfinished until delivery succeeds for its StoreKit account token")
    @MainActor
    func localStoreKit() async throws {
        let url = try #require(Bundle(for: SideSeatStoreKitBundle.self).url(forResource: "SideSeat", withExtension: "storekit"))
        let test = try SKTestSession(contentsOf: url)
        test.resetToDefaultState()
        test.disableDialogs = true
        test.clearTransactions()
        defer { test.clearTransactions(); test.resetToDefaultState() }
        let token = UUID()
        let offer = PlusOffer(productId: PlusOffer.monthlyID, appAccountToken: token, purchasingEnabled: true,
                              subscriptionExpiresAt: nil, environment: nil)
        let store = PlusSubscription()
        await store.refresh(offer)
        let product = try #require(store.product)
        #expect(!product.displayPrice.isEmpty)
        let result = try await product.purchase(options: [.appAccountToken(token)])
        guard case .success(let verification) = result, case .verified(let purchase) = verification else {
            Issue.record("Expected a verified local StoreKit purchase")
            return
        }
        #expect(purchase.productID == PlusOffer.monthlyID)
        #expect(purchase.environment == .xcode)
        #expect(purchase.appAccountToken == token)
        #expect(purchase.expirationDate != nil)
        let transport = PlusDeliveryTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .developmentFallback, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .current
        )
        session.installUITestingSession()
        func unfinishedPurchase() async -> VerificationResult<StoreKit.Transaction>? {
            for await update in StoreKit.Transaction.unfinished {
                if case .verified(let pending) = update, pending.id == purchase.id { return update }
            }
            return nil
        }

        await transport.prepare(signedTransaction: verification.jwsRepresentation, respondingFor: nil)
        do {
            try await PlusTransactionDelivery.deliver(verification, using: session)
            Issue.record("Delivery must fail while offline")
        } catch APIClientError.transport {}

        guard let retry = await unfinishedPurchase() else {
            Issue.record("An offline purchase must remain available for recovery")
            return
        }
        await transport.prepare(signedTransaction: retry.jwsRepresentation, respondingFor: UUID())
        do {
            try await PlusTransactionDelivery.deliver(retry, using: session)
            Issue.record("A different account's membership cannot confirm delivery")
        } catch SessionError.authenticationRequired {}

        guard let recovery = await unfinishedPurchase() else {
            Issue.record("An account mismatch must leave the purchase unfinished")
            return
        }
        await transport.prepare(signedTransaction: recovery.jwsRepresentation, respondingFor: token)
        let membership = try await PlusTransactionDelivery.deliver(recovery, using: session)
        #expect(membership.storeKit?.appAccountToken == token)
        #expect(membership.storeKit?.hasActiveSubscription == true)
        #expect(await transport.attempts == 3)
        let finished = await unfinishedPurchase() == nil
        #expect(finished)
        try test.forceRenewalOfSubscription(productIdentifier: PlusOffer.monthlyID)
        #expect(test.allTransactions().count >= 2)
        try test.expireSubscription(productIdentifier: PlusOffer.monthlyID)
        await store.refresh(nil)
        #expect(store.product == nil)
    }
    #endif
}

#if targetEnvironment(simulator)
private actor PlusDeliveryTransport: APITransport {
    private var expectedTransaction: String?
    private var responseToken: UUID?
    private(set) var attempts = 0

    func prepare(signedTransaction: String, respondingFor token: UUID?) {
        expectedTransaction = signedTransaction
        responseToken = token
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = try #require(request.url)
        let payload = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
        guard url.path == "/api/v1/me/membership/transactions", request.httpMethod == "POST",
              request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true,
              let expectedTransaction, !expectedTransaction.isEmpty,
              payload["signedTransaction"] == expectedTransaction else {
            Issue.record("Expected an authorized POST containing the verified StoreKit transaction")
            throw URLError(.badURL)
        }
        self.expectedTransaction = nil
        attempts += 1
        guard let responseToken else { throw URLError(.notConnectedToInternet) }
        let body = #"{"data":{"tier":"PLUS","plusExpiresAt":"2099-01-01T00:00:00Z","storeKit":{"productId":"app.sideseat.plus.monthly","appAccountToken":"\#(responseToken.uuidString)","purchasingEnabled":false,"subscriptionExpiresAt":"2099-01-01T00:00:00Z","environment":"Xcode"}}}"#
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
        return (Data(body.utf8), response)
    }
}
#endif

private actor PlusReconnectTransport: APITransport {
    static let user = #"{"id":"cached","username":"test_cached","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"}"#
    private(set) var refreshes = 0

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = try #require(request.url)
        let body: String
        switch url.path {
        case "/api/v1/auth/refresh":
            refreshes += 1
            if refreshes == 1 { throw URLError(.notConnectedToInternet) }
            body = #"{"data":{"user":\#(Self.user),"tokens":{"accessToken":"new","accessExpiresIn":900,"refreshToken":"rotated","refreshExpiresAt":"2099-01-01T00:00:00Z"}}}"#
        case "/api/v1/me/membership/transactions":
            #expect(request.httpMethod == "POST")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer new")
            body = #"{"data":{"tier":"PLUS","plusExpiresAt":"2099-01-01T00:00:00Z"}}"#
        default:
            throw URLError(.unsupportedURL)
        }
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
        return (Data(body.utf8), response)
    }
}
