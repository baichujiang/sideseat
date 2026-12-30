import XCTest

final class PlanCancellationUITests: XCTestCase {
    @MainActor
    func testLateCancellationAndFindNewCompany() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats", "--ui-testing-cached-chat-refresh", "--ui-testing-plan-cancel", "--ui-testing-weekly-intent", "--ui-testing-language=zh-Hans"]
        launchFixture(app)
        let plans = app.buttons["计划"].firstMatch
        XCTAssertTrue(plans.waitForExistence(timeout: 10)); plans.tap()
        let confirmed = app.buttons["plans-tab-upcoming"]
        XCTAssertTrue(confirmed.waitForExistence(timeout: 5)); confirmed.tap()
        let row = app.buttons["plans-row-ui-plan-1"]
        XCTAssertTrue(row.waitForExistence(timeout: 5)); row.tap()
        let menu = app.buttons["plan-options-ui-plan-1"]
        XCTAssertTrue(menu.waitForExistence(timeout: 8)); menu.tap()
        app.buttons["取消计划"].tap()
        let confirm = app.buttons["plan-cancel-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5)); XCTAssertFalse(confirm.isEnabled)
        XCTAssertTrue(app.staticTexts["距离开始不足 2 小时，对方可能已在准备或路上。请选择取消原因。"].exists)
        attach(app, "late-cancellation-confirmation")
        app.buttons["plan-cancel-reason"].tap()
        app.buttons["身体不适"].tap()
        XCTAssertTrue(confirm.isEnabled); confirm.tap()
        let find = app.buttons["plan-find-company"].firstMatch
        XCTAssertTrue(find.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["由你取消"].exists)
        XCTAssertTrue(app.staticTexts["身体不适"].exists)
        XCTAssertTrue(app.staticTexts["计划已取消，相关日历安排已移除。"].exists)
        XCTAssertFalse(app.staticTexts["此提议已撤回或取消。"].exists)
        XCTAssertFalse(app.buttons["plan-options-ui-plan-1"].exists)
        attach(app, "canceled-plan-chat")
        find.tap()
        XCTAssertTrue(app.navigationBars["添加意愿"].waitForExistence(timeout: 8))
        let activity = app.descendants(matching: .any)["intent-editor-activity"].firstMatch
        XCTAssertTrue(activity.waitForExistence(timeout: 5))
        XCTAssertEqual(activity.value as? String, "图书馆自习")
        attach(app, "new-intention-from-canceled-plan")
    }

    @MainActor
    func testCancellationPopupAcknowledgedAcrossRelaunch() throws {
        let app = XCUIApplication()
        let args = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats", "--ui-testing-cancellation-notice", "--ui-testing-language=zh-Hans"]
        app.launchArguments = args + ["--ui-testing-reset-cancellation-ack"]
        launchFixture(app)
        let popup = app.alerts["计划变更"]
        XCTAssertTrue(popup.waitForExistence(timeout: 10))
        XCTAssertTrue(popup.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "米娜")).firstMatch.exists)
        attach(app, "cancellation-notification")
        popup.buttons["知道了"].tap()
        XCTAssertFalse(popup.exists)
        app.terminate()
        app.launchArguments = args
        launchFixture(app)
        XCTAssertTrue(app.buttons["计划"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(popup.waitForExistence(timeout: 3))
    }

    @MainActor
    func testNoticeOpensCanceledPlanInChat() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats", "--ui-testing-cancellation-notice", "--ui-testing-reset-cancellation-ack", "--ui-testing-weekly-intent", "--ui-testing-language=zh-Hans"]
        launchFixture(app)
        let popup = app.alerts["计划变更"]
        XCTAssertTrue(popup.waitForExistence(timeout: 10))
        popup.buttons["查看详情"].tap()
        XCTAssertTrue(app.buttons["plan-find-company"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(popup.exists)
        attach(app, "notification-opens-canceled-plan")
    }

    @MainActor
    func testNoticeStillOpensPlanWithoutWeeklyIntentEntry() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-authenticated", "--ui-testing-skip-tutorial", "--ui-testing-chats",
                               "--ui-testing-cancellation-notice", "--ui-testing-reset-cancellation-ack", "--ui-testing-language=zh-Hans"]
        launchFixture(app)
        let popup = app.alerts["计划变更"]
        XCTAssertTrue(popup.waitForExistence(timeout: 10))
        popup.buttons["查看详情"].tap()
        let card = app.descendants(matching: .any)["plan-card-ui-plan-1"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 8))
        XCTAssertFalse(popup.exists)
        XCTAssertFalse(app.buttons["plan-find-company"].firstMatch.waitForExistence(timeout: 2))
    }

    @MainActor private func launchFixture(_ app: XCUIApplication) {
        app.launchArguments += ["--ui-testing-local-api", "--ui-testing-ephemeral-credentials", "--ui-testing-plans-no-polls"]
        app.launchEnvironment["SIDESEAT_API_BASE_URL_OVERRIDE"] = "http://127.0.0.1:9"
        app.launch()
    }

    @MainActor private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
