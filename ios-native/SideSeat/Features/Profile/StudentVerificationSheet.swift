import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct SchoolIdentityBadge: View {
    let school: String?
    let verifiedStudent: Bool
    let status: String
    var compact = false

    private var tone: StudentIdentityTone {
        StudentIdentityDisplay.tone(verifiedStudent: verifiedStudent, status: status)
    }

    private var foreground: Color {
        tone.foreground
    }

    private var fill: Color {
        tone.fill
    }

    private var isVerified: Bool {
        tone == .verified
    }

    var body: some View {
        HStack(spacing: compact ? 5 : 6) {
            if isVerified {
                VerifiedSchoolMark(school: school, compact: compact, bordered: false)
                Text("Verified")
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("school-identity-badge-text")
            } else {
                Image(systemName: StudentIdentityDisplay.systemImage(verifiedStudent: verifiedStudent, status: status))
                    .imageScale(.small)
                Text(StudentIdentityDisplay.label(school: school, verifiedStudent: verifiedStudent, status: status))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("school-identity-badge-text")
            }
        }
        .font(compact ? .caption2.weight(.semibold) : .caption.weight(.semibold))
        .foregroundStyle(foreground)
        .padding(.leading, isVerified ? (compact ? 4 : 5) : (compact ? 7 : 9))
        .padding(.trailing, compact ? 7 : 9)
        .padding(.vertical, compact ? 3 : 5)
        .background(fill, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            StudentIdentityDisplay.label(school: school, verifiedStudent: verifiedStudent, status: status)
        )
        .accessibilityIdentifier("school-identity-badge")
    }
}
extension StudentIdentityTone {
    var foreground: Color {
        switch self {
        case .verified: SideSeatTheme.verifiedSeal
        case .pending: SideSeatTheme.statusWarningText
        case .rejected: SideSeatTheme.statusDangerText
        case .neutral: SideSeatTheme.textSecondaryStrong
        }
    }

    var fill: Color {
        switch self {
        case .verified: SideSeatTheme.verifiedSeal.opacity(0.12)
        case .pending: SideSeatTheme.warning.opacity(0.14)
        case .rejected: SideSeatTheme.danger.opacity(0.12)
        case .neutral: SideSeatTheme.fillTertiary
        }
    }
}

struct VerifiedSchoolMark: View {
    let school: String?
    var compact = true
    var bordered = true
    var accessibilityID: String? = nil

    private var code: String {
        StudentIdentityDisplay.schoolCode(school)
    }

    private var brandColor: Color {
        switch code {
        case "TUM": SideSeatTheme.SchoolBrand.tum
        case "LMU": SideSeatTheme.SchoolBrand.lmu
        default: SideSeatTheme.verifiedSeal
        }
    }

    private var logoImage: UIImage? {
        UIImage(named: StudentIdentityDisplay.logoAssetName(school))
    }

    private var markHeight: CGFloat {
        bordered ? (compact ? 12 : 16) : (compact ? 16 : 20)
    }

    private var badgeHeight: CGFloat {
        compact ? 20 : 26
    }

    private var badgeCornerRadius: CGFloat {
        compact ? 3 : 4
    }

    private var logoWidth: CGFloat {
        guard let logoImage, logoImage.size.height > 0 else {
            return compact ? 27 : 34
        }
        let aspectRatio = min(max(logoImage.size.width / logoImage.size.height, 1), 3)
        return min(markHeight * aspectRatio, compact ? 36 : 54)
    }

    var body: some View {
        Group {
            if let logoImage {
                Image(uiImage: logoImage)
                    .resizable()
                    .scaledToFit()
                    .frame(width: logoWidth, height: markHeight)
            } else {
                Text(code)
                    .font(.system(size: compact ? 8 : 10, weight: .bold))
                    .foregroundStyle(brandColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .frame(width: logoWidth, height: markHeight)
                    .accessibilityIdentifier("school-brand-mark-visual")
            }
        }
        .padding(.horizontal, bordered ? (compact ? 5 : 7) : 0)
        .frame(height: bordered ? badgeHeight : markHeight)
        .background {
            if bordered {
                RoundedRectangle(cornerRadius: badgeCornerRadius, style: .continuous)
                    .fill(brandColor.opacity(0.09))
            }
        }
        .overlay {
            if bordered {
                RoundedRectangle(cornerRadius: badgeCornerRadius, style: .continuous)
                    .strokeBorder(brandColor.opacity(0.48), lineWidth: 1)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            StudentIdentityDisplay.label(school: school, verifiedStudent: true, status: "VERIFIED")
        )
        .ssAccessibilityIdentifier(accessibilityID)
    }
}

struct StudentVerificationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let profile: NativeCurrentProfile
    let onRequest: (String) async -> NativeStudentVerificationResult?
    let onManualReview: (NativeStudentProofDraft, String) async -> NativeStudentVerificationResult?
    let onRefresh: () async -> Void

    @State private var email: String
    @State private var result: NativeStudentVerificationResult?
    @State private var issue: String?
    @State private var isSubmitting = false
    @State private var isSubmittingProof = false
    @State private var isOpeningVerification = false
    @State private var isChoosingProof = false
    @State private var showsManualReview: Bool
    @State private var proof: NativeStudentProofDraft?
    @FocusState private var isEmailFocused: Bool

    init(
        profile: NativeCurrentProfile,
        onRequest: @escaping (String) async -> NativeStudentVerificationResult?,
        onManualReview: @escaping (NativeStudentProofDraft, String) async -> NativeStudentVerificationResult?,
        onRefresh: @escaping () async -> Void
    ) {
        self.profile = profile
        self.onRequest = onRequest
        self.onManualReview = onManualReview
        self.onRefresh = onRefresh
        _email = State(initialValue: "")
        _showsManualReview = State(
            initialValue: ["MANUAL_REVIEW_REQUIRED", "REJECTED"]
                .contains(profile.studentVerificationStatus.uppercased())
        )
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("School", value: profile.schoolSummary.schoolShort)
                    SchoolIdentityBadge(
                        school: profile.school,
                        verifiedStudent: displayedVerifiedStudent,
                        status: displayedVerificationStatus
                    )
                    .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                } header: {
                    Text("Current identity")
                } footer: {
                    Text("Complete your school and language details and verify your school identity to use Together recommendations.")
                }

                if displayedVerifiedStudent {
                    Section {
                        Label("School identity verified", systemImage: "checkmark.seal.fill")
                            .foregroundStyle(SideSeatTheme.success)
                    } footer: {
                        Text("Your school badge stays verified. You do not need to verify again.")
                    }
                } else {
                    Section {
                        TextField("you@school.edu", text: $email)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.emailAddress)
                            .autocorrectionDisabled()
                            .focused($isEmailFocused)
                            .accessibilityIdentifier("student-verification-email")
                    } header: {
                        Text("School email")
                    } footer: {
                        Text("School email is the fastest option. Open the verification link from that inbox within 48 hours.")
                    }

                    if showsManualReview {
                        Section {
                            Button {
                                isChoosingProof = true
                            } label: {
                                Label(proof == nil ? "Choose document" : "Choose another document", systemImage: "doc.badge.plus")
                            }
                            .accessibilityIdentifier("student-verification-manual-review")

                            if let proof {
                                LabeledContent("Selected file", value: proof.fileName)
                                Button {
                                    Task { await submitProof() }
                                } label: {
                                    if isSubmittingProof {
                                        ProgressView()
                                            .ssNeutralProgressTint()
                                    } else {
                                        Label("Submit for review", systemImage: "paperplane.fill")
                                    }
                                }
                                .disabled(isSubmittingProof)
                                .accessibilityIdentifier("student-verification-submit-proof")
                            }

                            Button("Use school email instead") {
                                proof = nil
                                showsManualReview = false
                            }
                        } header: {
                            Text("Document review")
                        } footer: {
                            Text(manualReviewFooter)
                        }
                    } else {
                        Section {
                            Button {
                                showsManualReview = true
                            } label: {
                                Label("Can't use your school email?", systemImage: "doc.text.magnifyingglass")
                            }
                        } footer: {
                            Text("Document review is a fallback for students and alumni who cannot use a school inbox.")
                        }
                    }

                    if let result {
                        Section("Next step") {
                            HStack(alignment: .top, spacing: SideSeatTheme.spaceMD) {
                                Image(systemName: deliveryIcon(for: result))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(deliveryColor(for: result))
                                    .frame(width: 34, height: 34)
                                    .background(
                                        deliveryColor(for: result).opacity(0.12),
                                        in: Circle()
                                    )

                                VStack(alignment: .leading, spacing: 4) {
                                    Text(
                                        verificationResultTitle(for: result)
                                    )
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(SideSeatTheme.textPrimary)

                                    Text(result.message)
                                        .font(.footnote)
                                        .foregroundStyle(SideSeatTheme.textSecondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .padding(.vertical, 4)
                            .accessibilityIdentifier("student-verification-delivery-status")

                            if let verifyUrl = result.verifyUrl, let url = URL(string: verifyUrl) {
                                Button {
                                    Task { await verifyUsingLink(url) }
                                } label: {
                                    if isOpeningVerification {
                                        ProgressView()
                                            .ssNeutralProgressTint()
                                    } else {
                                        Label(verificationLinkTitle(for: result), systemImage: "checkmark.seal")
                                    }
                                }
                                .disabled(isOpeningVerification)
                                .accessibilityIdentifier("student-verification-open-link")
                            }
                        }
                    }
                }

                if let issue {
                    Section {
                        Text(issue)
                            .foregroundStyle(SideSeatTheme.danger)
                            .accessibilityIdentifier("student-verification-error")
                    }
                }
            }
            .navigationTitle("School verification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
            }
            .fileImporter(
                isPresented: $isChoosingProof,
                allowedContentTypes: [.pdf, .image],
                allowsMultipleSelection: false
            ) { selection in
                prepareProof(selection)
            }
            .onChange(of: email) { oldValue, newValue in
                guard oldValue != newValue, result != nil else { return }
                result = nil
                issue = nil
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !displayedVerifiedStudent {
                    VStack(spacing: 0) {
                        Divider()
                        if verificationRequestCompleted, let result {
                            HStack(spacing: SideSeatTheme.spaceSM) {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.body.weight(.semibold))
                                Text(verificationCompletionTitle(for: result))
                                    .font(.body.weight(.semibold))
                            }
                            .foregroundStyle(deliveryColor(for: result))
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(
                                deliveryColor(for: result).opacity(0.12),
                                in: RoundedRectangle(
                                    cornerRadius: SideSeatTheme.controlRadius,
                                    style: .continuous
                                )
                            )
                            .accessibilityIdentifier("student-verification-requested")
                            .padding(.horizontal, SideSeatTheme.spaceLG)
                            .padding(.vertical, SideSeatTheme.spaceMD)
                        } else {
                            SSPrimaryButton(
                                title: verificationButtonTitle,
                                isLoading: isSubmitting,
                                fill: .product,
                                accessibilityID: "student-verification-submit"
                            ) {
                                Task { await submit() }
                            }
                            .disabled(!canSubmit || isSubmitting)
                            .padding(.horizontal, SideSeatTheme.spaceLG)
                            .padding(.vertical, SideSeatTheme.spaceMD)
                        }
                    }
                    .background(SideSeatTheme.surface)
                }
            }
        }
        .accessibilityIdentifier("student-verification-sheet")
    }

    private var normalizedEmail: String {
        email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var displayedVerificationStatus: String {
        result?.status ?? profile.studentVerificationStatus
    }

    private var displayedVerifiedStudent: Bool {
        displayedVerificationStatus.uppercased() == "VERIFIED" || (result == nil && profile.verifiedStudent)
    }

    private var canSubmit: Bool {
        let value = normalizedEmail
        return value.contains("@") && value.contains(".") && value.count <= 254
    }

    private var verificationRequestCompleted: Bool {
        guard let result else { return false }
        return result.delivery?.lowercased() != "failed"
    }

    private var verificationButtonTitle: String {
        if result?.delivery?.lowercased() == "failed" {
            return AppLocalization.string( "Try again")
        }
        return AppLocalization.string( "Verify school email")
    }

    private func verificationResultTitle(for result: NativeStudentVerificationResult) -> String {
        switch result.delivery?.lowercased() {
        case "sent":
            return AppLocalization.string( "Check your school inbox")
        case "failed":
            return AppLocalization.string( "Email delivery failed")
        case "skipped":
            return AppLocalization.string( "Complete verification")
        default:
            return result.status.uppercased() == "MANUAL_REVIEW_REQUIRED"
                ? AppLocalization.string( "Review submitted")
                : AppLocalization.string( "Verification update")
        }
    }

    private func verificationCompletionTitle(for result: NativeStudentVerificationResult) -> String {
        switch result.delivery?.lowercased() {
        case "sent":
            return AppLocalization.string( "Verification email sent")
        case "skipped":
            return AppLocalization.string( "Verification link ready")
        default:
            return AppLocalization.string( "Verification requested")
        }
    }

    private var manualReviewFooter: String {
        let document = profile.studentStatus == "ALUMNI"
            ? AppLocalization.string( "a diploma or graduation document")
            : AppLocalization.string( "an enrollment document or student card")
        return AppLocalization.string(
            "Upload \(document), PDF or image, up to 4 MB. Hide student numbers, birth dates, addresses, and other details we do not need. The private file is deleted after review or within 30 days."
        )
    }

    private func deliveryColor(for result: NativeStudentVerificationResult) -> Color {
        switch result.delivery?.lowercased() {
        case "sent":
            return SideSeatTheme.success
        case "failed":
            return SideSeatTheme.danger
        case "skipped":
            return SideSeatTheme.warning
        default:
            return SideSeatTheme.textSecondary
        }
    }

    private func deliveryIcon(for result: NativeStudentVerificationResult) -> String {
        switch result.delivery?.lowercased() {
        case "sent":
            return "envelope.badge.fill"
        case "failed":
            return "exclamationmark.triangle.fill"
        case "skipped":
            return "link.circle.fill"
        default:
            return "info.circle.fill"
        }
    }

    private func verificationLinkTitle(for result: NativeStudentVerificationResult) -> String {
        result.delivery?.lowercased() == "sent"
            ? AppLocalization.string( "Open verification link")
            : AppLocalization.string( "Verify with link")
    }

    private func submit() async {
        guard canSubmit, !isSubmitting else { return }
        isEmailFocused = false
        isSubmitting = true
        issue = nil
        defer { isSubmitting = false }

        if let next = await onRequest(normalizedEmail) {
            result = next
            if next.delivery?.lowercased() == "manual" {
                showsManualReview = true
            }
        } else {
            issue = AppLocalization.string( "Unable to start school verification.")
        }
    }

    private func prepareProof(_ selection: Result<[URL], Error>) {
        let replacement = StudentProofSelection.prepare(selection, replacing: proof)
        proof = replacement.proof
        issue = replacement.issue
    }

    private func submitProof() async {
        guard let proof, !isSubmittingProof else { return }
        isSubmittingProof = true
        issue = nil
        defer { isSubmittingProof = false }

        if let next = await onManualReview(proof, normalizedEmail) {
            result = next
            self.proof = nil
        } else {
            issue = AppLocalization.string( "Unable to submit the school document for review.")
        }
    }

    private func verifyUsingLink(_ url: URL) async {
        guard !isOpeningVerification else { return }
        isOpeningVerification = true
        issue = nil
        defer { isOpeningVerification = false }

        do {
            _ = try await URLSession.shared.data(from: url)
            await onRefresh()
            result = NativeStudentVerificationResult(
                status: "VERIFIED",
                delivery: nil,
                verifyUrl: nil,
                message: AppLocalization.string( "School email verified. Your posts and profile now show a verified school identity.")
            )
        } catch {
            issue = AppLocalization.string( "The verification link could not be opened. Try again in a moment.")
        }
    }
}

enum StudentProofSelection {
    // Cancellation retains the current choice. Every new selection supersedes
    // the old proof, including when a file provider fails to read it.
    static func prepare(
        _ selection: Result<[URL], Error>,
        replacing previous: NativeStudentProofDraft?,
        read: (URL) throws -> Data = { try Data(contentsOf: $0, options: .mappedIfSafe) }
    ) -> (proof: NativeStudentProofDraft?, issue: String?) {
        do {
            guard let url = try selection.get().first else { return (previous, nil) }
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            let data = try read(url)
            guard !data.isEmpty else { return (nil, AppLocalization.string("The selected file is empty.")) }
            guard data.count <= 4 * 1024 * 1024 else {
                return (nil, AppLocalization.string("The selected file is larger than 4 MB."))
            }
            let mimeType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""
            let allowed = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"]
            guard allowed.contains(mimeType) else {
                return (nil, AppLocalization.string("Choose a PDF, JPG, PNG, WEBP, or HEIC file."))
            }
            return (NativeStudentProofDraft(fileName: url.lastPathComponent, mimeType: mimeType, data: data), nil)
        } catch {
            if error is CancellationError || (error as? CocoaError)?.code == .userCancelled { return (previous, nil) }
            return (nil, AppLocalization.string("The selected document could not be read."))
        }
    }
}
