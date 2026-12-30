import SwiftUI

struct ProfileUsernameSheet: View {
    @Environment(\.dismiss) private var dismiss
    let profile: NativeCurrentProfile
    let onSave: (String) async -> String?

    @State private var username: String
    @State private var isSubmitting = false
    @State private var issue: String?

    init(profile: NativeCurrentProfile, onSave: @escaping (String) async -> String?) {
        self.profile = profile
        self.onSave = onSave
        _username = State(initialValue: profile.username)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Username", text: $username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                        .accessibilityIdentifier("profile-username-field")
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("2-32 letters, numbers, _ or -.")
                        Text("You can change your username up to 3 times every 7 days.")
                    }
                }

                if let nextAllowedAt = profile.usernameNextAllowedAt, !profile.canChangeUsernameNow {
                    Section {
                        Label(
                            AppLocalization.string(
                                "Available \(nextAllowedAt.formatted(.dateTime.year().month(.abbreviated).day().hour().minute().locale(AppLocalization.selectedLanguage.locale)))."
                            ),
                            systemImage: "clock"
                        )
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("profile-username-limit")
                    }
                } else {
                    Section {
                        Label(
                            AppLocalization.string(
                                "\(profile.usernameChangesRemaining) username changes remaining in this 7-day period."
                            ),
                            systemImage: "arrow.counterclockwise"
                        )
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("profile-username-allowance")
                    }
                }

                if let issue {
                    Section {
                        Text(issue)
                            .foregroundStyle(SideSeatTheme.danger)
                            .accessibilityIdentifier("profile-username-error")
                    }
                }
            }
            .navigationTitle("Username")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await save() }
                    } label: {
                        if isSubmitting {
                            ProgressView()
                                .ssNeutralProgressTint()
                        } else {
                            Text("Save")
                        }
                    }
                    .disabled(!canSave || isSubmitting || !profile.canChangeUsernameNow)
                    .ssConfirmationActionStyle()
                    .accessibilityIdentifier("profile-username-save")
                }
            }
        }
    }

    private var normalizedUsername: String {
        username.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var canSave: Bool {
        let value = normalizedUsername
        guard value != profile.username else { return false }
        guard (2...32).contains(value.count) else { return false }
        return value.range(of: #"^[a-z0-9_-]+$"#, options: .regularExpression) != nil &&
            !value.hasPrefix("guest_")
    }

    private func save() async {
        guard !isSubmitting else { return }
        isSubmitting = true
        defer { isSubmitting = false }
        issue = nil
        if let message = await onSave(normalizedUsername) {
            issue = message
        } else {
            dismiss()
        }
    }
}

struct ProfilePrivacySheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionStore.self) private var session
    let store: CurrentProfileStore
    @State private var login: PlanLogin
    @State private var original: ProfilePrivacyDraft
    @State private var draft: ProfilePrivacyDraft
    @State private var isSubmitting = false

    init(profile: NativeCurrentProfile, store: CurrentProfileStore, login: PlanLogin) {
        self.store = store
        _login = State(initialValue: login)
        let settings = ProfilePrivacyDraft(profile.privacy)
        _original = State(initialValue: settings)
        _draft = State(initialValue: settings)
    }

    private var requiresRefresh: Bool { store.privacyIssue == .refreshRequired }

    var body: some View {
        NavigationStack {
            ScrollViewReader { reader in
                Form {
                    if let issue = store.privacyIssue {
                        Section {
                            Label(issue.message, systemImage: issue == .review
                                  ? "info.circle.fill" : "exclamationmark.circle.fill")
                                .font(.footnote)
                                .foregroundStyle(issue == .review ? SideSeatTheme.statusWarningText : SideSeatTheme.statusDangerText)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("profile-privacy-error")
                                .id("profile-privacy-error")
                            if requiresRefresh {
                                Button(action: submit) {
                                    if isSubmitting { ProgressView() } else { Text("Try again") }
                                }
                                .accessibilityLabel("Try again")
                                .accessibilityIdentifier("profile-privacy-refresh")
                            }
                        }
                    }
                    if !requiresRefresh { settings }
                }
                .disabled(isSubmitting)
                .accessibilityIdentifier("profile-privacy")
                .onChange(of: store.privacyIssue) { _, issue in
                    if issue != nil { reader.scrollTo("profile-privacy-error", anchor: .top) }
                }
            }
            .navigationTitle("Privacy")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                        .disabled(isSubmitting)
                        .accessibilityIdentifier("profile-sheet-close")
                }.ssStandaloneAction()
                if !requiresRefresh {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(action: submit) {
                            if isSubmitting { ProgressView() } else { Text("Save") }
                        }
                        .accessibilityLabel("Save")
                        .disabled(draft == original || isSubmitting)
                        .ssConfirmationActionStyle()
                        .accessibilityIdentifier("profile-privacy-save")
                    }.ssStandaloneAction()
                }
            }
        }
        .interactiveDismissDisabled(isSubmitting)
        .onAppear { store.clearPrivacyIssue() }
        .onChange(of: PlanLogin(session)) { _, current in
            if current != login { dismiss() }
        }
        .onChange(of: draft) { _, updated in
            if updated != original { store.clearPrivacyIssue() }
        }
        .onChange(of: requiresRefresh) { wasBlocked, blocked in
            if wasBlocked && !blocked { showCurrentSettings() }
        }
    }

    @ViewBuilder
    private var settings: some View {
        Section("Profile visibility") {
            ProfileEditToggleRow(
                title: AppLocalization.string("Include me in Together suggestions"),
                subtitle: AppLocalization.string("Matches can include students at other schools. Turning this off pauses new matches and browsing. Existing conversations remain available."),
                isOn: $draft.isDiscoverable,
                accessibilityID: "profile-privacy-discover"
            )
            ProfileEditToggleRow(
                title: AppLocalization.string("Show my profile to course members"),
                subtitle: AppLocalization.string("This only changes the member list. Your course messages stay visible and matching stays the same."),
                isOn: $draft.isVisibleToCourseMembers,
                accessibilityID: "profile-privacy-course-members"
            )
        }

        Section("Contact sharing") {
            ProfileEditToggleRow(
                title: AppLocalization.string("Allow contact exchange"),
                subtitle: AppLocalization.string("Handles stay private until you exchange them with a connection."),
                isOn: $draft.allowsContactExchange,
                accessibilityID: "profile-privacy-contact-exchange"
            )
        }
    }

    private func showCurrentSettings() {
        guard login == PlanLogin(session), let profile = store.profile else { return }
        original = ProfilePrivacyDraft(profile.privacy)
        draft = original
    }

    private func submit() {
        let checking = requiresRefresh
        let request = draft.changes(from: original)
        guard !isSubmitting, login == PlanLogin(session), checking || request != nil else { return }
        isSubmitting = true
        Task {
            defer { isSubmitting = false }
            guard login == PlanLogin(session) else { return }
            let saved: Bool
            if checking {
                saved = await store.retryPrivacyRead(using: session)
            } else if let request {
                saved = await store.save(request, using: session)
            } else { return }
            guard login == PlanLogin(session) else { return }
            if saved {
                dismiss()
            } else if store.privacyIssue == .review {
                showCurrentSettings()
            }
        }
    }
}


private struct ProfileToggleSummary: View {
    let title: String
    let value: Bool
    let systemImage: String

    var body: some View {
        HStack {
            Label(title, systemImage: systemImage)
            Spacer()
            Text(value ? AppLocalization.string( "On") : AppLocalization.string( "Off"))
                .foregroundStyle(value ? SideSeatTheme.success : SideSeatTheme.textSecondary)
        }
    }
}
