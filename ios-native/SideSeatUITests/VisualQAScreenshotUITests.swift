import XCTest

/// Captures Auth, Together states, and the current 5-tab shell for visual QA.
/// Appearance: host writes `.appearance` (and optionally `simctl ui`); tests also pass
/// `--ui-testing-appearance=` so physical devices force light/dark without simctl.
final class VisualQAScreenshotUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        try FileManager.default.createDirectory(
            at: Self.visualQADirectory(),
            withIntermediateDirectories: true
        )
    }

    @MainActor
    private func launchFixture(_ app: XCUIApplication) {
        // Keep the local Together and Plans fixtures offline, including secondary reads on relaunch.
        for flag in ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api", "--ui-testing-plans-no-polls"]
            where !app.launchArguments.contains(flag) {
            app.launchArguments.append(flag)
        }
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
    }

    @MainActor
    private func openIntentionHistory(in app: XCUIApplication) {
        let me = tabButton(in: app, labels: ["我"])
        XCTAssertTrue(me.waitForExistence(timeout: 5)); me.tap()
        let entry = app.buttons["me-intention-history"]
        XCTAssertTrue(entry.waitForExistence(timeout: 8))
        revealFlowElement(entry, in: app); entry.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intention-history"].firstMatch.waitForExistence(timeout: 8))
    }

    @MainActor
    func testExpiredIntentionRepublishesWithNewTime() {
        let app = togetherApp(["--ui-testing-expired-intention", "--ui-testing-language=zh-Hans"])
        defer { app.terminate() }
        let repeatButton = app.buttons["weekly-intent-repeat-ui-intent-expired"].firstMatch
        XCTAssertFalse(repeatButton.exists)
        openIntentionHistory(in: app)
        let oldTime = app.descendants(matching: .any)["weekly-intent-time-ui-intent-expired-0"].firstMatch
        XCTAssertTrue(oldTime.waitForExistence(timeout: 5))
        let originalTime = oldTime.label
        XCTAssertFalse(originalTime.isEmpty)
        XCTAssertTrue(repeatButton.waitForExistence(timeout: 5))
        revealFlowElement(repeatButton, in: app)
        saveScreenshot(app: app, name: "repeat-intention-inline-button-zh")
        repeatButton.tap()
        let save = app.buttons["intent-editor-save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any)["intent-editor-activity"].firstMatch.value as? String, "Coffee after class")
        XCTAssertTrue(save.isEnabled, "Repeating prefills a valid future time, ready to publish")
        let choose = app.buttons["intent-timing-choose"].firstMatch
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        revealFlowElement(choose, in: app)
        XCTAssertFalse(app.datePickers.firstMatch.exists, "The form shows a summary, not date controls")
        let originalSummary = choose.label
        choose.tap()
        let start = app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-start-")).firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 3))
        let prefilledTime = exactTimeValue(start)
        let addTime = app.buttons["intent-time-add"]
        let done = app.buttons["intent-time-picker-done"]
        let startPickers = app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-start-"))
        func addSecondTime() {
            XCTAssertTrue(addTime.waitForExistence(timeout: 5))
            revealFlowElement(addTime, in: app); addTime.tap()
            XCTAssertTrue(startPickers.element(boundBy: 1).waitForExistence(timeout: 5))
        }
        addSecondTime()
        app.buttons["intent-time-picker-cancel"].tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        XCTAssertEqual(choose.label, originalSummary, "Cancel must discard draft changes")
        choose.tap()
        addSecondTime()
        let sheetBar = app.navigationBars["选择时间"]
        sheetBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)),
                   withVelocity: .slow, thenHoldForDuration: 0.1)
        XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        XCTAssertEqual(choose.label, originalSummary, "Swipe dismissal must also discard draft changes")
        choose.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        XCTAssertEqual(startPickers.count, 1)
        XCTAssertEqual(exactTimeValue(start), prefilledTime)
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        XCTAssertEqual(choose.label, originalSummary)
        saveScreenshot(app: app, name: "repeat-intention-new-time-zh")
        save.tap()
        XCTAssertTrue(app.buttons["weekly-intent-edit-ui-intent-created"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["同行"].isSelected)
        openIntentionHistory(in: app)
        XCTAssertTrue(repeatButton.waitForExistence(timeout: 5), "The original stays in history")
        XCTAssertTrue(oldTime.waitForExistence(timeout: 5))
        XCTAssertEqual(oldTime.label, originalTime)
        saveScreenshot(app: app, name: "repeat-intention-history-zh")
    }

    @MainActor
    func testRepeatedIntentionCanPublishWithUndecidedTime() {
        let app = togetherApp(["--ui-testing-expired-intention", "--ui-testing-language=zh-Hans"])
        defer { app.terminate() }
        openIntentionHistory(in: app)
        let repeatButton = app.buttons["weekly-intent-repeat-ui-intent-expired"].firstMatch
        XCTAssertTrue(repeatButton.waitForExistence(timeout: 5))
        revealFlowElement(repeatButton, in: app)
        repeatButton.tap()
        let choose = app.buttons["intent-timing-choose"].firstMatch
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        revealFlowElement(choose, in: app)
        choose.tap()
        let clear = app.buttons["intent-time-clear"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 3))
        revealFlowElement(clear, in: app)
        clear.tap()
        XCTAssertTrue(choose.waitForExistence(timeout: 3))
        XCTAssertTrue(choose.label.contains("待定"))
        XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
        saveScreenshot(app: app, name: "repeat-intention-time-undecided-zh")
        app.buttons["intent-editor-save"].tap()
        let edit = app.buttons["weekly-intent-edit-ui-intent-created"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["同行"].isSelected)
        edit.tap()
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        XCTAssertTrue(choose.label.contains("待定"), "Publishing must omit the cleared exact-time draft")
        XCTAssertFalse(app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-start-")).firstMatch.exists)
        app.navigationBars.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(choose.waitForNonExistence(timeout: 5))
        openIntentionHistory(in: app)
        XCTAssertTrue(repeatButton.waitForExistence(timeout: 5), "The original stays in history")
    }

    @MainActor
    private func swipeTaskPage(_ surface: XCUIElement, left: Bool, y: CGFloat = 0.12) {
        XCTAssertTrue(surface.waitForExistence(timeout: 5))
        let start = surface.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.82 : 0.18, dy: y))
        let end = surface.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.18 : 0.82, dy: y))
        start.press(forDuration: 0.08, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
    }

    private enum PlanPage: String {
        case waitingResponse, upcoming
    }

    @MainActor
    private func selectPlanSection(_ page: PlanPage, in app: XCUIApplication) {
        let button = app.buttons["plans-tab-\(page.rawValue)"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        XCTAssertTrue(button.isHittable)
        button.tap()
        XCTAssertTrue(button.isSelected)
        XCTAssertTrue(app.scrollViews["plans-scroll-\(page.rawValue)"].firstMatch.waitForExistence(timeout: 5))
    }

    @MainActor
    @discardableResult
    private func openPlanHistory(in app: XCUIApplication) -> XCUIElement {
        let history = app.buttons["plans-history"].firstMatch
        XCTAssertTrue(history.waitForExistence(timeout: 5))
        XCTAssertTrue(history.isHittable)
        XCTAssertGreaterThanOrEqual(history.frame.height.nextUp, 44)
        history.tap()
        let root = app.descendants(matching: .any)["plans-history-root"].firstMatch
        XCTAssertTrue(root.waitForExistence(timeout: 8))
        let scroll = app.scrollViews["plans-scroll-ended"].firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 5))
        return scroll
    }

    @MainActor
    private func returnFromPlanHistory(in app: XCUIApplication, to page: PlanPage) {
        let root = app.descendants(matching: .any)["plans-history-root"].firstMatch
        XCTAssertTrue(root.waitForExistence(timeout: 5))
        let back = app.navigationBars.firstMatch.buttons.firstMatch
        XCTAssertTrue(back.isHittable)
        back.tap()
        XCTAssertTrue(root.waitForNonExistence(timeout: 5))
        let tab = app.buttons["plans-tab-\(page.rawValue)"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5))
        XCTAssertTrue(tab.isSelected, "Going back must preserve the original page without another tap")
        XCTAssertTrue(app.scrollViews["plans-scroll-\(page.rawValue)"].firstMatch.waitForExistence(timeout: 5))
    }

    @MainActor
    func testTaskPagerSwipesAndRetainsTogetherPosition() {
        let app = togetherApp(["--ui-testing-opportunity-list", "--ui-testing-intent-card-states",
            "--ui-testing-explore-intents", "--ui-testing-language=zh-Hans"], findMore: false)
        defer { app.terminate() }
        let recommendation = app.scrollViews["together-section-recommendations"].firstMatch
        let picker = app.descendants(matching: .any)["together-segmented-control"].firstMatch
        let feedTab = app.buttons["together-tab-recommendations"]
        let savedTab = app.buttons["together-tab-bookmarks"]
        XCTAssertTrue(recommendation.waitForExistence(timeout: 5))
        XCTAssertTrue(feedTab.isSelected)
        let pinnedY = picker.frame.minY
        XCTAssertEqual(picker.buttons.count, 2)
        XCTAssertLessThan(feedTab.frame.midX, savedTab.frame.midX)
        // A swipe on the horizontal rail changes cards, not the surrounding page.
        let rail = app.scrollViews["together-intention-rail"].firstMatch
        XCTAssertTrue(rail.waitForExistence(timeout: 5))
        let study = app.buttons["weekly-intent-edit-ui-intent-study"]
        XCTAssertFalse(study.isHittable)
        swipeTaskPage(rail, left: true, y: 0.5)
        XCTAssertTrue(study.isHittable)
        XCTAssertTrue(feedTab.isSelected)
        XCTAssertFalse(app.descendants(matching: .any)["intent-editor"].exists)
        let savedX = study.frame.minX
        selectTogetherSection(.bookmarks, in: app)
        selectTogetherSection(.recommendations, in: app)
        XCTAssertTrue(study.isHittable)
        XCTAssertEqual(study.frame.minX, savedX, accuracy: 5)

        // A swipe outside the rail changes pages and must not bookmark the recommendation.
        let bookmark = recommendation.buttons["mutual-opportunity-bookmark-cmutualui0000000000000002"]
        revealFlowElement(bookmark, in: app)
        XCTAssertTrue(bookmark.isHittable)
        let savedY = bookmark.frame.minY
        let originalLabel = bookmark.label
        XCTAssertEqual(picker.frame.minY, pinnedY, accuracy: 2)
        let y = (bookmark.frame.midY - recommendation.frame.minY) / recommendation.frame.height
        swipeTaskPage(recommendation, left: true, y: y)
        let saved = app.scrollViews["together-section-bookmarks"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        XCTAssertTrue(savedTab.isSelected)
        swipeTaskPage(saved, left: true)
        XCTAssertTrue(savedTab.isSelected, "The last page must not wrap")
        swipeTaskPage(saved, left: false)
        XCTAssertTrue(bookmark.waitForExistence(timeout: 5))
        XCTAssertTrue(feedTab.isSelected)
        XCTAssertEqual(bookmark.frame.minY, savedY, accuracy: 5, "Each page retains its independent scroll offset")
        swipeTaskPage(recommendation, left: false, y: y)
        XCTAssertTrue(feedTab.isSelected, "The first page must not wrap")
        XCTAssertEqual(bookmark.label, originalLabel)
        XCTAssertEqual(bookmark.frame.minY, savedY, accuracy: 5)
        saveScreenshot(app: app, name: "pager-together-restored-zh")
    }

    @MainActor
    func testTaskPagerBookmarksKeepSelectedPage() {
        let app = togetherApp(["--ui-testing-opportunity-list", "--ui-testing-language=en"])
        let id = "cmutualui0000000000000001"
        let bookmark = app.buttons["mutual-opportunity-bookmark-\(id)"]
        revealFlowElement(bookmark, in: app)
        let originalY = bookmark.frame.minY
        bookmark.tap()
        XCTAssertTrue(bookmark.waitForExistence(timeout: 5))
        XCTAssertEqual(bookmark.label, "Remove bookmark")
        XCTAssertEqual(bookmark.frame.minY, originalY, accuracy: 5)
        XCTAssertTrue(app.buttons["together-tab-recommendations"].isSelected)
        XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000002"].exists)
        saveScreenshot(app: app, name: "interest-stays-in-recommendations-en")
        app.terminate()
    }


    @MainActor
    func testSavedIntentionsHaveTheirOwnPage() {
        for language in ["zh-Hans", "de"] {
            let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-language=\(language)"]
                + (language == "de" ? ["--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility"] : []))
            let id = "cmutualui0000000000000001"
            let heart = app.buttons["mutual-opportunity-bookmark-\(id)"]
            revealFlowElement(heart, in: app)
            let unsavedLabel = heart.label
            heart.tap()
            selectTogetherSection(.bookmarks, in: app)
            if language == "zh-Hans" { XCTAssertEqual(app.buttons["together-tab-bookmarks"].label, "我的收藏") }
            XCTAssertTrue(heart.waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["explore-bookmark-ui-explore-0"].exists)
            let profile = app.buttons["mutual-opportunity-profile-\(id)"]
            revealFlowElement(profile, in: app)
            XCTAssertTrue(profile.isHittable); XCTAssertGreaterThanOrEqual(profile.frame.height, 44)
            let message = app.buttons["mutual-opportunity-message-\(id)"]
            revealFlowElement(message, in: app)
            XCTAssertTrue(message.isHittable); XCTAssertGreaterThanOrEqual(message.frame.height, 44)
            saveScreenshot(app: app, name: "together-saved-intentions-\(language)")
            message.tap()
            XCTAssertTrue(app.descendants(matching: .any)["opportunity-message-body"].firstMatch.waitForExistence(timeout: 5))
            app.navigationBars.buttons.firstMatch.tap()
            revealFlowElement(heart, in: app)
            heart.tap()
            XCTAssertTrue(heart.waitForNonExistence(timeout: 5))
            XCTAssertTrue(app.buttons["together-saved-empty-recommendations"].waitForExistence(timeout: 5))
            selectTogetherSection(.recommendations, in: app)
            revealFlowElement(heart, in: app)
            XCTAssertEqual(heart.label, unsavedLabel)
            app.terminate()
        }
    }


    @MainActor
    func testTaskPagerPlansPinnedAndIndependentPositions() {
        let app = togetherApp(["--ui-testing-chats", "--ui-testing-plans-long-list", "--ui-testing-language=en", "--ui-testing-appearance=dark"])
        defer { app.terminate() }
        tabButton(in: app, labels: ["Plans"]).tap()
        let picker = app.descendants(matching: .any)["plans-segmented-control"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertEqual(picker.buttons.count, 2)
        let fixedY = picker.frame.minY
        swipeTaskPage(app.scrollViews["plans-scroll-waitingResponse"].firstMatch, left: true)
        let upcoming = app.scrollViews["plans-scroll-upcoming"].firstMatch
        XCTAssertTrue(upcoming.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(picker.buttons.element(boundBy: 1).isSelected)
        upcoming.swipeUp(velocity: .slow)
        // A partially clipped card is auto-scrolled into view by XCTest before tapping.
        // Use a fully visible card so the saved position describes the actual tap viewport.
        let top = max(upcoming.frame.minY, picker.frame.maxY)
        let bottom = min(upcoming.frame.maxY, app.tabBars.firstMatch.frame.minY)
        let card = upcoming.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "plans-row-ui-plan-accepted")).allElementsBoundByIndex.first {
            $0.isHittable && $0.frame.minY >= top && $0.frame.maxY <= bottom
        }
        guard let card else { XCTFail("No fully visible plan after scrolling"); return }
        let identifier = card.identifier
        let savedY = card.frame.minY
        func assertRestored() {
            let row = app.buttons[identifier]
            let restored = NSPredicate { _, _ in row.exists && abs(row.frame.minY - savedY) <= 5 }
            expectation(for: restored, evaluatedWith: row)
            waitForExpectations(timeout: 4)
            XCTAssertTrue(row.isHittable)
            XCTAssertEqual(row.frame.minY, savedY, accuracy: 5)
        }
        XCTAssertEqual(picker.frame.minY, fixedY, accuracy: 2)
        let history = openPlanHistory(in: app)
        XCTAssertTrue(history.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "plans-row-ui-plan-completed")).firstMatch.waitForExistence(timeout: 5))
        returnFromPlanHistory(in: app, to: .upcoming)
        assertRestored()
        selectPlanSection(.waitingResponse, in: app)
        selectPlanSection(.upcoming, in: app)
        assertRestored()
        tabButton(in: app, labels: ["Together"]).tap()
        tabButton(in: app, labels: ["Plans"]).tap()
        XCTAssertTrue(picker.buttons.element(boundBy: 1).isSelected)
        assertRestored()
        saveScreenshot(app: app, name: "pager-plans-restored-dark")
        app.buttons[identifier].tap()
        XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].waitForExistence(timeout: 8))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertTrue(picker.buttons.element(boundBy: 1).isSelected)
        assertRestored()
        saveScreenshot(app: app, name: "pager-plans-after-chat-dark")
    }

    @MainActor
    func testPlansHierarchyWithAccessibleText() {
        let app = togetherApp(["--ui-testing-chats", "--ui-testing-plans-mixed-waiting",
            "--ui-testing-plans-date-groups", "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-reduce-motion", "--ui-testing-language=de", "--ui-testing-appearance=dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        tabButton(in: app, labels: ["Pläne"]).tap()
        for raw in ["waitingResponse", "upcoming", "ended"] {
            // Past plans have a dedicated navigation destination, separate from the two live tabs.
            let selector = app.buttons[raw == "ended" ? "plans-history" : "plans-tab-\(raw)"].firstMatch
            XCTAssertTrue(selector.waitForExistence(timeout: 5))
            XCTAssertTrue(selector.isHittable)
            // A 44 pt history button can arrive one floating-point step below 44.
            XCTAssertGreaterThanOrEqual(selector.frame.height.nextUp, 44)
            selector.tap()
            if raw == "ended" {
                XCTAssertTrue(app.descendants(matching: .any)["plans-history-root"].firstMatch.waitForExistence(timeout: 8))
            } else {
                XCTAssertTrue(selector.isSelected)
            }
            let scroll = app.scrollViews["plans-scroll-\(raw)"].firstMatch
            XCTAssertTrue(scroll.waitForExistence(timeout: 5))
            let card = scroll.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "plans-row-")).firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 5))
            XCTAssertGreaterThanOrEqual(card.frame.minX, scroll.frame.minX)
            XCTAssertLessThanOrEqual(card.frame.maxX, scroll.frame.maxX)
            saveScreenshot(app: app, name: "plans-hierarchy-accessible-\(raw)")
        }
        app.terminate()
    }

    @MainActor
    func testTaskPagerAccessibleSelectorsAndReducedMotion() {
        let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-explore-intents",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-reduce-motion",
            "--ui-testing-language=de", "--ui-testing-appearance=dark"], findMore: false)
        let menu = app.buttons["together-section-menu"]
        for (section, title) in [(TogetherPage.bookmarks, "Gespeicherte Vorhaben"), (.recommendations, "Für dich")] {
            XCTAssertTrue(menu.waitForExistence(timeout: 5))
            XCTAssertTrue(menu.isHittable)
            XCTAssertGreaterThanOrEqual(menu.frame.height.nextUp, 44)
            menu.tap()
            let sheet = app.descendants(matching: .any)["together-section-picker"].firstMatch
            XCTAssertTrue(sheet.waitForExistence(timeout: 5))
            let button = sheet.buttons["together-tab-\(section.rawValue)"]
            XCTAssertTrue(button.isHittable)
            XCTAssertGreaterThanOrEqual(button.frame.height.nextUp, 44)
            XCTAssertEqual(button.label, title)
            button.tap()
            XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
            XCTAssertEqual(menu.value as? String, title)
            XCTAssertTrue(app.scrollViews["together-section-\(section.rawValue)"].waitForExistence(timeout: 5))
        }
        tabButton(in: app, labels: ["Pläne"]).tap()
        for page in [PlanPage.waitingResponse, .upcoming] {
            selectPlanSection(page, in: app)
            let button = app.buttons["plans-tab-\(page.rawValue)"].firstMatch
            XCTAssertTrue(button.isHittable)
            XCTAssertTrue(button.isSelected)
            XCTAssertGreaterThanOrEqual(button.frame.height.nextUp, 44)
        }
        saveScreenshot(app: app, name: "pager-plans-accessibility-de-dark")
        openPlanHistory(in: app)
        app.terminate()
    }

    @MainActor
    func testTaskPagerPlansNavigationInEmptyLoadingAndErrorStates() {
        for state in ["empty", "error", "loading"] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-chats", "--ui-testing-plans-\(state)", "--ui-testing-language=en"]
            launchFixture(app)
            let plans = tabButton(in: app, labels: ["Plans"])
            XCTAssertTrue(plans.waitForExistence(timeout: 8))
            plans.tap()
            let picker = app.descendants(matching: .any)["plans-segmented-control"].firstMatch
            XCTAssertTrue(picker.waitForExistence(timeout: 5))
            let loading = app.descendants(matching: .any)["plans-loading"].firstMatch
            if state == "loading" { XCTAssertTrue(loading.waitForExistence(timeout: 3)) }
            selectPlanSection(.upcoming, in: app)
            XCTAssertTrue(picker.buttons.element(boundBy: 1).isSelected)
            let empty = app.descendants(matching: .any)["plans-empty-upcoming"].firstMatch
            let failure = app.descendants(matching: .any)["plans-load-error"].firstMatch
            let issue = app.descendants(matching: .any)["plans-issue-banner"].firstMatch
            if state == "empty" {
                XCTAssertTrue(empty.waitForExistence(timeout: 5))
                XCTAssertFalse(failure.exists || issue.exists)
                XCTAssertFalse(app.buttons["plans-retry"].exists)
            } else if state == "error" {
                XCTAssertTrue(failure.waitForExistence(timeout: 5))
                XCTAssertTrue(app.buttons["plans-retry"].isHittable)
                XCTAssertFalse(empty.exists)
            } else {
                XCTAssertTrue(app.buttons["plans-row-ui-plan-accepted"].waitForExistence(timeout: 10))
                XCTAssertFalse(loading.exists || failure.exists || issue.exists || empty.exists)
                XCTAssertTrue(app.buttons["plans-tab-upcoming"].isSelected)
            }
            saveScreenshot(app: app, name: "pager-plans-\(state)")
            if state == "empty" {
                openPlanHistory(in: app)
                XCTAssertTrue(app.descendants(matching: .any)["plans-empty-ended"].firstMatch.waitForExistence(timeout: 5))
                XCTAssertFalse(failure.exists)
                returnFromPlanHistory(in: app, to: .upcoming)
                let create = app.buttons["plans-create-primary"]
                XCTAssertTrue(create.waitForExistence(timeout: 5))
                XCTAssertTrue(create.isHittable)
                create.tap()
                let title = app.descendants(matching: .any)["time-poll-title"].firstMatch
                XCTAssertTrue(title.waitForExistence(timeout: 5),
                    "Empty Plans should offer direct plan creation.")
                XCTAssertTrue(title.isHittable)
            }
            app.terminate()
        }
    }

    @MainActor
    func testDiscoveryDifferencesAcrossLanguages() {
        let id = "cmutualui0000000000000001"
        for (language, coffee, sport) in [
            ("zh-Hans", "咖啡", "篮球"),
            ("en", "Coffee", "Basketball"),
            ("de", "Kaffee", "Basketball"),
        ] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
                "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity", "--ui-testing-together-matching",
                "--ui-testing-discovery-matching", "--ui-testing-automatic-matching", "--ui-testing-discovery-published",
                "--ui-testing-language=\(language)", "--ui-testing-appearance=\(language == "en" ? "dark" : "light")"]
            if language == "de" { app.launchArguments.append("--ui-testing-dynamic-type-accessibility") }
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let activity = app.descendants(matching: .any)["mutual-opportunity-activity-\(id)"].firstMatch
            XCTAssertTrue(activity.waitForExistence(timeout: 8))
            XCTAssertFalse(activity.label.contains(coffee))
            XCTAssertTrue(activity.label.contains(sport))
            XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-fit-details-\(id)"].exists)
            XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-differences-\(id)"].exists)
            XCTAssertFalse(app.descendants(matching: .any)["together-finding-summary"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "/100")).firstMatch.exists)
            saveScreenshot(app: app, name: "compact-opportunity-different-\(language)")
            let time = app.descendants(matching: .any)["mutual-opportunity-time-\(id)"].firstMatch
            revealCompactCue(time, in: app)
            XCTAssertTrue(time.label.contains("–"), "Show the peer's exact time even when it differs from mine")
            XCTAssertFalse(app.staticTexts["Computer Science"].exists)
            XCTAssertFalse(app.staticTexts["Check language"].exists)
            saveScreenshot(app: app, name: "compact-opportunity-time-\(language)")
            app.terminate()
        }
    }

    @MainActor
    private func revealCompactCue(_ element: XCUIElement, in app: XCUIApplication) {
        let surface = app.scrollViews["together-section-recommendations"].firstMatch
        XCTAssertTrue(surface.waitForExistence(timeout: 8))
        for _ in 0..<20 {
            if element.exists, element.frame.intersects(surface.frame),
               element.frame.minY >= surface.frame.minY + 8 { break }
            if element.exists, element.frame.minY < surface.frame.minY {
                surface.swipeDown(velocity: .slow)
            } else {
                surface.swipeUp(velocity: .slow)
            }
        }
        XCTAssertTrue(element.exists)
        XCTAssertTrue(element.frame.intersects(surface.frame), "The short cue must remain reachable at large text sizes")
    }

    @MainActor
    func testCompactOpportunitySharedAndUndecidedTiming() {
        let id = "cmutualui0000000000000001"
        let scenarios: [([String], String, String)] = [
            ([], "–", "exact"),
            (["--ui-testing-flexible-timing"], "时间待商议", "undecided"),
            (["--ui-testing-flexible-timing", "--ui-testing-opportunity-flexible-window"], "下午", "flexible"),
        ]
        for (extra, expected, name) in scenarios {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
                "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity", "--ui-testing-together-matching",
                "--ui-testing-automatic-matching", "--ui-testing-discovery-published", "--ui-testing-opportunity-topic=COFFEE",
                "--ui-testing-language=zh-Hans", "--ui-testing-appearance=light"] + extra
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let activity = app.descendants(matching: .any)["mutual-opportunity-activity-\(id)"].firstMatch
            XCTAssertTrue(activity.waitForExistence(timeout: 8))
            XCTAssertFalse(activity.label.hasPrefix("都想："))
            let time = app.descendants(matching: .any)["mutual-opportunity-time-\(id)"].firstMatch
            XCTAssertTrue(time.label.contains(expected))
            XCTAssertFalse(app.descendants(matching: .any)["together-finding-summary"].exists)
            XCTAssertFalse(app.buttons["mutual-opportunity-open-\(id)"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "/100")).firstMatch.exists)
            saveScreenshot(app: app, name: "compact-opportunity-\(name)-zh")
            app.terminate()
        }
    }

    @MainActor
    func testDiscoveryEmptyStates() {
        for published in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity", "--ui-testing-mutual-opportunity-empty",
                "--ui-testing-discovery-matching", "--ui-testing-automatic-matching", "--ui-testing-together-matching",
                "--ui-testing-language=zh-Hans"]
            if published { app.launchArguments.append("--ui-testing-discovery-published") }
            launchFixture(app)
            selectTogetherSection(.recommendations, in: app)
            let action = app.buttons["together-discovery-empty-action"]
            XCTAssertTrue(action.waitForExistence(timeout: 8))
            XCTAssertEqual(action.label, "查看我的意愿")
            XCTAssertFalse(app.buttons["together-start-matching"].exists)
            saveScreenshot(app: app, name: "discovery-empty-\(published ? "published" : "unpublished")")
            action.tap()
            XCTAssertTrue(addIntentionButton(in: app).waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    @MainActor
    func testSimpleTimingChoicesAcrossLanguages() {
        verifySimpleTimingConfigurations([("zh-Hans", "light", false), ("en", "dark", false)])
    }

    @MainActor
    func testSimpleTimingGermanLargestText() {
        verifySimpleTimingConfigurations([("de", "light", true)])
    }

    @MainActor
    private func verifySimpleTimingConfigurations(_ configurations: [(String, String, Bool)]) {
        for (language, appearance, large) in configurations {
            let app = XCUIApplication()
            app.launchArguments = [
                "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-discover", "--ui-testing-weekly-intent",
                "--ui-testing-mutual-opportunity", "--ui-testing-flexible-timing",
                "--ui-testing-automatic-matching",
                "--ui-testing-together-matching",
                "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
                "--ui-testing-drafts=\(UUID().uuidString)",
                "--ui-testing-language=\(language)", "--ui-testing-appearance=\(appearance)",
            ]
            if large { app.launchArguments.append("--ui-testing-dynamic-type-accessibility") }
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let add = addIntentionButton(in: app)
            XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 8))
            XCTAssertTrue(app.scrollViews["together-section-recommendations"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["together-start-matching"].exists)
            XCTAssertFalse(app.buttons["together-restart-matching"].exists)
            XCTAssertFalse(app.descendants(matching: .any)["together-matching-section-title"].exists)
            saveScreenshot(app: app, name: "flexible-opportunity-\(language)-\(appearance)")
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            if !add.isHittable { revealFlowElement(add, in: app) }
            XCTAssertTrue(add.isHittable)
            add.tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
            let choose = app.buttons["intent-timing-choose"].firstMatch
            revealFlowElement(choose, in: app)
            let undecidedSummary = choose.label
            XCTAssertTrue(undecidedSummary.contains(language == "zh-Hans" ? "待定"
                : language == "de" ? "Noch offen" : "Time undecided"))
            XCTAssertFalse(app.datePickers.firstMatch.exists)
            XCTAssertFalse(app.buttons["intent-time-clear"].exists)
            saveScreenshot(app: app, name: "time-summary-undecided-\(language)-\(appearance)")
            choose.tap()
            let done = app.buttons["intent-time-picker-done"]
            XCTAssertTrue(done.waitForExistence(timeout: 3))
            let starts = app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-start-"))
            let ends = app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-end-"))
            let startPicker = starts.firstMatch
            XCTAssertEqual(starts.count, 1)
            XCTAssertEqual(ends.count, 1)
            XCTAssertTrue(done.isEnabled)
            if large {
                XCTAssertTrue(app.navigationBars["Zeit"].exists)
                XCTAssertGreaterThan(app.staticTexts["Beginn"].firstMatch.frame.height, 40,
                    "The time sheet must inherit the form's accessibility text size")
            }
            let selectedStart = exactTimeValue(startPicker)
            saveScreenshot(app: app, name: "time-picker-\(language)-\(appearance)")

            // Unsaved picker changes never turn an undecided intention into a timed one.
            let addTime = app.buttons["intent-time-add"]
            revealFlowElement(addTime, in: app)
            addTime.tap()
            XCTAssertEqual(starts.count, 2)
            app.buttons["intent-time-picker-cancel"].tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 3))
            XCTAssertEqual(choose.label, undecidedSummary)
            XCTAssertFalse(startPicker.exists)
            choose.tap()
            XCTAssertEqual(starts.count, 1)
            XCTAssertEqual(exactTimeValue(startPicker), selectedStart)
            done.tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 3))
            let exactSummary = choose.label
            XCTAssertNotEqual(exactSummary, undecidedSummary)
            XCTAssertFalse(startPicker.exists)
            saveScreenshot(app: app, name: "time-summary-exact-\(language)-\(appearance)")

            // All selected slots are visible in the form and announced on the compact card.
            let selectedTimes = app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier BEGINSWITH %@", "intent-selected-time-"))
            XCTAssertEqual(selectedTimes.count, 1)
            let originalTimeLabel = selectedTimes.firstMatch.label
            choose.tap()
            for _ in 0..<2 {
                revealFlowElement(addTime, in: app)
                addTime.tap()
            }
            if !large {
                XCTAssertEqual(starts.count, 3)
                XCTAssertEqual(ends.count, 3)
            }
            XCTAssertTrue(done.isEnabled)
            done.tap()
            XCTAssertNotEqual(choose.label, exactSummary)
            XCTAssertEqual(selectedTimes.count, 3)
            let savedTimeLabels = selectedTimes.allElementsBoundByIndex.map(\.label)
            XCTAssertEqual(savedTimeLabels.first, originalTimeLabel)
            for row in selectedTimes.allElementsBoundByIndex {
                revealFlowElement(row, in: app)
                XCTAssertLessThanOrEqual(row.frame.maxX, app.frame.maxX)
                XCTAssertTrue(row.isHittable)
            }
            saveScreenshot(app: app, name: "time-overview-three-\(language)-\(appearance)")
            app.buttons["intent-editor-save"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            let summary = app.staticTexts["weekly-intent-compact-time-ui-intent-created"].firstMatch
            XCTAssertTrue(summary.waitForExistence(timeout: 5))
            revealFlowElement(summary, in: app)
            XCTAssertTrue(summary.isHittable)
            let announced = summary.label.components(separatedBy: "; ")
            XCTAssertEqual(announced.count, 3)
            XCTAssertEqual(Set(announced).count, 3)
            XCTAssertFalse(app.buttons["weekly-intent-times-toggle-ui-intent-created"].exists)
            saveScreenshot(app: app, name: "time-card-compact-\(language)-\(appearance)")
            let publishedEdit = app.buttons["weekly-intent-edit-ui-intent-created"]
            revealFlowElement(publishedEdit, in: app, towardTop: true)
            publishedEdit.tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForExistence(timeout: 5))
            revealFlowElement(choose, in: app)
            XCTAssertEqual(selectedTimes.allElementsBoundByIndex.map(\.label), savedTimeLabels)
            saveScreenshot(app: app, name: "time-overview-reopened-\(language)-\(appearance)")
            choose.tap()
            if !large { XCTAssertEqual(starts.count, 3) }
            for _ in 0..<2 {
                guard let removeID = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-remove-")).allElementsBoundByIndex.last?.identifier else {
                    XCTFail("The saved extra time slot must be removable")
                    app.terminate()
                    return
                }
                let remove = app.buttons[removeID]
                revealFlowElement(remove, in: app)
                remove.tap()
            }
            XCTAssertEqual(starts.count, 1)
            done.tap()
            XCTAssertEqual(choose.label, exactSummary)
            XCTAssertEqual(selectedTimes.count, 1)
            XCTAssertEqual(selectedTimes.firstMatch.label, originalTimeLabel)

            // Explicit clearing commits TBD; reopening can still reuse the last saved slot.
            choose.tap()
            let clear = app.buttons["intent-time-clear"]
            revealFlowElement(clear, in: app)
            clear.tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 3))
            XCTAssertEqual(choose.label, undecidedSummary)
            XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
            choose.tap()
            XCTAssertEqual(exactTimeValue(startPicker), selectedStart)
            done.tap()
            app.buttons["intent-editor-save"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            let edit = app.buttons["weekly-intent-edit-ui-intent-created"]
            XCTAssertTrue(summary.waitForExistence(timeout: 5))
            XCTAssertEqual(summary.label, announced.first)
            revealFlowElement(edit, in: app, towardTop: true)
            edit.tap()
            revealFlowElement(choose, in: app)
            XCTAssertEqual(choose.label, exactSummary, "Publishing and reopening retains the summary")
            XCTAssertFalse(startPicker.exists)
            choose.tap()
            XCTAssertEqual(starts.count, 1)
            XCTAssertEqual(exactTimeValue(startPicker), selectedStart, "Publishing retains the exact time")
            app.buttons["intent-time-picker-cancel"].tap()
            app.terminate()
        }
    }

    @MainActor
    private func exactTimeValue(_ picker: XCUIElement) -> [String] {
        let values = picker.buttons.allElementsBoundByIndex.map(\.label)
        XCTAssertFalse(values.isEmpty, picker.debugDescription)
        return values
    }

    @MainActor
    func testUndatedOpportunityRequiresTimeBeforePlan() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats",
            "--ui-testing-flexible-timing", "--ui-testing-language=zh-Hans"]
        launchFixture(app)
        let row = app.descendants(matching: .any)["inbox-row-ui-connection-leo"]
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        row.tap()
        let propose = app.buttons["mutual-opportunity-propose-plan-ui-flexible-opportunity"]
        XCTAssertTrue(propose.waitForExistence(timeout: 8))
        propose.tap()
        let send = app.buttons["plan-create-submit"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertFalse(send.isEnabled)
        let confirm = app.switches["plan-confirm-timing"]
        revealFlowElement(confirm, in: app)
        XCTAssertTrue(confirm.exists)
        saveScreenshot(app: app, name: "flexible-plan-before-confirmation")
        confirm.tap()
        XCTAssertTrue(send.isEnabled)
        send.tap()
        XCTAssertTrue(send.waitForNonExistence(timeout: 5))
        app.terminate()
    }

    @MainActor
    func testSystemAvatarSelectionLightDarkAndLargeType() {
        for (language, appearance, largeType) in [("zh-Hans", "light", false), ("de", "dark", true)] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-language=\(language)", "--ui-testing-appearance=\(appearance)",
            ]
            if largeType { app.launchArguments.append("--ui-testing-dynamic-type-accessibility") }
            app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let me = tabButton(in: app, labels: ["Me", "我", "Ich"])
            XCTAssertTrue(me.waitForExistence(timeout: 8))
            me.tap()
            let edit = app.buttons["profile-change-photo"]
            XCTAssertTrue(edit.waitForExistence(timeout: 8))
            edit.tap()
            let first = app.buttons["system-avatar-p01"]
            XCTAssertTrue(first.waitForExistence(timeout: 5))
            revealSystemAvatar(first, in: app)
            first.tap()
            XCTAssertGreaterThanOrEqual(first.frame.height, 44)
            if largeType { XCTAssertGreaterThan(first.frame.height, 100) }
            XCTAssertTrue(first.isSelected)
            XCTAssertTrue(app.buttons["profile-choose-photo"].exists)
            saveScreenshot(app: app, name: "system-avatars-\(language)-\(appearance)")
            let save = app.buttons["system-avatar-save"]
            XCTAssertTrue(save.isEnabled)
            XCTAssertTrue(save.isHittable)
            save.tap()
            XCTAssertTrue(save.waitForNonExistence(timeout: 5))
            saveScreenshot(app: app, name: "system-avatar-profile-\(language)-\(appearance)")
            edit.tap()
            XCTAssertTrue(first.waitForExistence(timeout: 5))
            XCTAssertTrue(first.isSelected)
            XCTAssertFalse(app.buttons["system-avatar-save"].isEnabled)
            let last = app.buttons["system-avatar-p20"]
            revealSystemAvatar(last, in: app)
            last.tap()
            XCTAssertTrue(last.isSelected)
            saveScreenshot(app: app, name: "system-avatars-last-\(language)-\(appearance)")
            app.buttons[language == "zh-Hans" ? "取消" : "Abbrechen"].tap()
            edit.tap()
            XCTAssertTrue(first.waitForExistence(timeout: 5))
            XCTAssertTrue(first.isSelected, "Cancel must leave the saved avatar unchanged")
            app.terminate()
        }
    }

    @MainActor
    private func revealSystemAvatar(_ avatar: XCUIElement, in app: XCUIApplication) {
        // XCTest can report offscreen grid cells behind the pinned dock as hittable.
        let dock = app.buttons["system-avatar-save"]
        for _ in 0..<20 {
            if avatar.exists && avatar.frame.maxY < dock.frame.minY - 16 { break }
            let startY = min(0.7, (dock.frame.minY - 36) / app.frame.height)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: startY))
                .press(forDuration: 0.05, thenDragTo:
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        }
        XCTAssertTrue(avatar.isHittable)
        XCTAssertLessThan(avatar.frame.maxY, dock.frame.minY - 16)
    }

    @MainActor
    func testRelatedActivityFitInThreeLanguages() {
        let id = "cmutualui0000000000000001"
        for (language, largeType) in [("zh-Hans", false), ("en", false), ("de", false), ("zh-Hans", true)] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
                "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity",
                "--ui-testing-related-activity", "--ui-testing-together-matching",
                "--ui-testing-language=\(language)", "--ui-testing-appearance=\(language == "de" ? "dark" : "light")"]
            if largeType { app.launchArguments.append("--ui-testing-dynamic-type-accessibility") }
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let activity = app.descendants(matching: .any)["mutual-opportunity-activity-\(id)"].firstMatch
            XCTAssertTrue(activity.waitForExistence(timeout: 8))
            XCTAssertFalse(activity.label.contains("喝咖啡"))
            XCTAssertTrue(activity.label.contains("咖啡聊聊"))
            let time = app.descendants(matching: .any)["mutual-opportunity-time-\(id)"].firstMatch
            revealCompactCue(time, in: app)
            XCTAssertTrue(time.label.contains("–"))
            XCTAssertFalse(app.buttons["mutual-opportunity-fit-details-\(id)"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "60/100")).firstMatch.exists)
            saveScreenshot(app: app, name: "compact-related-\(language)\(largeType ? "-large" : "")")
            app.terminate()
        }
    }

    @MainActor
    func testOpportunityBookmarkAndSendMessage() {
        let id = "cmutualui0000000000000001"
        let app = togetherApp(["--ui-testing-opportunity-list", "--ui-testing-language=zh-Hans", "--ui-testing-appearance=light"])
        let bookmark = app.buttons["mutual-opportunity-bookmark-\(id)"]
        revealFlowElement(bookmark, in: app)
        XCTAssertEqual(bookmark.label, "收藏意愿")
        // Standard type shows a heart-only action. Check its spoken label
        // and usable target, then verify the saved state in both sections.
        XCTAssertTrue(bookmark.isHittable)
        XCTAssertEqual(bookmark.frame.width, 44, accuracy: 0.001)
        XCTAssertEqual(bookmark.frame.height, 44, accuracy: 0.001)
        XCTAssertFalse(bookmark.staticTexts["感兴趣"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-campus-\(id)"].firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-language-\(id)"].firstMatch.exists)
        XCTAssertTrue(app.staticTexts["mutual-opportunity-description-\(id)"].exists)
        bookmark.tap()
        let feedback = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "已收藏，仅自己可见")).firstMatch
        XCTAssertTrue(feedback.waitForExistence(timeout: 2), app.debugDescription)
        XCTAssertTrue(bookmark.waitForExistence(timeout: 5))
        XCTAssertEqual(bookmark.label, "取消收藏")
        XCTAssertTrue(bookmark.isHittable)
        XCTAssertEqual(bookmark.frame.height, 44, accuracy: 0.001)
        XCTAssertTrue(app.buttons["together-tab-recommendations"].isSelected)
        let savedToggle = app.buttons["together-tab-bookmarks"]
        XCTAssertTrue(savedToggle.isHittable)
        savedToggle.tap()
        XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000002"].exists)
        revealFlowElement(bookmark, in: app)
        bookmark.tap()
        XCTAssertTrue(bookmark.waitForNonExistence(timeout: 5))
        app.buttons["together-tab-recommendations"].tap()
        revealFlowElement(bookmark, in: app)
        bookmark.tap()
        app.buttons["together-tab-bookmarks"].tap()
        let message = app.buttons["mutual-opportunity-message-\(id)"]
        revealFlowElement(message, in: app)
        saveScreenshot(app: app, name: "opportunity-bookmark-message-zh")
        message.tap()
        let submit = app.buttons["opportunity-message-submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        let input = app.descendants(matching: .any)["opportunity-message-body"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 3))
        input.tap(); input.typeText("Hi, tomorrow afternoon works for me!")
        saveScreenshot(app: app, name: "opportunity-message-composer-zh")
        submit.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intention-chat"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["intention-chat-first-message"].label, "Hi, tomorrow afternoon works for me!")
        XCTAssertTrue(app.descendants(matching: .any)["intention-chat-waiting"].exists, app.debugDescription)
        XCTAssertFalse(app.buttons["chat-composer-send"].exists)
        saveScreenshot(app: app, name: "intention-chat-waiting-zh")
        app.buttons["intention-chat-context"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["intention-details-sheet"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["mutual-opportunity-description-\(id)"].exists)
        XCTAssertFalse(app.buttons["mutual-opportunity-open-\(id)"].exists)
        saveScreenshot(app: app, name: "intention-chat-details-zh")
        app.buttons["intention-details-done"].tap()
        XCTAssertEqual(app.staticTexts["intention-chat-first-message"].label, "Hi, tomorrow afternoon works for me!")
        app.navigationBars.buttons.firstMatch.tap()
        let viewChat = app.buttons["mutual-opportunity-open-\(id)"]
        revealFlowElement(viewChat, in: app)
        XCTAssertEqual(viewChat.label, "查看聊天")
        XCTAssertFalse(message.exists)
        saveScreenshot(app: app, name: "opportunity-view-chat-zh")
        selectTogetherSection(.recommendations, in: app)
        XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-\(id)"].exists)
        XCTAssertTrue(app.buttons["mutual-opportunity-message-cmutualui0000000000000002"].exists)
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertTrue(viewChat.waitForExistence(timeout: 5))
        viewChat.tap()
        XCTAssertTrue(app.staticTexts["intention-chat-first-message"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        tabButton(in: app, labels: ["消息"]).tap()
        app.buttons["inbox-message-requests"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["message-requests-list"].waitForExistence(timeout: 5))
        saveScreenshot(app: app, name: "message-requests-outgoing-zh")
        let conversation = app.buttons["message-request-\(id)"]
        XCTAssertTrue(conversation.waitForExistence(timeout: 5))
        conversation.tap()
        XCTAssertTrue(app.staticTexts["intention-chat-first-message"].waitForExistence(timeout: 5))
        app.terminate()
    }


    @MainActor
    func testRecommendationContextAndActions() {
        for language in ["zh-Hans", "de"] {
            let app = togetherApp(["--ui-testing-language=\(language)", "--ui-testing-intent-card-states", "--ui-testing-context-owned", "--ui-testing-flexible-timing"]
                + (language == "de" ? ["--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility"] : []))
            let id = "cmutualui0000000000000001"
            let toggle = app.buttons["mutual-opportunity-context-\(id)"]
            let details = app.descendants(matching: .any)["mutual-opportunity-context-\(id)-details"].firstMatch
            revealFlowElement(toggle, in: app); let collapsedValue = toggle.value as? String
            saveScreenshot(app: app, name: "recommendation-context-collapsed-\(language)")
            XCTAssertFalse(details.exists); toggle.tap(); XCTAssertTrue(details.waitForExistence(timeout: 5))
            XCTAssertNotEqual(toggle.value as? String, collapsedValue)
            XCTAssertTrue(details.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", language == "zh-Hans" ? "咖啡" : "Kaffee")).firstMatch.exists)
            XCTAssertTrue(details.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", language == "zh-Hans" ? "篮球" : "Basketball")).firstMatch.exists)
            saveScreenshot(app: app, name: "recommendation-context-\(language)")
            revealFlowElement(toggle, in: app); toggle.tap(); XCTAssertTrue(details.waitForNonExistence(timeout: 5))
            let greet = app.buttons["mutual-opportunity-message-\(id)"]; revealFlowElement(greet, in: app)
            XCTAssertTrue(greet.isHittable); XCTAssertGreaterThanOrEqual(greet.frame.height, 44)
            let save = app.buttons["mutual-opportunity-bookmark-\(id)"]; revealFlowElement(save, in: app); save.tap()
            selectTogetherSection(.bookmarks, in: app); XCTAssertTrue(save.waitForExistence(timeout: 5))
            XCTAssertFalse(toggle.exists); app.terminate()
        }
        let shared = togetherApp(["--ui-testing-language=zh-Hans", "--ui-testing-explore-intents"])
        let more = shared.buttons["together-find-more"]; revealFlowElement(more, in: shared); more.tap()
        let publicToggle = shared.buttons["explore-context-ui-explore-0"]
        revealFlowElement(publicToggle, in: shared); publicToggle.tap()
        let publicDetails = shared.descendants(matching: .any)["explore-context-ui-explore-0-details"].firstMatch
        XCTAssertTrue(publicDetails.waitForExistence(timeout: 5))
        XCTAssertTrue(publicDetails.staticTexts["这位同学主动公开了这条意愿。"].exists)
        XCTAssertTrue(publicDetails.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "TUM")).firstMatch.exists)
        saveScreenshot(app: shared, name: "public-intention-context-zh")
        publicToggle.tap(); XCTAssertTrue(publicDetails.waitForNonExistence(timeout: 5)); shared.terminate()
    }

    @MainActor
    func testEmptySavedRecommendationsRoundTrip() {
        let app = togetherApp(["--ui-testing-language=zh-Hans"])
        selectTogetherSection(.bookmarks, in: app)
        let action = app.buttons["together-saved-empty-recommendations"]
        XCTAssertTrue(action.waitForExistence(timeout: 5)); XCTAssertTrue(action.isHittable)
        saveScreenshot(app: app, name: "saved-empty-action-zh"); action.tap()
        let save = app.buttons["mutual-opportunity-bookmark-cmutualui0000000000000001"]
        revealFlowElement(save, in: app); save.tap()
        XCTAssertTrue(save.staticTexts["已收藏"].exists)
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertFalse(action.exists); XCTAssertTrue(save.waitForExistence(timeout: 5))
        revealFlowElement(save, in: app); save.tap()
        XCTAssertTrue(action.waitForExistence(timeout: 5)); action.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5)); revealFlowElement(save, in: app)
        XCTAssertFalse(save.staticTexts["已收藏"].exists)
        XCTAssertTrue(app.buttons["together-tab-recommendations"].firstMatch.isSelected)
        saveScreenshot(app: app, name: "saved-empty-returned-to-recommendations-zh"); app.terminate()
    }

    @MainActor
    func testTogetherDraftRestoreAndClear() {
        let args = ["--ui-testing-language=zh-Hans", "--ui-testing-drafts=\(UUID().uuidString)"]
        let app = togetherApp(args)
        let first = app.buttons["together-add-first-intent"]
        let field = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        let sheet = app.descendants(matching: .any)["intent-editor"].firstMatch
        let restored = app.staticTexts["intent-editor-draft-restored"].firstMatch
        let cancel = app.navigationBars.buttons["取消"].firstMatch
        func openFirstIntention() {
            XCTAssertTrue(first.waitForExistence(timeout: 5)); first.tap()
            XCTAssertTrue(field.waitForExistence(timeout: 5))
        }
        openFirstIntention()
        field.tap()
        XCTAssertTrue(app.navigationBars.buttons["intent-editor-save"].firstMatch.waitForExistence(timeout: 5),
            "One tap on the activity field must enter typing mode")
        field.typeText("草稿咖啡")
        let choose = app.buttons["intent-timing-choose"].firstMatch
        // This action lives in the current form, before any date picker
        // exists. Avoid snapshotting hidden pages while the keyboard opens.
        if !choose.exists || !choose.isHittable {
            let form = app.descendants(matching: .any)["intent-editor-fields"].firstMatch
            XCTAssertTrue(form.waitForExistence(timeout: 5))
            form.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        XCTAssertTrue(choose.isHittable)
        choose.tap()
        let done = app.buttons["intent-time-picker-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5)); done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        let slot = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-selected-time-")).firstMatch
        XCTAssertTrue(slot.waitForExistence(timeout: 5))
        let time = slot.label
        XCTAssertFalse(time.isEmpty)
        cancel.tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
        openFirstIntention()
        XCTAssertTrue(restored.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "草稿咖啡")
        XCTAssertTrue(slot.waitForExistence(timeout: 5))
        XCTAssertEqual(slot.label, time)
        saveScreenshot(app: app, name: "intention-draft-restored-zh")
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.midX, dy: cancel.frame.midY))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
        openFirstIntention()
        XCTAssertTrue(restored.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "草稿咖啡")
        XCTAssertTrue(slot.waitForExistence(timeout: 5))
        XCTAssertEqual(slot.label, time)
        app.buttons["intent-editor-save"].tap(); XCTAssertTrue(sheet.waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.buttons["weekly-intent-edit-ui-intent-created"].waitForExistence(timeout: 8))
        let add = app.buttons["together-add-intent"]
        revealFlowElement(add, in: app); add.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5)); XCTAssertNotEqual(field.value as? String, "草稿咖啡")
        XCTAssertFalse(restored.exists)
        XCTAssertFalse(slot.exists)
        cancel.tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

        let greet = app.buttons["mutual-opportunity-message-cmutualui0000000000000001"]
        revealFlowElement(greet, in: app); greet.tap()
        let body = app.descendants(matching: .any)["opportunity-message-body"].firstMatch
        let submit = app.buttons["opportunity-message-submit"].firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        body.tap(); body.typeText("草稿招呼")
        XCTAssertEqual(body.value as? String, "草稿招呼")
        XCTAssertTrue(submit.isEnabled)
        cancel.tap()
        XCTAssertTrue(body.waitForNonExistence(timeout: 5)); greet.tap()
        XCTAssertTrue(body.waitForExistence(timeout: 5)); XCTAssertEqual(body.value as? String, "草稿招呼")
        saveScreenshot(app: app, name: "greeting-draft-restored-zh")
        XCTAssertTrue(submit.isEnabled); submit.tap()
        XCTAssertTrue(body.waitForNonExistence(timeout: 8))
        let sent = app.descendants(matching: .any)["intention-chat-first-message"].firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 8))
        XCTAssertEqual(sent.label, "草稿招呼")
        app.terminate()
        let fresh = togetherApp(args)
        defer { fresh.terminate() }
        let newGreet = fresh.buttons["mutual-opportunity-message-cmutualui0000000000000001"]
        revealFlowElement(newGreet, in: fresh); newGreet.tap()
        let newBody = fresh.descendants(matching: .any)["opportunity-message-body"].firstMatch
        XCTAssertTrue(newBody.waitForExistence(timeout: 5))
        XCTAssertNotEqual(newBody.value as? String, "草稿招呼")
        let newSubmit = fresh.buttons["opportunity-message-submit"].firstMatch
        XCTAssertTrue(newSubmit.waitForExistence(timeout: 5))
        XCTAssertFalse(newSubmit.isEnabled, "A sent greeting must not be restored on relaunch")
        fresh.navigationBars.buttons["取消"].firstMatch.tap()
    }

    @MainActor
    func testTogetherProfileAndSafety() {
        let app = togetherApp(["--ui-testing-language=zh-Hans"])
        let profile = app.buttons["mutual-opportunity-profile-cmutualui0000000000000001"]
        revealFlowElement(profile, in: app); profile.tap()
        XCTAssertTrue(app.descendants(matching: .any)["together-private-profile"].waitForExistence(timeout: 8))
        saveScreenshot(app: app, name: "together-profile-before-contact-zh")
        app.buttons["together-profile-safety"].tap(); app.buttons["together-report-intention"].tap()
        XCTAssertTrue(app.buttons["chat-report-cancel"].waitForExistence(timeout: 5)); app.buttons["chat-report-cancel"].tap()
        app.buttons["together-profile-safety"].tap(); app.buttons["together-block-peer"].tap()
        saveScreenshot(app: app, name: "together-profile-block-confirmation-zh")
        app.buttons["together-block-cancel"].firstMatch.tap(); XCTAssertTrue(app.buttons["together-profile-done"].exists)
        app.buttons["together-profile-done"].tap(); XCTAssertTrue(profile.waitForExistence(timeout: 5)); app.terminate()
    }

    @MainActor
    func testIntentionPauseResume() {
        for (language, pause, resume) in [("zh-Hans", "暂停寻找", "恢复寻找"), ("de", "Suche pausieren", "Suche fortsetzen")] {
            let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-language=\(language)"] + (language == "de" ? ["--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility"] : []))
            let menu = app.buttons["weekly-intent-menu-ui-intent-coffee"]
            let toggle = app.buttons["weekly-intent-toggle-pause-ui-intent-coffee"].firstMatch
            let active = language == "de" ? "Suche aktiv" : "正在寻找"
            func assertStatus(_ title: String) {
                let status = app.staticTexts.matching(NSPredicate(format: "identifier == %@ AND label == %@",
                    "weekly-intent-status-ui-intent-coffee", title)).firstMatch
                XCTAssertTrue(status.waitForExistence(timeout: 8), app.debugDescription)
                XCTAssertFalse(app.descendants(matching: .any)["intent-editor"].exists)
            }
            func changeStatus(_ title: String) {
                XCTAssertTrue(menu.waitForExistence(timeout: 5))
                revealFlowElement(menu, in: app)
                XCTAssertTrue(menu.isHittable)
                XCTAssertGreaterThanOrEqual(menu.frame.width, 44)
                XCTAssertGreaterThanOrEqual(menu.frame.height, 44)
                menu.tap()
                XCTAssertTrue(toggle.waitForExistence(timeout: 5))
                let panel = app.descendants(matching: .any)["weekly-intent-actions-prompt-ui-intent-coffee"].firstMatch
                if panel.exists {
                    for _ in 0..<4 where !toggle.isHittable { panel.swipeUp(velocity: .slow) }
                }
                XCTAssertTrue(toggle.label.contains(title))
                XCTAssertTrue(toggle.isHittable); toggle.tap()
                XCTAssertTrue(toggle.waitForNonExistence(timeout: 5))
            }
            assertStatus(active)
            changeStatus(pause)
            assertStatus(language == "de" ? "Pausiert" : "已暂停")
            saveScreenshot(app: app, name: "intention-paused-\(language)")
            changeStatus(resume)
            assertStatus(active)
            saveScreenshot(app: app, name: "intention-resumed-\(language)"); app.terminate()
        }
    }

    @MainActor
    func testBookmarkSurvivesAnotherDismissUndoAndRefresh() {
        let app = togetherApp(["--ui-testing-opportunity-list", "--ui-testing-language=zh-Hans"])
        defer { app.terminate() }
        let feed = app.scrollViews["together-section-recommendations"]
        let first = "mutual-opportunity-bookmark-cmutualui0000000000000001"
        let second = "mutual-opportunity-bookmark-cmutualui0000000000000002"
        let bookmark = feed.buttons[first]
        revealFlowElement(bookmark, in: app)
        XCTAssertEqual(bookmark.label, "收藏意愿")
        bookmark.tap()
        XCTAssertEqual(bookmark.label, "取消收藏")

        let menu = feed.buttons["mutual-opportunity-menu-cmutualui0000000000000002"]
        revealFlowElement(menu, in: app)
        menu.tap()
        let hide = app.buttons["recommendation-dismiss"]
        XCTAssertTrue(hide.waitForExistence(timeout: 5))
        hide.tap()
        let undo = app.buttons["recommendation-dismiss-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 3))
        XCTAssertFalse(menu.exists)
        undo.tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertEqual(feed.buttons[second].label, "收藏意愿")
        XCTAssertEqual(bookmark.label, "取消收藏")

        // A short flick can scroll back to the top without arming refresh.
        // Pull through the visible list and hold past the refresh threshold.
        let top = feed.descendants(matching: .any)["together-set-intent"].firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 5))
        for _ in 0..<4 where top.frame.minY < feed.frame.minY { feed.swipeDown() }
        XCTAssertGreaterThanOrEqual(top.frame.minY, feed.frame.minY)
        let start = feed.coordinate(withNormalizedOffset: CGVector(dx: 0.78, dy: 0.04))
        let end = feed.coordinate(withNormalizedOffset: CGVector(dx: 0.78, dy: 0.94))
        start.press(forDuration: 0.08, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.6)

        // A real refresh moves only the saved card out of recommendations.
        XCTAssertTrue(bookmark.waitForNonExistence(timeout: 5))
        XCTAssertTrue(feed.buttons[second].exists)
        selectTogetherSection(.bookmarks, in: app)
        let saved = app.scrollViews["together-section-bookmarks"]
        XCTAssertTrue(saved.buttons[first].waitForExistence(timeout: 5))
        XCTAssertEqual(saved.buttons[first].label, "取消收藏")
        XCTAssertFalse(saved.buttons[second].exists)
    }

    @MainActor
    func testRecommendationDismissUndoAndRefresh() {
        let app = togetherApp(["--ui-testing-opportunity-list", "--ui-testing-language=zh-Hans"])
        let id = "cmutualui0000000000000001"
        let menu = app.buttons["mutual-opportunity-menu-\(id)"]
        revealFlowElement(menu, in: app); menu.tap()
        let hide = app.buttons["recommendation-dismiss"]
        XCTAssertTrue(hide.waitForExistence(timeout: 5))
        saveScreenshot(app: app, name: "recommendation-dismiss-menu-zh")
        hide.tap()
        let undo = app.buttons["recommendation-dismiss-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 2))
        saveScreenshot(app: app, name: "recommendation-dismiss-undo-zh")
        undo.tap(); XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap(); hide.tap()
        XCTAssertTrue(undo.waitForNonExistence(timeout: 10))
        XCTAssertTrue(menu.waitForNonExistence(timeout: 5))
        app.scrollViews["together-section-recommendations"].swipeDown()
        let other = app.buttons["mutual-opportunity-bookmark-cmutualui0000000000000002"]
        revealFlowElement(other, in: app)
        XCTAssertFalse(menu.exists)
        other.tap(); XCTAssertTrue(other.staticTexts["已收藏"].exists)
        saveScreenshot(app: app, name: "recommendation-dismiss-others-kept-zh")
        app.terminate()
    }

    @MainActor
    func testOpportunityBookmarkAtLargeText() {
        let app = togetherApp(["--ui-testing-language=de", "--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility"])
        let id = "cmutualui0000000000000001"
        let message = app.buttons["mutual-opportunity-message-\(id)"]
        let scroll = app.scrollViews["together-section-recommendations"]
        // Target the active page explicitly: the expanded card can span several screens.
        for _ in 0..<10 {
            if message.isHittable { break }
            scroll.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(message.isHittable)
        XCTAssertGreaterThanOrEqual(message.frame.height, 44)
        let bookmark = app.buttons["mutual-opportunity-bookmark-\(id)"]
        for _ in 0..<10 {
            if bookmark.isHittable { break }
            scroll.swipeDown(velocity: .slow)
        }
        XCTAssertTrue(bookmark.isHittable)
        XCTAssertGreaterThanOrEqual(bookmark.frame.height, 44)
        saveScreenshot(app: app, name: "opportunity-bookmark-message-large-de")
        app.terminate()
    }

    @MainActor
    func testIncomingOpportunityMessageReplyAndIgnore() {
        let id = "cmutualui0000000000000001"
        for reply in [false, true] {
            let app = togetherApp(["--ui-testing-message-request", "--ui-testing-language=zh-Hans"])
            tabButton(in: app, labels: ["Messages", "消息", "Nachrichten"]).tap()
            let entry = app.buttons["inbox-message-requests"]
            XCTAssertTrue(entry.waitForExistence(timeout: 5))
            XCTAssertEqual(entry.value as? String, "1")
            XCTAssertFalse(app.buttons["message-request-\(id)"].exists)
            entry.tap()
            XCTAssertTrue(app.descendants(matching: .any)["message-requests-list"].waitForExistence(timeout: 5))
            saveScreenshot(app: app, name: "message-requests-incoming-zh")
            let conversation = app.buttons["message-request-\(id)"]
            XCTAssertTrue(conversation.waitForExistence(timeout: 8))
            conversation.tap()
            XCTAssertTrue(app.staticTexts["intention-chat-first-message"].waitForExistence(timeout: 5))
            saveScreenshot(app: app, name: "opportunity-message-incoming-zh")
            if reply {
                let input = app.textViews["chat-composer-field"]
                XCTAssertTrue(input.waitForExistence(timeout: 5), app.debugDescription)
                input.tap(); input.typeText("Yes, see you at 3 pm!")
                app.buttons["chat-composer-send"].tap()
                XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].waitForExistence(timeout: 8))
                XCTAssertTrue(app.staticTexts["Yes, see you at 3 pm!"].exists)
                let context = app.buttons["conversation-context-bar"]
                XCTAssertTrue(context.waitForExistence(timeout: 5))
                context.tap()
                XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-\(id)"].waitForExistence(timeout: 5))
                saveScreenshot(app: app, name: "intention-chat-accepted-details-zh")
            } else {
                app.buttons["message-request-ignore-\(id)"].tap()
                XCTAssertTrue(conversation.waitForNonExistence(timeout: 5))
                XCTAssertTrue(app.descendants(matching: .any)["message-requests-empty"].waitForExistence(timeout: 5))
                app.navigationBars.buttons.firstMatch.tap()
                XCTAssertEqual(app.buttons["inbox-message-requests"].value as? String, "0")
            }
            app.terminate()
        }
    }


    @MainActor
    private func addIntentionButton(in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier IN %@",
            ["together-add-intent", "together-add-first-intent"])).firstMatch
    }

    @MainActor
    private func togetherApp(_ extra: [String] = [], findMore: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-discover", "--ui-testing-weekly-intent", "--ui-testing-mutual-opportunity",
            "--ui-testing-automatic-matching", "--ui-testing-together-matching",
            "--ui-testing-flexible-timing", "--ui-testing-discovery-matching",
            "--ui-testing-ephemeral-credentials", "--ui-testing-local-api"] + extra
        if !extra.contains(where: { $0.hasPrefix("--ui-testing-drafts=") }) {
            app.launchArguments.append("--ui-testing-drafts=\(UUID().uuidString)")
        }
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        if extra.contains("--ui-testing-chats") {
            tabButton(in: app, labels: ["Together", "同行", "Zusammen"]).tap()
        }
        XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 8))
        // Most flow fixtures exercise already requested recommendations.
        if findMore && extra.contains("--ui-testing-explore-intents") {
            let more = app.buttons["together-find-more"]
            revealFlowElement(more, in: app)
            more.tap()
            let result = extra.contains("--ui-testing-explore-empty")
                ? app.descendants(matching: .any)["explore-intents-empty"]
                : app.buttons["explore-bookmark-ui-explore-0"]
            XCTAssertTrue(result.waitForExistence(timeout: 5))
        }
        return app
    }

    private enum TogetherPage: String {
        case recommendations, bookmarks
    }

    @MainActor
    private func selectTogetherSection(_ page: TogetherPage, in app: XCUIApplication) {
        let raw = page.rawValue
        let button = app.buttons["together-tab-\(raw)"].firstMatch
        if button.waitForExistence(timeout: 2) { button.tap() }
        else {
            let menu = app.buttons["together-section-menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 5), app.debugDescription)
            menu.tap()
            XCTAssertTrue(button.waitForExistence(timeout: 5), app.debugDescription)
            button.tap()
            XCTAssertTrue(app.descendants(matching: .any)["together-section-picker"].firstMatch.waitForNonExistence(timeout: 5))
        }
        XCTAssertTrue(app.scrollViews["together-section-\(raw)"].firstMatch.waitForExistence(timeout: 5))
    }

    @MainActor
    func testTogetherCategoryHeaderBandsLightAndDark() {
        let cards = [
            ("recommendations", "mutual-opportunity-cmutualui0000000000000001", "mutual-opportunity-peer-cmutualui0000000000000001"),
            ("intentions", "weekly-intent-ui-intent-coffee", "weekly-intent-edit-ui-intent-coffee"),
            ("explore", "explore-intent-ui-explore-0", "explore-intent-header-ui-explore-0"),
        ]
        for appearance in ["light", "dark"] {
            let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-explore-intents",
                "--ui-testing-language=zh-Hans", "--ui-testing-appearance=\(appearance)"])
            for (section, cardID, headerID) in cards {
                let card = app.descendants(matching: .any)[cardID].firstMatch
                let header = app.descendants(matching: .any)[headerID].firstMatch
                revealFlowElement(header, in: app, towardTop: section != "explore")
                XCTAssertTrue(header.waitForExistence(timeout: 5))
                if section == "intentions" {
                    // A compact tile reserves space next to its header for its own actions.
                    let menu = app.buttons["weekly-intent-menu-ui-intent-coffee"]
                    XCTAssertTrue(menu.isHittable)
                    XCTAssertTrue(card.frame.insetBy(dx: -1, dy: -1).contains(header.frame))
                    XCTAssertLessThanOrEqual(header.frame.maxX, menu.frame.minX + 1)
                    XCTAssertEqual(header.frame.minY, menu.frame.minY, accuracy: 1)
                } else {
                    XCTAssertEqual(header.frame.minX, card.frame.minX, accuracy: 1)
                    XCTAssertEqual(header.frame.minY, card.frame.minY, accuracy: 1)
                    XCTAssertEqual(header.frame.width, card.frame.width, accuracy: 1)
                }
                XCTAssertLessThan(header.frame.height, card.frame.height / 2, "Category color belongs to the top row, not the entire card")
                saveScreenshot(app: app, name: "category-header-\(section)-\(appearance)")
            }
            app.terminate()
        }
    }

    @MainActor
    func testRecommendationLoadingWaitsForCardsAndKeepsExistingContent() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-recommendation-slow",
            "--ui-testing-language=zh-Hans"], findMore: false)
        let skeleton = app.descendants(matching: .any)["recommendation-loading"].firstMatch
        let more = app.buttons["together-find-more"]
        XCTAssertTrue(skeleton.exists)
        XCTAssertFalse(more.exists, "More must not appear before the first batch finishes")
        saveScreenshot(app: app, name: "recommendation-first-loading-zh")
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        XCTAssertFalse(skeleton.exists)
        let card = app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000001"].firstMatch
        XCTAssertTrue(card.exists)
        revealFlowElement(more, in: app)
        more.tap()
        XCTAssertFalse(more.isEnabled)
        XCTAssertEqual(more.label, "正在加载推荐…")
        XCTAssertTrue(card.exists, "Loading more must retain the existing recommendation")
        saveScreenshot(app: app, name: "recommendation-more-loading-zh")
        XCTAssertTrue(app.buttons["explore-bookmark-ui-explore-0"].waitForExistence(timeout: 10))
        XCTAssertTrue(card.exists)
        app.terminate()
    }

    @MainActor
    func testRecommendationInitialFailureCanRetryWithoutShowingMore() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-recommendation-load-error",
            "--ui-testing-language=zh-Hans"], findMore: false)
        let retry = app.buttons["recommendation-retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["together-find-more"].exists)
        saveScreenshot(app: app, name: "recommendation-load-error-zh")
        retry.tap()
        XCTAssertTrue(app.buttons["together-find-more"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000001"].exists)
        XCTAssertFalse(retry.exists)
        app.terminate()
    }

    @MainActor
    func testRecommendationRefreshFailureKeepsCardsOnReturn() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-recommendation-refresh-error",
            "--ui-testing-language=zh-Hans"], findMore: false)
        let card = app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000001"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        tabButton(in: app, labels: ["Calendar", "日历", "Kalender"]).tap()
        tabButton(in: app, labels: ["Together", "同行", "Zusammen"]).tap()
        XCTAssertTrue(card.exists)
        XCTAssertFalse(app.descendants(matching: .any)["recommendation-loading"].exists)
        let retry = app.buttons["recommendation-retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        revealFlowElement(retry, in: app)
        saveScreenshot(app: app, name: "recommendation-refresh-error-zh")
        XCTAssertTrue(card.exists)
        app.terminate()
    }

    @MainActor
    func testRecommendationsSearchOnDemandWithTierLimits() {
        for plus in [false, true] {
            let extra = ["--ui-testing-explore-intents", "--ui-testing-language=zh-Hans"]
                + (plus ? ["--ui-testing-explore-plus"] : [])
            let app = togetherApp(extra, findMore: false)
            XCTAssertFalse(app.descendants(matching: .any)["together-finding-summary"].exists)
            XCTAssertFalse(app.buttons["explore-bookmark-ui-explore-0"].exists)
            XCTAssertFalse(app.staticTexts["更多意愿"].exists)
            let more = app.buttons["together-find-more"]
            revealFlowElement(more, in: app)
            XCTAssertEqual(more.label, "寻找更多推荐")
            saveScreenshot(app: app, name: "recommendations-find-more-zh")
            more.tap()
            XCTAssertTrue(app.buttons["explore-bookmark-ui-explore-0"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.staticTexts["更多意愿"].exists)
            let limit = plus ? 10 : 5
            for index in 0..<limit {
                let cardAction = app.buttons["explore-bookmark-ui-explore-\(index)"]
                revealFlowElement(cardAction, in: app)
                XCTAssertTrue(cardAction.exists, "Each allowed search result should be available")
            }
            XCTAssertFalse(app.buttons["explore-bookmark-ui-explore-\(limit)"].exists)
            XCTAssertFalse(app.textFields["explore-search"].exists)
            revealFlowElement(more, in: app)
            XCTAssertEqual(more.label, "重新寻找")
            saveScreenshot(app: app, name: plus ? "recommendations-plus-results-zh" : "recommendations-free-results-zh")
            app.terminate()
        }
    }


    @MainActor
    func testExploreBookmarkStaysInFeedForContinuedBrowsing() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-language=en"])
        let interest = app.buttons["explore-bookmark-ui-explore-0"]
        revealFlowElement(interest, in: app)
        interest.tap()
        let id = "ui-explore-opportunity-ui-explore-0"
        let heart = app.buttons["mutual-opportunity-bookmark-\(id)"]
        XCTAssertTrue(app.buttons["together-tab-recommendations"].isSelected)
        XCTAssertTrue(interest.waitForNonExistence(timeout: 5))
        XCTAssertTrue(heart.waitForExistence(timeout: 5))
        XCTAssertEqual(heart.label, "Remove bookmark")
        XCTAssertTrue(heart.isHittable)
        saveScreenshot(app: app, name: "interest-stays-in-exploration-en")
        let next = app.buttons["explore-bookmark-ui-explore-1"]
        revealFlowElement(next, in: app)
        XCTAssertTrue(next.isHittable)
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertTrue(heart.waitForExistence(timeout: 5))
        XCTAssertEqual(heart.label, "Remove bookmark")
        saveScreenshot(app: app, name: "interest-saved-manual-entry-en")
        heart.tap()
        XCTAssertTrue(heart.waitForNonExistence(timeout: 5))
        selectTogetherSection(.recommendations, in: app)
        revealFlowElement(heart, in: app)
        XCTAssertEqual(heart.label, "Bookmark intention")
        app.terminate()
    }


    @MainActor
    func testExploreGreetingOpensComposerWithoutSavingOrSendingOnCancel() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-language=zh-Hans"])
        let greeting = app.buttons["explore-message-ui-explore-0"]
        revealFlowElement(greeting, in: app)
        XCTAssertTrue(app.buttons["explore-bookmark-ui-explore-0"].isHittable)
        saveScreenshot(app: app, name: "explore-unified-actions-zh")
        greeting.tap()
        let submit = app.buttons["opportunity-message-submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        app.navigationBars.buttons["取消"].tap()
        let id = "ui-explore-opportunity-ui-explore-0"
        let heart = app.buttons["mutual-opportunity-bookmark-\(id)"]
        revealFlowElement(heart, in: app)
        XCTAssertEqual(heart.label, "收藏意愿")
        XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-message-sent-\(id)"].firstMatch.exists)
        let message = app.buttons["mutual-opportunity-message-\(id)"]
        message.tap()
        let input = app.descendants(matching: .any)["opportunity-message-body"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5), app.debugDescription)
        input.tap(); input.typeText("Hi, can I join you tomorrow?")
        submit.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intention-chat"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["intention-chat-first-message"].label, "Hi, can I join you tomorrow?")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertFalse(heart.exists)
        XCTAssertFalse(app.buttons["mutual-opportunity-open-\(id)"].exists)
        let replacement = app.buttons["explore-message-ui-explore-5"]
        revealFlowElement(replacement, in: app)
        XCTAssertTrue(replacement.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "explore-message-ui-explore-")).count, 5)
        saveScreenshot(app: app, name: "recommendations-after-greeting-zh")
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertTrue(app.staticTexts["还没有收藏"].waitForExistence(timeout: 5))
        tabButton(in: app, labels: ["消息"]).tap()
        app.buttons["inbox-message-requests"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["message-requests-list"].waitForExistence(timeout: 5))
        saveScreenshot(app: app, name: "message-requests-outgoing-zh")
        let conversation = app.buttons["message-request-\(id)"]
        XCTAssertTrue(conversation.waitForExistence(timeout: 5))
        conversation.tap()
        XCTAssertEqual(app.staticTexts["intention-chat-first-message"].label, "Hi, can I join you tomorrow?")
        app.terminate()
    }

    @MainActor
    func testStudyIntentionInLocalPreviewSurvivesRefreshAndSecondCreation() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-discover", "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity", "--ui-testing-together-matching",
            "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
            "--ui-testing-drafts=\(UUID().uuidString)",
            "--ui-testing-language=en", "--ui-testing-appearance=light",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
        ]
        // A preview mutation must succeed locally without a backend or saved login.
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        let list = app.scrollViews["together-section-recommendations"].firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 8))

        for (index, goal) in ["Review calculus", "Prepare physics exam"].enumerated() {
            let add = addIntentionButton(in: app)
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            revealFlowElement(add, in: app, towardTop: true)
            add.tap()
            XCTAssertFalse(app.buttons["intent-editor-next"].exists)
            XCTAssertFalse(app.buttons["intent-editor-back"].exists)
            XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
            selectIntentionTopic("Study", in: app)
            let input = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
            revealFlowElement(input, in: app)
            input.tap()
            input.typeText(goal)
            XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
            app.buttons["intent-editor-save"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            let suffix = index == 0 ? "" : "-2"
            let edit = app.buttons["weekly-intent-edit-ui-intent-created\(suffix)"]
            XCTAssertTrue(edit.waitForExistence(timeout: 5), "Saving must add the new study intention to the list")
            XCTAssertTrue(app.staticTexts["Intention saved"].waitForExistence(timeout: 3))
            XCTAssertFalse(app.staticTexts["Intention published"].exists)
            list.swipeDown()
            XCTAssertTrue(edit.waitForExistence(timeout: 5), "Refreshing must not reset the preview to its empty seed")
            edit.tap()
            XCTAssertTrue(app.buttons["intent-editor-save"].waitForExistence(timeout: 5))
            revealFlowElement(input, in: app)
            XCTAssertEqual(input.value as? String, goal)
            app.buttons["intent-editor-save"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            XCTAssertFalse(app.descendants(matching: .any)["together-publication-success"].firstMatch.exists)
        }

        for id in ["ui-intent-created", "ui-intent-created-2"] {
            let card = app.descendants(matching: .any)["weekly-intent-\(id)"].firstMatch
            revealFlowElement(card, in: app)
            XCTAssertTrue(card.exists, "Adding another intention must preserve the first")
        }
        saveScreenshot(app: app, name: "study-intentions-retained-after-refresh")
        app.terminate()
    }

    @MainActor
    func testAllActivitiesPublishWithoutDetails() {
        for topic in ["Coffee", "Study", "Sports", "Explore", "Food", "Events"] {
            let app = togetherApp(["--ui-testing-language=en", "--ui-testing-appearance=light",
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"])
            let add = app.scrollViews["together-section-recommendations"].buttons["together-add-first-intent"]
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            add.tap()
            selectIntentionTopic(topic, in: app)
            let input = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
            let save = app.buttons["intent-editor-save"]
            let editor = app.descendants(matching: .any)["intent-editor"].firstMatch
            let edit = app.buttons["weekly-intent-edit-ui-intent-created"]
            XCTAssertEqual(input.value as? String, "")
            XCTAssertTrue(save.isEnabled, "Selecting \(topic) is sufficient to publish")
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            XCTAssertTrue(app.buttons["intent-timing-choose"].exists)
            saveScreenshot(app: app, name: "minimal-intention-\(topic.lowercased())")
            save.tap()
            XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
            XCTAssertTrue(edit.waitForExistence(timeout: 5))
            app.scrollViews["together-section-recommendations"].swipeDown()
            edit.tap()
            XCTAssertTrue(app.buttons["intent-topic-\(topic.lowercased())"].isSelected)
            XCTAssertEqual(input.value as? String, "")
            if ["Coffee", "Study", "Sports"].contains(topic) {
                input.tap()
                input.typeText("Some details")
                save.tap()
                XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
                edit.tap()
                XCTAssertEqual(input.value as? String, "Some details")
                replaceIntentionText(input, with: "\n", in: app)
                XCTAssertTrue(save.isEnabled, "Existing details can be cleared")
                save.tap()
                XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
                edit.tap()
                XCTAssertEqual(input.value as? String, "")
            }
            app.navigationBars.buttons["Cancel"].tap()
            XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
            app.terminate()
        }
    }

    @MainActor
    func testCoffeeIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "coffee", initial: "Coffee after class", edited: "Coffee on campus")
    }

    @MainActor
    func testStudyIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "study", initial: "Review calculus", edited: "Prepare algebra exam")
    }

    @MainActor
    func testSportsIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "sports", initial: "Cycling", edited: "Pickleball")
    }

    @MainActor
    func testExploreIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "explore", initial: "Visit a museum", edited: "Walk around the old town")
    }

    @MainActor
    func testFoodIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "food", initial: "Lunch at the canteen", edited: "Dinner near campus")
    }

    @MainActor
    func testEventsIntentionSinglePageLifecycle() {
        verifySinglePageIntention(topic: "events", initial: "Go to a concert", edited: "Visit a campus festival")
    }

    @MainActor
    private func selectIntentionTopic(_ title: String, in app: XCUIApplication) {
        let option = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label == %@", "intent-topic-", title
        )).firstMatch
        revealFlowElement(option, in: app, towardTop: true)
        XCTAssertTrue(option.waitForExistence(timeout: 3))
        option.tap()
        XCTAssertTrue(option.isSelected)
    }

    @MainActor
    private func verifySinglePageIntention(topic: String, initial: String, edited: String) {
        let app = togetherApp(["--ui-testing-language=en", "--ui-testing-appearance=light",
            "--ui-testing-drafts=\(UUID().uuidString)",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"])
        defer { app.terminate() }
        // Creation and the owner's cards now live above the recommendations.
        let feed = app.scrollViews["together-section-recommendations"].firstMatch
        XCTAssertTrue(feed.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["together-add-first-intent"].waitForExistence(timeout: 5))
        let topicTitle = ["coffee": "Coffee", "study": "Study", "sports": "Sports",
                          "explore": "Explore", "food": "Food", "events": "Events"][topic]!
        let editor = app.descendants(matching: .any)["intent-editor"].firstMatch
        let save = app.buttons["intent-editor-save"]
        let input = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        let edit = app.buttons["weekly-intent-edit-ui-intent-created"]
        let status = app.staticTexts["weekly-intent-status-ui-intent-created"]

        addIntentionButton(in: app).tap()
        selectIntentionTopic(topicTitle, in: app)
        XCTAssertFalse(app.buttons["intent-editor-next"].exists)
        XCTAssertFalse(app.buttons["intent-editor-back"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["intent-editor-note"].exists)
        XCTAssertFalse(app.buttons["intent-editor-course"].exists)
        XCTAssertFalse(app.buttons["intent-study-mode-parallel"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["intent-editor-sport"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["intent-editor-study-goal"].exists)
        XCTAssertTrue(save.isEnabled, "Every category can be published without details")
        revealFlowElement(input, in: app)
        input.tap()
        input.typeText(initial)
        XCTAssertTrue(save.isEnabled, "An undecided time allows direct saving")
        save.tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "Finding company")

        edit.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor-topic"].firstMatch.buttons[topicTitle].isSelected)
        revealFlowElement(input, in: app)
        XCTAssertEqual(input.value as? String, initial)
        replaceIntentionText(input, with: edited, in: app)
        XCTAssertEqual(input.value as? String, edited)
        save.tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
        feed.swipeDown()
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        revealFlowElement(input, in: app)
        XCTAssertEqual(input.value as? String, edited, "The shared description must survive save and refresh for every category")
        let undecided = app.buttons["intent-timing-choose"].firstMatch
        revealFlowElement(undecided, in: app)
        XCTAssertTrue(undecided.exists)
        app.navigationBars.buttons["Cancel"].tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5))

        saveScreenshot(app: app, name: "one-page-\(topic)-edited")
        app.buttons["weekly-intent-menu-ui-intent-created"].tap()
        let delete = app.buttons["weekly-intent-delete-ui-intent-created"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        XCTAssertFalse(editor.exists, "Delete must not open the editor")
        let confirm = app.buttons["weekly-intent-delete-confirm-ui-intent-created"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(edit.waitForNonExistence(timeout: 5), "Deleting must remove the intention")
        XCTAssertTrue(app.buttons["together-add-first-intent"].waitForExistence(timeout: 5))
    }

    @MainActor
    private func replaceIntentionText(_ input: XCUIElement, with text: String, in app: XCUIApplication) {
        input.tap()
        input.press(forDuration: 1)
        // System edit menus follow the simulator language, independently of the app language.
        let selectAll = app.descendants(matching: .any).matching(
            NSPredicate(format: "label IN %@", ["Select All", "全选", "Alles auswählen"])
        ).firstMatch
        XCTAssertTrue(selectAll.waitForExistence(timeout: 3), app.debugDescription)
        selectAll.tap()
        input.typeText(text)
    }

    @MainActor
    func testIntentionEmojiTitleMatchesAPILimit() {
        let app = togetherApp(["--ui-testing-language=en", "--ui-testing-appearance=light",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"])
        defer { app.terminate() }
        let add = app.buttons["together-add-first-intent"]
        XCTAssertTrue(add.waitForExistence(timeout: 5)); add.tap()
        let input = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        let save = app.buttons["intent-editor-save"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        revealFlowElement(input, in: app)
        input.tap()
        XCTAssertTrue(app.navigationBars.buttons["intent-editor-save"].firstMatch.waitForExistence(timeout: 5),
            "One tap on the activity field must enter typing mode")
        input.typeText(String(repeating: "📚", count: 41))
        let error = app.staticTexts["intent-editor-issue"].firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        XCTAssertEqual(error.label, "Use up to 80 characters.")
        XCTAssertTrue(save.exists)
        XCTAssertFalse(save.isEnabled, "41 emoji exceed the API's 80 UTF-16-unit limit")
        XCTAssertTrue(error.isHittable)
        input.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(error.waitForNonExistence(timeout: 5))
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
        let edit = app.buttons["weekly-intent-edit-ui-intent-created"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5)); edit.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        revealFlowElement(input, in: app)
        XCTAssertEqual(input.value as? String, String(repeating: "📚", count: 40))
    }

    @MainActor
    func testIntentionExplainsTextLimitsAndPreservesInputWhileScrolling() {
        let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-language=en",
            "--ui-testing-appearance=light", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"])
        defer { app.terminate() }
        XCTAssertTrue(app.scrollViews["together-section-recommendations"].waitForExistence(timeout: 5))
        let add = addIntentionButton(in: app)
        XCTAssertTrue(add.waitForExistence(timeout: 3))
        revealFlowElement(add, in: app)
        add.tap()
        let save = app.buttons["intent-editor-save"]
        let activity = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        revealFlowElement(activity, in: app)
        activity.tap()
        activity.typeText(String(repeating: "a", count: 81))
        XCTAssertFalse(save.isEnabled)
        let activityGuidance = app.staticTexts["Use up to 80 characters."]
        XCTAssertTrue(activityGuidance.isHittable)
        XCTAssertLessThanOrEqual(activityGuidance.frame.maxY, app.keyboards.firstMatch.frame.minY + 1)
        XCTAssertLessThanOrEqual(activity.frame.maxY, activityGuidance.frame.minY - 8)
        XCTAssertTrue(app.navigationBars.buttons["intent-editor-save"].exists)
        saveScreenshot(app: app, name: "intention-activity-limit")
        activity.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(save.isEnabled)

        selectIntentionTopic("Sports", in: app)
        revealFlowElement(activity, in: app)
        XCTAssertEqual(activity.value as? String, String(repeating: "a", count: 80), "Switching category must retain the draft")
        XCTAssertFalse(save.isEnabled)
        replaceIntentionText(activity, with: String(repeating: "b", count: 61), in: app)
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.staticTexts["Use up to 60 characters."].isHittable)
        activity.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(save.isEnabled)

        selectIntentionTopic("Study", in: app)
        revealFlowElement(activity, in: app)
        XCTAssertEqual(activity.value as? String, String(repeating: "b", count: 60))
        replaceIntentionText(activity, with: String(repeating: "c", count: 81), in: app)
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.staticTexts["Use up to 80 characters."].isHittable)
        XCTAssertLessThanOrEqual(activity.frame.maxY, app.staticTexts["Use up to 80 characters."].frame.minY - 8)
        activity.typeText(XCUIKeyboardKey.delete.rawValue + "\n\n")
        XCTAssertTrue(save.isEnabled, "Submission trims trailing whitespace")
        let choose = app.buttons["intent-timing-choose"].firstMatch
        revealFlowElement(choose, in: app)
        choose.tap()
        let startPicker = app.datePickers.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-time-start-")).firstMatch
        revealFlowElement(startPicker, in: app)
        let timing = exactTimeValue(startPicker)
        app.buttons["intent-time-picker-done"].tap()
        selectIntentionTopic("Food", in: app)
        revealFlowElement(activity, in: app)
        XCTAssertEqual(activity.value as? String, String(repeating: "c", count: 80) + "\n\n")
        revealFlowElement(choose, in: app)
        choose.tap()
        XCTAssertEqual(exactTimeValue(startPicker), timing, "Category changes must retain the selected time")
        app.buttons["intent-time-picker-cancel"].tap()
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
    }

    @MainActor
    func testIntentionsSaveOnceWithoutSeparateFindingConfirmation() {
        let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-explore-intents",
            "--ui-testing-language=en", "--ui-testing-appearance=light",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"], findMore: false)
        let rail = app.scrollViews["together-intention-rail"].firstMatch
        XCTAssertTrue(rail.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["weekly-intent-edit-ui-intent-coffee"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["weekly-intent-status-ui-intent-coffee"].label, "Finding company")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "weekly-intent-publish-")).firstMatch.exists)
        XCTAssertFalse(app.buttons["Review and start"].exists)
        let legacyStatus = app.staticTexts["weekly-intent-status-ui-intent-study"].firstMatch
        swipeTaskPage(rail, left: true, y: 0.5)
        XCTAssertTrue(legacyStatus.isHittable)
        XCTAssertEqual(legacyStatus.label, "Not finding yet", "Do not silently publish an old saved intention")
        saveScreenshot(app: app, name: "intentions-no-extra-confirmation")
        let edit = app.buttons["weekly-intent-edit-ui-intent-study"]
        XCTAssertTrue(edit.isHittable)
        edit.tap()
        let save = app.buttons["intent-editor-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertEqual(save.label, "Save changes")
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(legacyStatus.waitForExistence(timeout: 5))
        XCTAssertEqual(legacyStatus.label, "Not finding yet", "Editing existing details must not opt in to matching")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "weekly-intent-publish-")).firstMatch.exists)
        let pausedEdit = app.buttons["weekly-intent-edit-ui-intent-sports"]
        revealFlowElement(pausedEdit, in: app)
        pausedEdit.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertEqual(save.label, "Save changes")
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
        let pausedStatus = app.staticTexts["weekly-intent-status-ui-intent-sports"].firstMatch
        revealFlowElement(pausedStatus, in: app)
        XCTAssertEqual(pausedStatus.label, "Paused", "Saving edits must not undo a deliberate pause")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Active until")).firstMatch.exists)
        app.buttons["weekly-intent-menu-ui-intent-sports"].tap()
        let resume = app.buttons["weekly-intent-toggle-pause-ui-intent-sports"].firstMatch
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        XCTAssertEqual(resume.label, "Resume intention")
        XCTAssertFalse(app.buttons["weekly-intent-share-ui-intent-sports"].exists)
        XCTAssertTrue(app.buttons["weekly-intent-delete-ui-intent-sports"].exists)
        app.terminate()
    }

    @MainActor
    func testTogetherCreatesPublicIntentionFromSectionHeading() {
        let app = togetherApp(["--ui-testing-intent-card-states", "--ui-testing-explore-intents",
            "--ui-testing-language=zh-Hans", "--ui-testing-appearance=light",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"], findMore: false)
        let feed = app.scrollViews["together-section-recommendations"]
        let add = feed.buttons["together-add-intent"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        selectTogetherSection(.bookmarks, in: app)
        let hiddenAdd = addIntentionButton(in: app)
        XCTAssertFalse(hiddenAdd.exists && hiddenAdd.isHittable, "Saved intentions have no creation action")
        selectTogetherSection(.recommendations, in: app)
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "together-add-intent").count, 1)
        XCTAssertEqual(add.label, "添加意愿")
        XCTAssertFalse(app.navigationBars.buttons["together-add-intent"].exists)
        let heading = app.staticTexts["together-intentions-heading"]
        XCTAssertGreaterThan(add.frame.minX, heading.frame.maxX)
        XCTAssertEqual(add.frame.midY, heading.frame.midY, accuracy: 2)
        XCTAssertGreaterThan(add.frame.minY, app.descendants(matching: .any)["together-segmented-control"].firstMatch.frame.maxY)
        XCTAssertTrue(add.isHittable)
        saveScreenshot(app: app, name: "together-add-heading-zh")
        add.tap()
        selectIntentionTopic("咖啡", in: app)
        let activity = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        XCTAssertTrue(activity.waitForExistence(timeout: 5))
        activity.tap()
        activity.typeText("Coffee after class")
        XCTAssertTrue(app.buttons["intent-editor-save"].waitForExistence(timeout: 5))
        let visibility = app.switches["intent-editor-visibility"].firstMatch
        revealFlowElement(visibility, in: app)
        XCTAssertEqual(visibility.value as? String, "0", "School-wide visibility must start off")
        // SwiftUI exposes the whole form row as a switch. Touch the thumb.
        visibility.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(visibility.value as? String, "1")
        app.buttons["intent-editor-save"].tap()
        let created = app.descendants(matching: .any)["weekly-intent-ui-intent-created"].firstMatch
        XCTAssertTrue(created.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["意愿已发布"].waitForExistence(timeout: 3))
        XCTAssertGreaterThan(created.frame.minY, app.descendants(matching: .any)["together-segmented-control"].firstMatch.frame.maxY)
        XCTAssertLessThan(created.frame.minY, app.frame.height * 0.55, "A new intention is intentionally revealed at the top")
        let edit = feed.buttons["weekly-intent-edit-ui-intent-created"]
        XCTAssertTrue(edit.isHittable, "Publishing must bring the new card into view without a rail swipe")
        let exploreViewport = app.descendants(matching: .any)["explore-intents-list"].firstMatch
        XCTAssertFalse(exploreViewport.exists && exploreViewport.frame.intersects(app.frame), "Explore must not be presented over My intentions")
        let status = app.staticTexts["weekly-intent-status-ui-intent-created"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertEqual(status.label, "正在寻找")
        XCTAssertFalse(app.buttons["weekly-intent-publish-ui-intent-created"].exists)
        XCTAssertFalse(app.buttons["together-start-matching"].exists)
        saveScreenshot(app: app, name: "together-created-intention-zh")
        edit.tap()
        XCTAssertTrue(activity.waitForExistence(timeout: 5))
        XCTAssertEqual(activity.value as? String, "Coffee after class")
        revealFlowElement(visibility, in: app)
        XCTAssertEqual(visibility.value as? String, "1", "Editing must show the saved visibility choice")
        app.terminate()
    }

    @MainActor
    func testTogetherFirstUseStartsWithIntentionsAndExploreEmptyIsIndependent() {
        let app = togetherApp(["--ui-testing-mutual-opportunity-empty", "--ui-testing-explore-empty",
            "--ui-testing-language=zh-Hans"])
        XCTAssertTrue(app.descendants(matching: .any)["together-set-intent"].waitForExistence(timeout: 5))
        let empty = app.descendants(matching: .any)["together-opportunities-empty"].firstMatch
        XCTAssertTrue(empty.waitForExistence(timeout: 5))
        let add = app.buttons["together-add-first-intent"]
        XCTAssertFalse(app.buttons["together-add-intent"].exists, "The empty state has only one creation entry")
        XCTAssertFalse(app.navigationBars.buttons["together-add-intent"].exists)
        XCTAssertEqual(app.buttons.matching(identifier: "together-add-first-intent").count, 1)
        XCTAssertEqual(add.label, "添加意愿")
        XCTAssertLessThan(add.frame.maxY, empty.frame.minY)
        XCTAssertTrue(add.isHittable)
        saveScreenshot(app: app, name: "together-add-empty-zh")
        add.tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertFalse(add.exists)
        XCTAssertTrue(app.staticTexts["还没有收藏"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["together-set-intent"].exists)
        selectTogetherSection(.recommendations, in: app)
        XCTAssertTrue(app.descendants(matching: .any)["together-set-intent"].waitForExistence(timeout: 5))
        XCTAssertTrue(add.isHittable)
        let more = app.buttons["together-find-more"]
        revealFlowElement(more, in: app)
        more.tap()
        XCTAssertTrue(app.descendants(matching: .any)["explore-intents-empty"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(empty.exists, "Only the completed search's empty state should be shown")
        revealFlowElement(add, in: app, towardTop: true)
        XCTAssertTrue(add.isHittable, "An empty search must not hide the first-intention action")
        saveScreenshot(app: app, name: "together-tabs-first-use-zh")
        app.terminate()
    }

    @MainActor
    func testTogetherExploreUnavailableKeepsNavigation() {
        let app = togetherApp(["--ui-testing-discovery-published", "--ui-testing-language=en"])
        XCTAssertFalse(app.descendants(matching: .any)["explore-intents-list"].exists)
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertTrue(app.staticTexts["No saved intentions"].waitForExistence(timeout: 5))
        selectTogetherSection(.recommendations, in: app)
        XCTAssertTrue(app.descendants(matching: .any)["weekly-intent-ui-published-intent"].waitForExistence(timeout: 5))
        app.terminate()
    }


    @MainActor
    func testTogetherTabsEnglishDarkAndGermanLargestText() {
        for language in ["en", "de"] {
            var args = ["--ui-testing-intent-card-states", "--ui-testing-explore-intents",
                "--ui-testing-language=\(language)", "--ui-testing-appearance=dark"]
            if language == "de" { args.append("--ui-testing-dynamic-type-accessibility") }
            let app = togetherApp(args, findMore: false)
            let feed = app.scrollViews["together-section-recommendations"].firstMatch
            XCTAssertTrue(feed.waitForExistence(timeout: 5))
            let heading = feed.staticTexts["together-intentions-heading"].firstMatch
            XCTAssertTrue(heading.waitForExistence(timeout: 5))
            XCTAssertEqual(heading.label, language == "de" ? "Vorhaben" : "My intentions")
            let add = feed.buttons["together-add-intent"].firstMatch
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            XCTAssertEqual(add.label, language == "de" ? "Vorhaben hinzufügen" : "Add an intention")
            revealFlowElement(add, in: app)
            XCTAssertTrue(add.isHittable)
            XCTAssertFalse(app.navigationBars.buttons["together-add-intent"].exists)
            XCTAssertGreaterThanOrEqual(add.frame.height, 44)
            XCTAssertGreaterThanOrEqual(add.frame.minX, app.frame.minX)
            XCTAssertLessThanOrEqual(add.frame.maxX, app.frame.maxX)
            saveScreenshot(app: app, name: "together-add-heading-\(language)-dark")
            add.tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForExistence(timeout: 5))
            app.buttons[language == "de" ? "Abbrechen" : "Cancel"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            let edit = app.buttons["weekly-intent-edit-ui-intent-coffee"]
            revealFlowElement(edit, in: app)
            XCTAssertTrue(edit.isHittable)
            XCTAssertGreaterThanOrEqual(edit.frame.height, 44)
            XCTAssertLessThanOrEqual(edit.frame.maxX, app.frame.maxX)
            saveScreenshot(app: app, name: "together-tabs-intentions-\(language)-dark")
            selectTogetherSection(.bookmarks, in: app)
            let bookmarks = app.scrollViews["together-section-bookmarks"].firstMatch
            XCTAssertTrue(bookmarks.waitForExistence(timeout: 5))
            XCTAssertFalse(bookmarks.buttons["together-add-intent"].exists)
            XCTAssertFalse(add.exists && add.isHittable)
            saveScreenshot(app: app, name: "together-tabs-bookmarks-\(language)-dark")
            selectTogetherSection(.recommendations, in: app)
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            revealFlowElement(add, in: app)
            XCTAssertTrue(add.isHittable)
            app.terminate()
        }
    }

    @MainActor
    func testMergedExplorationFreeTierAlsoStopsAtThree() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-language=en"])
        let third = app.buttons["explore-bookmark-ui-explore-2"]
        revealFlowElement(third, in: app)
        XCTAssertTrue(third.exists)
        XCTAssertFalse(app.buttons["explore-bookmark-ui-explore-3"].exists)
        app.terminate()
    }


    @MainActor
    func testMoreRecommendationsEmptyStateStaysInline() {
        for language in ["zh-Hans", "de"] {
            let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-explore-empty",
                "--ui-testing-recommendation-slow", "--ui-testing-language=\(language)"]
                + (language == "de" ? ["--ui-testing-mutual-opportunity-empty",
                    "--ui-testing-appearance=dark", "--ui-testing-dynamic-type-accessibility"] : []), findMore: false)
            selectTogetherSection(.recommendations, in: app)
            let more = app.buttons["together-find-more"]
            revealFlowElement(more, in: app)
            XCTAssertTrue(more.isEnabled)
            more.tap()
            XCTAssertFalse(more.isEnabled, "The original full-width action shows loading and prevents duplicate requests")
            let empty = app.descendants(matching: .any)["explore-intents-empty"].firstMatch
            XCTAssertTrue(empty.waitForExistence(timeout: 8))
            revealFlowElement(empty, in: app)
            XCTAssertEqual(empty.frame.midX, app.frame.midX, accuracy: 2)
            XCTAssertFalse(more.exists, "A successful empty result is a status, not another retry action")
            let retryLabel = language == "zh-Hans" ? "重试" : "Erneut versuchen"
            XCTAssertFalse(app.buttons[retryLabel].exists, "Do not render an orphan retry button for an empty result")
            saveScreenshot(app: app, name: "more-recommendations-empty-\(language)")
            selectTogetherSection(.bookmarks, in: app)
            XCTAssertFalse(empty.exists)
            app.buttons["together-saved-empty-recommendations"].tap()
            revealFlowElement(empty, in: app)
            XCTAssertFalse(more.exists)
            XCTAssertFalse(app.buttons[retryLabel].exists)
            app.terminate()
        }
    }

    @MainActor
    func testEmptyExplorationDoesNotHideRecommendationsOrBookmarks() {
        let app = togetherApp(["--ui-testing-explore-intents", "--ui-testing-explore-empty", "--ui-testing-language=en"])
        let id = "cmutualui0000000000000001"
        let heart = app.buttons["mutual-opportunity-bookmark-\(id)"]
        revealFlowElement(heart, in: app)
        heart.tap()
        selectTogetherSection(.bookmarks, in: app)
        XCTAssertTrue(heart.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["explore-intents-empty"].exists)
        selectTogetherSection(.recommendations, in: app)
        revealFlowElement(heart, in: app)
        XCTAssertTrue(heart.exists)
        app.terminate()
    }


    @MainActor
    func testOpportunityMessageRetryPreservesText() {
        let app = togetherApp(["--ui-testing-opportunity-decision-failure", "--ui-testing-language=en"])
        let id = "cmutualui0000000000000001"
        let message = app.buttons["mutual-opportunity-message-\(id)"]
        revealFlowElement(message, in: app)
        message.tap()
        let input = app.descendants(matching: .any)["opportunity-message-body"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5), app.debugDescription)
        input.tap(); input.typeText("Hello, I can join tomorrow.")
        app.buttons["opportunity-message-submit"].tap()
        XCTAssertTrue(app.staticTexts["opportunity-message-error"].waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Hello, I can join tomorrow.")
        app.buttons["opportunity-message-submit"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["intention-chat"].waitForExistence(timeout: 5))
        app.terminate()
    }


    @MainActor
    func testOpportunityCardTopicsAndConsentStates() {
        let id = "cmutualui0000000000000001"
        let scenarios = [
            ("COFFEE", "NEEDS_DECISION", "light"),
            ("STUDY", "NEEDS_DECISION", "light"),
            ("SPORTS", "NEEDS_DECISION", "dark"),
            ("EXPLORE", "NEEDS_DECISION", "light"),
            ("FOOD", "NEEDS_DECISION", "dark"),
            ("EVENTS", "NEEDS_DECISION", "light"),
            ("COFFEE", "DECIDED", "light"),
            ("COFFEE", "READY_TO_COORDINATE", "dark"),
        ]
        for (topic, state, appearance) in scenarios {
            let app = XCUIApplication()
            app.launchArguments = [
                "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-discover", "--ui-testing-weekly-intent",
                "--ui-testing-mutual-opportunity", "--ui-testing-together-matching",
                "--ui-testing-opportunity-topic=\(topic)", "--ui-testing-opportunity-state=\(state)",
                "--ui-testing-language=zh-Hans", "--ui-testing-appearance=\(appearance)",
            ]
            launchFixture(app)
            let activity = app.descendants(matching: .any)["mutual-opportunity-activity-\(id)"]
            XCTAssertTrue(activity.waitForExistence(timeout: 8))
            let peer = app.descendants(matching: .any)["mutual-opportunity-peer-\(id)"]
            let time = app.descendants(matching: .any)["mutual-opportunity-time-\(id)"]
            let card = app.descendants(matching: .any)["mutual-opportunity-\(id)"].firstMatch
            XCTAssertTrue(peer.exists)
            XCTAssertEqual(peer.frame.minX, card.frame.minX, accuracy: 1)
            XCTAssertEqual(peer.frame.width, card.frame.width, accuracy: 1, "The stronger category header spans the card width")
            XCTAssertLessThanOrEqual(peer.frame.maxY, activity.frame.minY)
            XCTAssertLessThanOrEqual(activity.frame.maxY, time.frame.minY)
            XCTAssertFalse(app.descendants(matching: .any)["mutual-opportunity-fit-details-\(id)"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "/100")).firstMatch.exists)
            let decision = app.descendants(matching: .any)["mutual-opportunity-actions-\(id)"]
            let open = app.buttons["mutual-opportunity-open-\(id)"]
            if state == "READY_TO_COORDINATE" {
                revealFlowElement(open, in: app)
                XCTAssertTrue(open.isEnabled)
            } else {
                let message = app.buttons["mutual-opportunity-message-\(id)"]
                revealFlowElement(message, in: app)
                XCTAssertTrue(message.isEnabled)
                XCTAssertFalse(open.exists)
            }
            XCTAssertTrue(decision.exists)
            saveScreenshot(app: app, name: "opportunity-\(topic.lowercased())-\(state.lowercased())-\(appearance)")
            app.terminate()
        }
    }

    @MainActor
    func testTogetherFlowEditorLightAndDark() {
        for appearance in ["light", "dark"] {
            let app = togetherApp(["--ui-testing-language=zh-Hans", "--ui-testing-appearance=\(appearance)",
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"])
            let add = app.scrollViews["together-section-recommendations"].buttons["together-add-first-intent"]
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            add.tap()
            let picker = app.descendants(matching: .any)["intent-editor-topic"].firstMatch
            XCTAssertTrue(picker.waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["intent-topic-coffee"].isSelected)
            let topics = ["coffee", "study", "sports", "explore", "food", "events"]
            XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "intent-topic-")).count, 6)
            for (index, topic) in topics.enumerated() {
                let tile = app.buttons["intent-topic-\(topic)"]
                XCTAssertTrue(tile.isHittable)
                XCTAssertLessThanOrEqual(tile.frame.height, 90)
                XCTAssertEqual(tile.frame.minY, app.buttons["intent-topic-\(topics[index / 3 * 3])"].frame.minY, accuracy: 1)
                if index % 3 != 0 {
                    XCTAssertGreaterThan(tile.frame.minX, app.buttons["intent-topic-\(topics[index - 1])"].frame.maxX)
                }
            }
            XCTAssertGreaterThan(app.buttons["intent-topic-explore"].frame.minY, app.buttons["intent-topic-coffee"].frame.maxY)
            XCTAssertLessThan(picker.frame.height, 180, "The six activity tiles should occupy two compact rows")
            XCTAssertFalse(app.navigationBars.buttons["intent-editor-save"].exists)
            let details = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
            XCTAssertGreaterThanOrEqual(details.frame.minY, picker.frame.maxY)
            saveScreenshot(app: app, name: "tiled-intention-empty-\(appearance)")
            selectIntentionTopic("探索", in: app)
            let activity = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
            revealFlowElement(activity, in: app)
            activity.tap()
            let toolbarSave = app.navigationBars.buttons["intent-editor-save"]
            XCTAssertTrue(toolbarSave.waitForExistence(timeout: 3))
            XCTAssertTrue(toolbarSave.isEnabled, "Details are optional even while the field has focus")
            activity.typeText("课后喝咖啡")
            let save = app.buttons["intent-editor-save"]
            XCTAssertTrue(save.isEnabled)
            XCTAssertEqual(save.label, "发布")
            XCTAssertEqual(app.buttons.matching(identifier: "intent-editor-save").count, 1)
            XCTAssertGreaterThan(save.frame.midX, app.frame.midX)
            XCTAssertLessThanOrEqual(save.frame.maxY, app.navigationBars.firstMatch.frame.maxY)
            XCTAssertLessThanOrEqual(activity.frame.maxY, app.keyboards.firstMatch.frame.minY)
            saveScreenshot(app: app, name: "intention-toolbar-publish-keyboard-\(appearance)")
            selectIntentionTopic("咖啡", in: app)
            XCTAssertFalse(toolbarSave.exists)
            XCTAssertEqual(save.label, "发布意愿")
            XCTAssertEqual(activity.value as? String, "课后喝咖啡")
            XCTAssertFalse(app.descendants(matching: .any)["intent-editor-note"].exists)
            let undecided = app.buttons["intent-timing-choose"].firstMatch
            revealFlowElement(undecided, in: app)
            XCTAssertTrue(undecided.exists)
            saveScreenshot(app: app, name: "tiled-intention-filled-\(appearance)")
            activity.tap()
            XCTAssertTrue(toolbarSave.waitForExistence(timeout: 3))
            toolbarSave.tap()
            XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
            app.terminate()
        }
    }

    @MainActor
    func testActivityPickerAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-discover", "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity", "--ui-testing-together-matching",
            "--ui-testing-flexible-timing", "--ui-testing-automatic-matching",
            "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
            "--ui-testing-drafts=\(UUID().uuidString)",
            "--ui-testing-language=de", "--ui-testing-appearance=dark",
            "--ui-testing-dynamic-type-accessibility",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        let addIntent = app.scrollViews["together-section-recommendations"].buttons["together-add-first-intent"]
        XCTAssertTrue(addIntent.waitForExistence(timeout: 8))
        revealFlowElement(addIntent, in: app)
        XCTAssertTrue(addIntent.isHittable)
        saveScreenshot(app: app, name: "together-add-empty-de-large-type")
        addIntent.tap()
        let picker = app.descendants(matching: .any)["intent-editor-topic"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["intent-topic-coffee"].isSelected)
        XCTAssertLessThanOrEqual(picker.frame.maxX, app.frame.maxX)
        selectIntentionTopic("Entdecken", in: app)
        saveScreenshot(app: app, name: "tiled-intention-de-large-type")
        let activity = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        revealFlowElement(activity, in: app)
        activity.tap()
        activity.typeText(String(repeating: "a", count: 81))
        let guidance = app.staticTexts["Max. 80 Zeichen."]
        XCTAssertTrue(guidance.isHittable)
        XCTAssertLessThanOrEqual(guidance.frame.maxY, app.keyboards.firstMatch.frame.minY + 1)
        XCTAssertLessThanOrEqual(activity.frame.maxY, guidance.frame.minY - 8)
        XCTAssertGreaterThanOrEqual(activity.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        let toolbarSave = app.navigationBars.buttons["intent-editor-save"]
        XCTAssertTrue(toolbarSave.exists)
        XCTAssertFalse(toolbarSave.isEnabled)
        XCTAssertGreaterThan(toolbarSave.frame.midX, app.frame.midX)
        XCTAssertLessThanOrEqual(toolbarSave.frame.maxX, app.frame.maxX)
        saveScreenshot(app: app, name: "flow-intent-limit-de-large-type-keyboard")
        activity.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 76))
        XCTAssertTrue(app.buttons["intent-editor-save"].isEnabled)
        let undecided = app.buttons["intent-timing-choose"].firstMatch
        revealFlowElement(undecided, in: app)
        XCTAssertTrue(undecided.exists)
        revealFlowElement(activity, in: app, towardTop: true)
        XCTAssertEqual(activity.value as? String, "aaaaa")
        app.buttons["intent-editor-save"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["intent-editor"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["weekly-intent-edit-ui-intent-created"].waitForExistence(timeout: 5))
        app.terminate()
    }

    @MainActor
    func testPlanFlowComposerAndOutcomeLightAndDark() {
        for appearance in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-chats", "--ui-testing-cached-chat-refresh",
                "--ui-testing-language=zh-Hans", "--ui-testing-appearance=\(appearance)",
            ]
            launchFixture(app)
            XCTAssertFalse(app.buttons["inbox-pending-plans"].exists)
            let plansTab = tabButton(in: app, labels: ["Plans", "计划", "Pläne"])
            XCTAssertTrue(plansTab.waitForExistence(timeout: 8))
            plansTab.tap()
            let plan = app.buttons["plans-row-ui-plan-1"]
            XCTAssertTrue(plan.waitForExistence(timeout: 5))
            saveScreenshot(app: app, name: "flow-plans-\(appearance)")
            plan.tap()
            let counter = app.buttons["plan-card-counter-ui-plan-1"]
            XCTAssertTrue(counter.waitForExistence(timeout: 5))
            revealFlowElement(counter, in: app)
            saveScreenshot(app: app, name: "flow-plan-response-\(appearance)")
            counter.tap()
            let submit = app.buttons["plan-create-submit"]
            let sheetAppeared = submit.waitForExistence(timeout: 5)
            saveScreenshot(app: app, name: "flow-plan-editor-\(appearance)")
            if !sheetAppeared {
                let tree = XCTAttachment(string: app.debugDescription)
                tree.lifetime = .keepAlways
                add(tree)
            }
            XCTAssertTrue(sheetAppeared)
            XCTAssertTrue(submit.isEnabled)
            XCTAssertTrue(submit.isHittable)
            XCTAssertEqual(app.textFields["plan-create-title"].value as? String, "图书馆自习")
            submit.tap()
            XCTAssertTrue(submit.waitForNonExistence(timeout: 5))
            app.terminate()

            launchFixture(app)
            XCTAssertFalse(app.buttons["inbox-pending-plans"].exists)
            let outcomePlansTab = tabButton(in: app, labels: ["Plans", "计划", "Pläne"])
            XCTAssertTrue(outcomePlansTab.waitForExistence(timeout: 8))
            outcomePlansTab.tap()
            openPlanHistory(in: app)
            let happened = app.buttons["plan-outcome-occurred-ui-plan-completed"]
            revealFlowElement(happened, in: app)
            let didNotHappenInitial = app.buttons["plan-outcome-did_not_occur-ui-plan-completed"]
            XCTAssertTrue(didNotHappenInitial.waitForExistence(timeout: 3))
            XCTAssertFalse(app.buttons["plan-outcome-prefer_not_to_say-ui-plan-completed"].exists)
            XCTAssertEqual(happened.frame.midY, didNotHappenInitial.frame.midY, accuracy: 3)
            XCTAssertGreaterThanOrEqual(happened.frame.height.nextUp, 44)
            XCTAssertGreaterThanOrEqual(didNotHappenInitial.frame.height.nextUp, 44)
            saveScreenshot(app: app, name: "flow-outcome-\(appearance)")
            happened.tap()
            let edit = app.buttons["plan-outcome-edit-ui-plan-completed"]
            XCTAssertTrue(edit.waitForExistence(timeout: 4))
            let saved = app.descendants(matching: .any)["plan-outcome-saved-ui-plan-completed"].firstMatch
            XCTAssertTrue(saved.waitForExistence(timeout: 4))
            XCTAssertEqual(saved.label, "你的回答已私密保存，只有你能看到。")
            XCTAssertEqual(saved.value as? String, "发生了")
            edit.tap()
            let didNotHappen = app.buttons["plan-outcome-did_not_occur-ui-plan-completed"]
            revealFlowElement(didNotHappen, in: app)
            didNotHappen.tap()
            XCTAssertTrue(edit.waitForExistence(timeout: 4))
            XCTAssertEqual(saved.value as? String, "没发生")
            XCTAssertEqual(app.buttons["plan-repeat-ui-plan-completed"].label, "重新约时间")
            returnFromPlanHistory(in: app, to: .waitingResponse)
            app.terminate()
        }
    }

    @MainActor
    func testRepeatPlanEntryAndDraftLocalizedAppearance() {
        func reveal(_ element: XCUIElement, scroll: XCUIElement, in app: XCUIApplication) {
            for _ in 0..<24 {
                let visible = scroll.frame.intersection(app.frame)
                let top = max(visible.minY, app.navigationBars.firstMatch.frame.maxY)
                let submit = app.buttons["plan-create-submit"]
                let bottom = submit.exists ? min(visible.maxY, submit.frame.minY - 20)
                    : min(visible.maxY, app.tabBars.firstMatch.frame.minY)
                if element.isHittable && element.frame.midY > top + 24 && element.frame.midY < bottom - 24 { return }
                if element.exists && element.frame.midY < top + 24 { scroll.swipeDown(velocity: .slow) }
                else { scroll.swipeUp(velocity: .slow) }
            }
            XCTFail("The control must be visible above the pinned actions")
        }
        for (language, appearance, large) in [("zh-Hans", "light", false), ("de", "dark", true)] {
            var arguments = ["--ui-testing-chats", "--ui-testing-language=\(language)", "--ui-testing-appearance=\(appearance)"]
            if large { arguments += ["--ui-testing-dynamic-type-accessibility", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            let app = togetherApp(arguments)
            tabButton(in: app, labels: ["Plans", "计划", "Pläne"]).tap()
            let history = openPlanHistory(in: app)
            let repeatButton = app.buttons["plan-repeat-ui-plan-completed"]
            reveal(repeatButton, scroll: history, in: app)
            XCTAssertTrue(repeatButton.isHittable)
            XCTAssertGreaterThanOrEqual(repeatButton.frame.height.nextUp, 44)
            XCTAssertEqual(repeatButton.label, language == "de" ? "Erneut mit Mina verabreden" : "再约 Mina")
            if large {
                let yes = app.buttons["plan-outcome-occurred-ui-plan-completed"]
                let no = app.buttons["plan-outcome-did_not_occur-ui-plan-completed"]
                XCTAssertEqual(yes.label, "Hat stattgefunden")
                XCTAssertEqual(no.label, "Hat nicht stattgefunden")
                XCTAssertEqual(yes.frame.height, no.frame.height, accuracy: 1)
                XCTAssertGreaterThanOrEqual(yes.frame.height, 44)
                XCTAssertLessThanOrEqual(yes.frame.height, repeatButton.frame.height + 24)
            }
            XCTAssertTrue(app.buttons["plan-new-intention-ui-plan-completed"].waitForExistence(timeout: 5))
            saveScreenshot(app: app, name: "repeat-plan-entry-\(language)-\(appearance)")
            repeatButton.tap()
            let submit = app.buttons["plan-create-submit"]
            XCTAssertTrue(submit.waitForExistence(timeout: 6))
            XCTAssertFalse(submit.isEnabled)
            XCTAssertEqual(app.textFields["plan-create-title"].value as? String, "Coffee after class")
            XCTAssertEqual(app.textFields["plan-create-location"].value as? String, "Campus café")
            let choose = app.buttons["plan-repeat-choose-time"]
            reveal(choose, scroll: app.scrollViews["plan-create-sheet"], in: app)
            XCTAssertTrue(choose.isHittable)
            XCTAssertGreaterThanOrEqual(choose.frame.height.nextUp, 44)
            XCTAssertFalse(app.switches["plan-confirm-timing"].exists)
            saveScreenshot(app: app, name: "repeat-plan-draft-\(language)-\(appearance)")
            choose.tap()
            let done = app.buttons["plan-repeat-time-done"]
            XCTAssertTrue(done.waitForExistence(timeout: 5))
            XCTAssertTrue(done.isEnabled)
            saveScreenshot(app: app, name: "repeat-plan-time-\(language)-\(appearance)")
            done.tap()
            XCTAssertTrue(submit.waitForExistence(timeout: 5))
            XCTAssertTrue(submit.isEnabled)
            app.navigationBars.buttons[language == "de" ? "Abbrechen" : "取消"].firstMatch.tap()
            XCTAssertTrue(submit.waitForNonExistence(timeout: 5))
            XCTAssertTrue(repeatButton.waitForExistence(timeout: 5))
            XCTAssertFalse(app.descendants(matching: .any)["plan-outcome-saved-ui-plan-completed"].exists,
                "Closing an invitation draft must leave the past plan unanswered")
            returnFromPlanHistory(in: app, to: .waitingResponse)
            let invitation = app.buttons["plans-row-ui-plan-1"]
            XCTAssertTrue(invitation.waitForExistence(timeout: 5))
            revealFlowElement(invitation, in: app)
            invitation.tap()
            XCTAssertTrue(app.buttons["conversation-current-plan"].waitForExistence(timeout: 6))
            saveScreenshot(app: app, name: "repeat-plan-header-\(language)-\(appearance)")
            app.terminate()
        }
    }

    @MainActor
    func testOutcomeDoesNotPromptMeetAgainLightAndDark() {
        for appearance in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-chats", "--ui-testing-cached-chat-refresh",
                "--ui-testing-language=zh-Hans", "--ui-testing-appearance=\(appearance)",
            ]
            launchFixture(app)
            let plansTab = tabButton(in: app, labels: ["Plans", "计划", "Pläne"])
            XCTAssertTrue(plansTab.waitForExistence(timeout: 8))
            plansTab.tap()
            openPlanHistory(in: app)
            let happened = app.buttons["plan-outcome-occurred-ui-plan-completed"]
            revealFlowElement(happened, in: app)
            happened.tap()
            XCTAssertTrue(app.descendants(matching: .any)["plan-outcome-saved-ui-plan-completed"].waitForExistence(timeout: 4))
            XCTAssertFalse(app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier BEGINSWITH %@", "plan-meet-again-")
            ).firstMatch.exists)
            XCTAssertTrue(app.buttons["plan-repeat-ui-plan-completed"].exists,
                "A repeat invitation must stay available without an automatic prompt")
            XCTAssertFalse(app.buttons["plan-new-intention-ui-plan-completed"].exists,
                "Weekly intentions are disabled in this fixture")
            XCTAssertFalse(app.buttons["plan-create-submit"].exists)
            app.terminate()
        }
    }

    @MainActor
    private func revealFlowElement(_ element: XCUIElement, in app: XCUIApplication, towardTop: Bool = false) {
        let pickerFields = app.descendants(matching: .any)["intent-time-picker-fields"].firstMatch
        let fields = pickerFields.exists ? pickerFields : app.descendants(matching: .any)["intent-editor-fields"].firstMatch
        // Retained pages leave offscreen UIKit scroll containers in the hierarchy.
        // Drive the visible viewport, never whichever container was created first.
        let surface: XCUIElement
        if fields.exists {
            surface = fields
        } else {
            let scroll = app.scrollViews.allElementsBoundByIndex.filter {
                let visible = $0.frame.intersection(app.frame)
                return !visible.isNull && visible.width > app.frame.width * 0.8 && visible.height > 80
            }.max { $0.frame.intersection(app.frame).height < $1.frame.intersection(app.frame).height }
            surface = scroll ?? app
        }
        for _ in 0..<12 {
            var visible = surface.frame.intersection(app.frame)
            if fields.exists {
                // A Form's UIKit frame includes content behind its safe-area insets.
                // The save action moves into the navigation bar while editing.
                let navigation = pickerFields.exists ? app.navigationBars.allElementsBoundByIndex.last! : app.navigationBars.firstMatch
                let top = max(visible.minY, navigation.frame.maxY)
                var bottom = visible.maxY
                let save = app.buttons["intent-editor-save"]
                if !pickerFields.exists, save.frame.minY > top { bottom = min(bottom, save.frame.minY - 12) }
                if app.keyboards.firstMatch.exists { bottom = min(bottom, app.keyboards.firstMatch.frame.minY) }
                visible = CGRect(x: visible.minX, y: top, width: visible.width, height: bottom - top)
            }
            if element.exists, element.isHittable,
               element.frame.midY > visible.minY + 24,
               element.frame.midY < visible.maxY - 24 { break }
            let scrollDown = element.exists ? element.frame.midY < visible.minY + 24 : towardTop
            if fields.exists, app.keyboards.firstMatch.exists {
                // Use a scroll gesture to end text input before precise positioning.
                // A press-and-drag can remain in the text field's editing interaction.
                if scrollDown { fields.swipeDown(velocity: .slow) }
                else { fields.swipeUp(velocity: .slow) }
            } else if fields.exists || element.exists {
                // Short drags keep known controls in view instead of swiping past them at large text sizes.
                let distance = element.exists
                    ? min(visible.height * 0.6, max(40, abs(element.frame.midY - visible.midY)))
                    : visible.height * 0.6
                let origin = app.coordinate(withNormalizedOffset: .zero)
                // On an accessibility-sized card the outer margin can miss
                // the scrollable content. Drag inside the active page.
                let dragX = fields.exists ? visible.maxX - 8 : visible.midX
                let upper = origin.withOffset(CGVector(dx: dragX, dy: visible.midY - distance / 2))
                let lower = origin.withOffset(CGVector(dx: dragX, dy: visible.midY + distance / 2))
                (scrollDown ? upper : lower).press(forDuration: 0.05, thenDragTo: scrollDown ? lower : upper,
                    withVelocity: .slow, thenHoldForDuration: 0.2)
            } else if scrollDown {
                surface.swipeDown(velocity: .slow)
            } else {
                surface.swipeUp(velocity: .slow)
            }
        }
        if !element.exists || !element.isHittable {
            saveScreenshot(app: app, name: "flow-unhittable-diagnostic")
            print("FLOW_DIAGNOSTIC: element exists=\(element.exists) surface=\(surface.frame)")
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Flow accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
        }
        XCTAssertTrue(element.exists)
        XCTAssertTrue(element.exists && element.isHittable)
    }

    @MainActor
    func testInboxManualUnreadPersistsAndClearsOnOpen() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-chats", "--ui-testing-language=zh-Hans", "--ui-testing-appearance=light",
            "--ui-testing-ephemeral-credentials", "--ui-testing-local-api", "--ui-testing-reset-inbox-unread"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        let row = app.buttons["inbox-row-ui-connection-sara"]
        let action = app.buttons["inbox-row-ui-connection-sara-read-menu"]
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        XCTAssertTrue(row.label.contains("萨拉"))
        row.swipeLeft()
        XCTAssertTrue(action.waitForExistence(timeout: 3))
        XCTAssertTrue(action.label.contains("标为未读"))
        saveScreenshot(app: app, name: "inbox-mark-unread-action-light")
        action.tap()
        XCTAssertTrue(action.waitForNonExistence(timeout: 4))
        XCTAssertEqual(row.value as? String, "已标为未读")
        saveScreenshot(app: app, name: "inbox-manual-unread-light")

        app.terminate()
        app.launchArguments.removeAll { $0 == "--ui-testing-reset-inbox-unread" || $0 == "--ui-testing-appearance=light" }
        app.launchArguments.append("--ui-testing-appearance=dark")
        app.launch()
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        XCTAssertEqual(row.value as? String, "已标为未读")
        saveScreenshot(app: app, name: "inbox-manual-unread-dark")
        row.swipeLeft()
        XCTAssertTrue(action.waitForExistence(timeout: 3))
        XCTAssertTrue(action.label.contains("标为已读"))
        action.tap()
        XCTAssertTrue(action.waitForNonExistence(timeout: 4))
        XCTAssertEqual(row.value as? String ?? "", "")

        row.press(forDuration: 0.8)
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertTrue(action.label.contains("标为未读"))
        action.tap()
        XCTAssertTrue(action.waitForNonExistence(timeout: 4))
        XCTAssertEqual(row.value as? String, "已标为未读")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        XCTAssertEqual(row.value as? String ?? "", "")
        app.terminate()
    }

    @MainActor
    func testMessageSearchSurfacesFilterClearAndCancel() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-message-request", "--ui-testing-language=zh-Hans",
            "--ui-testing-appearance=light", "--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        tabButton(in: app, labels: ["消息"]).tap()

        let search = app.searchFields["inbox-search-field"]
        let sara = app.buttons["inbox-row-ui-connection-sara"]
        let mia = app.buttons["message-request-cmutualui0000000000000001"]
        XCTAssertTrue(search.waitForExistence(timeout: 8))
        search.tap()
        search.typeText("萨拉")
        XCTAssertTrue(sara.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["inbox-row-ui-connection-leo"].exists)
        search.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["inbox-row-ui-connection-leo"].waitForExistence(timeout: 3))
        app.buttons["inbox-search-cancel"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))

        app.buttons["inbox-message-requests"].tap()
        XCTAssertTrue(mia.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("zzzz-no-match")
        XCTAssertFalse(mia.exists)
        search.buttons.firstMatch.tap()
        XCTAssertTrue(mia.waitForExistence(timeout: 3))
        search.typeText("Mia")
        XCTAssertTrue(mia.exists)
        app.buttons["inbox-search-cancel"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
        XCTAssertTrue(mia.exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(sara.waitForExistence(timeout: 5))
        app.terminate()
    }

    @MainActor
    func testMessagesPinnedSurfaceAndRequestEntry() {
        for appearance in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-chats", "--ui-testing-message-request", "--ui-testing-language=zh-Hans",
                "--ui-testing-appearance=\(appearance)", "--ui-testing-ephemeral-credentials",
                "--ui-testing-local-api", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
            app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
            app.launch()
            let entry = app.buttons["inbox-message-requests"]
            XCTAssertTrue(entry.waitForExistence(timeout: 8))
            XCTAssertEqual(entry.value as? String, "1")
            XCTAssertFalse(app.buttons["message-request-cmutualui0000000000000001"].exists)
            let pinned = app.buttons["inbox-row-ui-connection"]
            XCTAssertEqual(pinned.value as? String, "置顶")
            XCTAssertEqual(app.buttons["inbox-row-ui-connection-leo"].value as? String ?? "", "")
            saveScreenshot(app: app, name: "messages-pinned-\(appearance)-zh")
            pinned.swipeLeft()
            app.buttons["inbox-row-ui-connection-pin"].tap()
            XCTAssertTrue(pinned.waitForExistence(timeout: 5))
            XCTAssertEqual(pinned.value as? String ?? "", "")
            pinned.swipeLeft()
            app.buttons["inbox-row-ui-connection-pin"].tap()
            XCTAssertEqual(pinned.value as? String, "置顶")
            entry.tap()
            XCTAssertTrue(app.buttons["message-request-cmutualui0000000000000001"].waitForExistence(timeout: 5))
            saveScreenshot(app: app, name: "greetings-list-\(appearance)-zh")
            app.terminate()
        }
    }

    @MainActor
    func testMessageDatesFollowSelectedAppLanguage() {
        for (language, month) in [("en", "Jul"), ("de", "Juli"), ("zh-Hans", "月")] {
            let app = XCUIApplication()
            app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
                "--ui-testing-chats", "--ui-testing-language=\(language)",
                "--ui-testing-appearance=light", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
            app.launch()
            let date = app.staticTexts["inbox-date-visual-ui-connection"]
            XCTAssertTrue(date.waitForExistence(timeout: 5))
            XCTAssertTrue(date.label.contains(month), date.label)
            saveScreenshot(app: app, name: "message-dates-\(language)")
            app.buttons["inbox-row-ui-connection"].tap()
            let timestamp = app.staticTexts.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-timestamp-")).firstMatch
            XCTAssertTrue(timestamp.waitForExistence(timeout: 5))
            XCTAssertTrue(timestamp.label.contains(month), timestamp.label)
            app.terminate()
        }
    }

    @MainActor
    func testCaptureCurrentAppearanceMatrix() throws {
        let appearance = Self.resolvedAppearance()
        XCTAssertTrue(["light", "dark"].contains(appearance), "appearance must be light|dark")

        captureAuth(appearance: appearance)
        captureAuthenticatedTabs(appearance: appearance)
    }

    @MainActor
    func testCaptureTogetherOpportunity() throws {
        let appearance = Self.resolvedAppearance()
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-discover",
            "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity",
            "--ui-testing-together-matching",
            "--ui-testing-appearance=\(appearance)",
        ]
        launchFixture(app)

        XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.descendants(matching: .any)["mutual-opportunity-cmutualui0000000000000001"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "together-opportunity-\(appearance)")
        app.terminate()
    }

    @MainActor
    func testCaptureTogetherActiveMatching() throws {
        let appearance = Self.resolvedAppearance()
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-discover",
            "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity-empty",
            "--ui-testing-together-matching-active",
            "--ui-testing-appearance=\(appearance)",
        ]
        launchFixture(app)

        XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 8))
        let stopMatching = app.buttons.matching(
            NSPredicate(format: "label IN %@", ["Stop matching", "停止匹配", "Matching stoppen"])
        ).firstMatch
        XCTAssertTrue(stopMatching.waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "together-matching-active-\(appearance)")
        app.terminate()
    }

    @MainActor
    func testPlansOverviewShowsNextMeetupWithoutIncomingInvitations() {
        let app = togetherApp(["--ui-testing-chats", "--ui-testing-plans-no-incoming",
            "--ui-testing-plans-mixed-waiting", "--ui-testing-language=zh-Hans", "--ui-testing-appearance=dark"])
        tabButton(in: app, labels: ["计划"]).tap()
        let heading = app.descendants(matching: .any)["plans-waiting-incoming-heading"].firstMatch
        let outgoing = app.buttons["plans-row-ui-plan-outgoing"].firstMatch
        XCTAssertTrue(outgoing.waitForExistence(timeout: 5))
        XCTAssertEqual(heading.value as? String, "0")
        XCTAssertFalse(app.descendants(matching: .any)["plans-needs-you"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["plans-empty-waitingResponse"].exists)
        XCTAssertTrue(app.buttons["plans-toggle-outgoing"].exists)
        XCTAssertTrue(outgoing.label.contains("等 Mina 确认"))
        saveScreenshot(app: app, name: "plans-overview-no-incoming-dark")

        selectPlanSection(.upcoming, in: app)
        let next = app.buttons["plans-row-ui-plan-accepted"]
        XCTAssertTrue(next.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(next.isHittable)
        XCTAssertTrue(next.label.contains("已确认"))
        XCTAssertTrue(next.label.contains("Dinner in town"))
        saveScreenshot(app: app, name: "plans-confirmed-no-incoming-dark")
        next.tap()
        XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["plans-tab-upcoming"].isSelected)
        app.terminate()
    }

    @MainActor
    func testCapturePlanInviteCard() throws {
        let appearance = Self.resolvedAppearance()
        XCTAssertTrue(["light", "dark"].contains(appearance), "appearance must be light|dark")

        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-plans-mixed-waiting",
            "--ui-testing-plans-date-groups",
            "--ui-testing-chats",
            "--ui-testing-cached-chat-refresh",
            "--ui-testing-language=zh-Hans",
            "--ui-testing-appearance=\(appearance)",
        ]
        launchFixture(app)

        XCTAssertFalse(app.buttons["inbox-pending-plans"].exists)
        let plansTab = tabButton(in: app, labels: ["Plans", "计划", "Pläne"])
        XCTAssertTrue(plansTab.waitForExistence(timeout: 8))
        plansTab.tap()

        XCTAssertTrue(app.descendants(matching: .any)["plans-root"].waitForExistence(timeout: 5))
        let picker = app.descendants(matching: .any)["plans-segmented-control"].firstMatch
        XCTAssertEqual(picker.buttons.count, 2)
        XCTAssertEqual(app.buttons["plans-tab-waitingResponse"].label, "筹划中")
        XCTAssertEqual(app.buttons["plans-tab-upcoming"].label, "已确定")
        XCTAssertEqual(app.buttons["plans-history"].label, "历史计划")

        // The overview shows the local calendar date, including the year at New Year.
        let today = Date()
        let calendar = Calendar.autoupdatingCurrent
        let tomorrow = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: today))
        let twoDays = try XCTUnwrap(calendar.date(byAdding: .day, value: 2, to: today))
        let locale = Locale(identifier: "zh-Hans")
        func dateLabel(_ day: Date) -> String {
            let formatter = DateFormatter()
            formatter.locale = locale
            let includeYear = !calendar.isDate(day, equalTo: today, toGranularity: .year)
            formatter.setLocalizedDateFormatFromTemplate(includeYear ? "yMMMdEEE" : "MMMdEEE")
            return formatter.string(from: day)
        }

        let planRow = app.buttons["plans-row-ui-plan-1"]
        XCTAssertTrue(planRow.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(planRow.label.contains(dateLabel(tomorrow)))
        XCTAssertTrue(planRow.label.contains("查看邀请"))
        XCTAssertEqual(planRow.value as? String, "待你确认")
        XCTAssertTrue(planRow.label.contains("Mina 邀请你"))
        let incoming = app.descendants(matching: .any)["plans-waiting-incoming-heading"].firstMatch
        XCTAssertTrue(incoming.waitForExistence(timeout: 5))
        XCTAssertEqual(incoming.value as? String, "1")
        let waiting = app.scrollViews["plans-waiting-rail"].firstMatch
        let outgoing = waiting.buttons["plans-row-ui-plan-outgoing"]
        XCTAssertTrue(outgoing.waitForExistence(timeout: 5))
        XCTAssertLessThan(planRow.frame.minY, outgoing.frame.minY)
        XCTAssertTrue(outgoing.label.contains("等 Mina 确认"))
        XCTAssertFalse(app.buttons["plans-row-ui-plan-tomorrow-10"].exists)
        saveScreenshot(app: app, name: "plans-overview-\(appearance)")

        let outgoingToggle = app.buttons["plans-toggle-outgoing"]
        revealFlowElement(outgoingToggle, in: app)
        XCTAssertTrue(outgoingToggle.isHittable)
        outgoingToggle.tap()
        let expanded = app.descendants(matching: .any)["plans-waiting-expanded"].firstMatch
        XCTAssertTrue(expanded.buttons["plans-row-ui-plan-outgoing"].waitForExistence(timeout: 5))
        XCTAssertFalse(waiting.exists)
        outgoingToggle.tap()
        XCTAssertTrue(outgoing.waitForExistence(timeout: 5))
        XCTAssertFalse(expanded.exists)
        selectPlanSection(.upcoming, in: app)
        let nextMorning = app.buttons["plans-row-ui-plan-tomorrow-10"]
        let nextAfternoon = app.buttons["plans-row-ui-plan-tomorrow-14"]
        XCTAssertTrue(nextMorning.waitForExistence(timeout: 5))
        XCTAssertLessThan(nextMorning.frame.minY, nextAfternoon.frame.minY)
        let dates = app.staticTexts.matching(NSPredicate(format: "identifier BEGINSWITH %@", "plans-date-heading-"))
        XCTAssertEqual(dates.count, 2)
        XCTAssertEqual(dates.element(boundBy: 0).label, dateLabel(tomorrow))
        XCTAssertEqual(dates.element(boundBy: 1).label, dateLabel(twoDays))
        XCTAssertTrue(nextMorning.label.contains(dateLabel(tomorrow)))
        XCTAssertTrue(app.buttons["plans-row-ui-plan-accepted"].label.contains(dateLabel(twoDays)))
        XCTAssertTrue(nextMorning.label.contains("已确认"))
        saveScreenshot(app: app, name: "plans-date-groups-\(appearance)")
        openPlanHistory(in: app)
        XCTAssertTrue(app.buttons["plan-outcome-occurred-ui-plan-completed"].waitForExistence(timeout: 5))
        saveScreenshot(app: app, name: "plans-ended-hierarchy-\(appearance)")
        returnFromPlanHistory(in: app, to: .upcoming)
        selectPlanSection(.waitingResponse, in: app)
        revealFlowElement(planRow, in: app, towardTop: true)
        planRow.tap()

        let actions = app.descendants(matching: .any)["plan-card-actions-ui-plan-1"]
        XCTAssertTrue(actions.waitForExistence(timeout: 5))
        let schedule = app.descendants(matching: .any)["plan-card-time-ui-plan-1"].firstMatch
        XCTAssertTrue(schedule.staticTexts["明天"].exists)
        XCTAssertEqual(app.staticTexts["plan-display-status"].firstMatch.label, "等待大家确认")
        XCTAssertTrue(app.staticTexts["接受后会确认此计划，并添加到双方日历。"].exists)
        XCTAssertFalse(app.staticTexts["Proposed"].exists)
        XCTAssertFalse(app.staticTexts["Awaiting confirmations"].exists)
        XCTAssertGreaterThan(actions.frame.height, 48)
        saveScreenshot(app: app, name: "chat-plan-invite-\(appearance)")
        app.terminate()
    }

    @MainActor
    func testSameNamedPlanContactsKeepOnlyChosenRecipient() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-language=en",
            "--ui-testing-plan-recipients", "--ui-testing-deep-link=/time-polls/uitestcontactsabcdefgh1234567890"
        ]
        launchFixture(app)
        verifySameNamedPlanRecipients(app, evidence: "same-name-recipients")
    }

    #if targetEnvironment(simulator)
    /// Dedicated, freshly seeded simulator and isolated loopback API only.
    @MainActor
    func testLocalPrivacyRecovery() throws {
        let env = ProcessInfo.processInfo.environment
        let mode = env["SIDESEAT_QA_PRIVACY_ACTION"]
        let marker = env["SIDESEAT_QA_PRIVACY_TOKEN"]
        try XCTSkipIf(mode == nil && marker == nil, "Requires a temporary local privacy fixture.")
        guard let mode, ["confirmed", "refresh", "review"].contains(mode),
              let marker, marker.hasPrefix("local-qa:") else {
            return XCTFail("Provide the complete local privacy fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard !token.isEmpty, !token.contains(where: \.isWhitespace), token != "ui-test-access-token" else {
            return XCTFail("Use a synthetic local login.")
        }
        let app = XCUIApplication()
        let large = mode == "refresh"
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-ephemeral-credentials", "--ui-testing-skip-tutorial",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-profile-live",
            large ? "--ui-testing-language=de" : (mode == "review" ? "--ui-testing-language=zh-Hans" : "--ui-testing-language=en"),
            large ? "--ui-testing-appearance=dark" : "--ui-testing-appearance=light"
        ]
        if large {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token
        ]
        app.launch()
        defer { app.terminate() }
        let me = app.tabBars.buttons.element(boundBy: 4)
        guard me.waitForExistence(timeout: 15) else { return XCTFail("Missing profile tab.") }
        me.tap()
        let entry = app.buttons["profile-privacy-settings"]
        let sheet = app.descendants(matching: .any)["profile-privacy"].firstMatch
        let course = app.switches["profile-privacy-course-members"]
        let discover = app.switches["profile-privacy-discover"]
        let save = app.buttons["profile-privacy-save"]
        let close = app.buttons["profile-sheet-close"]
        let retry = app.buttons["profile-privacy-refresh"]
        let message = app.descendants(matching: .any)["profile-privacy-error"].firstMatch
        @MainActor func open() {
            for _ in 0..<8 where !entry.isHittable { app.swipeUp() }
            guard entry.isHittable else { return XCTFail("Missing privacy entry.") }
            entry.tap()
            XCTAssertTrue(sheet.waitForExistence(timeout: 6))
        }
        @MainActor func hide() {
            for _ in 0..<6 where !course.isHittable { app.swipeUp() }
            guard course.isHittable else { return XCTFail("Cannot reach the course visibility switch.") }
            XCTAssertEqual(course.value as? String, "1")
            course.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            XCTAssertEqual(course.value as? String, "0")
            XCTAssertTrue(save.isEnabled)
            save.tap()
        }
        guard app.buttons["profile-change-photo"].waitForExistence(timeout: 15) else { return XCTFail("Profile not loaded.") }
        open()
        XCTAssertTrue(discover.waitForExistence(timeout: 6))
        XCTAssertEqual(discover.value as? String, "1")
        XCTAssertFalse(save.isEnabled)
        hide()
        if mode == "refresh" {
            guard retry.waitForExistence(timeout: 15) else { return XCTFail("A failed read must offer a retry.") }
            XCTAssertTrue(retry.isHittable)
            XCTAssertFalse(course.exists)
            XCTAssertFalse(save.exists)
            saveScreenshot(app: app, name: "privacy-refresh-locked")
            close.tap()
            XCTAssertTrue(sheet.waitForNonExistence(timeout: 6))
            open()
            XCTAssertTrue(retry.waitForExistence(timeout: 6))
            XCTAssertFalse(course.exists)
            retry.tap()
        } else if mode == "review" {
            guard message.waitForExistence(timeout: 15) else { return XCTFail("Missing the new choices from the second device.") }
            XCTAssertTrue(app.windows.firstMatch.frame.contains(message.frame))
            XCTAssertFalse(save.isEnabled)
            XCTAssertEqual(discover.value as? String, "0")
            XCTAssertEqual(course.value as? String, "1")
            saveScreenshot(app: app, name: "privacy-review-current")
            hide()
        }
        guard sheet.waitForNonExistence(timeout: 15) else { return XCTFail("Privacy was not confirmed.") }
        open()
        XCTAssertTrue(discover.waitForExistence(timeout: 6))
        XCTAssertEqual(discover.value as? String, "0")
        for _ in 0..<6 where !course.isHittable { app.swipeUp() }
        XCTAssertEqual(course.value as? String, "0")
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(message.exists)
        saveScreenshot(app: app, name: "privacy-\(mode)-saved")
    }

    @MainActor
    func testLocalProfileRecovery() throws {
        let env = ProcessInfo.processInfo.environment
        let action = env["SIDESEAT_QA_AVATAR_ACTION"]
        let marker = env["SIDESEAT_QA_AVATAR_TOKEN"]
        try XCTSkipIf(action == nil && marker == nil, "Requires a disposable simulator and local profile fixture.")
        guard let action, ["retry", "restore", "conflict", "late", "issue", "gift"].contains(action),
              let marker, marker.hasPrefix("local-qa:") else {
            return XCTFail("Provide the complete local fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard !token.isEmpty, !token.contains(where: \.isWhitespace), token != "ui-test-access-token" else {
            return XCTFail("Use a synthetic local session.")
        }
        let app = XCUIApplication()
        let large = action == "restore"
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-ephemeral-credentials", "--ui-testing-skip-tutorial",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-profile-live",
            large ? "--ui-testing-language=de" : "--ui-testing-language=en",
            large ? "--ui-testing-appearance=dark" : "--ui-testing-appearance=light"
        ]
        if large {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token
        ]
        app.launch()
        defer { app.terminate() }
        let me = app.tabBars.buttons.element(boundBy: 4)
        XCTAssertTrue(me.waitForExistence(timeout: 15))
        me.tap()
        let edit = app.buttons["profile-change-photo"]
        XCTAssertTrue(edit.waitForExistence(timeout: 15))
        if action == "gift" || action == "issue" {
            let appearance = app.buttons["me-personalization"]
            for _ in 0..<6 where !appearance.isHittable { app.swipeUp() }
            XCTAssertTrue(appearance.isHittable)
            appearance.tap()
            let save = app.buttons["appearance-save"]
            let free = app.buttons["appearance-theme-rose"]
            XCTAssertTrue(save.waitForExistence(timeout: 8))
            if action == "gift" {
                let paid = app.buttons["appearance-theme-ocean"]
                for _ in 0..<4 where !paid.isHittable { app.swipeUp() }
                paid.tap()
                XCTAssertTrue(save.isEnabled)
                saveScreenshot(app: app, name: "profile-gift-active")
                let expired = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == false"), object: save)
                XCTAssertEqual(XCTWaiter.wait(for: [expired], timeout: 42), .completed)
                XCTAssertTrue(paid.isSelected)
                let explanation = app.staticTexts["appearance-plus-explanation"]
                XCTAssertTrue(explanation.waitForExistence(timeout: 3))
                XCTAssertTrue(app.windows.firstMatch.frame.contains(explanation.frame))
                XCTAssertTrue(app.images["appearance-plus-required"].exists)
                saveScreenshot(app: app, name: "profile-gift-expired")
            }
            for _ in 0..<4 where !free.isHittable { app.swipeUp() }
            free.tap()
            XCTAssertTrue(save.isEnabled)
            save.tap()
            if action == "gift" {
                XCTAssertTrue(appearance.waitForExistence(timeout: 12))
                appearance.tap()
                XCTAssertTrue(free.waitForExistence(timeout: 8))
                XCTAssertTrue(free.isSelected)
                XCTAssertFalse(save.isEnabled)
                saveScreenshot(app: app, name: "profile-gift-free")
                return
            }
            let failure = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Could not save your style")).firstMatch
            XCTAssertTrue(failure.waitForExistence(timeout: 10))
            XCTAssertTrue(app.windows.firstMatch.frame.contains(failure.frame))
            saveScreenshot(app: app, name: "profile-style-save-error")
            app.buttons["Cancel"].firstMatch.tap()
            let discard = app.buttons["appearance-discard"]
            XCTAssertTrue(discard.waitForExistence(timeout: 5))
            discard.tap()
            XCTAssertTrue(appearance.waitForExistence(timeout: 10))
            for _ in 0..<5 where !edit.isHittable { app.swipeDown() }
        }
        edit.tap()
        let choose = app.buttons["profile-choose-photo"]
        let save = app.buttons["system-avatar-save"]
        let issue = app.staticTexts["system-avatar-error"]
        XCTAssertTrue(save.waitForExistence(timeout: 8))
        XCTAssertFalse(issue.exists)
        if action == "issue" {
            XCTAssertFalse(save.isEnabled)
            saveScreenshot(app: app, name: "profile-avatar-no-stale-error")
            return
        }
        @MainActor func selectTestPhoto() {
            for _ in 0..<4 where !choose.isHittable { app.swipeUp() }
            guard choose.isHittable else { return XCTFail("Photo chooser is not visible.") }
            choose.tap()
            // The newest library item on this disposable simulator is the QA asset.
            let photo = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
            guard photo.waitForExistence(timeout: 12) else { return XCTFail("Missing the seeded library asset.") }
            // Photos exposes its remote grid items as images without a hit point.
            // The first grid item can start a fraction of a point left of x=0.
            let frame = photo.frame
            let window = app.windows.firstMatch
            guard frame.width > 44, frame.height > 44, window.frame.contains(frame.insetBy(dx: 1, dy: 1)) else {
                return XCTFail("Asset \(frame) outside the picker \(window.frame).")
            }
            window.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: frame.midX - window.frame.minX, dy: frame.midY - window.frame.minY)).tap()
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: save)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 12), .completed)
        }
        selectTestPhoto()
        saveScreenshot(app: app, name: "profile-avatar-\(action)-preview")
        save.tap()
        XCTAssertTrue(issue.waitForExistence(timeout: 12))
        XCTAssertTrue(issue.label.contains(large ? "bestätigt" : "couldn't confirm"))
        XCTAssertTrue(issue.isHittable)
        XCTAssertTrue(save.isEnabled)
        saveScreenshot(app: app, name: "profile-avatar-\(action)-lost")
        if action == "restore" {
            let original = app.buttons["system-avatar-p02"]
            revealSystemAvatar(original, in: app)
            original.tap()
            XCTAssertTrue(original.isSelected)
            XCTAssertTrue(save.isEnabled)
            XCTAssertFalse(issue.exists)
            saveScreenshot(app: app, name: "profile-avatar-restore-original")
        }
        save.tap()
        if action == "late" {
            let missing = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "No upload receipt")).firstMatch
            XCTAssertTrue(missing.waitForExistence(timeout: 12))
            XCTAssertFalse(save.isEnabled)
            saveScreenshot(app: app, name: "profile-avatar-late-review")
            selectTestPhoto()
            XCTAssertFalse(missing.exists)
            save.tap()
        }
        if action == "conflict" {
            let changed = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "changed elsewhere")).firstMatch
            XCTAssertTrue(changed.waitForExistence(timeout: 12))
            XCTAssertFalse(save.isEnabled)
            saveScreenshot(app: app, name: "profile-avatar-conflict-review")
            let latest = app.buttons["system-avatar-p08"]
            revealSystemAvatar(latest, in: app)
            XCTAssertTrue(latest.isSelected)
            return
        }
        XCTAssertTrue(save.waitForNonExistence(timeout: 12))
        XCTAssertTrue(edit.waitForExistence(timeout: 8))
        saveScreenshot(app: app, name: "profile-avatar-\(action)-complete")
    }

    // The test runner supplies a temporary local account. Its loopback fixture
    // intercepts the first 201 and edits or deletes the just-created plan.
    @MainActor
    func testLocalCreatePlanRecoveryAfterLostReceipt() throws {
        let env = ProcessInfo.processInfo.environment
        let action = env["SIDESEAT_QA_CREATE_ACTION"]
        let marker = env["SIDESEAT_QA_CREATE_TOKEN"]
        let largeGerman = env["SIDESEAT_QA_CREATE_LARGE_GERMAN"] == "1"
        try XCTSkipIf(action == nil && marker == nil, "Requires the isolated plan creation fixture.")
        guard let action, ["rename", "remove", "late"].contains(action),
              let marker, marker.hasPrefix("local-qa:") else {
            return XCTFail("Provide the complete local creation fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard !token.isEmpty, !token.contains(where: \.isWhitespace), token != "ui-test-access-token" else {
            return XCTFail("A synthetic local session is required.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-ephemeral-credentials", "--ui-testing-skip-tutorial",
            largeGerman ? "--ui-testing-language=de" : "--ui-testing-language=en",
            "--ui-testing-local-api", "--ui-testing-time-poll-live",
            largeGerman ? "--ui-testing-appearance=dark" : "--ui-testing-appearance=light"
        ]
        if largeGerman {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token
        ]
        app.launch()
        defer { app.terminate() }
        let retryTitle = largeGerman ? "Erneut versuchen" : "Retry"
        let plans = app.tabBars.buttons[largeGerman ? "Pläne" : "Plans"]
        XCTAssertTrue(plans.waitForExistence(timeout: 15))
        plans.tap()
        let start = app.buttons.matching(NSPredicate(format: "identifier IN %@",
            ["plans-create-primary", "plans-create-unified"])).firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 12))
        start.tap()
        let field = app.descendants(matching: .any)["time-poll-title"].firstMatch
        let submit = app.buttons["time-poll-create-confirm"]
        let issue = app.staticTexts["time-poll-create-error"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        field.tap()
        field.typeText("QA Court\n")
        XCTAssertTrue(submit.waitForExistence(timeout: 6))
        submit.tap()
        XCTAssertTrue(issue.waitForExistence(timeout: 12))
        XCTAssertTrue(issue.label.contains(largeGerman ? "erneut" : "Retry"))
        XCTAssertEqual(submit.label, retryTitle)
        XCTAssertTrue(submit.isEnabled && submit.isHittable)
        saveScreenshot(app: app, name: "create-\(action)-lost")
        if action != "remove" {
            // Return to the same submission after a real change, not just a redraw.
            field.tap()
            field.typeText("x")
            field.typeText(XCUIKeyboardKey.delete.rawValue + "\n")
            XCTAssertTrue(submit.waitForExistence(timeout: 6))
            XCTAssertEqual(submit.label, retryTitle)
        } else {
            // Reopen the sheet, keep an unrelated draft and restore the
            // original request without rebuilding it from today's defaults.
            app.buttons["time-poll-create-cancel"].tap()
            XCTAssertTrue(start.waitForExistence(timeout: 10))
            start.tap()
            XCTAssertTrue(field.waitForExistence(timeout: 8))
            field.tap()
            field.typeText("Other draft\n")
            let pending = app.buttons["time-poll-create-pending"]
            let restore = app.buttons["time-poll-create-restore-0"]
            let back = app.buttons["time-poll-create-back-to-draft"]
            for attempt in 0..<2 {
                XCTAssertTrue(pending.waitForExistence(timeout: 8))
                pending.tap()
                XCTAssertTrue(restore.waitForExistence(timeout: 8))
                XCTAssertTrue(restore.label.contains("QA Court"))
                restore.tap()
                XCTAssertTrue(back.waitForExistence(timeout: 8))
                XCTAssertTrue(submit.waitForExistence(timeout: 6))
                XCTAssertEqual(submit.label, retryTitle)
                if attempt == 0 {
                    back.tap()
                    XCTAssertTrue(field.waitForExistence(timeout: 8))
                    XCTAssertEqual(field.value as? String, "Other draft")
                }
            }
            saveScreenshot(app: app, name: "create-restored-request")
        }
        submit.tap()
        if action != "rename" {
            let replace = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label == %@",
                "time-poll-create-confirm", largeGerman ? "Plan erstellen" : "Create a plan")).firstMatch
            XCTAssertTrue(replace.waitForExistence(timeout: 12))
            let missing = largeGerman ? "Keine Bestätigung" : "No receipt was found"
            let deleted = largeGerman ? "nicht mehr verfügbar" : "no longer available"
            XCTAssertTrue(issue.label.contains(action == "late" ? missing : deleted))
            XCTAssertFalse(app.buttons["time-poll-cell-0"].exists)
            XCTAssertTrue(replace.isEnabled && replace.isHittable)
            saveScreenshot(app: app, name: "create-\(action)-review")
            replace.tap()
            let confirm = app.buttons["time-poll-create-expired-confirm"]
            let cancel = app.buttons["time-poll-create-expired-cancel"]
            XCTAssertTrue(cancel.waitForExistence(timeout: 6))
            cancel.tap()
            XCTAssertTrue(cancel.waitForNonExistence(timeout: 6))
            XCTAssertTrue(replace.waitForExistence(timeout: 6))
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: replace)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
            replace.tap()
            XCTAssertTrue(confirm.waitForExistence(timeout: 6))
            saveScreenshot(app: app, name: "create-\(action)-confirm")
            confirm.tap()
        }
        XCTAssertTrue(app.buttons["time-poll-cell-0"].waitForExistence(timeout: 15))
        let detail = app.descendants(matching: .any)["time-poll-detail-title"].firstMatch
        XCTAssertTrue(detail.waitForExistence(timeout: 4))
        XCTAssertEqual(detail.label, action == "rename" ? "QA Court East" : "QA Court")
        XCTAssertFalse(submit.exists || issue.exists || app.buttons["plan-copy-link"].exists)
        saveScreenshot(app: app, name: "create-\(action)-detail")
        if largeGerman {
            // Text can consume the first viewport. Scroll past the summary
            // and actually toggle a slot without publishing an availability.
            let first = app.buttons["time-poll-cell-0"]
            let summary = app.staticTexts["time-poll-selection-summary"]
            XCTAssertTrue(summary.waitForExistence(timeout: 4))
            if !first.isHittable || first.frame.maxY > summary.frame.minY - 55 {
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.59))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.28))
                start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            XCTAssertTrue(first.isHittable)
            XCTAssertLessThan(first.frame.maxY, summary.frame.minY)
            XCTAssertFalse(first.isSelected)
            first.tap()
            XCTAssertTrue(first.isSelected)
            XCTAssertEqual(summary.label, "1 Tag · 0,5 Stunden ausgewählt")
            saveScreenshot(app: app, name: "create-large-selected")
            first.tap()
            XCTAssertFalse(first.isSelected)
            XCTAssertEqual(summary.label, "0 Tage · 0 Stunden ausgewählt")
        }
    }

    @MainActor
    func testLocalAPISameNamedPlanContactsKeepOnlyChosenRecipient() throws {
        let app = XCUIApplication()
        try launchLocalContactPlan(app)
        verifySameNamedPlanRecipients(app, evidence: "local-api-same-name-recipients")
    }

    @MainActor
    func testLocalAPIPlanChangesWhileChoosingRecipients() throws {
        // A separate loopback client changes its own synthetic plan after the
        // first attachment. This UI test never issues a destructive request.
        let change = ProcessInfo.processInfo.environment["SIDESEAT_QA_CONTACT_EVENT"]
        try XCTSkipIf(change == nil, "Requires a coordinated second loopback client.")
        guard let change, ["reschedule", "delete"].contains(change) else {
            return XCTFail("Unknown local plan change.")
        }
        let app = XCUIApplication()
        try launchLocalContactPlan(app)
        defer { app.terminate() }
        let share = app.buttons["plan-share-open"]
        XCTAssertTrue(share.waitForExistence(timeout: 10))
        share.tap()
        let invite = app.buttons["plan-invite-contacts"]
        XCTAssertTrue(invite.waitForExistence(timeout: 5))
        invite.tap()
        let recipient = app.buttons["plan-contact-peer-b"]
        XCTAssertTrue(recipient.waitForExistence(timeout: 6))
        recipient.tap()
        let send = app.buttons["plan-contact-send"]
        let remove = app.buttons["remove-recipient-peer-b"]
        XCTAssertTrue(remove.waitForExistence(timeout: 3))
        XCTAssertTrue(send.isEnabled)
        XCTAssertEqual(send.label, "Send plan to 1 contact")
        saveScreenshot(app: app, name: "local-api-before-\(change)")
        // Moving from collection to a final invitation replaces the detail
        // hierarchy, including both sheets. Require the new publishing screen.
        let expected = change == "delete" ? "plan-detail-unavailable" : "unified-plan-publish"
        XCTAssertTrue(app.descendants(matching: .any)[expected].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(send.waitForNonExistence(timeout: 4))
        XCTAssertFalse(remove.exists || recipient.exists)
        if change == "delete" {
            XCTAssertFalse(share.exists || invite.exists || app.buttons["plan-copy-link"].exists)
        }
        saveScreenshot(app: app, name: "local-api-after-\(change)")
        if change == "reschedule" {
            XCTAssertTrue(share.waitForExistence(timeout: 4))
            share.tap()
            XCTAssertTrue(invite.waitForExistence(timeout: 5))
            invite.tap()
            XCTAssertTrue(recipient.waitForExistence(timeout: 6))
            XCTAssertTrue(recipient.isEnabled)
            XCTAssertFalse(remove.exists || send.isEnabled)
            XCTAssertEqual(send.label, "Send plan")
        }
    }

    @MainActor
    private func launchLocalContactPlan(_ app: XCUIApplication) throws {
        let environment = ProcessInfo.processInfo.environment
        let identifier = environment["SIDESEAT_QA_CONTACT_POLL"]
        let synthetic = environment["SIDESEAT_QA_CONTACT_TOKEN"]
        try XCTSkipIf(identifier == nil && synthetic == nil, "Requires the isolated loopback contact plan.")
        let prefix = "local-qa:"
        guard let identifier, identifier.utf8.count == 32,
              identifier.range(of: "^[A-Za-z0-9_-]{32}$", options: .regularExpression) != nil,
              let synthetic, synthetic.hasPrefix(prefix) else {
            return XCTFail("Provide the synthetic plan ID and a local-qa marked access token together.")
        }
        let access = String(synthetic.dropFirst(prefix.count))
        guard !access.isEmpty, !access.contains(where: \.isWhitespace), access != "ui-test-access-token" else {
            return XCTFail("The loopback fixture requires its own access token.")
        }
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-language=en",
            "--ui-testing-time-poll-live", "--ui-testing-local-api", "--ui-testing-ephemeral-credentials",
            "--ui-testing-plan-recipients-local", "--ui-testing-deep-link=/time-polls/\(identifier)"
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3946",
            "SIDESEAT_QA_ACCESS_TOKEN": access
        ]
        app.launch()
    }
    #endif

    @MainActor
    private func verifySameNamedPlanRecipients(_ app: XCUIApplication, evidence: String) {
        defer { app.terminate() }
        let share = app.buttons["plan-share-open"]
        XCTAssertTrue(share.waitForExistence(timeout: 10))
        share.tap()
        let invite = app.buttons["plan-invite-contacts"]
        XCTAssertTrue(invite.waitForExistence(timeout: 5))
        invite.tap()

        let a = app.buttons["plan-contact-peer-a"]
        let b = app.buttons["plan-contact-peer-b"]
        let previous = app.buttons["plan-contact-peer-c"]
        let removeA = app.buttons["remove-recipient-peer-a"]
        let removeB = app.buttons["remove-recipient-peer-b"]
        let send = app.buttons["plan-contact-send"]
        let search = app.searchFields.firstMatch
        func filter(_ query: String) {
            search.tap()
            search.typeText(query + "\n")
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
        }
        func clearSearch() {
            let clear = search.buttons.firstMatch
            if !clear.isHittable { search.tap() }
            XCTAssertTrue(clear.waitForExistence(timeout: 3))
            clear.tap()
            XCTAssertTrue(a.waitForExistence(timeout: 3))
            XCTAssertTrue(b.waitForExistence(timeout: 3))
        }

        XCTAssertTrue(a.waitForExistence(timeout: 5))
        XCTAssertTrue(a.label.contains("Alex") && a.label.contains("@alex_a"))
        XCTAssertTrue(b.label.contains("Alex") && b.label.contains("@alex_b"))
        XCTAssertTrue(previous.exists && !previous.isEnabled)
        XCTAssertFalse(send.isEnabled)
        XCTAssertEqual(send.label, "Send plan")
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        filter("alex_a")
        XCTAssertTrue(b.waitForNonExistence(timeout: 3))
        a.tap()
        XCTAssertTrue(removeA.waitForExistence(timeout: 3))
        XCTAssertEqual(send.label, "Send plan to 1 contact")
        clearSearch()
        XCTAssertTrue(removeA.label.contains("@alex_a"))
        XCTAssertFalse(removeB.exists)
        filter("alex_b")
        XCTAssertTrue(a.waitForNonExistence(timeout: 3))
        b.tap()
        XCTAssertTrue(removeB.waitForExistence(timeout: 3))
        XCTAssertTrue(removeB.label.contains("@alex_b"))
        XCTAssertEqual(send.label, "Send plan to 2 contacts")
        clearSearch()
        filter("zzzz")
        XCTAssertTrue(app.staticTexts["No matching contacts"].waitForExistence(timeout: 5))
        XCTAssertFalse(a.exists || b.exists || previous.exists)
        XCTAssertTrue(removeA.isHittable && removeB.isHittable)
        saveScreenshot(app: app, name: "\(evidence)-no-results")
        removeA.tap()
        XCTAssertTrue(removeA.waitForNonExistence(timeout: 3))
        XCTAssertTrue(removeB.exists)
        clearSearch()
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'remove-recipient-'")).count, 1)
        XCTAssertTrue(removeB.label.contains("@alex_b"))
        XCTAssertTrue(send.isEnabled && send.isHittable)
        XCTAssertEqual(send.label, "Send plan to 1 contact")
        saveScreenshot(app: app, name: "\(evidence)-final-selection")
        send.tap()
        XCTAssertTrue(send.waitForNonExistence(timeout: 6))
        XCTAssertTrue(invite.waitForExistence(timeout: 5))
        XCTAssertTrue(invite.label.contains("Sent"))
        saveScreenshot(app: app, name: "\(evidence)-sent")
        invite.tap()
        XCTAssertTrue(b.waitForExistence(timeout: 5))
        XCTAssertFalse(b.isEnabled)
        XCTAssertEqual(b.value as? String, "Already sent")
        XCTAssertTrue(previous.exists && !previous.isEnabled)
        XCTAssertTrue(a.isEnabled)
        XCTAssertFalse(removeA.exists || removeB.exists || send.isEnabled)
        XCTAssertEqual(send.label, "Send plan")
        saveScreenshot(app: app, name: "\(evidence)-reopened")
    }

    @MainActor
    func testDirectChatReturnKeepsNextDraftAndSendsSameTextTwice() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-chats",
            "--ui-testing-skip-tutorial", "--ui-testing-language=en"]
        launchFixture(app)
        defer { app.terminate() }

        let leo = app.buttons["inbox-row-ui-connection-leo"].firstMatch
        XCTAssertTrue(leo.waitForExistence(timeout: 8))
        leo.tap()
        let timeline = app.scrollViews["chat-message-list"].firstMatch
        let field = app.textViews["chat-composer-field"].firstMatch
        let send = app.buttons["chat-composer-send"].firstMatch
        XCTAssertTrue(timeline.descendants(matching: .any)["chat-bubble-ui-leo-msg-3"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))

        // One typing sequence leaves no idle wait between Return and the next draft.
        // Query within the timeline so keyboard suggestions and the editor never count.
        let text = "71829"
        let labels = timeline.staticTexts.matching(NSPredicate(format: "label == %@", text))
        let sent = timeline.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "chat-bubble-ui-local-")
        )
        field.typeText(text + "\n" + text)
        XCTAssertTrue(labels.firstMatch.waitForExistence(timeout: 5))
        let first = Set(sent.allElementsBoundByIndex.map(\.identifier))
        XCTAssertEqual(first.count, 1)
        XCTAssertEqual(labels.count, 1)
        XCTAssertEqual(field.value as? String, text)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        XCTAssertTrue(send.isEnabled && send.isHittable)
        saveScreenshot(app: app, name: "chat-return-next-draft")
        send.tap()
        XCTAssertTrue(labels.element(boundBy: 1).waitForExistence(timeout: 5))
        let both = Set(sent.allElementsBoundByIndex.map(\.identifier))
        XCTAssertTrue(first.isSubset(of: both))
        XCTAssertEqual(both.count, 2)
        XCTAssertEqual(labels.count, 2)
        XCTAssertTrue((field.value as? String ?? "").isEmpty)
        XCTAssertFalse(send.isEnabled)
        saveScreenshot(app: app, name: "chat-return-two-identical-sends")

        let privateDraft = "29364"
        field.typeText(privateDraft)
        XCTAssertEqual(field.value as? String, privateDraft)
        app.navigationBars.buttons.firstMatch.tap()
        let mina = app.buttons["inbox-row-ui-connection"].firstMatch
        XCTAssertTrue(mina.waitForExistence(timeout: 5))
        mina.tap()
        XCTAssertTrue(timeline.descendants(matching: .any)["chat-bubble-ui-unread-12"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue((field.value as? String ?? "").isEmpty)
        XCTAssertFalse(send.isEnabled)
        XCTAssertEqual(sent.count, 0)
        XCTAssertFalse(timeline.staticTexts[privateDraft].exists)
        XCTAssertEqual(labels.count, 0)
        let unread = app.buttons["chat-unread-jump"].firstMatch
        XCTAssertTrue(unread.waitForExistence(timeout: 5))
        XCTAssertLessThanOrEqual(unread.frame.maxY, timeline.frame.minY + 0.5)
        saveScreenshot(app: app, name: "chat-return-other-contact")
    }

    @MainActor
    func testCaptureChatBubbles() throws {
        let appearance = Self.resolvedAppearance()
        XCTAssertTrue(["light", "dark"].contains(appearance), "appearance must be light|dark")

        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-language=zh-Hans",
            "--ui-testing-appearance=\(appearance)",
        ]
        launchFixture(app)

        let row = app.buttons["inbox-row-ui-connection-leo"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].waitForExistence(timeout: 5))
        let ownBubble = app.scrollViews["chat-message-list"].firstMatch
            .descendants(matching: .any)["chat-bubble-ui-leo-msg-2"].firstMatch
        XCTAssertTrue(ownBubble.waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "chat-bubbles-\(appearance)")

        ownBubble.press(forDuration: 0.8)
        let menu = app.descendants(matching: .any)["chat-context-action-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["chat-reply-ui-leo-msg-2"].isHittable)
        XCTAssertTrue(app.buttons["chat-copy-ui-leo-msg-2"].isHittable)
        XCTAssertTrue(app.buttons["chat-delete-ui-leo-msg-2"].isHittable)
        XCTAssertLessThanOrEqual(menu.frame.width, app.frame.width * 0.55)
        XCTAssertTrue(
            menu.frame.maxY <= ownBubble.frame.minY + 20
                || menu.frame.minY >= ownBubble.frame.maxY - 20
        )
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        saveScreenshot(app: app, name: "chat-context-menu-\(appearance)")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.35)).tap()
        XCTAssertTrue(menu.waitForNonExistence(timeout: 2))
        app.terminate()
    }

    @MainActor
    func testCaptureCalendarConnections() throws {
        let appearance = Self.resolvedAppearance()
        XCTAssertTrue(["light", "dark"].contains(appearance), "appearance must be light|dark")

        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-language=zh-Hans",
            "--ui-testing-appearance=\(appearance)",
        ]
        app.launch()

        let connections = app.buttons["calendar-connections"]
        XCTAssertTrue(connections.waitForExistence(timeout: 8))
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        saveScreenshot(app: app, name: "calendar-home-actions-\(appearance)")
        connections.tap()
        XCTAssertTrue(
            app.descendants(matching: .any)["calendar-connection-add-apple"]
                .waitForExistence(timeout: 5)
        )
        XCTAssertTrue(app.buttons["calendar-import"].exists)
        XCTAssertTrue(app.buttons["calendar-export"].exists)
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "calendar-connections-\(appearance)")
        app.terminate()
    }

    @MainActor
    func testCaptureSideSeatAppShare() throws {
        let appearance = Self.resolvedAppearance()
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-appearance=\(appearance)",
        ]
        app.launch()

        let me = tabButton(in: app, labels: ["Me", "我"])
        XCTAssertTrue(me.waitForExistence(timeout: 8))
        me.tap()

        let settings = app.buttons["me-settings"]
        if !settings.waitForExistence(timeout: 2) {
            app.swipeUp()
        }
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()

        let share = app.buttons["settings-share-sideseat"]
        if !share.waitForExistence(timeout: 2) || !share.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(share.waitForExistence(timeout: 5))
        share.tap()
        XCTAssertTrue(app.descendants(matching: .any)["sideseat-app-share-preview"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "sideseat-app-share-\(appearance)")
        app.terminate()
    }

    @MainActor
    func testLocalCalendarCompanionRecovery() throws {
        let env = ProcessInfo.processInfo.environment
        guard let marker = env["SIDESEAT_QA_EVENT_TOKEN"] else {
            throw XCTSkip("Requires the isolated calendar contact fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard let mode = env["SIDESEAT_QA_EVENT_MODE"], ["add", "remove"].contains(mode),
              let contact = env["SIDESEAT_QA_CONTACT_ID"], !contact.isEmpty,
              let eventID = env["SIDESEAT_QA_EVENT_ID"], eventID.isEmpty == (mode == "add"),
              marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local calendar contact fixture.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-calendar-event-live",
            "--ui-testing-language=en", "--ui-testing-appearance=\(mode == "add" ? "light" : "dark")",
            "-AppleLanguages", "(en)",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        defer { app.terminate() }
        func capture(_ state: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "contact-\(mode)-\(state)"
            item.lifetime = .keepAlways
            add(item)
        }
        func check(_ element: XCUIElement, _ name: String) -> Bool {
            if element.waitForExistence(timeout: 12) { return true }
            capture("missing-\(name)")
            add(XCTAttachment(string: app.debugDescription))
            XCTFail("Missing \(name) in the private companion flow")
            return false
        }
        let all = app.descendants(matching: .any)
        let form = app.collectionViews["event-editor-form"].firstMatch
        let chooser = all["event-companions"].firstMatch
        let second = app.buttons["event-companion-\(contact)"].firstMatch
        let checkReceipt = app.buttons["event-check-receipt"].firstMatch
        let resubmit = app.buttons["event-confirm-retry"].firstMatch
        let save = app.buttons["event-save"].firstMatch
        let remove = mode == "remove"
        app.launch()
        let addEvent = app.buttons["new-event"].firstMatch
        guard check(addEvent, "home") else { return }
        if remove {
            app.buttons["calendar-view-day"].firstMatch.tap()
            let row = app.buttons["calendar-timeline-event-\(eventID)"].firstMatch
            guard check(row, "saved-event") else { return }
            row.tap()
            let edit = app.buttons["calendar-detail-edit"].firstMatch
            guard check(edit, "edit") else { return }
            let person = app.staticTexts["Kai @kai_second"].firstMatch
            let details = all["calendar-readonly-detail"].firstMatch
            guard check(details, "detail") else { return }
            for _ in 0..<4 where !person.exists || !person.isHittable { details.swipeUp() }
            guard check(person, "saved-person") else { return }
            XCTAssertFalse(app.buttons["calendar-manage-plan"].exists)
            capture("detail")
            edit.tap()
        } else {
            addEvent.tap()
            let title = app.textFields["event-title"].firstMatch
            guard check(title, "title") else { return }
            title.tap()
            title.typeText("Study session")
            let done = app.buttons["event-keyboard-done"].firstMatch
            if done.exists { done.tap() }
        }
        guard check(form, "form") else { return }
        for _ in 0..<3 where !chooser.exists || !chooser.isHittable { form.swipeUp() }
        guard check(chooser, "companions") else { return }
        chooser.tap()
        let privacy = app.staticTexts["event-companion-privacy"].firstMatch
        guard check(second, "second"), check(privacy, "privacy") else { return }
        XCTAssertEqual(privacy.label, "Only you can see these companions. No invitation or notification will be sent.")
        XCTAssertEqual(all.matching(identifier: "event-companion-picker").count, 1)
        let first = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "@kai_first")).firstMatch
        guard check(first, "first") else { return }
        XCTAssertTrue(second.label.contains("@kai_second"))
        XCTAssertEqual(second.isSelected, remove)
        XCTAssertFalse(first.isSelected)
        second.tap()
        XCTAssertEqual(second.isSelected, !remove)
        XCTAssertFalse(first.isSelected)
        capture("selection")
        app.buttons["event-companions-done"].firstMatch.tap()
        guard check(save, "save") else { return }
        save.tap()
        guard check(checkReceipt, "check-receipt"), check(all["event-editor-issue"].firstMatch, "issue") else { return }
        let pending = app.staticTexts["event-pending-people"].firstMatch
        guard check(pending, "pending-contact") else { return }
        XCTAssertEqual(pending.label, remove ? "Companions · None" : "Companions · Kai @kai_second")
        XCTAssertFalse(resubmit.exists)
        XCTAssertFalse(save.exists)
        capture("uncertain")
        checkReceipt.tap()
        if remove {
            guard check(resubmit, "confirm") else { return }
            capture("confirm")
            resubmit.tap()
        }
        XCTAssertTrue(form.waitForNonExistence(timeout: 15))
    }

    @MainActor
    func testLocalSmartBatchRecovery() throws {
        let env = ProcessInfo.processInfo.environment
        guard let marker = env["SIDESEAT_QA_SMART_TOKEN"] else {
            throw XCTSkip("Requires the isolated smart calendar fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard let mode = env["SIDESEAT_QA_SMART_MODE"], ["relaunch", "missing"].contains(mode),
              marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local smart calendar fixture.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-calendar-smart-live",
            "--ui-testing-language=en", "--ui-testing-appearance=\(mode == "missing" ? "dark" : "light")",
            "-AppleLanguages", "(en)",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        defer { app.terminate() }
        func capture(_ state: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "smart-\(mode)-\(state)"
            item.lifetime = .keepAlways
            add(item)
        }
        func check(_ element: XCUIElement, _ name: String) -> Bool {
            if element.waitForExistence(timeout: 12) { return true }
            capture("missing-\(name)")
            add(XCTAttachment(string: app.debugDescription))
            XCTFail("Missing \(name) in the smart calendar flow")
            return false
        }
        let all = app.descendants(matching: .any)
        let save = app.buttons["smart-schedule-save"]
        let issue = all["smart-schedule-issue"]
        let resubmit = app.buttons["smart-schedule-confirm-retry"]
        let drafts = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'smart-schedule-draft-'"))
        func preview() -> Bool {
            app.launch()
            let addEvent = app.buttons["new-event"]
            guard check(addEvent, "event") else { return false }
            addEvent.tap()
            let smart = app.buttons["event-smart-fill"]
            guard check(smart, "smart") else { return false }
            smart.tap()
            let input = app.textViews["smart-schedule-input"]
            guard check(input, "input") else { return false }
            input.tap()
            input.typeText("2027-01-08 10:00 Study lab; 2027-01-09 15:00 Lunch")
            app.buttons["smart-schedule-parse"].tap()
            let basic = app.alerts.buttons.matching(identifier: "smart-consent-basic").firstMatch
            guard check(basic, "basic") else { return false }
            basic.tap()
            guard check(drafts.firstMatch, "drafts"), check(save, "save") else { return false }
            XCTAssertEqual(drafts.count, 2)
            XCTAssertTrue(app.staticTexts["1 event"].firstMatch.exists)
            XCTAssertFalse(app.staticTexts["1 events"].firstMatch.exists)
            XCTAssertTrue((drafts.firstMatch.value as? String)?.contains("2027") == true)
            return true
        }
        guard preview() else { return }
        if mode == "missing" {
            drafts.firstMatch.tap()
            let title = app.collectionViews["smart-schedule-draft-editor"].textFields["event-title"]
            guard check(title, "edit-title") else { return }
            title.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.5)).tap()
            title.typeText(" QA")
            XCTAssertEqual(title.value as? String, "2027-01-08 10:00 Study lab QA")
            app.buttons["smart-draft-apply"].tap()
            guard all["smart-schedule-draft-editor"].waitForNonExistence(timeout: 6) else {
                return XCTFail("The draft editor did not close.")
            }
        }
        capture("preview")
        save.tap()
        guard check(issue, "uncertain") else { return }
        XCTAssertFalse(resubmit.exists)
        XCTAssertFalse(drafts.firstMatch.isEnabled)
        XCTAssertFalse(app.buttons["smart-schedule-start-over"].isEnabled)
        XCTAssertEqual(save.label, "Check saved events")
        capture("uncertain")
        if mode == "relaunch" {
            app.terminate()
            guard preview(), check(issue, "restored") else { return }
            XCTAssertFalse(drafts.firstMatch.isEnabled)
            XCTAssertEqual(save.label, "Check saved events")
            capture("restored")
        }
        save.tap()
        if mode == "missing" {
            guard check(resubmit, "explicit-resubmit") else { return }
            for _ in 0..<4 where !resubmit.isHittable { app.swipeUp() }
            capture("confirm")
            resubmit.tap()
        }
        XCTAssertTrue(all["smart-schedule-view"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.textFields["event-title"].waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.buttons["new-event"].waitForExistence(timeout: 8))
    }

    @MainActor
    func testLocalCourseEnrollment() throws {
        let env = ProcessInfo.processInfo.environment
        guard let marker = env["SIDESEAT_QA_COURSE_TOKEN"] else {
            throw XCTSkip("Requires the isolated course API fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard let courseID = env["SIDESEAT_QA_COURSE_ID"], !courseID.isEmpty,
              let mode = env["SIDESEAT_QA_COURSE_MODE"], ["lost", "changed"].contains(mode),
              marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local course fixture.")
        }
        let language = mode == "changed" ? "de" : "en"
        let appearance = mode == "changed" ? "dark" : "light"
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-courses-live",
            "--ui-testing-language=\(language)", "--ui-testing-appearance=\(appearance)", "-AppleLanguages", "(\(language))",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        app.launch()
        defer { app.terminate() }
        func capture(_ state: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "course-\(mode)-\(state)"
            item.lifetime = .keepAlways
            add(item)
        }
        func check(_ element: XCUIElement, _ name: String) -> Bool {
            if element.waitForExistence(timeout: 12) { return true }
            capture("missing-\(name)")
            add(XCTAttachment(string: app.debugDescription))
            XCTFail("Course flow missing \(name)")
            return false
        }
        let me = tabButton(in: app, labels: ["Me", "Ich", "我"])
        guard check(me, "me") else { return }
        me.tap()
        let all = app.descendants(matching: .any)
        let profile = all["me-profile"]
        guard check(profile, "profile") else { return }
        let courses = app.buttons["me-courses"]
        for _ in 0..<8 where !courses.exists || !courses.isHittable { profile.swipeUp() }
        guard check(courses, "courses") else { return }
        courses.tap()
        let row = app.buttons["course-row-\(courseID)"]
        guard check(row, "row") else { return }
        row.tap()
        let leave = app.buttons["course-leave"]
        let join = app.buttons["course-join"]
        let confirm = app.buttons["course-leave-confirm"]
        guard check(leave, "enrolled") else { return }
        let schedule = app.buttons["course-use-schedule-lab"]
        if mode == "lost" {
            guard check(schedule, "variant") else { return }
            for _ in 0..<3 where !schedule.isHittable { app.swipeUp() }
            schedule.tap()
            let retry = app.buttons["course-detail-retry"]
            guard check(retry, "read-only-retry") else { return }
            XCTAssertFalse(leave.exists)
            XCTAssertFalse(schedule.exists)
            capture("read-only")
            retry.tap()
            guard check(leave, "readback") else { return }
            let heading = app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "My timetable")).firstMatch
            guard check(heading, "my-timetable") else { return }
            capture("restored")
        }
        for _ in 0..<3 where !leave.isHittable { app.swipeDown() }
        leave.tap()
        guard check(confirm, "confirmation") else { return }
        confirm.tap()
        if mode == "changed" {
            guard check(all["course-detail-issue"], "conflict") else { return }
            guard check(leave, "replacement") else { return }
            XCTAssertFalse(join.exists)
        } else {
            guard check(all["course-detail-verified"], "verified"), check(join, "withdrawn") else { return }
            XCTAssertFalse(all["course-detail-issue"].exists)
            XCTAssertFalse(leave.exists)
            XCTAssertFalse(schedule.isEnabled)
        }
        capture("outcome")
    }

    @MainActor
    func testCaptureCourses() throws {
        let appearance = Self.resolvedAppearance()
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-appearance=\(appearance)",
        ]
        app.launch()

        let me = tabButton(in: app, labels: ["Me", "我", "Ich"])
        XCTAssertTrue(me.waitForExistence(timeout: 8))
        me.tap()
        let profile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 5))
        let courses = app.buttons["me-courses"]
        for _ in 0..<8 where !courses.exists || !courses.isHittable {
            profile.swipeUp()
        }
        XCTAssertTrue(courses.exists)
        XCTAssertTrue(courses.isHittable)
        courses.tap()
        XCTAssertTrue(app.descendants(matching: .any)["courses-list"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "courses-\(appearance)")
        app.terminate()
    }

    @MainActor
    private func captureAuth(appearance: String) {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-language=en",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
            "--ui-testing-signed-out",
            "--ui-testing-skip-tutorial",
            "--ui-testing-appearance=\(appearance)",
        ]
        app.launch()
        XCTAssertTrue(app.textFields["login-identifier"].waitForExistence(timeout: 8))
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        saveScreenshot(app: app, name: "auth-\(appearance)")
        app.terminate()
    }

    @MainActor
    private func captureAuthenticatedTabs(appearance: String) {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-language=en",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity-empty",
            "--ui-testing-together-matching",
            "--ui-testing-appearance=\(appearance)",
        ]
        app.launch()

        let together = tabButton(in: app, labels: ["Together", "同行", "Zusammen"])
        XCTAssertTrue(together.waitForExistence(timeout: 8))
        together.tap()
        XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 6))
        selectTogetherSection(.recommendations, in: app)
        XCTAssertTrue(app.descendants(matching: .any)["together-opportunities-empty"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "together-idle-\(appearance)")

        tabButton(in: app, labels: ["Plans", "计划", "Pläne"]).tap()
        XCTAssertTrue(app.descendants(matching: .any)["plans-root"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["plans-row-ui-plan-1"].waitForExistence(timeout: 5))
        saveScreenshot(app: app, name: "plans-\(appearance)")

        tabButton(in: app, labels: ["Calendar", "日历", "Kalender"]).tap()
        XCTAssertTrue(tabButton(in: app, labels: ["Calendar", "日历"]).waitForExistence(timeout: 8))
        XCTAssertTrue(app.descendants(matching: .any)["home-week-timetable"].waitForExistence(timeout: 6)
            || app.descendants(matching: .any)["home-date-strip"].waitForExistence(timeout: 6))
        RunLoop.current.run(until: Date().addingTimeInterval(0.45))
        saveScreenshot(app: app, name: "calendar-\(appearance)")

        tabButton(in: app, labels: ["Messages", "消息", "Nachrichten"]).tap()
        XCTAssertTrue(app.descendants(matching: .any)["inbox-list"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "messages-\(appearance)")

        tabButton(in: app, labels: ["Me", "我", "Ich"]).tap()
        XCTAssertTrue(app.descendants(matching: .any)["me-profile"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        saveScreenshot(app: app, name: "me-\(appearance)")

        app.terminate()
    }

    @MainActor
    private func tabButton(in app: XCUIApplication, labels: [String]) -> XCUIElement {
        app.tabBars.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
    }

    #if targetEnvironment(simulator)
    /// Simulate a lost create response, then stall the Home refresh after receipt lookup.
    @MainActor
    func testLocalCalendarCategoryRecovery() throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["SIDESEAT_QA_CALENDAR_ACTION"] == "category-lost",
              let marker = environment["SIDESEAT_QA_CALENDAR_TOKEN"] else {
            throw XCTSkip("Requires the isolated category fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local category fixture.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-calendar-event-live",
            "--ui-testing-calendar-categories-live", "--ui-testing-language=en", "--ui-testing-appearance=light",
            "-AppleLanguages", "(en)",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        app.launch()
        defer { app.terminate() }
        func capture(_ state: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "link-category-\(state)"
            item.lifetime = .keepAlways
            add(item)
        }
        let manage = app.buttons["manage-calendars"]
        guard manage.waitForExistence(timeout: 12) else { return XCTFail("Missing calendars") }
        manage.tap()
        let addButton = app.buttons["calendar-add"]
        guard addButton.waitForExistence(timeout: 5) else { return XCTFail("Missing add") }
        addButton.tap()
        let name = app.textFields["calendar-name"]
        guard name.waitForExistence(timeout: 5) else { return XCTFail("Missing name") }
        name.tap()
        name.typeText("Winter labs")
        let save = app.buttons["calendar-save"]
        save.tap()
        let issue = app.descendants(matching: .any)["calendar-editor-issue"].firstMatch
        guard issue.waitForExistence(timeout: 8) else {
            capture("missing-issue")
            return XCTFail("Expected an unconfirmed save")
        }
        XCTAssertEqual(name.value as? String, "Winter labs")
        XCTAssertTrue(save.isEnabled)
        capture("lost")
        save.tap()
        guard issue.waitForNonExistence(timeout: 5) else {
            capture("retry-error")
            return XCTFail("Expected the existing receipt")
        }
        XCTAssertTrue(save.exists)
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(name.isEnabled)
        XCTAssertTrue(app.staticTexts["calendar-editor-progress"].exists)
        capture("refresh")
        XCTAssertTrue(save.waitForNonExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Winter labs"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Winter labs")).count, 1)
        capture("confirmed")
    }

    /// Dedicated loopback simulator. Apple Calendar and the system clipboard stay untouched.
    @MainActor
    func testLocalCalendarConnectionRecovery() throws {
        let environment = ProcessInfo.processInfo.environment
        let mode = environment["SIDESEAT_QA_CALENDAR_ACTION"] ?? ""
        guard ["connection-lost", "connection-missing"].contains(mode),
              let marker = environment["SIDESEAT_QA_CALENDAR_TOKEN"] else {
            throw XCTSkip("Requires the isolated calendar connection fixture.")
        }
        let token = String(marker.dropFirst("local-qa:".count))
        guard marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local calendar connection fixture.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-calendar-connections-live",
            "--ui-testing-language=en", "--ui-testing-appearance=light", "-AppleLanguages", "(en)",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        app.launch()
        defer { app.terminate() }
        func capture(_ name: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "link-\(mode)-\(name)"
            item.lifetime = .keepAlways
            add(item)
        }
        func tap(_ button: XCUIElement, _ name: String) -> Bool {
            guard button.waitForExistence(timeout: 15) else {
                capture("missing-\(name)")
                XCTFail("Missing \(name)")
                return false
            }
            if !button.isHittable { app.swipeUp() }
            button.tap()
            return true
        }
        let addLink = app.buttons["calendar-connection-add-apple"]
        let notice = app.buttons["calendar-connection-notice-ok"]
        let copy = app.buttons["calendar-connection-copy-link"]
        let revoke = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "calendar-connection-revoke-")).firstMatch
        guard tap(app.buttons["calendar-connections"], "connections"),
              tap(addLink, "add"), tap(notice, "unconfirmed") else { return }
        XCTAssertFalse(copy.exists)
        XCTAssertEqual(addLink.label, "Check status")
        guard tap(addLink, "check"), tap(notice, "checked") else { return }
        if mode == "connection-missing" {
            XCTAssertFalse(copy.exists)
            let confirm = app.buttons["calendar-connection-confirm-create"]
            guard confirm.waitForExistence(timeout: 5) else { return XCTFail("Expected explicit creation") }
            capture("confirm")
            guard tap(confirm, "confirm"), tap(notice, "created") else { return }
        }
        guard copy.waitForExistence(timeout: 5) else {
            capture("no-copy")
            return XCTFail("Expected a single recovered private link")
        }
        capture("created")
        guard tap(copy, "copy"), tap(notice, "copied"), tap(revoke, "revoke"),
              tap(app.buttons["calendar-connection-revoke-confirm"], "approve"),
              tap(notice, "revoke-unconfirmed") else { return }
        XCTAssertFalse(copy.exists)
        XCTAssertFalse(app.descendants(matching: .any)["calendar-connection-issue"].firstMatch.exists)
        capture("unconfirmed")
        guard tap(revoke, "recheck") else { return }
        XCTAssertTrue(revoke.waitForNonExistence(timeout: 10))
        XCTAssertFalse(copy.exists)
        XCTAssertEqual(addLink.label, "Add to Apple Calendar")
        capture("revoked")
    }

    /// Dedicated simulator with local SideSeatLab.ics and a loopback fault injector.
    @MainActor
    func testLocalCalendarFileTransfer() throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["SIDESEAT_QA_CALENDAR_ACTION"]?.hasPrefix("connection-") != true,
              environment["SIDESEAT_QA_CALENDAR_ACTION"] != "category-lost",
              let marker = environment["SIDESEAT_QA_CALENDAR_TOKEN"] else {
            throw XCTSkip("Requires an isolated calendar fixture.")
        }
        let mode = environment["SIDESEAT_QA_CALENDAR_ACTION"] ?? ""
        let token = String(marker.dropFirst("local-qa:".count))
        guard ["lost", "missing", "export", "restore"].contains(mode),
              marker.hasPrefix("local-qa:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else {
            return XCTFail("Provide the complete local calendar fixture.")
        }
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-time-poll-live", "--ui-testing-calendar-transfer-live",
            "--ui-testing-language=en", "--ui-testing-appearance=light", "-AppleLanguages", "(en)",
        ]
        app.launchEnvironment = [
            "SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3942",
            "SIDESEAT_QA_ACCESS_TOKEN": token,
        ]
        app.launch()
        defer { app.terminate() }
        func capture(_ name: String) {
            let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            item.name = "calendar-\(mode)-\(name)"
            item.lifetime = .keepAlways
            add(item)
        }
        func check(_ element: XCUIElement, _ name: String, timeout: Double = 10) -> Bool {
            if element.waitForExistence(timeout: timeout) { return true }
            capture("missing-\(name)")
            add(XCTAttachment(string: app.debugDescription))
            XCTFail("Missing \(name)")
            return false
        }
        let all = app.descendants(matching: .any)
        let connections = app.buttons["calendar-connections"]
        guard check(connections, "connections", timeout: 15) else { return }
        connections.tap()
        let ok = app.buttons["calendar-transfer-ok"]
        let importButton = app.buttons["calendar-import"]
        guard check(importButton, "import") else { return }
        if mode == "export" {
            app.buttons["calendar-export"].tap()
            let picker = all["calendar-export-year-picker"].firstMatch
            guard check(picker, "year"), let text = picker.value as? String, let year = Int(text) else {
                return XCTFail("Missing initial export year")
            }
            let adjust = app.buttons[year < 2027 ? "calendar-export-year-increment" : "calendar-export-year-decrement"]
            for _ in 0 ..< abs(year - 2027) { adjust.tap() }
            XCTAssertEqual(picker.value as? String, "2027")
            capture("selected")
            app.buttons["calendar-export-confirm"].tap()
            let save = app.buttons["Save"].firstMatch
            guard check(save, "save-file", timeout: 18) else { return }
            capture("destination")
            save.tap()
            guard check(ok, "saved") else { return }
            XCTAssertTrue(app.staticTexts["Calendar exported."].exists)
            capture("saved")
            return
        }

        func choose() -> Bool {
            let prefix = mode == "restore" ? "sideseat-schedule-2027" : "SideSeatLab"
            let document = all.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
            let local = all.matching(NSPredicate(format: "label == %@", "On My iPhone")).firstMatch
            if !document.waitForExistence(timeout: 3) {
                if local.isHittable { local.tap() }
                else if app.buttons["Browse"].firstMatch.isHittable {
                    app.buttons["Browse"].firstMatch.tap()
                    if local.waitForExistence(timeout: 2), local.isHittable { local.tap() }
                }
            }
            guard check(document, "file") else { return false }
            document.tap()
            return true
        }
        importButton.tap()
        if mode == "restore" {
            guard choose(), check(ok, "restored", timeout: 18) else { return }
            XCTAssertTrue(app.staticTexts["Imported 2 events. Skipped 0."].exists)
            capture("confirmed")
            return
        }
        guard choose(), check(ok, "lost-receipt", timeout: 18) else { return }
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "same file again will only check")).firstMatch.exists)
        capture("uncertain")
        ok.tap()
        guard check(importButton, "retry") else { return }
        importButton.tap()
        guard choose() else { return }
        if mode == "missing" {
            let again = app.buttons["calendar-import-again"]
            guard check(again, "confirm-again") else { return }
            capture("review")
            again.tap()
            guard choose() else { return }
        }
        guard check(ok, "imported") else { return }
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Imported 2 events. Skipped 1.")).firstMatch.exists)
        capture("confirmed")
        ok.tap()
    }
    #endif

    @MainActor
    private func saveScreenshot(app: XCUIApplication, name: String) {
        let shot = app.screenshot()
        let url = Self.visualQADirectory().appendingPathComponent("\(name).png")
        do {
            try shot.pngRepresentation.write(to: url, options: .atomic)
            let attachment = XCTAttachment(screenshot: shot)
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
        } catch {
            XCTFail("Failed writing \(url.path): \(error)")
        }
    }

    private static func visualQADirectory() -> URL {
        if let raw = ProcessInfo.processInfo.environment["VISUAL_QA_DIR"], !raw.isEmpty {
            return URL(fileURLWithPath: raw, isDirectory: true)
        }
        #if !targetEnvironment(simulator)
        return FileManager.default.temporaryDirectory.appendingPathComponent("sideseat-visual-qa", isDirectory: true)
        #else
        let thisFile = URL(fileURLWithPath: #filePath)
        let repoRoot = thisFile
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        return repoRoot.appendingPathComponent("docs/visual-qa", isDirectory: true)
        #endif
    }

    /// Host script writes `docs/visual-qa/.appearance` (light|dark) before each run.
    private static func resolvedAppearance() -> String {
        if let raw = ProcessInfo.processInfo.environment["VISUAL_QA_APPEARANCE"], !raw.isEmpty {
            return raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        let marker = visualQADirectory().appendingPathComponent(".appearance")
        if let data = try? String(contentsOf: marker, encoding: .utf8) {
            return data.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        return "light"
    }
}
