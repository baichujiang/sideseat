import Foundation
import Observation
import Testing
@testable import SideSeat

@Suite("Profile personalization")
struct ProfileAppearanceTests {
    @Test("Expired Plus falls back while retaining the saved style")
    func expiryFallback() {
        let saved = NativeProfileAppearance(theme: "ocean", icon: "moon", style: "outline", showMembershipBadge: false)
        #expect(saved.requiresPlus)
        #expect(saved.effective(isPlus: true) == saved)
        #expect(saved.effective(isPlus: false) == NativeProfileAppearance(showMembershipBadge: false))
        #expect(NativeProfileAppearance(theme: "rose", icon: "sun").requiresPlus == false)
    }

    private func gift(endingAt date: Date) -> NativeMembership {
        let stamp = ISO8601DateFormatter()
        stamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return NativeMembership(tier: "PLUS", plusExpiresAt: stamp.string(from: date), alreadyRedeemed: true)
    }

    @Test("An open profile preview observes the end of a gift without another profile read")
    @MainActor
    func foregroundGiftExpiry() async throws {
        let store = MembershipStore()
        let gift = gift(endingAt: Date().addingTimeInterval(0.5))
        store.applyVerifiedMembership(gift)
        await confirmation("The foreground preview must redraw exactly at expiry") { redraw in
            withObservationTracking {
                #expect(store.membership?.isPlus == true)
            } onChange: {
                redraw()
            }
            try? await Task.sleep(for: .seconds(1))
        }
        #expect(store.membership?.isPlus == false)
        #expect(store.membership?.plusExpiresAt == gift.plusExpiresAt)
        #expect(store.membership?.alreadyRedeemed == true)
    }

    @Test("A renewed gift or a switch to Free cancels the previous expiry")
    @MainActor
    func changingAccessRetiresPreviousExpiry() async {
        let renewed = MembershipStore()
        let free = MembershipStore()
        let early = gift(endingAt: Date().addingTimeInterval(0.5))
        renewed.applyVerifiedMembership(early)
        free.applyVerifiedMembership(early)
        renewed.applyVerifiedMembership(gift(endingAt: Date().addingTimeInterval(60)))
        free.applyVerifiedMembership(NativeMembership(tier: "FREE", plusExpiresAt: nil, alreadyRedeemed: nil))
        await confirmation("No obsolete expiry should invalidate either replacement", expectedCount: 0) { redraw in
            withObservationTracking {
                _ = renewed.membership?.isPlus
                _ = free.membership?.isPlus
            } onChange: {
                redraw()
            }
            try? await Task.sleep(for: .seconds(1))
        }
        #expect(renewed.membership?.isPlus == true)
        #expect(free.membership?.isPlus == false)
    }

    @Test("A gift expires at its exact deadline without silently replacing a paid selection")
    func styleSaveAtGiftBoundary() {
        let deadline = Date(timeIntervalSince1970: 1_800_000_000)
        let active = gift(endingAt: deadline)
        let saved = NativeProfileAppearance(theme: "forest", icon: "leaf", style: "outline", showMembershipBadge: false)
        let preview = NativeProfileAppearance(theme: "ocean", icon: "moon", style: "spotlight")
        let free = NativeProfileAppearance(theme: "rose", icon: "sun")
        #expect(preview.canSave(over: saved, membership: active, at: deadline.addingTimeInterval(-0.001)))
        #expect(!preview.canSave(over: saved, membership: active, at: deadline))
        #expect(!preview.canSave(over: saved, membership: active, at: deadline.addingTimeInterval(1)))
        #expect(!preview.canSave(over: saved, membership: nil, at: deadline))
        #expect(free.canSave(over: saved, membership: active, at: deadline))
        #expect(free.canSave(over: saved, membership: nil, at: deadline))
        let renewed = gift(endingAt: deadline.addingTimeInterval(60))
        #expect(preview.canSave(over: saved, membership: renewed, at: deadline))
        #expect(!saved.canSave(over: saved, membership: renewed, at: deadline))
        #expect(saved.effective(isPlus: false) == NativeProfileAppearance(showMembershipBadge: false))
        #expect(saved.effective(isPlus: true) == saved)
    }

    @Test("Profile edits preserve appearance")
    func preservesAppearance() throws {
        let style = NativeProfileAppearance(theme: "forest", icon: "leaf", style: "spotlight")
        let original = NativeCurrentProfile.uiTestingFixture.applying(NativeProfileUpdateRequest(appearance: style))
        let edited = original.applying(NativeProfileUpdateRequest(bio: "Hello campus"))
        #expect(edited.appearance == style)
        #expect(edited.tagline == "Hello campus")
        let body = try JSONEncoder().encode(NativeProfileUpdateRequest(appearance: style))
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json.keys.sorted() == ["appearance"])
    }
}
