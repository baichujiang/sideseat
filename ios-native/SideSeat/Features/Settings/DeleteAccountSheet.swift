import SwiftUI
import StoreKit

struct DeleteAccountSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss

    @State private var managingSubscription = false
    @State private var understood = false
    @State private var confirmText = ""
    @State private var isDeleting = false
    @State private var issue: String?

    private var username: String {
        session.currentUser?.username ?? "username"
    }

    private var canSubmit: Bool {
        understood && confirmText == username && !isDeleting
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Your profile, courses, calendar, messages, and connections will be removed.")
                    Text("Group chats you created will be deleted for all members.")
                    Text("This cannot be undone.")
                }
                .font(.footnote)
                .foregroundStyle(.secondary)

                Section {
                    Text("Deleting your account does not cancel an Apple subscription. Cancel it separately to stop future charges.")
                    Text("Deleting this account removes its Plus access. You can’t restore that subscription on another SideSeat account.")
                    Button("Manage subscription") { managingSubscription = true }
                        .accessibilityIdentifier("delete-account-subscriptions")
                }

                Section {
                    Toggle("I understand this permanently deletes my account and data.", isOn: $understood)
                        .tint(SideSeatTheme.danger)
                        .accessibilityIdentifier("delete-account-understood")
                    TextField(AppLocalization.string( "Type \(username) to confirm"), text: $confirmText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("delete-account-confirm")
                }

                if isDeleting {
                    Section {
                        ProgressView("Deleting account…")
                            .accessibilityIdentifier("delete-account-progress")
                    }
                }
                if let issue {
                    Section {
                        Text(issue)
                            .font(.footnote)
                            .foregroundStyle(SideSeatTheme.danger)
                    }
                }
            }
            .disabled(isDeleting)
            .interactiveDismissDisabled(isDeleting)
            .manageSubscriptionsSheet(isPresented: $managingSubscription)
            .navigationTitle("Delete account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                        .disabled(isDeleting)
                        .accessibilityIdentifier("delete-account-cancel")
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button("Delete", role: .destructive) {
                        Task { await delete() }
                    }
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("delete-account-submit")
                }
            }
            .accessibilityIdentifier("delete-account-sheet")
        }
    }

    private func delete() async {
        guard canSubmit else { return }
        isDeleting = true
        issue = nil
        defer { isDeleting = false }
        if let failure = await session.deleteAccount(confirmUsername: confirmText) {
            issue = failure
            return
        }
        dismiss()
    }
}
