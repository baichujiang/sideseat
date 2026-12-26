import Foundation
import Sentry
import Testing
@testable import SideSeat

@Suite("Crash diagnostics privacy")
struct CrashReportingTests {
    @Test("Private requests, accessibility identifiers and installation sessions are not collected")
    func collection() {
        let options = Options()
        CrashReporting.configureDiagnostics(options)
        #expect(!options.sendDefaultPii)
        #expect(!options.enableNetworkTracking)
        #expect(!options.enableNetworkBreadcrumbs)
        #expect(!options.enableCaptureFailedRequests)
        #expect(!options.enableAutoBreadcrumbTracking)
        #expect(!options.enableUserInteractionTracing)
        #expect(!options.reportAccessibilityIdentifier)
        #expect(!options.enableFileIOTracing)
        #expect(!options.attachScreenshot)
        #expect(!options.attachViewHierarchy)
        #expect(!options.enableAutoSessionTracking)
        #expect(!options.enableMetrics)
        #expect(!options.enableLogs)
        #expect(options.enableCrashHandler)
        #expect(options.tracesSampleRate?.doubleValue == 0.05)
    }

    @Test("An enriched event keeps diagnostics but drops account and request information before sending")
    func sanitize() throws {
        let options = Options()
        CrashReporting.configureDiagnostics(options)
        let event = Sentry.Event(level: .fatal)
        event.user = Sentry.User(userId: "private-installation")
        let request = SentryRequest()
        request.url = "https://example.test/api/v1/time-polls/private-token/weekly-plan"
        request.queryString = "restore=private-reply"
        event.request = request
        let tap = Breadcrumb()
        tap.message = "private-button-identifier"
        event.breadcrumbs = [tap]
        event.extra = ["response": "private-message"]
        event.context = [
            "user info": ["detail": "private-message"],
            "os": ["name": "iOS"],
            "app": ["app_version": "1.0", "device_app_hash": "private-hash"]
        ]
        event.releaseName = "local-test"
        let filter = try #require(options.beforeSend)
        let filtered = try #require(filter(event))
        #expect(filtered.user == nil)
        #expect(filtered.request == nil)
        #expect(filtered.breadcrumbs == nil)
        #expect(filtered.extra == nil)
        #expect(filtered.context?["user info"] == nil)
        #expect(filtered.context?["app"]?["device_app_hash"] == nil)
        #expect(filtered.context?["app"]?["app_version"] as? String == "1.0")
        #expect(filtered.context?["os"]?["name"] as? String == "iOS")
        #expect(filtered.releaseName == "local-test")
        #expect(filtered.level == .fatal)
    }
}
