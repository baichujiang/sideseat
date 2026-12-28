import SwiftUI

struct SignupSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var onSignedUp: (String, String) -> Void

    @State private var displayName = ""
    @State private var username = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var school = "TUM"
    @State private var studentStatus = "CURRENT_STUDENT"
    @State private var degreeLevel = "BACHELOR"
    @State private var semester = 1
    @State private var graduationYear = Calendar.current.component(.year, from: Date())
    @State private var isPasswordVisible = false
    @State private var isConfirmPasswordVisible = false
    @State private var issue: String?
    @State private var isWorking = false
    @State private var usernameStatus: UsernameStatus = .idle
    @State private var usernameCheck: Task<Void, Never>?
    @FocusState private var focusedField: Field?

    private enum UsernameStatus {
        case idle, checking, available, taken, failed
        case invalid(String)

        var blocksSubmission: Bool {
            switch self {
            case .available, .failed: false
            default: true
            }
        }
    }

    private enum Field {
        case displayName
        case username
        case password
        case confirm
    }

    var body: some View {
        NavigationStack {
            SSScreen(surface: .brand) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(AppLocalization.string( "Create your SideSeat"))
                            .font(SideSeatTheme.Text.title)
                        Text(AppLocalization.string( "Create your account and add the school identity shown on your posts."))
                            .font(.subheadline)
                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)

                        SSTextField(
                            title: AppLocalization.string( "Nickname"),
                            text: $displayName,
                            contentType: .nickname,
                            submitLabel: .next,
                            accessibilityID: "signup-display-name"
                        )
                        .focused($focusedField, equals: .displayName)
                        .onSubmit { focusedField = .username }

                        SSTextField(
                            title: AppLocalization.string( "Username"),
                            text: $username,
                            contentType: .username,
                            submitLabel: .next,
                            accessibilityID: "signup-username"
                        )
                        .focused($focusedField, equals: .username)
                        .onSubmit { focusedField = .password }

                        usernameFeedback

                        SSSecureField(
                            title: AppLocalization.string( "Password"),
                            text: $password,
                            isVisible: $isPasswordVisible,
                            contentType: .newPassword,
                            submitLabel: .next,
                            isFocused: focusBinding(for: .password),
                            accessibilityID: "signup-password",
                            onSubmit: { focusedField = .confirm }
                        )
                        .focused($focusedField, equals: .password)

                        Text(AppLocalization.string("Password must be at least 8 characters."))
                            .font(.footnote)
                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("signup-password-guidance")

                        SSSecureField(
                            title: AppLocalization.string( "Confirm password"),
                            text: $confirmPassword,
                            isVisible: $isConfirmPasswordVisible,
                            contentType: .newPassword,
                            submitLabel: .go,
                            isFocused: focusBinding(for: .confirm),
                            accessibilityID: "signup-confirm-password",
                            onSubmit: submit
                        )
                        .focused($focusedField, equals: .confirm)

                        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
                            Group {
                                if dynamicTypeSize.isAccessibilitySize {
                                    Text(AppLocalization.string("School identity"))
                                } else {
                                    Label(AppLocalization.string("School identity"), systemImage: "graduationcap.fill")
                                }
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)

                            Picker(AppLocalization.string( "School"), selection: $school) {
                                Text("TUM").tag("TUM")
                                Text("LMU").tag("LMU")
                            }
                            .pickerStyle(.segmented)
                            .accessibilityIdentifier("signup-school")

                            Picker(AppLocalization.string( "Student status"), selection: $studentStatus) {
                                Text("Current student").tag("CURRENT_STUDENT")
                                Text("Exchange student").tag("EXCHANGE_STUDENT")
                                Text("Alumni").tag("ALUMNI")
                            }
                            .pickerStyle(.menu)
                            .accessibilityIdentifier("signup-student-status")

                            if dynamicTypeSize.isAccessibilitySize {
                                degreePicker.pickerStyle(.menu)
                            } else {
                                degreePicker.pickerStyle(.segmented)
                            }

                            if studentStatus == "ALUMNI" {
                                Stepper(
                                    AppLocalization.string( "Graduation year: \(graduationYear)"),
                                    value: $graduationYear,
                                    in: (Calendar.current.component(.year, from: Date()) - 80)...(Calendar.current.component(.year, from: Date()) + 1)
                                )
                                .accessibilityIdentifier("signup-graduation-year")
                            } else {
                                Stepper(
                                    AppLocalization.string( "Current semester: \(semester)"),
                                    value: $semester,
                                    in: 1...20
                                )
                                .accessibilityIdentifier("signup-semester")
                            }

                            Text(AppLocalization.string( "Verify this school later with an official school email or manual review."))
                                .font(.caption)
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        }
                        .padding(SideSeatTheme.spaceLG)
                        .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))

                        if let issue {
                            SSFieldMessage(text: issue, accessibilityID: "signup-error")
                        }

                    }
                    .padding(22)
                    .padding(.top, SideSeatTheme.spaceSM)
                }
                .disabled(isWorking)
                .scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("signup-form")
            }
            .interactiveDismissDisabled(isWorking)
            .navigationTitle(AppLocalization.string(dynamicTypeSize.isAccessibilitySize ? "Account" : "Sign up"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(AppLocalization.string( "Cancel")) { dismiss() }.disabled(isWorking)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: submit) {
                        if isWorking || session.isWorking {
                            ProgressView()
                        } else {
                            Text(AppLocalization.string("auth.signup.action"))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(!canSubmit || isWorking || session.isWorking)
                    .ssConfirmationActionStyle()
                    .accessibilityLabel(AppLocalization.string("Create account"))
                    .accessibilityIdentifier("signup-submit")
                }
            }
            .onAppear {
                if !dynamicTypeSize.isAccessibilitySize { focusedField = .displayName }
            }
            .onChange(of: username) { _, _ in
                issue = nil
                checkUsername(debounce: true)
            }
            .onChange(of: focusedField) { old, new in
                if old == .username && new != .username {
                    switch usernameStatus {
                    case .checking, .failed: checkUsername(debounce: false)
                    default: break
                    }
                }
            }
            .onDisappear { usernameCheck?.cancel() }
        }
    }

    @ViewBuilder
    private var usernameFeedback: some View {
        switch usernameStatus {
        case .idle: EmptyView()
        case .checking:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(AppLocalization.string("Checking username…"))
            }
            .font(.footnote)
            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("signup-username-status")
        case .available:
            SSFieldMessage(text: AppLocalization.string("This username is available."), kind: .success, accessibilityID: "signup-username-status")
        case .taken:
            SSFieldMessage(text: AppLocalization.string("That username is already taken."), accessibilityID: "signup-username-status")
        case .invalid(let message):
            SSFieldMessage(text: message, accessibilityID: "signup-username-status")
        case .failed:
            Text(AppLocalization.string("Couldn’t check right now. Continue to verify when creating your account."))
                .font(.footnote)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .accessibilityIdentifier("signup-username-status")
        }
    }

    private func checkUsername(debounce: Bool) {
        usernameCheck?.cancel()
        let normalized = AuthFieldValidation.normalizeUsername(username)
        guard !normalized.isEmpty else { usernameStatus = .idle; return }
        if let message = AuthFieldValidation.usernameIssue(normalized) {
            usernameStatus = .invalid(message)
            return
        }
        usernameStatus = .checking
        usernameCheck = Task {
            do {
                if debounce { try await Task.sleep(for: .milliseconds(400)) }
                let available = try await session.isUsernameAvailable(normalized)
                guard !Task.isCancelled, normalized == AuthFieldValidation.normalizeUsername(username) else { return }
                usernameStatus = available ? .available : .taken
            } catch {
                guard !Task.isCancelled, normalized == AuthFieldValidation.normalizeUsername(username) else { return }
                usernameStatus = .failed
            }
        }
    }

    private var degreePicker: some View {
        Picker(AppLocalization.string("Degree"), selection: $degreeLevel) {
            Text("Bachelor").tag("BACHELOR")
            Text("Master").tag("MASTER")
            Text("Other").tag("OTHER")
        }
        .accessibilityIdentifier("signup-degree-level")
    }

    private var canSubmit: Bool {
        displayName.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2
            && !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && password.count >= 8
            && password == confirmPassword
            && !usernameStatus.blocksSubmission
    }

    private func focusBinding(for field: Field) -> Binding<Bool> {
        Binding(
            get: { focusedField == field },
            set: { isFocused in
                if isFocused {
                    focusedField = field
                } else if focusedField == field {
                    focusedField = nil
                }
            }
        )
    }

    private func submit() {
        guard !isWorking, !session.isWorking, !usernameStatus.blocksSubmission else { return }
        issue = nil
        let trimmedDisplayName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (2...32).contains(trimmedDisplayName.count) else {
            issue = AppLocalization.string( "Nickname must be 2–32 characters.")
            return
        }
        if let usernameIssue = AuthFieldValidation.usernameIssue(username) {
            issue = usernameIssue
            return
        }
        if let passwordIssue = AuthFieldValidation.passwordIssue(password) {
            issue = passwordIssue
            return
        }
        if password != confirmPassword {
            issue = AppLocalization.string( "Passwords do not match.")
            return
        }

        isWorking = true
        Task {
            let normalized = AuthFieldValidation.normalizeUsername(username)
            if let error = await session.signup(
                displayName: trimmedDisplayName,
                username: normalized,
                password: password,
                school: school,
                studentStatus: studentStatus,
                degreeLevel: degreeLevel,
                semester: studentStatus == "ALUMNI" ? nil : semester,
                graduationYear: studentStatus == "ALUMNI" ? graduationYear : nil,
                retryLogin: { identifier in
                    onSignedUp(identifier, password)
                    dismiss()
                }
            ) {
                issue = error
                isWorking = false
                return
            }
            onSignedUp(normalized, password)
            isWorking = false
            dismiss()
        }
    }
}
