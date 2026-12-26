import SwiftUI
import UIKit
import XCTest
@testable import SideSeat

final class ThemeContrastTests: XCTestCase {
    func testActivityChoiceContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for foreground in [SideSeatTheme.textPrimary, SideSeatTheme.utilityAction] {
                assertContrast(foreground: foreground, background: SideSeatTheme.surface,
                    style: style, minimum: 4.5)
            }
        }
    }

    func testInterestStarContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for background in [SideSeatTheme.Together.decisionHandle, SideSeatTheme.Together.decisionWell] {
                assertContrast(foreground: SideSeatTheme.Together.decisionHandleInk,
                    background: background, style: style, minimum: 4.5)
            }
        }
    }

    func testActivityHeaderContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for topic in NativeWeeklyIntentTopic.allCases {
                let background = SideSeatTheme.Together.headerFill(for: topic)
                for foreground in [Color(uiColor: .label), SideSeatTheme.textSecondaryStrong,
                    SideSeatTheme.Together.categoryInk(for: topic)] {
                    assertContrast(foreground: foreground, background: background,
                        style: style, minimum: 4.5)
                }
                assertContrast(foreground: SideSeatTheme.verifiedSeal, background: background,
                    style: style, minimum: 3)
            }
        }
    }

    func testTogetherSectionNavigationContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for (foreground, background) in [
                (SideSeatTheme.utilityAction, SideSeatTheme.Together.navigationSelection),
                (SideSeatTheme.Together.ink, SideSeatTheme.Together.decisionWell),
            ] {
                assertContrast(foreground: foreground, background: background,
                    style: style, minimum: 4.5)
            }
        }
    }

    func testNeutralSelectionAndEmphasizedActionContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(foreground: SideSeatTheme.utilityAction,
                background: SideSeatTheme.ControlSelection.fill, style: style, minimum: 7)
            assertContrast(foreground: SideSeatTheme.BrandAction.foreground,
                background: SideSeatTheme.BrandAction.fill, style: style, minimum: 7)
        }
    }

    func testProductActionAndActivityInsetContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: SideSeatTheme.ProductAction.foreground,
                background: SideSeatTheme.ProductAction.fill,
                style: style,
                minimum: 4.5
            )
            assertContrast(
                foreground: SideSeatTheme.textSecondaryStrong,
                background: SideSeatTheme.activityInset,
                style: style,
                minimum: 4.5
            )
        }
    }

    @MainActor
    func testEveryActivityHasBundledVectorArtwork() {
        for topic in NativeWeeklyIntentTopic.allCases {
            XCTAssertNotNil(UIImage(named: SSActivityArtwork.assetName(for: topic)),
                            "Missing native activity artwork for \(topic.rawValue)")
        }
    }

    func testCalendarNowBadgeContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: SideSeatTheme.calendarNowForeground,
            background: SideSeatTheme.calendarNowFill,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.calendarNowForeground,
            background: SideSeatTheme.calendarNowFill,
            style: .dark,
            minimum: 4.5
        )
    }

    func testTodayButtonContrastOnNeutralControlSurface() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: CalendarChrome.nowAccent,
                background: CalendarChrome.todayControlFill,
                style: style,
                minimum: 4.5
            )
        }
    }

    func testCalendarCreateIconHasReadableContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: SideSeatTheme.textPrimary,
                background: SideSeatTheme.fillTertiary,
                style: style,
                minimum: 4.5
            )
        }
    }

    func testCalendarNowUsesTheUnifiedBrandRosePalette() {
        let lightTraits = UITraitCollection(userInterfaceStyle: .light)
        let light = rgba(resolve(SideSeatTheme.calendarNow, with: lightTraits))
        XCTAssertEqual(light.red, 0.82, accuracy: 0.001)
        XCTAssertEqual(light.green, 0.102, accuracy: 0.001)
        XCTAssertEqual(light.blue, 0.38, accuracy: 0.001)

        let darkTraits = UITraitCollection(userInterfaceStyle: .dark)
        let calendarDark = rgba(resolve(SideSeatTheme.calendarNow, with: darkTraits))
        let accentDark = rgba(resolve(SideSeatTheme.accent, with: darkTraits))
        XCTAssertEqual(calendarDark.red, accentDark.red, accuracy: 0.001)
        XCTAssertEqual(calendarDark.green, accentDark.green, accuracy: 0.001)
        XCTAssertEqual(calendarDark.blue, accentDark.blue, accuracy: 0.001)
    }

    func testCalendarNowMarkerContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: SideSeatTheme.calendarNow,
            background: .white,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.calendarNow,
            background: .black,
            style: .dark,
            minimum: 4.5
        )
    }

    func testPlaceholderContrastOnFieldFillInLightAndDarkAppearances() {
        assertContrast(
            foreground: SideSeatTheme.placeholderText,
            background: SideSeatTheme.fillTertiary,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.placeholderText,
            background: SideSeatTheme.fillTertiary,
            style: .dark,
            minimum: 4.5
        )
    }

    func testPrimaryAuthActionContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .secondarySystemGroupedBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .secondarySystemGroupedBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testDisabledPrimaryActionContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: Color(uiColor: .label),
            background: SideSeatTheme.Interaction.disabledFill,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: Color(uiColor: .label),
            background: SideSeatTheme.Interaction.disabledFill,
            style: .dark,
            minimum: 4.5
        )
    }

    func testDisabledPrimaryActionSeparatesFromElevatedSurface() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let canvas = style == .dark ? UIColor.black : UIColor.white
            let surface = composite(
                UIColor.systemBackground.resolvedColor(with: traits),
                over: canvas
            )
            let disabledFill = composite(
                resolve(SideSeatTheme.Interaction.disabledFill, with: traits),
                over: surface
            )

            XCTAssertGreaterThanOrEqual(
                contrastRatio(disabledFill, surface),
                1.4,
                "Disabled primary actions must remain visually distinct from their surrounding surface."
            )
        }
    }

    func testToolbarActionContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .systemBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .systemBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testUtilityActionContrastInLightAndDarkAppearances() {
        assertContrast(
            foreground: SideSeatTheme.utilityAction,
            background: Color(uiColor: .systemBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.utilityAction,
            background: Color(uiColor: .systemBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testStrongSecondaryTextContrastOnSystemBackground() {
        assertContrast(
            foreground: SideSeatTheme.textSecondaryStrong,
            background: Color(uiColor: .systemBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.textSecondaryStrong,
            background: Color(uiColor: .systemBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testCompactTextOnAccentContrast() {
        assertContrast(
            foreground: SideSeatTheme.onAccent,
            background: SideSeatTheme.accent,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.onAccent,
            background: SideSeatTheme.accent,
            style: .dark,
            minimum: 4.5
        )
    }

    func testOwnChatBubbleContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: SideSeatTheme.Chat.ownBubbleForeground,
                background: SideSeatTheme.Chat.ownBubble,
                style: style,
                minimum: 4.5
            )
            assertContrast(
                foreground: SideSeatTheme.Chat.ownBubbleForeground.opacity(0.78),
                background: SideSeatTheme.Chat.ownBubble,
                style: style,
                minimum: 4.5
            )
            assertContrast(
                foreground: SideSeatTheme.Chat.ownBubbleForeground.opacity(0.72),
                background: SideSeatTheme.Chat.ownBubble,
                style: style,
                minimum: 3.0
            )
        }
    }

    func testPeerChatBubbleContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: Color(uiColor: .label),
                background: SideSeatTheme.Chat.peerBubble,
                style: style,
                minimum: 4.5
            )
            assertContrast(
                foreground: SideSeatTheme.textSecondaryStrong,
                background: SideSeatTheme.Chat.peerBubble,
                style: style,
                minimum: 4.5
            )
        }
    }

    func testStructuredChatCardSecondaryTextContrastInLightAndDarkAppearances() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: SideSeatTheme.textSecondaryStrong,
                background: SideSeatTheme.Chat.cardSurface,
                style: style,
                minimum: 4.5
            )
        }
    }

    func testChatBubbleSurfacesSeparateFromConversationCanvas() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            assertContrast(
                foreground: SideSeatTheme.Chat.ownBubble,
                background: SideSeatTheme.Chat.canvas,
                style: style,
                minimum: 1.5
            )
            assertContrast(
                foreground: SideSeatTheme.Chat.peerBubble,
                background: SideSeatTheme.Chat.canvas,
                style: style,
                minimum: 1.45
            )
        }
    }

    func testOwnChatBubbleStaysLowSaturation() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let bubble = resolve(SideSeatTheme.Chat.ownBubble, with: traits)
            XCTAssertLessThanOrEqual(
                hslSaturation(bubble),
                0.60,
                "Chat bubble should remain a muted reading surface in \(style == .dark ? "dark" : "light") mode."
            )
        }
    }

    func testAccentTextContrastOnProductSurfaces() {
        assertContrast(
            foreground: SideSeatTheme.accentText,
            background: Color(uiColor: .systemBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.accentText,
            background: Color(uiColor: .systemBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testSectionHeaderContrastOnGroupedBackground() {
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .systemGroupedBackground),
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: Color(uiColor: .label),
            background: Color(uiColor: .systemGroupedBackground),
            style: .dark,
            minimum: 4.5
        )
    }

    func testCalendarEventTextContrastAcrossWorstCaseTints() {
        let darkestLightEventFill = Color.black.opacity(0.2)
        assertContrast(
            foreground: Color(uiColor: .label),
            background: darkestLightEventFill,
            style: .light,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.textSecondaryStrong,
            background: darkestLightEventFill,
            style: .light,
            minimum: 4.5
        )

        let lightestDarkEventFill = Color.white.opacity(0.2)
        assertContrast(
            foreground: Color(uiColor: .label),
            background: lightestDarkEventFill,
            style: .dark,
            minimum: 4.5
        )
        assertContrast(
            foreground: SideSeatTheme.textSecondaryStrong,
            background: lightestDarkEventFill,
            style: .dark,
            minimum: 4.5
        )
    }

    func testAvatarInitialContrastAcrossPalette() {
        for tile in SideSeatTheme.AvatarPalette.tiles {
            assertContrast(
                foreground: .white,
                background: tile,
                style: .light,
                minimum: 4.5
            )
            assertContrast(
                foreground: .white,
                background: tile,
                style: .dark,
                minimum: 4.5
            )
        }
    }

    func testDiscoverStatusBadgeContrastInLightAndDarkAppearances() {
        let pairs: [(Color, Color)] = [
            (SideSeatTheme.statusSuccessText, SideSeatTheme.success.opacity(0.12)),
            (SideSeatTheme.statusWarningText, SideSeatTheme.warning.opacity(0.14)),
            (SideSeatTheme.statusDangerText, SideSeatTheme.danger.opacity(0.12)),
            (SideSeatTheme.textSecondaryStrong, SideSeatTheme.fillTertiary),
        ]

        for (foreground, background) in pairs {
            assertContrast(
                foreground: foreground,
                background: background,
                style: .light,
                minimum: 4.5
            )
            assertContrast(
                foreground: foreground,
                background: background,
                style: .dark,
                minimum: 4.5
            )
        }
    }

    func testSchoolIdentityBadgeContrastInLightAndDarkAppearances() {
        let pairs: [(Color, Color)] = [
            (SideSeatTheme.verifiedSeal, SideSeatTheme.verifiedSeal.opacity(0.12)),
            (SideSeatTheme.statusWarningText, SideSeatTheme.warning.opacity(0.14)),
            (SideSeatTheme.statusDangerText, SideSeatTheme.danger.opacity(0.12)),
            (SideSeatTheme.textSecondaryStrong, SideSeatTheme.fillTertiary),
        ]

        for (foreground, background) in pairs {
            assertContrast(
                foreground: foreground,
                background: background,
                style: .light,
                minimum: 4.5
            )
            assertContrast(
                foreground: foreground,
                background: background,
                style: .dark,
                minimum: 4.5
            )
        }
    }

    // On iOS 17, bridging Color to UIColor before selecting an appearance can
    // freeze the current palette. Resolve both SwiftUI and UIKit in the tested style.
    private func resolve(_ color: Color, with traits: UITraitCollection) -> UIColor {
        var result = UIColor.clear
        traits.performAsCurrent {
            var environment = EnvironmentValues()
            environment.colorScheme = traits.userInterfaceStyle == .dark ? .dark : .light
            let value = color.resolve(in: environment)
            result = UIColor(
                red: CGFloat(value.red), green: CGFloat(value.green),
                blue: CGFloat(value.blue), alpha: CGFloat(value.opacity)
            )
        }
        return result
    }

    private func assertContrast(
        foreground: Color,
        background: Color,
        style: UIUserInterfaceStyle,
        minimum: CGFloat,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let traits = UITraitCollection(userInterfaceStyle: style)
        let canvas = style == .dark ? UIColor.black : UIColor.white
        let resolvedBackground = composite(
            resolve(background, with: traits),
            over: canvas
        )
        let resolvedForeground = composite(
            resolve(foreground, with: traits),
            over: resolvedBackground
        )
        let ratio = contrastRatio(resolvedForeground, resolvedBackground)
        XCTAssertGreaterThanOrEqual(
            ratio,
            minimum,
            "Expected contrast >= \(minimum), got \(ratio) in \(style == .dark ? "dark" : "light") mode.",
            file: file,
            line: line
        )
    }

    private func composite(_ color: UIColor, over background: UIColor) -> UIColor {
        let foregroundComponents = rgba(color)
        let backgroundComponents = rgba(background)
        let alpha = foregroundComponents.alpha
        return UIColor(
            red: foregroundComponents.red * alpha + backgroundComponents.red * (1 - alpha),
            green: foregroundComponents.green * alpha + backgroundComponents.green * (1 - alpha),
            blue: foregroundComponents.blue * alpha + backgroundComponents.blue * (1 - alpha),
            alpha: 1
        )
    }

    private func contrastRatio(_ first: UIColor, _ second: UIColor) -> CGFloat {
        let firstLuminance = relativeLuminance(first)
        let secondLuminance = relativeLuminance(second)
        return (max(firstLuminance, secondLuminance) + 0.05)
            / (min(firstLuminance, secondLuminance) + 0.05)
    }

    private func relativeLuminance(_ color: UIColor) -> CGFloat {
        let components = rgba(color)
        return 0.2126 * linearize(components.red)
            + 0.7152 * linearize(components.green)
            + 0.0722 * linearize(components.blue)
    }

    private func hslSaturation(_ color: UIColor) -> CGFloat {
        let components = rgba(color)
        let maximum = max(components.red, max(components.green, components.blue))
        let minimum = min(components.red, min(components.green, components.blue))
        let delta = maximum - minimum
        guard delta > 0 else { return 0 }
        let lightness = (maximum + minimum) / 2
        return delta / (1 - abs(2 * lightness - 1))
    }

    private func linearize(_ component: CGFloat) -> CGFloat {
        component <= 0.04045
            ? component / 12.92
            : pow((component + 0.055) / 1.055, 2.4)
    }

    private func rgba(_ color: UIColor) -> (red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        XCTAssertTrue(color.getRed(&red, green: &green, blue: &blue, alpha: &alpha))
        return (red, green, blue, alpha)
    }
}
