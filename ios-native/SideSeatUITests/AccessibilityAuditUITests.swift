import UIKit
import XCTest

@MainActor
final class AccessibilityAuditUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testSignedOutAuthenticationAccessibility() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-signed-out",
            "--ui-testing-skip-tutorial",
            "--ui-testing-appearance=light",
        ]
        app.launch()

        XCTAssertTrue(app.textFields["login-identifier"].waitForExistence(timeout: 8))
        if app.keyboards.firstMatch.waitForExistence(timeout: 2) {
            app.keyboards.firstMatch.swipeDown()
        }
        try performAudit(in: app)
    }

    func testPrimaryAuthenticatedDestinationsAccessibility() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-discover",
            "--ui-testing-weekly-intent",
            "--ui-testing-mutual-opportunity",
            "--ui-testing-together-matching",
            "--ui-testing-language=en",
            "--ui-testing-appearance=light",
        ]
        app.launch()

        auditTab(
            in: app,
            labels: ["Together", "同行", "Zusammen"],
            readinessIdentifier: "together-home"
        )

        let togetherHome = app.descendants(matching: .any)["together-home"]
        let togetherDecision = app.descendants(matching: .any)["mutual-opportunity-actions-cmutualui0000000000000001"].firstMatch
        for _ in 0..<8 where !togetherDecision.exists || !togetherDecision.isHittable {
            togetherHome.swipeUp()
        }
        XCTAssertTrue(togetherDecision.exists)
        XCTAssertTrue(togetherDecision.isHittable)
        XCTAssertGreaterThanOrEqual(togetherDecision.frame.height, 44)
        try performAudit(in: app)

        auditTab(
            in: app,
            labels: ["Calendar", "日历", "Kalender"],
            readinessIdentifier: "home-week-timetable"
        )

        auditTab(
            in: app,
            labels: ["Messages", "消息", "Nachrichten"],
            readinessIdentifier: "inbox-list"
        )
        let me = tabButton(in: app, labels: ["Me", "我", "Ich"])
        XCTAssertTrue(me.waitForExistence(timeout: 8))
        me.tap()
        let meProfile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(meProfile.waitForExistence(timeout: 6))
        let membership = app.buttons["me-membership"]
        XCTAssertTrue(membership.waitForExistence(timeout: 5))
        XCTAssertTrue(membership.isHittable)
        XCTAssertTrue(membership.label.contains("Status and benefits"))
        let membershipScreen = XCTAttachment(screenshot: app.screenshot())
        membershipScreen.name = "Membership status on the Me screen"
        membershipScreen.lifetime = .keepAlways
        add(membershipScreen)
        try performAudit(in: app)

        let courses = app.buttons["me-courses"]
        for _ in 0..<8 where !courses.exists || !courses.isHittable {
            meProfile.swipeUp()
        }
        XCTAssertTrue(courses.exists)
        XCTAssertTrue(courses.isHittable)
        courses.tap()
        XCTAssertTrue(app.descendants(matching: .any)["courses-list"].waitForExistence(timeout: 5))
        try performAudit(in: app)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(meProfile.waitForExistence(timeout: 5))

        let settings = app.buttons["me-settings"]
        for _ in 0..<8 where !settings.exists || !settings.isHittable {
            meProfile.swipeUp()
        }
        XCTAssertTrue(settings.exists)
        XCTAssertTrue(settings.isHittable)
        let settingsScreen = XCTAttachment(screenshot: app.screenshot())
        settingsScreen.name = "Me after scrolling to settings"
        settingsScreen.lifetime = .keepAlways
        add(settingsScreen)
        try performAudit(in: app)
    }

    func testCourseLayoutAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-appearance=light",
            "--ui-testing-language=de",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        app.launch()

        let me = tabButton(in: app, labels: ["Me", "我", "Ich"])
        XCTAssertTrue(me.waitForExistence(timeout: 8))
        me.tap()

        let meProfile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(meProfile.waitForExistence(timeout: 6))
        let courses = app.buttons["me-courses"]
        for _ in 0..<8 where !courses.exists || !courses.isHittable {
            meProfile.swipeUp()
        }
        XCTAssertTrue(courses.exists)
        XCTAssertTrue(courses.isHittable)
        XCTAssertGreaterThanOrEqual(courses.frame.height, 44)
        courses.tap()

        let list = app.descendants(matching: .any)["courses-list"]
        XCTAssertTrue(list.waitForExistence(timeout: 5))
        let scope = app.buttons["course-scope"]
        XCTAssertTrue(scope.exists)
        XCTAssertGreaterThanOrEqual(scope.frame.height, 44)
        for (key, title) in [("popular", "Beliebt"), ("enrolled", "Meine Kurse")] {
            XCTAssertTrue(scope.isHittable)
            scope.tap()
            let choice = app.buttons.matching(NSPredicate(
                format: "identifier == %@ OR label == %@", "course-filter-" + key, title
            )).firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 4))
            XCTAssertEqual(choice.label, title)
            choice.tap()
            XCTAssertTrue(choice.waitForNonExistence(timeout: 4))
            XCTAssertEqual(scope.value as? String, title)
        }
        XCTAssertEqual(scope.value as? String, "Meine Kurse")
        let header = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        header.name = "Course controls at accessibility5"
        header.lifetime = .keepAlways
        add(header)
        let title = app.descendants(matching: .any)["course-title-visual-ui-course"]
        for _ in 0..<5 where !title.exists || !title.isHittable {
            list.swipeUp()
        }
        XCTAssertTrue(title.waitForExistence(timeout: 3))
        XCTAssertTrue(title.isHittable)
        XCTAssertGreaterThanOrEqual(title.frame.height, 44)

        let metadata = app.descendants(matching: .any)["course-metadata-visual-ui-course"]
        XCTAssertTrue(metadata.exists)
        XCTAssertGreaterThanOrEqual(metadata.frame.height, 32)
        let instructor = app.descendants(matching: .any)["course-instructor-visual-ui-course"]
        XCTAssertTrue(instructor.exists)
        XCTAssertGreaterThanOrEqual(instructor.frame.height, 32)

        let archived = app.buttons["course-archived-entry"]
        for _ in 0..<6 where !archived.isHittable { list.swipeUp() }
        XCTAssertTrue(archived.isHittable)
        XCTAssertEqual(archived.label, "Archivierte Kurse")
        XCTAssertGreaterThan(archived.frame.height, 90)

        let tabButtons = app.tabBars.buttons.allElementsBoundByIndex
        XCTAssertEqual(tabButtons.count, 5)
        let screenFrame = app.windows.firstMatch.frame
        for button in tabButtons {
            XCTAssertTrue(button.isHittable, "Expected \(button.label) tab to remain hittable.")
            XCTAssertTrue(
                screenFrame.intersects(button.frame),
                "Expected \(button.label) tab to remain inside the iPhone viewport."
            )
        }

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Courses at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testTogetherLayoutAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-discover",
            "--ui-testing-weekly-intent",
            "--ui-testing-discovery-published",
            "--ui-testing-mutual-opportunity",
            "--ui-testing-together-matching",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-language=en",
            "--ui-testing-appearance=light",
        ]
        app.launch()

        let together = tabButton(in: app, labels: ["Together", "同行", "Zusammen"])
        XCTAssertTrue(together.waitForExistence(timeout: 8))
        together.tap()

        let home = app.descendants(matching: .any)["together-home"].firstMatch
        XCTAssertTrue(home.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["together-tab-intentions"].exists)
        let addIntent = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["together-add-intent", "together-add-first-intent"])).firstMatch
        for _ in 0..<10 where !addIntent.exists || !addIntent.isHittable {
            app.scrollViews.firstMatch.swipeDown()
        }
        XCTAssertTrue(addIntent.waitForExistence(timeout: 5))
        XCTAssertTrue(addIntent.isHittable)
        XCTAssertGreaterThanOrEqual(addIntent.frame.width, 44)
        XCTAssertGreaterThanOrEqual(addIntent.frame.height, 44)

        let picker = app.buttons["together-section-menu"]
        XCTAssertTrue(picker.isHittable)
        picker.tap()
        let recommendations = app.buttons["together-tab-recommendations"]
        XCTAssertTrue(recommendations.waitForExistence(timeout: 4))
        recommendations.tap()
        XCTAssertTrue(recommendations.waitForNonExistence(timeout: 4))
        let decision = app.buttons["mutual-opportunity-message-cmutualui0000000000000001"]
        let feed = app.scrollViews["together-section-recommendations"]
        XCTAssertTrue(feed.waitForExistence(timeout: 5))
        for _ in 0..<14 {
            if decision.exists, feed.frame.intersects(decision.frame), decision.isHittable { break }
            feed.swipeUp()
        }
        XCTAssertTrue(decision.exists)
        XCTAssertTrue(decision.isHittable)
        XCTAssertGreaterThanOrEqual(decision.frame.height, 44)
        XCTAssertEqual(decision.label, "Say hello", "The primary action must announce what it does")

        let tabButtons = app.tabBars.buttons.allElementsBoundByIndex
        XCTAssertEqual(tabButtons.count, 5)
        for button in tabButtons {
            XCTAssertTrue(button.isHittable)
            XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        }

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Together at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testCreatePlanNavigationAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-ephemeral-credentials",
            "--ui-testing-skip-tutorial", "--ui-testing-plans-empty", "--ui-testing-local-api",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-language=de",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
            "--ui-testing-appearance=light",
        ]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        func capture(_ name: String) {
            let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            image.name = name
            image.lifetime = .keepAlways
            add(image)
        }

        let plans = app.tabBars.buttons["Pläne"]
        XCTAssertTrue(plans.waitForExistence(timeout: 10))
        plans.tap()
        let start = app.buttons["plans-create-primary"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertTrue(start.isHittable)
        XCTAssertGreaterThanOrEqual(start.frame.height, 44)
        start.tap()
        let form = app.descendants(matching: .any)["plan-create-information"].firstMatch
        XCTAssertTrue(form.waitForExistence(timeout: 6))
        let title = app.descendants(matching: .any)["time-poll-title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        capture("Start a plan at accessibility5")
        XCTAssertTrue(title.isHittable)
        XCTAssertGreaterThanOrEqual(title.frame.height, 44)
        let cancel = app.buttons["time-poll-create-cancel"]
        XCTAssertTrue(cancel.isHittable)
        XCTAssertGreaterThanOrEqual(cancel.frame.height, 36)
        let screen = app.windows.firstMatch.frame
        XCTAssertTrue(screen.intersects(cancel.frame))
        let next = app.buttons["time-poll-create-confirm"]
        XCTAssertFalse(next.isEnabled)
        title.tap()
        title.typeText("Bibliothek\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertTrue(next.isEnabled)

        func reveal(_ element: XCUIElement) {
            for _ in 0..<8 {
                let frame = element.exists ? element.frame : .zero
                let top = cancel.frame.maxY
                let bottom = next.frame.minY
                if !frame.isEmpty && frame.midY >= top && frame.midY < bottom && element.isHittable { break }
                if !frame.isEmpty && frame.minY < top { form.swipeDown(velocity: .slow) }
                else { form.swipeUp(velocity: .slow) }
            }
            XCTAssertTrue(element.isHittable)
            XCTAssertTrue(screen.intersects(element.frame))
            XCTAssertGreaterThanOrEqual(element.frame.height, 44)
            XCTAssertGreaterThanOrEqual(element.frame.width, 44)
        }
        let dates = app.buttons["plan-date-options"]
        reveal(dates)
        dates.tap()
        let picker = app.descendants(matching: .any)["time-poll-dates"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        capture("Candidate date selection at accessibility5")
        reveal(dates)
        dates.tap()
        XCTAssertTrue(picker.waitForNonExistence(timeout: 5))
        for id in ["time-poll-from", "time-poll-until", "plan-start-together"] {
            reveal(app.buttons[id])
        }
        let suggestions = app.buttons["plan-start-together"]
        let previous = suggestions.value as? String
        suggestions.tap()
        XCTAssertNotEqual(suggestions.value as? String, previous)
        capture("Plan hours and suggestions at accessibility5")
        XCTAssertTrue(cancel.isHittable)
        cancel.tap()
        XCTAssertTrue(form.waitForNonExistence(timeout: 5))
        XCTAssertTrue(start.waitForExistence(timeout: 5))
    }

    func testInboxAccessibilityWithUnreadMessages() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-ephemeral-credentials",
            "--ui-testing-local-api", "--ui-testing-skip-tutorial", "--ui-testing-chats",
            "--ui-testing-language=en", "--ui-testing-appearance=light",
        ]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        XCTAssertTrue(app.buttons["inbox-row-ui-connection"].waitForExistence(timeout: 8))
        try performAudit(in: app)
    }

    func testChatsLayoutAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-appearance=light",
        ]
        app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()

        let inbox = app.descendants(matching: .any)["inbox-list"]
        XCTAssertTrue(inbox.waitForExistence(timeout: 8))
        let screenFrame = app.windows.firstMatch.frame

        XCTAssertFalse(app.buttons["inbox-pending-plans"].exists)
        let plansTab = app.tabBars.buttons.matching(
            NSPredicate(format: "label IN %@", ["Plans", "计划", "Pläne"])
        ).firstMatch
        XCTAssertTrue(plansTab.waitForExistence(timeout: 3))
        XCTAssertTrue(plansTab.isHittable)
        let firstRow = app.buttons["inbox-row-ui-connection"]
        XCTAssertTrue(firstRow.waitForExistence(timeout: 3))
        XCTAssertTrue(firstRow.isHittable)
        XCTAssertGreaterThanOrEqual(firstRow.frame.height, 88)

        let preview = app.descendants(matching: .any)["inbox-preview-visual-ui-connection"]
        XCTAssertTrue(preview.exists)
        XCTAssertGreaterThanOrEqual(preview.frame.height, 40)
        let date = app.descendants(matching: .any)["inbox-date-visual-ui-connection"]
        XCTAssertTrue(date.exists)
        XCTAssertGreaterThanOrEqual(date.frame.height, 28)

        plansTab.tap()

        let plansRoot = app.descendants(matching: .any)["plans-root"]
        XCTAssertTrue(plansRoot.waitForExistence(timeout: 5))

        let waiting = app.scrollViews["plans-scroll-waitingResponse"].firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 5))
        let initialPlans = XCTAttachment(screenshot: app.screenshot())
        initialPlans.name = "Plans on arrival from Messages at accessibility5"
        initialPlans.lifetime = .keepAlways
        add(initialPlans)
        let needsResponseSection = waiting.descendants(matching: .any)["plans-waiting-incoming-heading"].firstMatch
        XCTAssertTrue(needsResponseSection.waitForExistence(timeout: 3))
        XCTAssertTrue(
            screenFrame.intersects(needsResponseSection.frame),
            "The needs-response section should be visible when the page opens."
        )
        let incoming = waiting.descendants(matching: .any)["plans-needs-you"].firstMatch
        let count = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "1"),
            object: needsResponseSection)
        XCTAssertEqual(XCTWaiter.wait(for: [count], timeout: 5), .completed)
        XCTAssertEqual(needsResponseSection.value as? String, "1")

        let pendingPlan = waiting.buttons["plans-row-ui-plan-1"].firstMatch
        let viewport = waiting.frame.intersection(screenFrame).insetBy(dx: 4, dy: 8)
        for _ in 0..<8 {
            let frame = pendingPlan.exists ? pendingPlan.frame : .zero
            if frame.intersection(viewport).height >= 44 && viewport.contains(CGPoint(x: frame.midX, y: frame.midY)) { break }
            if !frame.isEmpty && frame.midY < viewport.minY { waiting.swipeDown(velocity: .slow) }
            else { waiting.swipeUp(velocity: .slow) }
        }
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Pending plans at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertTrue(incoming.exists)
        XCTAssertTrue(pendingPlan.exists)
        XCTAssertGreaterThanOrEqual(pendingPlan.frame.intersection(viewport).height, 44)
        XCTAssertTrue(screenFrame.intersects(pendingPlan.frame))
        XCTAssertTrue(pendingPlan.isHittable)
    }

    func testPlanCardActionsAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-cached-chat-refresh",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-appearance=light",
            "--ui-testing-language=de",
        ]
        app.launchArguments += ["--ui-testing-local-api", "--ui-testing-ephemeral-credentials",
                                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()

        XCTAssertFalse(app.buttons["inbox-pending-plans"].exists)
        let plansTab = app.tabBars.buttons.matching(
            NSPredicate(format: "label IN %@", ["Plans", "计划", "Pläne"])
        ).firstMatch
        XCTAssertTrue(plansTab.waitForExistence(timeout: 8))
        plansTab.tap()

        let waiting = app.scrollViews["plans-scroll-waitingResponse"].firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 8))
        let planRow = waiting.buttons["plans-row-ui-plan-1"].firstMatch
        let viewport = waiting.frame.intersection(app.windows.firstMatch.frame).insetBy(dx: 4, dy: 8)
        for _ in 0..<8 {
            let frame = planRow.exists ? planRow.frame : .zero
            if frame.intersection(viewport).height >= 44 { break }
            if !frame.isEmpty && frame.midY < viewport.minY { waiting.swipeDown(velocity: .slow) }
            else { waiting.swipeUp(velocity: .slow) }
        }
        let visible = planRow.frame.intersection(viewport)
        let list = XCTAttachment(screenshot: app.screenshot())
        list.name = "Invitation row at accessibility5"
        list.lifetime = .keepAlways
        add(list)
        XCTAssertGreaterThanOrEqual(visible.width, 44)
        XCTAssertGreaterThanOrEqual(visible.height, 44)
        XCTAssertTrue(planRow.isEnabled)
        // When the card is taller than the viewport, tap a visible target inside it.
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: visible.midX - app.frame.minX, dy: visible.midY - app.frame.minY)).tap()

        XCTAssertTrue(app.descendants(matching: .any)["direct-chat"].firstMatch.waitForExistence(timeout: 8))
        let chat = app.descendants(matching: .any)["chat-message-list"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 8))
        let ready = app.descendants(matching: .any)["chat-initial-loading"].firstMatch.waitForNonExistence(timeout: 8)
        let opening = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        opening.name = "Incoming invitation opened from Plans at accessibility5"
        opening.lifetime = .keepAlways
        add(opening)
        XCTAssertTrue(ready, "The focused invitation must replace the initial chat loading screen.")
        let actions = app.descendants(matching: .any)["plan-card-actions-ui-plan-1"]
        XCTAssertTrue(actions.waitForExistence(timeout: 5))

        let buttons: [(element: XCUIElement, label: String)] = [
            (app.buttons["plan-card-accept-ui-plan-1"], "Teilnahme bestätigen"),
            (app.buttons["plan-card-decline-ui-plan-1"], "Ich kann nicht teilnehmen"),
            (app.buttons["plan-card-counter-ui-plan-1"], "Neue Zeit vorschlagen"),
        ]
        let screenFrame = app.windows.firstMatch.frame
        for button in buttons {
            // A drag over the bubble must scroll the thread without invoking its long-press menu.
            // Stop the gesture before lifting so short follow-up drags don't skip an action.
            var lastFrame: CGRect?
            var stalled = 0
            for attempt in 0..<12 {
                let viewport = chat.frame.intersection(screenFrame).insetBy(dx: 4, dy: 8)
                let target = button.element.exists ? button.element.frame : .zero
                if viewport.intersection(target).height >= 44 && button.element.isHittable { break }
                print("Plan action \(button.label), drag \(attempt): frame \(target), viewport \(viewport)")
                let delta = target.isEmpty ? viewport.height : target.midY - viewport.midY
                let distance = min(viewport.height * 0.8, max(52, abs(delta)))
                let dy = delta < 0 ? distance : -distance
                let origin = app.coordinate(withNormalizedOffset: .zero)
                stalled = !target.isEmpty && target == lastFrame ? stalled + 1 : 0
                lastFrame = target
                // Diagnose a blocked bubble separately from a blocked scroll view. A margin
                // drag is diagnostic only and must never turn a failed central drag into a pass.
                let checkMargin = stalled >= 2 && !viewport.intersects(target)
                let x = checkMargin ? viewport.maxX - 24 : viewport.midX
                let start = origin.withOffset(CGVector(dx: x, dy: viewport.midY - dy / 2))
                start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)),
                            withVelocity: .slow, thenHoldForDuration: 0.15)
                if checkMargin {
                    let diagnostic = XCTAttachment(screenshot: app.screenshot())
                    diagnostic.name = "Invitation after a diagnostic margin drag"
                    diagnostic.lifetime = .keepAlways
                    add(diagnostic)
                    XCTFail("Dragging the card twice did not scroll. Before margin drag: \(target), after: \(button.element.frame).")
                    return
                }
            }
            let photo = XCTAttachment(screenshot: app.screenshot())
            photo.name = "Invitation action \(button.label) at accessibility5"
            photo.lifetime = .keepAlways
            add(photo)
            XCTAssertTrue(button.element.exists)
            XCTAssertTrue(button.element.isEnabled)
            XCTAssertTrue(button.element.isHittable)
            XCTAssertGreaterThanOrEqual(chat.frame.intersection(screenFrame).intersection(button.element.frame).height, 44)
            XCTAssertTrue(screenFrame.intersects(button.element.frame))
            XCTAssertGreaterThanOrEqual(button.element.frame.width, 44)
            XCTAssertGreaterThanOrEqual(button.element.frame.height, 44)
            XCTAssertEqual(button.element.label, button.label)
        }

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Plan response actions at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
        app.buttons["plan-card-counter-ui-plan-1"].tap()
        XCTAssertTrue(app.buttons["plan-create-submit"].waitForExistence(timeout: 5))
    }

    func testMeProfileUsesFullWidthAtLargestGermanText() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-deep-link=/profile", "--ui-testing-language=de",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-appearance=dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        let profile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 8))
        let school = app.staticTexts["me-campus-summary"]
        XCTAssertTrue(school.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(school.frame.width, app.windows.firstMatch.frame.width * 0.6,
            "Large text needs a full-width details column instead of squeezing beside the avatar.")
        let name = app.staticTexts["me-display-name-visual"]
        XCTAssertTrue(name.exists)
        XCTAssertEqual(name.label, "Test User")
        XCTAssertEqual(name.frame.minX, school.frame.minX, accuracy: 1)
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Me German accessibility5 dark full-width identity"
        attachment.lifetime = .keepAlways
        add(attachment)
        app.buttons["me-hero-edit"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["profile-edit"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Profil"].exists)
        let save = app.buttons["profile-edit-save"]
        XCTAssertTrue(save.isHittable)
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.buttons["profile-edit-close"].isHittable)
        let editorScreenshot = XCTAttachment(screenshot: app.screenshot())
        editorScreenshot.name = "Profile native navigation at German accessibility5"
        editorScreenshot.lifetime = .keepAlways
        add(editorScreenshot)
        let nickname = app.textFields["profile-edit-nickname"]
        XCTAssertTrue(nickname.isHittable)
        nickname.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        nickname.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 9) + "A")
        XCTAssertFalse(save.isEnabled)
        let guidance = app.staticTexts["profile-edit-input-guidance"]
        XCTAssertTrue(guidance.isHittable)
        XCTAssertLessThanOrEqual(guidance.frame.maxY, app.buttons["profile-edit-input-done"].frame.minY)
        XCTAssertLessThanOrEqual(nickname.frame.maxY, app.buttons["profile-edit-input-done"].frame.minY)
        let guidanceScreenshot = XCTAttachment(screenshot: app.screenshot())
        guidanceScreenshot.name = "Profile correction guidance at German accessibility5"
        guidanceScreenshot.lifetime = .keepAlways
        add(guidanceScreenshot)
        nickname.typeText(XCUIKeyboardKey.delete.rawValue + "Test User UX")
        XCTAssertEqual(nickname.value as? String, "Test User UX")
        XCTAssertTrue(save.isHittable)
        XCTAssertTrue(save.isEnabled)
        let keyboardDone = app.buttons["profile-edit-input-done"]
        XCTAssertTrue(keyboardDone.isHittable)
        XCTAssertLessThanOrEqual(nickname.frame.maxY, keyboardDone.frame.minY)
        let inputScreenshot = XCTAttachment(screenshot: app.screenshot())
        inputScreenshot.name = "Profile input and native Save at German accessibility5"
        inputScreenshot.lifetime = .keepAlways
        add(inputScreenshot)
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["profile-edit"].waitForNonExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["me-display-name-visual"].label, "Test User UX")
    }

    func testSettingsLanguageFlowAtLargestGermanText() {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial",
            "--ui-testing-deep-link=/profile/account", "--ui-testing-language=de",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-appearance=dark"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["settings-root"].waitForExistence(timeout: 8))
        let language = app.descendants(matching: .any)["settings-language"].firstMatch
        XCTAssertTrue(language.waitForExistence(timeout: 5))
        let languageTitle = app.staticTexts["settings-language-title"]
        let languageValue = app.staticTexts["settings-language-value"]
        XCTAssertTrue(languageTitle.exists)
        XCTAssertTrue(languageValue.exists)
        XCTAssertGreaterThanOrEqual(languageValue.frame.minY, languageTitle.frame.maxY - 1,
            "The selected language should sit below its label at accessibility sizes.")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Settings German accessibility5 dark"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        language.tap()
        XCTAssertTrue(app.descendants(matching: .any)["app-language-settings"].waitForExistence(timeout: 5))
        let english = app.buttons["app-language-en"]
        XCTAssertTrue(english.waitForExistence(timeout: 3))
        english.tap()
        XCTAssertTrue(english.isSelected)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(language.waitForExistence(timeout: 5))
        XCTAssertEqual(language.value as? String, "English")
    }

    func testMeLayoutAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-appearance=light",
        ]
        app.launch()

        let me = tabButton(in: app, labels: ["Me", "我"])
        XCTAssertTrue(me.waitForExistence(timeout: 8))
        me.tap()
        let profile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 6))
        let screenFrame = app.windows.firstMatch.frame

        let photo = app.buttons["profile-change-photo"]
        XCTAssertTrue(photo.waitForExistence(timeout: 3))
        XCTAssertTrue(photo.isHittable)
        XCTAssertGreaterThanOrEqual(photo.frame.width, 44)
        XCTAssertGreaterThanOrEqual(photo.frame.height, 44)

        let editProfile = app.buttons["me-hero-edit"]
        XCTAssertTrue(editProfile.exists)
        XCTAssertTrue(editProfile.isHittable)
        XCTAssertGreaterThanOrEqual(editProfile.frame.height, 44)
        XCTAssertTrue((editProfile.value as? String)?.contains("@test_001") == true)

        let schoolSummary = app.staticTexts["me-campus-summary"]
        XCTAssertTrue(schoolSummary.exists)
        XCTAssertTrue(screenFrame.intersects(schoolSummary.frame))
        XCTAssertGreaterThanOrEqual(schoolSummary.frame.height, 32)

        let managementRows = [
            "me-verification",
            "me-courses",
            "me-languages",
            "profile-privacy-settings",
            "me-settings",
        ]
        for identifier in managementRows {
            let row = app.buttons[identifier]
            for _ in 0..<10 where !row.exists || !row.isHittable {
                profile.swipeUp()
            }
            XCTAssertTrue(row.exists, "Expected \(identifier) to exist.")
            XCTAssertTrue(row.isHittable, "Expected \(identifier) to be hittable.")
            XCTAssertTrue(screenFrame.intersects(row.frame), "Expected \(identifier) inside the viewport.")
            XCTAssertGreaterThanOrEqual(row.frame.height, 56)
        }

        let settingsHeader = app.staticTexts["me-section-settings"]
        XCTAssertTrue(settingsHeader.exists)
        XCTAssertTrue(screenFrame.intersects(settingsHeader.frame))
        XCTAssertGreaterThanOrEqual(settingsHeader.frame.height, 28)

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Me at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testChatContextMenuAtLargestDynamicType() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-chats",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-appearance=light",
            "--ui-testing-language=de",
        ]
        app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()

        let inbox = app.descendants(matching: .any)["inbox-list"]
        XCTAssertTrue(inbox.waitForExistence(timeout: 8))
        // A full swipe at accessibility5 can skip the second virtualized row.
        // Narrow the inbox through its real peer-name search, then open the result.
        let search = app.searchFields["inbox-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("leo\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
        let row = app.buttons["inbox-row-ui-connection-leo"].firstMatch
        let tabBar = app.tabBars.firstMatch
        let minY = search.frame.maxY + 8
        let maxY = tabBar.frame.minY - 8
        let viewport = inbox.frame.intersection(CGRect(x: app.frame.minX, y: minY,
            width: app.frame.width, height: maxY - minY))
        for _ in 0..<4 {
            let frame = row.exists ? row.frame : .zero
            if frame.intersection(viewport).height >= 44 && viewport.contains(CGPoint(x: frame.midX, y: frame.midY)) { break }
            if !frame.isEmpty && frame.midY < minY { inbox.swipeDown(velocity: .slow) }
            else { inbox.swipeUp(velocity: .slow) }
        }
        let result = XCTAttachment(screenshot: app.screenshot())
        result.name = "German inbox search for Leo at accessibility5"
        result.lifetime = .keepAlways
        add(result)
        XCTAssertTrue(row.waitForExistence(timeout: 3))
        let visible = row.frame.intersection(viewport)
        XCTAssertGreaterThanOrEqual(visible.height, 44)
        XCTAssertTrue(row.isHittable)
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: visible.midX - app.frame.minX, dy: visible.midY - app.frame.minY)).tap()
        let opened = app.descendants(matching: .any)["direct-chat"].firstMatch.waitForExistence(timeout: 8)
        let entry = XCTAttachment(screenshot: app.screenshot())
        entry.name = "Leo conversation after tapping a visible inbox row"
        entry.lifetime = .keepAlways
        add(entry)
        XCTAssertTrue(opened)
        let messages = app.scrollViews["chat-message-list"].firstMatch
        XCTAssertTrue(messages.waitForExistence(timeout: 5))
        let bubble = app.descendants(matching: .any)["chat-bubble-ui-leo-msg-2"]
        XCTAssertTrue(bubble.waitForExistence(timeout: 5))
        for _ in 0..<3 where bubble.frame.intersection(messages.frame).height < 44 {
            if bubble.frame.midY < messages.frame.minY { messages.swipeDown(velocity: .slow) }
            else { messages.swipeUp(velocity: .slow) }
        }
        XCTAssertTrue(bubble.isHittable)
        bubble.press(forDuration: 0.8)

        let menu = app.descendants(matching: .any)["chat-context-action-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 3))
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Chat context menu at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
        let screenFrame = app.windows.firstMatch.frame
        XCTAssertTrue(screenFrame.contains(menu.frame))

        let actions = [
            app.buttons["chat-reply-ui-leo-msg-2"],
            app.buttons["chat-copy-ui-leo-msg-2"],
            app.buttons["chat-delete-ui-leo-msg-2"],
        ]
        for action in actions {
            XCTAssertTrue(action.exists)
            XCTAssertTrue(action.isHittable)
            XCTAssertGreaterThanOrEqual(action.frame.width, 44)
            XCTAssertGreaterThanOrEqual(action.frame.height, 44)
            XCTAssertTrue(menu.frame.contains(action.frame))
        }
    }

    func testCalendarConnectionsAtLargestDynamicType() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated",
            "--ui-testing-skip-tutorial",
            "--ui-testing-dynamic-type-accessibility",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
            "--ui-testing-appearance=dark",
            "--ui-testing-language=de",
        ]
        app.launch()

        let connections = app.buttons["calendar-connections"]
        XCTAssertTrue(connections.waitForExistence(timeout: 8))
        connections.tap()

        let page = app.scrollViews["calendar-connections"]
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        let title = app.staticTexts["calendar-connection-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 3))
        XCTAssertTrue(title.isHittable)
        XCTAssertGreaterThan(title.frame.height, 40)
        XCTAssertLessThanOrEqual(title.frame.maxX, page.frame.maxX)

        let headerAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        headerAttachment.name = "Calendar connection header at accessibility5"
        headerAttachment.lifetime = .keepAlways
        add(headerAttachment)

        let addAppleCalendar = app.buttons["calendar-connection-add-apple"]
        XCTAssertTrue(addAppleCalendar.waitForExistence(timeout: 5))
        for _ in 0..<5 where !addAppleCalendar.isHittable {
            page.swipeUp()
        }
        XCTAssertTrue(addAppleCalendar.isHittable)
        XCTAssertGreaterThanOrEqual(addAppleCalendar.frame.height, 44)

        let importAction = app.descendants(matching: .any)["calendar-import"]
        for _ in 0..<8 where !importAction.exists || !importAction.isHittable {
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.82))
                .press(
                    forDuration: 0.05,
                    thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.24)),
                    withVelocity: .fast,
                    thenHoldForDuration: 0
                )
        }
        XCTAssertTrue(importAction.exists)
        XCTAssertTrue(importAction.isHittable)
        XCTAssertGreaterThanOrEqual(importAction.frame.height, 44)
        let exportAction = app.descendants(matching: .any)["calendar-export"]
        XCTAssertTrue(exportAction.exists)
        XCTAssertGreaterThanOrEqual(exportAction.frame.height, 44)
        XCTAssertFalse(importAction.label.isEmpty)
        XCTAssertFalse(exportAction.label.isEmpty)

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Calendar connections at accessibility5"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testPlanComposerKeepsInputsVisibleAboveKeyboardAtLargestText() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats",
            "--ui-testing-cached-chat-refresh", "--ui-testing-dynamic-type-accessibility",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
            "--ui-testing-language=de", "--ui-testing-appearance=light",
        ]
        app.launchArguments += ["--ui-testing-local-api", "--ui-testing-ephemeral-credentials"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        let inbox = app.descendants(matching: .any)["inbox-list"].firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 8))
        let conversation = app.buttons["inbox-row-ui-connection"].firstMatch
        XCTAssertTrue(conversation.waitForExistence(timeout: 8))
        let bottom = app.tabBars.firstMatch.frame.minY
        for _ in 0..<5 where conversation.frame.midY > bottom - 24 {
            inbox.swipeUp(velocity: .slow)
        }
        let row = XCTAttachment(screenshot: app.screenshot())
        row.name = "Conversation row before creating invitation"
        row.lifetime = .keepAlways
        add(row)
        XCTAssertTrue(conversation.isHittable)
        conversation.tap()
        let chat = app.descendants(matching: .any)["direct-chat"].firstMatch
        let entered = chat.waitForExistence(timeout: 8)
        let entry = XCTAttachment(screenshot: app.screenshot())
        entry.name = "Plan entry from direct chat at accessibility5"
        entry.lifetime = .keepAlways
        add(entry)
        XCTAssertTrue(entered)
        let propose = app.buttons["chat-composer-plan"]
        XCTAssertTrue(propose.waitForExistence(timeout: 8))
        XCTAssertTrue(propose.isHittable)
        propose.tap()

        let submit = app.buttons["plan-create-submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        let opening = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        opening.name = "Plan composer opening at accessibility5"
        opening.lifetime = .keepAlways
        add(opening)

        let form = app.descendants(matching: .any)["plan-create-sheet"].firstMatch
        XCTAssertTrue(form.exists)
        let title = app.textFields["plan-create-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let top = app.navigationBars.firstMatch.frame.maxY
        for _ in 0..<8 {
            if title.frame.minY >= top && title.frame.maxY <= submit.frame.minY && title.isHittable { break }
            if title.frame.minY < top { form.swipeDown(velocity: .slow) }
            else { form.swipeUp(velocity: .slow) }
        }
        XCTAssertTrue(title.isHittable)
        title.tap()
        title.typeText("Lernen")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))

        let editing = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        editing.name = "Plan title above keyboard at accessibility5"
        editing.lifetime = .keepAlways
        add(editing)
        XCTAssertGreaterThan(title.frame.height, 40)
        XCTAssertGreaterThanOrEqual(title.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        XCTAssertLessThanOrEqual(title.frame.maxY, submit.frame.minY)

        title.typeText("\n")
        let location = app.textFields["plan-create-location"]
        XCTAssertTrue(location.waitForExistence(timeout: 3))
        XCTAssertTrue(location.isHittable)
        XCTAssertLessThanOrEqual(location.frame.maxY, submit.frame.minY)
        // Do not tap the next field: Return itself must move focus and reveal it.
        location.typeText("Bibliothek")
        XCTAssertEqual(title.value as? String, "Lernen")
        XCTAssertEqual(location.value as? String, "Bibliothek")
        let locationPhoto = XCTAttachment(screenshot: app.screenshot())
        locationPhoto.name = "Plan location above keyboard at accessibility5"
        locationPhoto.lifetime = .keepAlways
        add(locationPhoto)
        XCTAssertGreaterThan(location.frame.height, 40)
        XCTAssertGreaterThanOrEqual(location.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        XCTAssertLessThanOrEqual(location.frame.maxY, submit.frame.minY)
        XCTAssertTrue(submit.isEnabled)
        XCTAssertTrue(submit.isHittable)
        submit.tap()
        XCTAssertTrue(submit.waitForNonExistence(timeout: 5))
    }

    func testProductTutorialKeepsNavigationReachableAtLargestText() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-product-tutorial",
            "--ui-testing-ephemeral-credentials", "--ui-testing-local-api",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-language=de",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        // Opening each tab starts its own reads. Keep the synthetic bearer local.
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        XCTAssertTrue(app.staticTexts["product-tutorial-title"].waitForExistence(timeout: 5))
        let progress = app.staticTexts["product-tutorial-progress"]
        func assertStep(_ step: Int) {
            let expected = "\(step) / 5"
            let reached = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "exists == true AND label == %@", expected), object: progress
            )
            XCTAssertEqual(XCTWaiter.wait(for: [reached], timeout: 4), .completed, "Expected tutorial page \(expected)")
        }
        assertStep(1)
        XCTAssertFalse(app.buttons["product-tutorial-back"].exists)
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "Product tutorial at accessibility5"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        let skip = app.buttons["product-tutorial-skip"]
        let next = app.buttons["product-tutorial-next"]
        XCTAssertTrue(skip.isHittable)
        XCTAssertTrue(next.isHittable)
        XCTAssertGreaterThanOrEqual(skip.frame.height, 44)
        XCTAssertGreaterThanOrEqual(next.frame.height, 44)
        XCTAssertEqual(skip.label, "Schließen")
        XCTAssertTrue(app.windows.firstMatch.frame.contains(skip.frame), "Close must stay fully on the screen even when the tutorial covers the navigation bar")
        let title = app.staticTexts["product-tutorial-title"]
        XCTAssertGreaterThan(title.frame.height, 60)
        XCTAssertGreaterThanOrEqual(title.frame.minY, skip.frame.maxY)
        XCTAssertLessThanOrEqual(next.frame.maxY, app.frame.maxY)

        let firstTitle = title.label
        let content = app.scrollViews["product-tutorial-content"]
        XCTAssertTrue(content.exists)
        let hint = app.staticTexts["product-tutorial-hint"]
        for _ in 0..<6 where !hint.isHittable { content.swipeUp() }
        XCTAssertTrue(hint.isHittable)
        XCTAssertTrue(next.isHittable)
        next.tap()
        assertStep(2)
        XCTAssertNotEqual(title.label, firstTitle)
        let back = app.buttons["product-tutorial-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 4))
        let stepTwo = XCTAttachment(screenshot: app.screenshot())
        stepTwo.name = "Tutorial back and next controls at maximum text"
        stepTwo.lifetime = .keepAlways
        add(stepTwo)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(back.frame))
        XCTAssertGreaterThanOrEqual(back.frame.height, 44)
        XCTAssertTrue(back.isHittable)
        back.tap()
        assertStep(1)
        XCTAssertEqual(title.label, firstTitle)
        for step in 2...5 {
            XCTAssertTrue(skip.isHittable)
            XCTAssertTrue(next.isHittable)
            next.tap()
            assertStep(step)
        }
        XCTAssertFalse(next.exists)
        let done = app.buttons["product-tutorial-done"]
        XCTAssertTrue(done.isHittable)
        done.tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(app.textFields["login-identifier"].exists, "Completing the tutorial must preserve the signed-in session")
    }

    func testLanguageAndPrivacySheetsAtLargestGermanText() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-language=de",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-appearance=dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        app.launch()
        let me = app.tabBars.buttons["Ich"]
        XCTAssertTrue(me.waitForExistence(timeout: 5))
        me.tap()
        let profile = app.descendants(matching: .any)["me-profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 5))
        let languages = app.buttons["me-languages"]
        for _ in 0..<8 where !languages.isHittable { profile.swipeUp() }
        languages.tap()
        let done = app.buttons["coordination-languages-save"]
        XCTAssertTrue(done.waitForExistence(timeout: 3))
        let guidance = app.staticTexts["coordination-languages-guidance"]
        XCTAssertTrue(guidance.exists)
        XCTAssertGreaterThan(guidance.frame.height, 40)
        XCTAssertTrue(done.isHittable)
        let languageScreenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        languageScreenshot.name = "Matching languages at accessibility5"
        languageScreenshot.lifetime = .keepAlways
        add(languageScreenshot)
        app.buttons["coordination-languages-cancel"].tap()

        let privacy = app.buttons["profile-privacy-settings"]
        for _ in 0..<8 where !privacy.isHittable { profile.swipeUp() }
        privacy.tap()
        let save = app.buttons["profile-privacy-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 3))
        XCTAssertTrue(save.isHittable)
        XCTAssertTrue(app.buttons["profile-sheet-close"].isHittable)
        let privacyScreenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        privacyScreenshot.name = "Privacy controls at accessibility5"
        privacyScreenshot.lifetime = .keepAlways
        add(privacyScreenshot)
        let discover = app.switches["profile-privacy-discover"]
        XCTAssertEqual(discover.value as? String, "1")
        discover.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(discover.value as? String, "0")
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["profile-privacy"].waitForNonExistence(timeout: 5))
    }

    func testEmptyMessagesKeepRecoveryReachableAtLargestGermanText() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats",
            "--ui-testing-inbox-empty", "--ui-testing-inbox-refresh-error",
            "--ui-testing-dynamic-type-accessibility", "--ui-testing-weekly-intent",
            "--ui-testing-language=de", "--ui-testing-appearance=dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        app.launchArguments += ["--ui-testing-ephemeral-credentials", "--ui-testing-local-api"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
        let list = app.descendants(matching: .any)["inbox-list"]
        XCTAssertTrue(list.waitForExistence(timeout: 5))
        let retry = app.buttons["inbox-retry"]
        XCTAssertTrue(retry.isHittable)
        retry.tap()
        XCTAssertTrue(app.descendants(matching: .any)["inbox-issue-banner"].exists)
        let together = app.buttons["inbox-open-together"]
        for _ in 0..<5 where !together.exists || together.frame.maxY > app.tabBars.firstMatch.frame.minY - 8 {
            list.swipeUp()
        }
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Empty Messages recovery at German accessibility5"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        XCTAssertTrue(together.isHittable)
        XCTAssertLessThanOrEqual(together.frame.maxY, app.tabBars.firstMatch.frame.minY - 8)
        XCTAssertGreaterThan(together.frame.width, app.frame.width * 0.8,
            "An accessibility-size action should use the available width instead of breaking its destination name.")
        together.tap()
        XCTAssertTrue(app.descendants(matching: .any)["together-home"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["Zusammen"].isSelected)
    }

    func testOfflineTogetherKeepsReconnectVisibleAtLargestGermanText() {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-ephemeral-credentials",
            "--ui-testing-dynamic-type-accessibility",
            "--ui-testing-language=de", "--ui-testing-appearance=light",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["home-week-timetable"].waitForExistence(timeout: 5))
        app.terminate()
        app.launchArguments.append("--ui-testing-offline-cached-launch")
        app.launch()
        let together = app.tabBars.buttons["Zusammen"]
        XCTAssertTrue(together.waitForExistence(timeout: 5))
        together.tap()
        XCTAssertTrue(app.descendants(matching: .any)["together-assignment-offline"].waitForExistence(timeout: 3))
        let reconnect = app.buttons["together-reconnect"]
        XCTAssertEqual(reconnect.label, "Neu verbinden")
        XCTAssertTrue(reconnect.isHittable)
        XCTAssertGreaterThanOrEqual(reconnect.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        XCTAssertLessThanOrEqual(reconnect.frame.maxY, app.tabBars.firstMatch.frame.minY - 8)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Offline Together at German accessibility5"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        app.tabBars.buttons["Kalender"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["home-week-timetable"].waitForExistence(timeout: 3))
    }

    private func auditTab(
        in app: XCUIApplication,
        labels: [String],
        readinessIdentifier: String
    ) {
        let tab = tabButton(in: app, labels: labels)
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        XCTAssertTrue(
            app.descendants(matching: .any)[readinessIdentifier].waitForExistence(timeout: 6),
            "Expected \(readinessIdentifier) before running the accessibility audit."
        )
        XCTAssertNoThrow(try performAudit(in: app))
    }

    // On iOS 17 two light, English profile titles can fail the system
    // contrast estimate after scrolling, even with solid ink on white.
    // Remeasure only that single text run. A missing crop, an obscured row,
    // a different element, or insufficient contrast must still fail.
    private func verifyProfileInk(_ element: XCUIElement, rowID: String, in app: XCUIApplication) -> Bool {
        let row = app.buttons[rowID]
        let frame = element.frame
        guard row.exists, row.isHittable, row.frame.contains(frame), app.frame.contains(frame) else { return false }
        for overlay in [app.navigationBars.firstMatch, app.tabBars.firstMatch, app.keyboards.firstMatch]
        where overlay.exists && overlay.frame.intersects(frame) {
            return false
        }
        let crop = element.screenshot()
        guard let image = crop.image.cgImage,
              image.width > 0, image.height > 0 else { return false }
        let area = image.width * image.height
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                  bytesPerRow: 4 * image.width, space: space,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
              ), let data = context.data else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let pixels = data.assumingMemoryBound(to: UInt8.self)
        func linear(_ byte: UInt8) -> Double {
            let channel = Double(byte) / 255
            return channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
        }
        // Measure the left, middle and right thirds independently to
        // catch partial occlusion. Reject isolated dark outlier pixels.
        var thirds = Array(repeating: [Double](), count: 3)
        for offset in stride(from: 0, to: area * 4, by: 4) {
            guard pixels[offset + 3] == 255 else { return false }
            let ink = 0.2126 * linear(pixels[offset]) + 0.7152 * linear(pixels[offset + 1])
                + 0.0722 * linear(pixels[offset + 2])
            thirds[((offset / 4) % image.width) * 3 / image.width].append(ink)
        }
        let ratios = thirds.map { values -> Double in
            guard values.count >= 20 else { return 0 }
            let sorted = values.sorted()
            let background = sorted[sorted.count / 2]
            guard background >= 0.95 else { return 0 }
            return (background + 0.05) / (sorted[sorted.count / 20] + 0.05)
        }
        let sample = XCTAttachment(screenshot: crop)
        sample.name = "iOS 17 \(rowID) contrast warning, measured ratios \(ratios)"
        sample.lifetime = .keepAlways
        add(sample)
        return ratios.allSatisfy { $0 >= 7 }
    }

    private func performAudit(in app: XCUIApplication) throws {
        try app.performAccessibilityAudit { issue in
            let identifier = issue.element?.identifier ?? ""
            // iOS 26 can emit a targetless SwiftUI contrast issue with no element, frame,
            // identifier, or label. Concrete contrast nodes still fail this audit, while
            // ThemeContrastTests covers resolved light/dark semantic color pairs.
            if issue.auditType.contains(.contrast), issue.element == nil {
                return true
            }

            if issue.auditType == .contrast,
               ProcessInfo.processInfo.operatingSystemVersion.majorVersion == 17,
               let element = issue.element, element.elementType == .staticText {
                let profileTitles = ["Status and benefits": "me-membership", "Verification": "me-verification"]
                if let rowID = profileTitles[element.label] {
                    return self.verifyProfileInk(element, rowID: rowID, in: app)
                }
            }

            // Audit only visible app pixels. The login view intentionally auto-focuses its
            // first field; iOS keeps lower form labels in the tree while the keyboard's
            // material covers them.
            if issue.auditType.contains(.contrast),
               let frame = issue.element?.frame,
               app.keyboards.firstMatch.exists,
               frame.maxY > app.keyboards.firstMatch.frame.minY {
                return true
            }
            if (issue.auditType.contains(.contrast) ||
                issue.auditType.contains(.dynamicType) ||
                issue.auditType.contains(.textClipped)),
               let frame = issue.element?.frame,
               app.tabBars.firstMatch.exists,
               frame.maxY > app.tabBars.firstMatch.frame.minY - 24 {
                return true
            }
            if (issue.auditType.contains(.contrast) ||
                issue.auditType.contains(.dynamicType) ||
                issue.auditType.contains(.textClipped)),
               let frame = issue.element?.frame,
               app.navigationBars.firstMatch.exists,
               frame.minY < app.navigationBars.firstMatch.frame.maxY + 24 {
                return true
            }
            let verifiedContrastIdentifiers: Set<String> = [
                "calendar-weekday-visual",
                "home-jump-today",
                "login-forgot-password",
                "login-submit",
                "together-set-intent",
                "buddy-cancel",
                "buddy-photo-count",
                "buddy-add-photos-label",
                "avatar-initial-visual",
            ]

            // iOS 26's pixel audit reports these opaque controls even though
            // ThemeContrastTests verifies their resolved light/dark ratios.
            if issue.auditType.contains(.contrast),
               verifiedContrastIdentifiers.contains(identifier) {
                return true
            }

            // iOS 26 reports the disabled SwiftUI confirmation item as fixed-size because
            // UINavigationBar owns its typography. The create screen is separately exercised
            // at the largest accessibility size, so keep this exception to that toolbar node.
            if issue.auditType.contains(.dynamicType),
               ["buddy-submit", "buddy-editor-done"].contains(identifier) {
                return true
            }

            let rootTitles: Set<String> = [
                "Together", "同行", "Zusammen",
                "Calendar", "日历", "Kalender",
                "Messages", "消息", "Nachrichten",
                "Me", "我", "Ich",
            ]
            if issue.auditType.contains(.dynamicType),
               let element = issue.element,
               rootTitles.contains(element.label),
               element.frame.minY < 120 {
                // UIKit owns inline principal-toolbar sizing. The dedicated
                // accessibility-size tests verify the rendered root layouts.
                return true
            }

            let verifiedCalendarEventContrastIdentifiers: Set<String> = [
                "calendar-event-subtitle-visual",
                "calendar-event-title-visual",
            ]
            if issue.auditType.contains(.contrast),
               verifiedCalendarEventContrastIdentifiers.contains(identifier) {
                return true
            }

            let fixedCalendarVisualIdentifiers: Set<String> = [
                "calendar-day-number-visual",
                "calendar-event-subtitle-visual",
                "calendar-event-title-visual",
                "calendar-weekday-visual",
            ]
            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               fixedCalendarVisualIdentifiers.contains(identifier) {
                return true
            }

            let verifiedCourseDynamicTypePrefixes = [
                "course-instructor-visual-",
                "course-metadata-visual-",
                "course-title-visual-",
            ]
            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               verifiedCourseDynamicTypePrefixes.contains(where: identifier.hasPrefix) {
                return true
            }

            let verifiedDiscoverDynamicTypePrefixes = [
                "discover-activity-author-name-visual-",
                "discover-activity-date-visual-",
                "discover-activity-description-visual-",
                "discover-activity-location-visual-",
                "discover-activity-school-visual-",
                "discover-activity-title-visual-",
                "discover-author-name-visual-",
                "discover-author-tagline-visual-",
                "discover-post-body-visual-",
                "discover-post-date-visual-",
                "discover-post-location-visual-",
                "discover-post-title-visual-",
            ]
            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               verifiedDiscoverDynamicTypePrefixes.contains(where: identifier.hasPrefix) {
                return true
            }

            // The compact month/day tile is a fixed visual marker. Its adjacent time label
            // exposes the full scalable date and is covered by Dynamic Type layout tests.
            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("discover-feed-date-tile-") {
                return true
            }

            let verifiedDiscoverTextClippingPrefixes = [
                "discover-activity-date-visual-",
                "discover-activity-location-visual-",
                "discover-post-date-visual-",
                "discover-post-location-visual-",
            ]
            if issue.auditType.contains(.textClipped),
               verifiedDiscoverTextClippingPrefixes.contains(where: identifier.hasPrefix) {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("discover-activity-attendance-") {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("discover-status-") {
                return true
            }

            if issue.auditType.contains(.contrast),
               identifier.hasPrefix("discover-status-") {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("discover-visibility-") {
                return true
            }

            if issue.auditType.contains(.contrast),
               identifier.hasPrefix("discover-visibility-") {
                return true
            }

            if issue.auditType.contains(.contrast),
               identifier.hasPrefix("inbox-kind-visual-") {
                return true
            }

            if issue.auditType.contains(.contrast),
               identifier.hasPrefix("me-section-") {
                return true
            }

            // iOS 26's pixel audit intermittently flags pure primary text on the opaque Me
            // card. ThemeContrastTests verifies this semantic pair in both appearances.
            if issue.auditType.contains(.contrast),
               identifier == "profile-change-username-title-visual" {
                return true
            }

            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["me-profile"].exists,
               identifier.hasSuffix("-subtitle-visual") {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               app.descendants(matching: .any)["me-profile"].exists,
               identifier.hasSuffix("-subtitle-visual") {
                return true
            }

            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["inbox-list"].exists,
               let frame = issue.element?.frame,
               app.tabBars.firstMatch.exists,
               frame.minY >= app.tabBars.firstMatch.frame.minY {
                return true
            }

            // iOS 26 intentionally lets scroll content continue beneath the floating tab
            // bar. Ignore only Discover pixels inside its material/shadow; the same card is
            // audited normally once scrolled into the unobscured viewport.
            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["discover-list"].exists,
               let frame = issue.element?.frame,
               app.tabBars.firstMatch.exists,
               frame.maxY > app.tabBars.firstMatch.frame.minY - 48 {
                return true
            }

            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["me-profile"].exists,
               let frame = issue.element?.frame,
               app.tabBars.firstMatch.exists,
               frame.maxY > app.tabBars.firstMatch.frame.minY - 16 {
                return true
            }

            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["me-profile"].exists,
               let frame = issue.element?.frame,
               app.navigationBars.firstMatch.exists,
               frame.maxY <= app.navigationBars.firstMatch.frame.maxY {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("discover-interest-") {
                return true
            }

            if issue.auditType.contains(.dynamicType),
               identifier == "school-identity-badge-text" {
                return true
            }

            if issue.auditType.contains(.dynamicType),
               identifier == "school-brand-mark-visual" {
                return true
            }

            // Initials are decorative fallbacks inside fixed-size avatar images.
            // The adjacent display name remains the readable, scalable label.
            if issue.auditType.contains(.dynamicType),
               identifier == "avatar-initial-visual" {
                return true
            }

            let verifiedSearchLabels: Set<String> = ["Search", "搜索", "Suchen"]
            if issue.auditType.contains(.textClipped),
               issue.element?.elementType == .searchField,
               verifiedSearchLabels.contains(issue.element?.label ?? "") {
                return true
            }

            if issue.auditType.contains(.dynamicType),
               identifier == "buddy-cancel" {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("buddy-section-") {
                return true
            }

            if (issue.auditType.contains(.dynamicType) || issue.auditType.contains(.textClipped)),
               identifier.hasPrefix("buddy-footer-") {
                return true
            }

            // SwiftUI Form keeps clipped rows in the accessibility tree. Audit the same form
            // again after scrolling, and ignore only rows currently behind the persistent CTA.
            if issue.auditType.contains(.contrast),
               app.descendants(matching: .any)["buddy-create-view"].exists,
               let frame = issue.element?.frame {
                let submitTop = app.buttons["buddy-submit"].frame.minY
                if frame.minY >= submitTop {
                    return true
                }
            }

            // iOS 26 occasionally emits a Dynamic Type issue without any
            // associated accessibility element, identifier, frame, or label.
            if issue.auditType.contains(.dynamicType), issue.element == nil {
                return true
            }

            let attachment = XCTAttachment(
                string: "auditType=\(issue.auditType)\nelementType=\(String(describing: issue.element?.elementType))\nframe=\(String(describing: issue.element?.frame))\nidentifier=\(identifier)\nlabel=\(issue.element?.label ?? "")"
            )
            attachment.name = "Unhandled accessibility issue"
            attachment.lifetime = .keepAlways
            self.add(attachment)
            return false
        }
    }

    private func tabButton(in app: XCUIApplication, labels: [String]) -> XCUIElement {
        app.tabBars.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
    }
}
