import SwiftUI

struct ForgotPasswordSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var onReset: (String, String) -> Void

    @State private var step: Step = .email
    @State private var email = ""
    @State private var code = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var isPasswordVisible = false
    @State private var issue: String?
    @State private var statusMessage: String?
    @State private var isWorking = false
    @State private var resendSecondsRemaining = 0
    @State private var resendTickTask: Task<Void, Never>?
    @FocusState private var focusedField: Field?

    init(initialEmail: String = "", onReset: @escaping (String, String) -> Void) {
        self.onReset = onReset
        _email = State(initialValue: AuthFieldValidation.emailIssue(initialEmail) == nil
            ? initialEmail.trimmingCharacters(in: .whitespacesAndNewlines) : "")
    }

    private enum Step {
        case email
        case reset
    }

    private enum Field {
        case email
        case code
        case password
        case confirm
    }

    var body: some View {
        NavigationStack {
            SSScreen(surface: .brand) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(stepTitle)
                            .font(SideSeatTheme.Text.title)
                        Text(stepSubtitle)
                            .font(.subheadline)
                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)

                        switch step {
                        case .email:
                            emailStep
                        case .reset:
                            resetStep
                            Button("Change email address") {
                                resendTickTask?.cancel()
                                resendSecondsRemaining = 0
                                code = ""
                                password = ""
                                confirmPassword = ""
                                statusMessage = nil
                                issue = nil
                                step = .email
                                focusedField = .email
                            }.accessibilityIdentifier("forgot-edit-email")
                        }
                        Link("No recovery email or lost access? Get help",
                             destination: AppLocalization.localizedSupportURL(URL(string: "https://www.sideseat.de/support")!))
                            .accessibilityIdentifier("forgot-recovery-help")
                    }
                    .padding(22)
                    .padding(.top, SideSeatTheme.spaceSM)
                    .animation(.easeInOut(duration: 0.22), value: step)
                }
                .disabled(isWorking)
                .scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("forgot-form")
            }
            .interactiveDismissDisabled(isWorking)
            .navigationTitle(AppLocalization.string( "Reset password"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(AppLocalization.string( "Cancel")) { dismiss() }.disabled(isWorking)
                        .accessibilityIdentifier("forgot-cancel")
                }
            }
            .onAppear {
                if email.isEmpty && !dynamicTypeSize.isAccessibilitySize { focusedField = .email }
            }
            .onDisappear { resendTickTask?.cancel() }
        }
    }

    private var stepTitle: String {
        switch step {
        case .email:
            AppLocalization.string( "Forgot your password?")
        case .reset:
            AppLocalization.string( "Enter the code")
        }
    }

    private var stepSubtitle: String {
        switch step {
        case .email:
            AppLocalization.string("Enter your verified recovery email. A school email alone won’t work.")
        case .reset:
            AppLocalization.string( "Check your inbox, then choose a new password.")
        }
    }

    private var emailStep: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
            SSTextField(
                title: AppLocalization.string( "Email"),
                text: $email,
                contentType: .emailAddress,
                keyboard: .emailAddress,
                submitLabel: .go,
                accessibilityID: "forgot-email"
            )
            .focused($focusedField, equals: .email)
            .onSubmit(sendCode)

            feedbackBlock

            SSPrimaryButton(
                title: AppLocalization.string( "Send code"),
                isLoading: isWorking,
                fill: .brand,
                accessibilityID: "forgot-send-code",
                action: sendCode
            )
            .disabled(!canSendCode || isWorking)
        }
    }

    private var resetStep: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
            SSTextField(
                title: AppLocalization.string( "Verification code"),
                text: $code,
                contentType: .oneTimeCode,
                keyboard: .numberPad,
                submitLabel: .next,
                accessibilityID: "forgot-code"
            )
            .focused($focusedField, equals: .code)

            SSSecureField(
                title: AppLocalization.string( "New password"),
                text: $password,
                isVisible: $isPasswordVisible,
                contentType: .newPassword,
                submitLabel: .next,
                isFocused: focusBinding(for: .password),
                accessibilityID: "forgot-password",
                onSubmit: { focusedField = .confirm }
            )
            .focused($focusedField, equals: .password)

            Text(AppLocalization.string("Password must be at least 8 characters."))
                .font(.footnote)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)

            SSSecureField(
                title: AppLocalization.string( "Confirm new password"),
                text: $confirmPassword,
                isVisible: $isPasswordVisible,
                contentType: .newPassword,
                submitLabel: .go,
                isFocused: focusBinding(for: .confirm),
                accessibilityID: "forgot-confirm-password",
                onSubmit: resetPassword
            )
            .focused($focusedField, equals: .confirm)

            feedbackBlock

            SSPrimaryButton(
                title: AppLocalization.string( "Reset & log in"),
                isLoading: isWorking || session.isWorking,
                fill: .brand,
                accessibilityID: "forgot-reset-submit",
                action: resetPassword
            )
            .disabled(!canReset || isWorking || session.isWorking)

            Button(action: resendCode) {
                if resendSecondsRemaining > 0 {
                    Text(AppLocalization.string( "Resend code in \(resendSecondsRemaining)s"))
                } else {
                    Text(AppLocalization.string( "Resend code"))
                        .fontWeight(.medium)
                }
            }
            .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
            .foregroundStyle(
                resendSecondsRemaining > 0 ? SideSeatTheme.textSecondary : SideSeatTheme.textPrimary
            )
            .disabled(resendSecondsRemaining > 0 || isWorking)
            .frame(maxWidth: .infinity)
            .accessibilityIdentifier("forgot-resend-code")
        }
    }

    @ViewBuilder
    private var feedbackBlock: some View {
        if let issue {
            SSFieldMessage(text: issue, accessibilityID: "forgot-error")
        } else if let statusMessage {
            SSFieldMessage(text: statusMessage, kind: .success, accessibilityID: "forgot-status")
        }
    }

    private var canSendCode: Bool {
        AuthFieldValidation.emailIssue(email) == nil
    }

    private var canReset: Bool {
        AuthFieldValidation.otpIssue(code) == nil
            && AuthFieldValidation.passwordIssue(password) == nil
            && password == confirmPassword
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

    private func sendCode() {
        issue = nil
        statusMessage = nil
        if let emailIssue = AuthFieldValidation.emailIssue(email) {
            issue = emailIssue
            return
        }
        isWorking = true
        Task {
            if let error = await session.sendPasswordResetOTP(email: email) {
                issue = error
                isWorking = false
                return
            }
            statusMessage = AppLocalization.string("If this is your verified recovery address, check your inbox for a code.")
            step = .reset
            startResendCooldown()
            focusedField = .code
            isWorking = false
        }
    }

    private func resendCode() {
        guard resendSecondsRemaining == 0 else { return }
        issue = nil
        statusMessage = nil
        isWorking = true
        Task {
            if let error = await session.sendPasswordResetOTP(email: email) {
                issue = error
                isWorking = false
                return
            }
            statusMessage = AppLocalization.string("If this is your verified recovery address, check your inbox for a code.")
            startResendCooldown()
            isWorking = false
        }
    }

    private func resetPassword() {
        issue = nil
        statusMessage = nil
        if let otpIssue = AuthFieldValidation.otpIssue(code) {
            issue = otpIssue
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
            let normalizedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if let error = await session.resetPassword(
                email: normalizedEmail,
                code: code,
                password: password,
                confirmPassword: confirmPassword,
                retryLogin: { identifier in
                    onReset(identifier, password)
                    dismiss()
                }
            ) {
                issue = error
                isWorking = false
                return
            }
            onReset(session.currentUser?.username ?? normalizedEmail, password)
            isWorking = false
            dismiss()
        }
    }

    private func startResendCooldown(seconds: Int = 60) {
        resendTickTask?.cancel()
        resendSecondsRemaining = seconds
        resendTickTask = Task { @MainActor in
            while resendSecondsRemaining > 0 {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                resendSecondsRemaining -= 1
            }
        }
    }
}

struct RecoveryEmailBinding: Decodable, Sendable {
    let email: String?
    let transitionEndsAt: Date?
    private enum CodingKeys: String, CodingKey { case email, transitionEndsAt }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        // Only an explicit null confirms there is no recovery address.
        email = try fields.decode(String?.self, forKey: .email)
        if let email, email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw DecodingError.dataCorruptedError(forKey: .email, in: fields, debugDescription: "Empty recovery address")
        }
        if email == nil, let stamp = try? fields.decode(String.self, forKey: .transitionEndsAt) {
            transitionEndsAt = try? Date(stamp, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        } else {
            transitionEndsAt = nil
        }
    }

    func reminderEnd(at now: Date = Date()) -> Date? {
        guard let transitionEndsAt, transitionEndsAt > now else { return nil }
        return transitionEndsAt
    }
}

struct RecoveryTransitionDetails: View {
    let end: Date
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Keep access to your account").font(.headline)
            Text("Your school email is not automatically used for recovery. To reset a forgotten password by email, verify an address you can keep using.")
            Text(String(format: AppLocalization.string("This reminder ends on %@. You can still sign in and add an address afterwards."),
                        end.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened)
                            .locale(AppLocalization.selectedLanguage.locale))))
                .font(.footnote).foregroundStyle(.secondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("recovery-transition-details")
    }
}

struct RecoveryEmailView: View {
    @Environment(SessionStore.self) private var session
    @State private var existing: String?
    @State private var reminderEnd: Date?
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var sent = false
    @State private var busy = false
    @State private var loaded = false
    @State private var issue: String?
    private let path = "api/profile/recovery-email"

    private struct SendCode: Encodable, Sendable { let email: String; let currentPassword: String }
    private struct CheckCode: Encodable, Sendable { let email: String; let code: String }

    var body: some View {
        Form {
            Section {
                if let reminderEnd, reminderEnd > Date.now {
                    RecoveryTransitionDetails(end: reminderEnd)
                }
                if let existing {
                    LabeledContent("Verified recovery email", value: existing)
                        .accessibilityIdentifier("recovery-confirmed")
                } else if loaded {
                    Text("No recovery email set.")
                }
            } footer: {
                Text("Optional. Use an address you can keep after graduation. This does not change sign-in or school verification.")
            }
            if loaded {
                Section {
                    TextField("Recovery email", text: $email)
                        .keyboardType(.emailAddress).textContentType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(sent)
                        .accessibilityIdentifier("recovery-email")
                    if sent {
                        TextField("Verification code", text: $code)
                            .keyboardType(.numberPad).textContentType(.oneTimeCode)
                            .accessibilityIdentifier("recovery-code")
                        Button("Verify recovery email") { Task { await perform(.patch) } }
                            .disabled(AuthFieldValidation.otpIssue(code) != nil)
                        Button("Edit address or request another code") {
                            code = ""
                            sent = false
                            issue = nil
                        }
                    } else {
                        SecureField("Current password", text: $password)
                            .textContentType(.password)
                            .accessibilityIdentifier("recovery-password")
                        Button("Send code") { Task { await perform(.post) } }
                            .disabled(password.isEmpty || AuthFieldValidation.emailIssue(email) != nil)
                    }
                } footer: {
                    Text("The new address is used only after verification.")
                }
                if existing == nil {
                    Section {
                        Text("If you no longer know your password, keep your current session open and contact support. Support cannot reset your password without proof of ownership.")
                            .font(.footnote).fixedSize(horizontal: false, vertical: true)
                        Link("No recovery email or lost access? Get help",
                             destination: AppLocalization.localizedSupportURL(URL(string: "https://www.sideseat.de/support")!))
                            .accessibilityIdentifier("recovery-transition-help")
                    }
                }
            }
            if busy { ProgressView() }
            if let issue {
                Text(issue).foregroundStyle(SideSeatTheme.danger)
                if !loaded { Button("Try again") { Task { await perform(.get) } } }
            }
        }
        .navigationTitle("Recovery email")
        .navigationBarTitleDisplayMode(.inline)
        .disabled(busy)
        .task { if !loaded { await perform(.get) } }
    }

    private func perform(_ method: HTTPMethod) async {
        guard !busy else { return }
        let epoch = session.authorizationGeneration
        busy = true
        issue = nil
        defer { busy = false }
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        do {
            if method == .post {
                let sentCode: APIEnvelope<ForgotPasswordSendOtpData> = try await session.sendAuthorized(
                    path, method: method, body: SendCode(email: address, currentPassword: password))
                guard epoch == session.authorizationGeneration else { return }
                password = ""
                sent = sentCode.data.sent
                return
            }
            let check = method == .patch ? CheckCode(email: address, code: code) : nil
            let result: APIEnvelope<RecoveryEmailBinding> = try await session.sendAuthorized(path, method: method, body: check)
            guard epoch == session.authorizationGeneration else { return }
            loaded = true
            existing = result.data.email
            reminderEnd = result.data.reminderEnd()
            sent = false
            email = ""
            code = ""
        } catch {
            guard epoch == session.authorizationGeneration else { return }
            switch (error as? APIClientError)?.statusCode {
            case 403: issue = AppLocalization.string("Check your current password.")
            case 400: issue = AppLocalization.string("Invalid or expired code. Request another code.")
            case 409: issue = AppLocalization.string("This address is unavailable. Try another email.")
            case 429: issue = AppLocalization.string("Too many attempts. Try again later.")
            default: issue = AppLocalization.string("Couldn’t update recovery details. Check your connection and try again.")
            }
        }
    }
}
