import Foundation
import Sentry

enum CrashReporting {
    static func start() {
        guard let dsn = Bundle.main.object(forInfoDictionaryKey: "SideSeatCrashDSN") as? String,
              !dsn.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            return
        }

        let environment = Bundle.main.object(forInfoDictionaryKey: "SideSeatEnvironment") as? String
        SentrySDK.start { options in
            options.dsn = dsn
            options.environment = environment ?? "unknown"
            configureDiagnostics(options)
#if DEBUG
            options.debug = true
#endif
        }
    }

    static func configureDiagnostics(_ options: Options) {
        options.sendDefaultPii = false
        // Both HTTP paths and accessibility identifiers can contain invitation
        // tokens. Never collect them, including on rejected requests.
        options.enableNetworkTracking = false
        options.enableNetworkBreadcrumbs = false
        options.enableCaptureFailedRequests = false
        options.enableAutoBreadcrumbTracking = false
        options.reportAccessibilityIdentifier = false
        options.enableUserInteractionTracing = false
        options.enableFileIOTracing = false
        options.attachScreenshot = false
        options.attachViewHierarchy = false

        // Session reports use a persistent installation ID outside beforeSend.
        // Keep crash frames and sampled launch/rendering diagnostics.
        options.enableAutoSessionTracking = false
        options.enableLogs = false
        options.enableMetrics = false
        options.tracesSampleRate = 0.05
        options.beforeSend = { event in
            event.user = nil
            event.request = nil
            event.breadcrumbs = nil
            event.extra = nil
            event.context?["user info"] = nil
            // The crash reporter also derives an application-specific device hash.
            event.context?["app"]?["device_app_hash"] = nil
            return event
        }
    }
}
