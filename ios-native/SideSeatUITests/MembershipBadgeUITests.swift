import XCTest

@MainActor
final class MembershipBadgeUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    func testPersonalBadgeOnlyForActivePlus() throws {
        for state in ["free", "plus-member", "plus-expired"] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-language=zh-Hans", "--ui-testing-\(state)"]
            app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let me = app.tabBars.buttons["我"]
            XCTAssertTrue(me.waitForExistence(timeout: 5)); me.tap()
            let hero = app.buttons["me-hero-edit"]
            XCTAssertTrue(hero.waitForExistence(timeout: 5))
            if state == "plus-member" {
                XCTAssertTrue(app.descendants(matching: .any)["plus-member-badge"].firstMatch.waitForExistence(timeout: 5))
                XCTAssertTrue((hero.value as? String ?? "").contains("Plus 会员"))
                try app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/sideseat-plus-profile-zh.png"))
            } else {
                XCTAssertTrue(app.buttons["me-membership"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.descendants(matching: .any)["plus-member-badge"].exists)
            }
            app.terminate()
        }
    }

    func testRecommendationBadgeInDarkModeAndLargeText() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity",
            "--ui-testing-automatic-matching", "--ui-testing-together-matching", "--ui-testing-flexible-timing",
            "--ui-testing-discovery-matching", "--ui-testing-plus-member", "--ui-testing-language=de",
            "--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        // At accessibility sizes the three tabs move into the section picker.
        let menu = app.buttons["together-section-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 8))
        XCTAssertTrue(menu.isHittable)
        menu.tap()
        let recommendations = app.buttons["together-tab-recommendations"]
        XCTAssertTrue(recommendations.waitForExistence(timeout: 8)); recommendations.tap()
        let badge = app.descendants(matching: .any)["plus-member-badge"].firstMatch
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 5))
        for _ in 0..<5 {
            if badge.exists && badge.isHittable && badge.frame.maxY <= tabs.frame.minY { break }
            // A partially visible badge can already be hittable behind the floating tab bar.
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.76))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.58))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
        }
        XCTAssertTrue(badge.waitForExistence(timeout: 5))
        XCTAssertTrue(badge.isHittable)
        XCTAssertLessThanOrEqual(badge.frame.maxY, tabs.frame.minY)
        XCTAssertGreaterThanOrEqual(badge.frame.minY, app.frame.minY)
        XCTAssertGreaterThan(badge.frame.width, 35)
        XCTAssertLessThan(badge.frame.maxX, app.frame.maxX)
        try app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/sideseat-plus-recommendation-de-dark.png"))
    }
}
