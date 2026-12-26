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
        #expect(!account.canUseHistory(UUID()), "Expired subscriptions cannot be repurchased on a different SideSeat account")
        #expect(!account.canUseHistory(nil))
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
    @Test("Xcode StoreKit session sells a monthly subscription with the provided account token")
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
        guard case .success(.verified(let purchase)) = result else {
            Issue.record("Expected a verified local StoreKit purchase")
            return
        }
        #expect(purchase.productID == PlusOffer.monthlyID)
        #expect(purchase.environment == .xcode)
        #expect(purchase.appAccountToken == token)
        #expect(purchase.expirationDate != nil)
        await purchase.finish()
        try test.forceRenewalOfSubscription(productIdentifier: PlusOffer.monthlyID)
        #expect(test.allTransactions().count >= 2)
        try test.expireSubscription(productIdentifier: PlusOffer.monthlyID)
        await store.refresh(nil)
        #expect(store.product == nil)
    }
    #endif
}
