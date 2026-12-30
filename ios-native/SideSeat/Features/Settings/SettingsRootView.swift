import SwiftUI
import UIKit
import UserNotifications

struct SettingsRootView: View {
    @Environment(SessionStore.self) private var session
    @Environment(ClientConfigurationStore.self) private var clientConfiguration
    @Environment(RouterPath.self) private var router
    @Environment(AppLanguageStore.self) private var appLanguage
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @AppStorage("sideseat.settings.colorScheme") private var colorScheme = "system"
    @State private var cityPreference = DiscoverCityPreferenceStore.shared
    @State private var showDeleteAccount = false
    @State private var showAppShare = false
    @State private var notificationStatus: UNAuthorizationStatus?
    @State private var updatingNotifications = false
    @State private var notificationRead: UInt64 = 0
    @State private var unboundGeneration: UInt64?
    @State private var recoveryReminderEnd: Date?
    @State private var deferredRecoveryGeneration: UInt64?
    @State private var showLogoutWarning = false
    @State private var showRecoveryEditor = false

    private var needsRecoveryEmail: Bool {
        session.phase == .signedIn && session.authorizationGeneration == unboundGeneration
    }

    private var privacyURL: URL? {
        (url(from: clientConfiguration.configuration?.links?.privacyUrl) ?? URL(string: "https://sideseat.de/privacy")).map { AppLocalization.localizedSupportURL($0) }
    }

    private var supportURL: URL? {
        (url(from: clientConfiguration.configuration?.links?.supportUrl) ?? URL(string: "https://sideseat.de/support")).map { AppLocalization.localizedSupportURL($0) }
    }

    var body: some View {
        List {
            if needsRecoveryEmail, deferredRecoveryGeneration != session.authorizationGeneration,
               let recoveryReminderEnd, recoveryReminderEnd > Date.now {
                Section {
                    RecoveryTransitionDetails(end: recoveryReminderEnd)
                    Button("Add recovery email") { showRecoveryEditor = true }
                        .accessibilityIdentifier("settings-recovery-transition-add")
                    Button("Remind me later") { deferredRecoveryGeneration = session.authorizationGeneration }
                        .accessibilityIdentifier("settings-recovery-transition-skip")
                }
            }
            Section("Preferences") {
                AppThemePicker(selection: $colorScheme)
                .accessibilityIdentifier("settings-app-theme")

                if cityPreference.servedCities.count > 1 {
                    Picker("City", selection: Binding(
                        get: { cityPreference.selectedCity },
                        set: { cityPreference.select($0) }
                    )) {
                        ForEach(cityPreference.servedCities, id: \.self) { city in
                            Text(verbatim: DiscoverCityDisplay.localizedName(for: city))
                                .tag(city)
                        }
                    }
                    .accessibilityIdentifier("settings-discover-city-picker")
                } else {
                    LabeledContent("City") {
                        Text(verbatim: DiscoverCityDisplay.localizedName(for: cityPreference.selectedCity))
                    }
                    .accessibilityIdentifier("settings-discover-city")
                }

                NavigationLink {
                    AppLanguageSettingsView()
                } label: {
                    preferenceLabel("App language", icon: "globe",
                        value: appLanguage.currentSelectionName, id: "settings-language")
                }
                .accessibilityIdentifier("settings-language")
                .accessibilityValue(appLanguage.currentSelectionName)

                Button {
                    guard !updatingNotifications, let notificationStatus else { return }
                    updatingNotifications = true
                    Task {
                        defer { updatingNotifications = false }
                        if notificationStatus == .notDetermined {
                            await PushRegistration.requestAndRegister(using: session)
                            await refreshNotificationStatus()
                        } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            if !(await UIApplication.shared.open(url)),
                               let fallback = URL(string: UIApplication.openSettingsURLString) {
                                openURL(fallback)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 12) {
                        if notificationSyncPending && !dynamicTypeSize.isAccessibilitySize {
                            Label {
                                VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                                    Text("Notifications")
                                        .accessibilityIdentifier("settings-notifications-title")
                                    Text(notificationStatusLabel)
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                        .accessibilityIdentifier("settings-notifications-value")
                                }
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                Image(systemName: "bell")
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            preferenceLabel("Notifications", icon: "bell",
                                value: notificationStatusLabel, id: "settings-notifications")
                        }
                        Image(systemName: notificationStatus == .notDetermined ? "chevron.right" : "arrow.up.forward.app")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    }
                }
                .accessibilityIdentifier("settings-notifications")
                .accessibilityValue(notificationStatusLabel)
                .disabled(notificationStatus == nil || updatingNotifications)
                if notificationStatus == .denied {
                    Group {
                        if #available(iOS 18, *) {
                            Text("To get reminders, open Settings → Apps → SideSeat → Notifications and turn on Allow Notifications.")
                        } else {
                            Text("To get reminders, open Settings → Notifications → SideSeat and turn on Allow Notifications.")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("settings-notification-help")
                }

                Button {
                    if let userID = session.currentUser?.id {
                        NotificationCenter.default.post(
                            name: .sideseatReplayProductTutorial,
                            object: nil,
                            userInfo: ["userID": userID]
                        )
                    }
                } label: {
                    Label("Replay app tutorial", systemImage: "sparkles")
                }
                .accessibilityIdentifier("settings-replay-tutorial")
            }

            Section("Privacy & Safety") {
                Button {
                    router.navigate(to: .blockedUsers)
                } label: {
                    Label("Blocked users", systemImage: "person.crop.circle.badge.xmark")
                }
                .accessibilityIdentifier("settings-blocked-users")
            }

            Section("Support") {
                Button {
                    router.navigate(to: .feedback)
                } label: {
                    Label("Send feedback", systemImage: "bubble.left.and.exclamationmark.bubble.right")
                }
                .accessibilityIdentifier("settings-feedback")

                if let supportURL {
                    Button {
                        openURL(supportURL)
                    } label: {
                        Label("Help center", systemImage: "questionmark.circle")
                    }
                    .accessibilityIdentifier("settings-support-web")
                }

            }

            Section("About") {
                Button {
                    showAppShare = true
                } label: {
                    Label("Share SideSeat", systemImage: "square.and.arrow.up")
                }
                .accessibilityIdentifier("settings-share-sideseat")

                LabeledContent("Version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0")
                LabeledContent("Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1")
                if let privacyURL {
                    Button {
                        openURL(privacyURL)
                    } label: {
                        Label("Privacy", systemImage: "hand.raised")
                    }
                    .accessibilityIdentifier("settings-privacy")
                }
                Text("SideSeat helps classmates coordinate plans around real schedules.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            Section("Account") {
                NavigationLink {
                    RecoveryEmailView().id(session.currentUser?.id)
                } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Recovery email")
                            if needsRecoveryEmail {
                                Text("No recovery email set.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    } icon: {
                        Image(systemName: "envelope.badge.shield.half.filled")
                    }
                }.accessibilityIdentifier("settings-recovery-email")

                Button("Delete account", role: .destructive) {
                    showDeleteAccount = true
                }
                .accessibilityIdentifier("settings-delete-account")

                Button("Log out", role: .destructive) {
                    if needsRecoveryEmail {
                        showLogoutWarning = true
                    } else {
                        logout(generation: session.authorizationGeneration)
                    }
                }
                .accessibilityIdentifier("settings-logout")
            }
        }
        .navigationDestination(isPresented: $showRecoveryEditor) {
            RecoveryEmailView().id(session.currentUser?.id)
        }
        .ssActionPrompt(
            isPresented: $showLogoutWarning,
            title: AppLocalization.string("No recovery email set."),
            message: AppLocalization.string("If you forget your password, you won’t be able to reset it by email. You can add a recovery email before logging out."),
            systemImage: "envelope.badge",
            accessibilityIdentifier: "settings-logout-warning"
        ) {
            let generation = session.authorizationGeneration
            return [
                SSActionPromptAction(id: "settings-add-recovery", title: AppLocalization.string("Add recovery email")) {
                    guard session.authorizationGeneration == generation else { return }
                    showRecoveryEditor = true
                },
                SSActionPromptAction(id: "settings-confirm-logout", title: AppLocalization.string("Log out anyway"), role: .destructive) {
                    logout(generation: generation)
                },
                SSActionPromptAction(id: "settings-cancel-logout", title: AppLocalization.string("Cancel"), role: .cancel) {}
            ]
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showDeleteAccount) {
            DeleteAccountSheet()
        }
        .sheet(isPresented: $showAppShare) {
            SideSeatAppSharePreview()
        }
        .task(id: scenePhase == .active ? session.authorizationGeneration : nil) {
            unboundGeneration = nil
            recoveryReminderEnd = nil
            showLogoutWarning = false
            guard scenePhase == .active, session.canMakeAuthenticatedRequests else { return }
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") { return }
            #endif
            let generation = session.authorizationGeneration
            guard let result: APIEnvelope<RecoveryEmailBinding> = try? await session.sendAuthorized("api/profile/recovery-email"),
                  !Task.isCancelled, generation == session.authorizationGeneration, result.data.email == nil else { return }
            unboundGeneration = generation
            recoveryReminderEnd = result.data.reminderEnd()
        }
        .task {
            await cityPreference.refreshConfig(using: session)
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await refreshNotificationStatus()
        }
        .accessibilityIdentifier("settings-root")
    }

    private func logout(generation: UInt64) {
        Task {
            guard generation == session.authorizationGeneration else { return }
            await session.logout()
        }
    }

    private func preferenceLabel(_ title: LocalizedStringKey, icon: String, value: String, id: String) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceXS))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Group {
                if dynamicTypeSize.isAccessibilitySize {
                    Text(title)
                } else {
                    Label(title, systemImage: icon)
                }
            }
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("\(id)-title")
            if !dynamicTypeSize.isAccessibilitySize { Spacer() }
            Text(value)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(id)-value")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func url(from raw: String?) -> URL? {
        guard let raw, let url = URL(string: raw), url.scheme == "https" else { return nil }
        return url
    }

    private var notificationSyncPending: Bool {
        guard let notificationStatus, !session.pushIsSynced else { return false }
        return [.authorized, .provisional, .ephemeral].contains(notificationStatus)
    }

    private var notificationStatusLabel: String {
        guard let notificationStatus else { return AppLocalization.string("Checking permission…") }
        switch notificationStatus {
        case .authorized, .provisional, .ephemeral:
            return notificationSyncPending ? AppLocalization.string("Allowed · sync pending") : AppLocalization.string("On")
        case .denied:
            return AppLocalization.string( "Off")
        case .notDetermined:
            return AppLocalization.string( "Set up")
        @unknown default:
            return AppLocalization.string( "Off")
        }
    }

    private func refreshNotificationStatus() async {
        notificationRead &+= 1
        let current = notificationRead
        let status = await UNUserNotificationCenter.current()
            .notificationSettings()
            .authorizationStatus
        guard !Task.isCancelled, current == notificationRead else { return }
        notificationStatus = status
    }
}

private struct AppLanguageSettingsView: View {
    @Environment(AppLanguageStore.self) private var appLanguage

    var body: some View {
        List {
            Section {
                languageRow(.system, title: nil, subtitle: "Use the language selected for your iPhone.")
                languageRow(.simplifiedChinese, title: AppLanguage.simplifiedChinese.nativeName)
                languageRow(.english, title: AppLanguage.english.nativeName)
                languageRow(.german, title: AppLanguage.german.nativeName)
            } footer: {
                Text("SideSeat changes language immediately. iOS permission prompts continue to use the iPhone language.")
            }
        }
        .navigationTitle(AppLocalization.string("App language"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("app-language-settings")
    }

    private func languageRow(
        _ language: AppLanguage,
        title: String?,
        subtitle: LocalizedStringKey? = nil
    ) -> some View {
        Button {
            appLanguage.select(language)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title ?? AppLocalization.string("Follow iPhone"))
                        .foregroundStyle(.primary)
                    if let subtitle {
                        Text(subtitle)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 12)
                if appLanguage.selection == language {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.utilityAction)
                }
            }
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("app-language-\(language.rawValue)")
        .accessibilityAddTraits(appLanguage.selection == language ? .isSelected : [])
    }
}

struct AppThemePicker: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Binding var selection: String

    var body: some View {
        let picker = Picker("App theme", selection: $selection) {
            Text("Follow iPhone").tag("system")
            Text("Light").tag("light")
            Text("Dark").tag("dark")
        }
        if dynamicTypeSize.isAccessibilitySize {
            picker.pickerStyle(.inline)
        } else {
            picker
        }
    }
}
