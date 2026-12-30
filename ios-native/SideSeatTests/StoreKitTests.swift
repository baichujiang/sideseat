import Foundation
import Testing
@testable import SideSeat

#if targetEnvironment(simulator) && DEBUG
import SwiftUI
import XCTest

// The only fixture is the signed-in organizer's membership response. The
// paywall and localized price come from MembershipView and StoreKit.
private struct FreeOrganizerTransport: APITransport {
    let account = UUID()

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url, url.host == "127.0.0.1",
              url.path == "/api/v1/me/membership", request.httpMethod == "GET",
              request.value(forHTTPHeaderField: "Authorization") != nil,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else { throw URLError(.unsupportedURL) }
        let body = #"{"data":{"tier":"FREE","plusExpiresAt":null,"storeKit":{"productId":"app.sideseat.plus.monthly","appAccountToken":"\#(account.uuidString)","purchasingEnabled":true,"subscriptionExpiresAt":null,"environment":null}}}"#
        return (Data(body.utf8), response)
    }
}

final class MembershipPreviewTests: XCTestCase {
    @MainActor
    func testFreeWeeklyOffer() async throws {
        let transport = FreeOrganizerTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .developmentFallback, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .current
        )
        session.installUITestingSession()
        let membership = MembershipStore()
        await membership.load(using: session)
        let member = try XCTUnwrap(membership.membership)
        let offer = try XCTUnwrap(member.storeKit)
        XCTAssertFalse(member.isPlus)
        XCTAssertTrue(offer.acceptsNewPurchase)
        XCTAssertEqual(offer.appAccountToken, transport.account)

        // Only opt into screenshots in an isolated German Development host.
        // Run this test alone, with --ui-testing-language=de and a loopback API.
        guard ProcessInfo.processInfo.environment["SIDESEAT_LOCAL_PAYWALL_PREVIEW"] == "1" else { return }
        let environment = try AppEnvironment.load(from: .main)
        guard environment.deployment == .development, environment.apiBaseURL.host == "127.0.0.1",
              AppLocalization.selectedLanguage == .german else {
            return XCTFail("Use a German Development test host with a loopback API.")
        }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "SideSeat", withExtension: "storekit"))
        let test = try SKTestSession(contentsOf: url)
        defer { test.resetToDefaultState() }
        test.storefront = "DEU"
        test.locale = Locale(identifier: "de_DE")
        let subscription = PlusSubscription()
        await subscription.refresh(offer)
        let product = try XCTUnwrap(subscription.product)
        XCTAssertEqual(product.id, PlusOffer.monthlyID)
        XCTAssertEqual(product.priceFormatStyle.currencyCode, "EUR")
        XCTAssertEqual(product.price, Decimal(299) / 100)
        print("Local StoreKit offer: \(product.displayPrice), \(product.priceFormatStyle.currencyCode)")

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let root = NavigationStack { MembershipView(store: membership, fromWeeklyPreview: true) }
            .environment(session)
            .environment(\.locale, AppLanguage.german.locale)
            .buttonStyle(SSActionButtonStyle(softFill: false))
            .tint(SideSeatTheme.utilityAction)
            .preferredColorScheme(.light)
        window.rootViewController = UIHostingController(rootView: root)
        window.isUserInteractionEnabled = false
        window.windowLevel = .normal + 1
        window.isHidden = false
        defer { window.isHidden = true }

        func form(in view: UIView) -> UICollectionView? {
            if let list = view as? UICollectionView { return list }
            for child in view.subviews {
                if let list = form(in: child) { return list }
            }
            return nil
        }
        func capture(_ name: String) {
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                XCTAssertTrue(window.drawHierarchy(in: window.bounds, afterScreenUpdates: true))
            }
            let attachment = XCTAttachment(image: image, quality: .original)
            attachment.name = "local-development-de-" + name
            attachment.lifetime = .keepAlways
            add(attachment)
        }

        // Wait for the real Form to replace its loading row with the offer
        // and renewal terms, then scroll through the actual help/legal links.
        for _ in 0..<100 {
            try await Task.sleep(for: .milliseconds(100))
            guard let list = form(in: window), list.numberOfSections >= 3,
                  list.numberOfItems(inSection: 1) == 7, list.numberOfItems(inSection: 2) == 3 else { continue }
            try await Task.sleep(for: .milliseconds(350))
            capture("offer")
            // Start the second view at the Plus heading, keeping the price
            // and the legal links together without resizing or stitching.
            let first = IndexPath(item: 0, section: 1)
            let heading = try XCTUnwrap(list.layoutAttributesForItem(at: first))
            let offset = heading.frame.minY - list.adjustedContentInset.top - 8
            list.setContentOffset(CGPoint(x: list.contentOffset.x, y: offset), animated: false)
            try await Task.sleep(for: .milliseconds(350))
            capture("subscription-controls")
            XCTAssertTrue(list.indexPathsForVisibleItems.contains(first))
            XCTAssertTrue(list.indexPathsForVisibleItems.contains(IndexPath(item: 2, section: 2)))
            XCTAssertTrue(test.allTransactions().isEmpty)
            return
        }
        capture("incomplete")
        XCTFail("The monthly offer and its legal links did not finish loading.")
    }
}
#endif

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
        #expect(value.includesGift)
        #expect(!old.includesGift)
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

    @Test("Pending approval survives reopening and stays scoped to an account and product")
    func pendingApproval() throws {
        let suite = "approval." + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let owner = UUID()
        func offer(_ id: UUID, _ item: String = PlusOffer.monthlyID, expires: String? = nil) -> PlusOffer {
            PlusOffer(productId: item, appAccountToken: id, purchasingEnabled: true,
                      subscriptionExpiresAt: expires, environment: nil)
        }
        let initial = offer(owner)
        initial.setApprovalPending(true, in: defaults)
        let reopened = offer(owner)
        #expect(reopened.approvalPending(in: defaults))
        #expect(!offer(UUID()).approvalPending(in: defaults))
        #expect(!offer(owner, "other").approvalPending(in: defaults))
        reopened.setApprovalPending(false, in: defaults)
        #expect(!initial.approvalPending(in: defaults))
        initial.setApprovalPending(true, in: defaults)
        let active = offer(owner, expires: "2099-01-01T10:00:00Z")
        active.reconcileApproval(in: defaults)
        #expect(!initial.approvalPending(in: defaults))
        let gifted = NativeMembership(tier: "PLUS", plusExpiresAt: "2099-01-05T10:00:00Z", alreadyRedeemed: nil, storeKit: active)
        let subscribed = NativeMembership(tier: "PLUS", plusExpiresAt: active.subscriptionExpiresAt, alreadyRedeemed: nil, storeKit: active)
        #expect(gifted.includesGift)
        #expect(!subscribed.includesGift)
    }

    @Test("An unverifiable target purchase is distinct from a missing subscription")
    func restoreEvidence() {
        var evidence = PlusRestoreEvidence()
        evidence.recordUnverified(productID: "other")
        #expect(evidence.message(pending: false) == AppLocalization.string("No active Plus subscription was found."))
        #expect(evidence.message(pending: true) == nil)
        evidence.recordUnverified(productID: PlusOffer.monthlyID)
        evidence.recordUnverified(productID: "other")
        #expect(evidence.inconclusive)
        #expect(evidence.message(pending: false) == AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases."))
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

    @Test("An inactive delivery leaves the membership screen open during weekly planning")
    func weeklyDeliveryDisposition() {
        let token = UUID()
        func update(expiry: String?) -> PlusDeliveryUpdate {
            let membership = NativeMembership(tier: expiry == nil ? "FREE" : "PLUS",
                                              plusExpiresAt: expiry, alreadyRedeemed: nil)
            return PlusDeliveryUpdate(epoch: 1, appAccountToken: token, membership: membership)
        }
        #expect(!update(expiry: nil).unlocksWeeklyPlans)
        #expect(!update(expiry: "2001-01-01T10:00:00Z").unlocksWeeklyPlans)
        #expect(update(expiry: "2099-12-01T10:00:00Z").unlocksWeeklyPlans)
    }

    @MainActor
    @Test("An offline or superseded purchase check cannot reuse the last free offer")
    func purchasePreflightRace() async throws {
        let token = UUID()
        let offer = PlusOffer(productId: PlusOffer.monthlyID, appAccountToken: token, purchasingEnabled: true,
                              subscriptionExpiresAt: nil, environment: nil, purchaseEnvironment: "Sandbox")
        for outcome in ["ready", "offline", "delivered"] {
            let membership = MembershipStore()
            membership.applyVerifiedMembership(NativeMembership(tier: "FREE", plusExpiresAt: nil,
                                                               alreadyRedeemed: nil, storeKit: offer))
            let transport = PlusPreflightTransport(token: token) {
                if outcome == "offline" { throw URLError(.notConnectedToInternet) }
                if outcome == "delivered" {
                    // This newer delivery lands between the GET and its delayed free response.
                    let expiry = "2099-12-01T10:00:00Z"
                    let active = PlusOffer(productId: PlusOffer.monthlyID, appAccountToken: token,
                                           purchasingEnabled: false, subscriptionExpiresAt: expiry, environment: "Sandbox")
                    membership.applyVerifiedMembership(NativeMembership(tier: "PLUS", plusExpiresAt: expiry,
                                                                       alreadyRedeemed: nil, storeKit: active))
                }
            }
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                       credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let subscription = PlusSubscription()
            let candidate = await subscription.purchaseOffer(offer, using: session, store: membership)
            #expect(candidate?.appAccountToken == (outcome == "ready" ? token : nil))
            #expect(membership.membership?.isPlus == (outcome == "delivered"))
            if outcome == "offline" { #expect(membership.issue != nil || subscription.message != nil) }
        }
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
        #expect(router.pendingWeeklyPlan?.reminder == nil)
        #expect(draft.weekId == nil)
        #expect(list.readyDraft(for: nil) == nil)
        let notice = ForegroundPushNotice(title: "", body: "", url: "/web/plans", userInfo: ["kind": "weekly_plan_ready"])
        #expect(notice.isPlanUpdate && !notice.updatesCalendar)
    }

    @MainActor @Test("A weekly tap requires the same organizer, source, week and entitlement on the list and detail")
    func weeklyReminderSelection() throws {
        let router = DeepLinkRouter()
        let first = "first-series"
        let second = "second-series"
        let week = String(repeating: "w_", count: 16)
        let nextWeek = String(repeating: "X-", count: 16)
        func draft(_ id: String, plus: Bool = true, ready: Bool = true,
                   status: WeeklyPlanDraft.Status = .active, token: String? = nil) -> WeeklyPlanDraft {
            WeeklyPlanDraft(sourceId: id, sourceToken: token ?? "private-" + id, title: "Study", location: nil,
                            timeZone: "Europe/Berlin", dates: ["2027-03-28"], startMinute: 540,
                            endMinute: 600, occurrenceDate: "2027-03-28", status: status, isPlus: plus,
                            draftReady: ready, weekId: week)
        }
        let list = WeeklyPlanList(plans: [draft(first), draft(second)])
        router.handleNotificationURL("/web/plans?sourceId=\(first)&weekId=\(week)")
        let stale = try #require(router.pendingWeeklyPlan)
        let notice = ForegroundPushNotice(title: "", body: "", url: "/web/plans?sourceId=\(second)&weekId=\(week)",
            userInfo: ["data": ["kind": "weekly_plan_ready", "sourceId": second, "weekId": week]])
        let url = try #require(notice.navigationURL)
        #expect(url == "/web/plans?sourceId=\(second)&weekId=\(week)")
        router.handleNotificationURL(url)
        #expect(router.consumePendingTab() == .plans)
        #expect(router.consumePendingRoute() == nil)
        router.finishWeeklyPlanLink(stale)
        let link = try #require(router.pendingWeeklyPlan)
        let target = try #require(link.reminder)
        #expect(target.sourceID == second && target.weekID == week)
        let opening = try #require(list.readyDraft(for: target))
        #expect(opening.sourceToken == "private-second-series")
        #expect(opening.accepts(draft(second)))
        let manual = WeeklyPlanPresentation(manualToken: opening.sourceToken)
        let active = WeeklyPlanPresentation(reminder: opening)
        #expect(!manual.coalesces(target))
        #expect(!manual.coalesces(nil))
        #expect(active.coalesces(target))
        #expect(!active.coalesces(WeeklyPlanReminder(sourceID: second, weekID: nextWeek)))
        #expect(!active.coalesces(nil))
        #expect(!opening.accepts(draft(second, token: "changed-source")))
        #expect(WeeklyPlanList(plans: []).readyDraft(for: target) == nil)
        #expect(list.readyDraft(for: WeeklyPlanReminder(sourceID: "private-second-series", weekID: week)) == nil)
        var rolled = draft(second)
        rolled.weekId = nextWeek
        var legacy = draft(second)
        legacy.weekId = nil
        for stalePlan in [draft(first), rolled, legacy, draft(second, plus: false), draft(second, ready: false),
                          draft(second, status: .paused), draft(second, status: .stopped), draft(second, status: .preview)] {
            #expect(WeeklyPlanList(plans: [stalePlan]).readyDraft(for: target) == nil)
            #expect(!opening.accepts(stalePlan))
        }
        #expect(draft("expired", plus: false).statusLabel == AppLocalization.string("Plus expired · Weekly drafts paused"))
        router.finishWeeklyPlanLink(link)
        #expect(router.pendingWeeklyPlan == nil)
    }

    @MainActor @Test("Weekly reminders survive a cold start once and old callbacks cannot consume a later tap")
    func weeklyReminderColdStart() throws {
        let delegate = SideSeatAppDelegate()
        let router = DeepLinkRouter()
        let week = String(repeating: "a1", count: 16)
        let url = "https://www.sideseat.de/web/plans?sourceId=first&weekId=\(week)"
        delegate.routeNotification(url)
        delegate.installDeepLinkRouter(router)
        let first = try #require(router.pendingWeeklyPlan)
        #expect(first.reminder?.sourceID == "first")
        #expect(first.reminder?.weekID == week)
        #expect(router.consumePendingTab() == .plans)
        delegate.installDeepLinkRouter(router)
        #expect(router.consumePendingTab() == nil)
        delegate.routeNotification(url)
        router.finishWeeklyPlanLink(first)
        let repeated = try #require(router.pendingWeeklyPlan)
        #expect(repeated.epoch != first.epoch && repeated.reminder == first.reminder)
        router.handleAppPath("/home")
        #expect(router.pendingWeeklyPlan == nil)
        router.handleNotificationURL(url)
        router.reset()
        #expect(router.pendingWeeklyPlan == nil)
    }

    @MainActor @Test("Legacy, partial, duplicated and inconsistent weekly reminders return only to Plans")
    func weeklyReminderListFallback() throws {
        let router = DeepLinkRouter()
        let week = String(repeating: "B3", count: 16)
        let fields = ["kind": "weekly_plan_ready", "sourceId": "first", "weekId": week]
        for query in ["sourceId=first", "weekId=\(week)", "sourceId=a&sourceId=b&weekId=\(week)",
                      "sourceId=first&weekId=\(week)&weekId=\(week)", "sourceId=bad%2Fpath&weekId=\(week)",
                      "sourceId=first&weekId=2027-03-28", "sourceId=first&weekId=\(week)A",
                      "sourceId=first&weekId=\(week.dropLast())%2F"] {
            let url = "/web/plans?" + query
            router.handleNotificationURL(url)
            #expect(router.consumePendingTab() == .plans)
            #expect(router.pendingWeeklyPlan?.reminder == nil)
            let notice = ForegroundPushNotice(title: "", body: "", url: url, userInfo: fields)
            #expect(notice.navigationURL == "/web/plans")
        }
        let missing = ForegroundPushNotice(title: "", body: "", url: nil, userInfo: fields)
        #expect(missing.navigationURL == "/web/plans")
        let mismatch = ForegroundPushNotice(title: "", body: "", url: "/web/plans?sourceId=other&weekId=\(week)",
                                             userInfo: fields)
        #expect(mismatch.navigationURL == "/web/plans")
    }

    #if targetEnvironment(simulator)
    @Test("Local Ask to Buy stays pending across reopening and only finishes for the original account")
    @MainActor
    func localAskToBuy() async throws {
        let url = try #require(Bundle(for: SideSeatStoreKitBundle.self).url(forResource: "SideSeat", withExtension: "storekit"))
        let test = try SKTestSession(contentsOf: url)
        test.resetToDefaultState()
        test.disableDialogs = true
        test.clearTransactions()
        test.askToBuyEnabled = true
        defer { test.clearTransactions(); test.resetToDefaultState() }
        try #require(test.disableDialogs && test.askToBuyEnabled,
                     "StoreKitTest did not apply the local Ask to Buy configuration. Check SKTestSession setup before testing purchases.")

        func account() -> PlusOffer {
            PlusOffer(productId: PlusOffer.monthlyID, appAccountToken: UUID(), purchasingEnabled: true,
                      subscriptionExpiresAt: nil, environment: nil)
        }
        let owner = account()
        let other = account()
        defer { owner.setApprovalPending(false); other.setApprovalPending(false) }
        let initial = PlusSubscription()
        await initial.refresh(owner)
        let product = try #require(initial.requestableProduct(for: owner))
        // The production environment gate remains unchanged. Only the local
        // SKTestSession supplies the purchase sheet result in this test.
        let result = try await product.purchase(options: [.appAccountToken(owner.appAccountToken)])
        guard case .pending = result else {
            Issue.record("The local Ask to Buy request must await approval")
            return
        }
        owner.recordPendingApproval(result)
        let reopened = PlusSubscription()
        await reopened.refresh(owner)
        #expect(reopened.product != nil)
        #expect(reopened.requestableProduct(for: owner) == nil)
        #expect(reopened.awaitingApproval(for: owner))
        #expect(!other.approvalPending())
        await reopened.refresh(other, loadProduct: false)
        #expect(!reopened.awaitingApproval(for: other))
        #expect(owner.approvalPending())
        #expect(test.allTransactions().count == 1)
        let request = try #require(test.allTransactions().first(where: {
            $0.productIdentifier == PlusOffer.monthlyID && $0.pendingAskToBuyConfirmation
        }))

        let transport = PlusDeliveryTransport()
        let session = SessionStore(
            apiClient: APIClient(environment: .developmentFallback, transport: transport),
            credentialStore: EphemeralCredentialStore(), device: .current
        )
        session.installUITestingSession()
        let epoch = session.authorizationGeneration
        await PlusTransactionDelivery.retryUnfinished(using: session, epoch: epoch)
        #expect(await transport.attempts == 0)
        try test.approveAskToBuyTransaction(identifier: request.identifier)

        func unfinished() async -> VerificationResult<StoreKit.Transaction>? {
            for await result in StoreKit.Transaction.unfinished {
                guard case .verified(let transaction) = result, transaction.environment == .xcode,
                      transaction.productID == PlusOffer.monthlyID,
                      transaction.appAccountToken == owner.appAccountToken else { continue }
                return result
            }
            return nil
        }
        // StoreKit publishes an approved transaction asynchronously.
        var approved = await unfinished()
        for _ in 0..<80 where approved == nil {
            try await Task.sleep(for: .milliseconds(100))
            approved = await unfinished()
        }
        let verified = try #require(approved)
        await transport.prepare(signedTransaction: verified.jwsRepresentation, respondingFor: other.appAccountToken)
        await PlusTransactionDelivery.retryUnfinished(using: session, epoch: epoch)
        #expect(await transport.attempts == 1)
        #expect(owner.approvalPending())
        let retained = await unfinished()
        let retry = try #require(retained)

        // A manual check must target only the account displayed in the sheet.
        let membership = MembershipStore()
        other.setApprovalPending(true)
        await reopened.refresh(other, loadProduct: false)
        membership.applyVerifiedMembership(NativeMembership(tier: "FREE", plusExpiresAt: nil,
                                                           alreadyRedeemed: nil, storeKit: other))
        await reopened.checkPendingPurchase(other, using: session, store: membership, loadProduct: false)
        #expect(await transport.attempts == 1)
        #expect(await transport.membershipReads == 1)
        #expect(other.approvalPending())

        await reopened.refresh(owner, loadProduct: false)
        membership.applyVerifiedMembership(NativeMembership(tier: "FREE", plusExpiresAt: nil,
                                                           alreadyRedeemed: nil, storeKit: owner))
        await transport.prepare(signedTransaction: retry.jwsRepresentation, respondingFor: nil)
        await reopened.checkPendingPurchase(owner, using: session, store: membership, loadProduct: false)
        #expect(await transport.attempts == 2)
        #expect(reopened.awaitingApproval(for: owner) && !reopened.working)
        #expect(reopened.message == AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases."))
        #expect(await unfinished() != nil)

        // A later sign-in may recover it. The previous foreground task must
        // not deliver on behalf of this newly established session.
        session.installUITestingSession()
        await reopened.refresh(owner, loadProduct: false)
        #expect(reopened.awaitingApproval(for: owner))
        await transport.prepare(signedTransaction: retry.jwsRepresentation, respondingFor: owner.appAccountToken)
        await PlusTransactionDelivery.retryUnfinished(using: session, epoch: epoch)
        #expect(await transport.attempts == 2)
        let current = session.authorizationGeneration
        await PlusTransactionDelivery.retryUnfinished(using: session, epoch: current)
        #expect(await transport.attempts == 3)
        #expect(!owner.approvalPending())
        await reopened.refresh(owner, loadProduct: false)
        #expect(!reopened.awaitingApproval(for: owner))
        let finished = await unfinished() == nil
        #expect(finished)
        await PlusTransactionDelivery.retryUnfinished(using: session, epoch: current)
        #expect(await transport.attempts == 3)
    }

    @Test("A monthly purchase stays unfinished until delivery succeeds for its StoreKit account token")
    @MainActor
    func localStoreKit() async throws {
        let url = try #require(Bundle(for: SideSeatStoreKitBundle.self).url(forResource: "SideSeat", withExtension: "storekit"))
        let test = try SKTestSession(contentsOf: url)
        test.resetToDefaultState()
        test.disableDialogs = true
        test.clearTransactions()
        defer { test.clearTransactions(); test.resetToDefaultState() }
        try #require(test.disableDialogs,
                     "StoreKitTest did not apply the local purchase configuration. Check SKTestSession setup before loading products.")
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
        // A second tap finds the existing purchase and retries its delivery.
        await transport.prepare(signedTransaction: retry.jwsRepresentation, respondingFor: nil)
        await store.purchase(offer: offer, using: session, store: MembershipStore())
        #expect(store.message == AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases."))
        #expect(await unfinishedPurchase() != nil)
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
        #expect(await transport.attempts == 4)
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
    private(set) var membershipReads = 0

    func prepare(signedTransaction: String, respondingFor token: UUID?) {
        expectedTransaction = signedTransaction
        responseToken = token
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = try #require(request.url)
        if url.path == "/api/v1/me/membership", request.httpMethod == "GET" {
            membershipReads += 1
            throw URLError(.notConnectedToInternet)
        }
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

private struct PlusPreflightTransport: APITransport {
    let token: UUID
    let beforeReply: @MainActor @Sendable () throws -> Void

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let url = try #require(request.url)
        #expect(url.path == "/api/v1/me/membership" && request.httpMethod == "GET")
        try await beforeReply()
        let body = #"{"data":{"tier":"FREE","plusExpiresAt":null,"storeKit":{"productId":"app.sideseat.plus.monthly","appAccountToken":"\#(token.uuidString)","purchasingEnabled":true,"subscriptionExpiresAt":null,"environment":null,"purchaseEnvironment":"Sandbox"}}}"#
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
        return (Data(body.utf8), response)
    }
}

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
