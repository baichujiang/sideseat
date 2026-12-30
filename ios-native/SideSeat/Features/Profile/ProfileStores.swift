import CryptoKit
import Foundation
import Observation

extension Notification.Name {
    static let sideSeatAudienceChanged = Notification.Name("sideSeatAudienceChanged")
}

enum MVPReadinessCache {
    private static let keyPrefix = "sideseat.mvp-readiness.ready."
    private static let appKeyPrefix = "sideseat.mvp-readiness.app-access."

    static func canUseApp(userID: String, defaults: UserDefaults = .standard) -> Bool? {
        let key = appKeyPrefix + userID
        guard defaults.object(forKey: key) != nil else { return ready(userID: userID, defaults: defaults) }
        return defaults.bool(forKey: key)
    }

    static func ready(userID: String, defaults: UserDefaults = .standard) -> Bool? {
        let key = keyPrefix + userID
        guard defaults.object(forKey: key) != nil else { return nil }
        return defaults.bool(forKey: key)
    }

    static func store(
        _ readiness: NativeMVPReadiness,
        userID: String,
        defaults: UserDefaults = .standard
    ) {
        defaults.set(readiness.ready, forKey: keyPrefix + userID)
        defaults.set(readiness.allowsApp, forKey: appKeyPrefix + userID)
    }

    static func remove(userID: String, defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: keyPrefix + userID)
        defaults.removeObject(forKey: appKeyPrefix + userID)
    }
}

@MainActor
@Observable
final class CurrentProfileStore {
    private(set) var profile: NativeCurrentProfile?
    private(set) var lastSchoolChange: NativeProfileSchoolChangeSummary?
    private(set) var isLoading = false
    private(set) var isSaving = false
    private(set) var issue: String?
    @ObservationIgnored private var activeLoad: UUID?
    @ObservationIgnored private var loadedLogin: PlanLogin?
    @ObservationIgnored private var activePrivacy: UUID?
    @ObservationIgnored private var pendingPrivacy: NativeProfileUpdateRequest?
    private(set) var privacyIssue: PrivacyIssue?

    enum PrivacyIssue: Equatable {
        case saveFailed, review, refreshRequired

        var message: String {
            switch self {
            case .saveFailed: AppLocalization.string("Privacy settings could not be saved.")
            case .review: AppLocalization.string("Your current privacy settings are shown. Review them before making changes.")
            case .refreshRequired: AppLocalization.string("We couldn't confirm your privacy changes. Refresh to check your current settings.")
            }
        }
    }

    func clearPrivacyIssue() {
        if pendingPrivacy == nil { privacyIssue = nil }
    }

    @ObservationIgnored private var activeAvatar: UUID?
    // Store identifiers and a digest of the final JPEG, never the asset or upload bytes.
    private struct AvatarAttempt {
        let digest: SHA256.Digest
        let key: UUID
        let deadline: ContinuousClock.Instant
        var unconfirmedDraft: UUID?
    }
    @ObservationIgnored private var avatarAttempts: [SHA256.Digest: AvatarAttempt] = [:]
    @ObservationIgnored private var retiredAvatarDrafts = Set<UUID>()
    @ObservationIgnored private var avatarRefreshNotice: AvatarIssue?
    private(set) var avatarIssue: AvatarIssue?
    private(set) var avatarUnconfirmed = false

    enum AvatarIssue: Equatable {
        case unconfirmed, changed, missingReceipt, refreshRequired, failure(String)

        var message: String {
            switch self {
            case .unconfirmed: AppLocalization.string("We couldn't confirm the avatar change. Retry or choose an avatar.")
            case .changed: AppLocalization.string("Your avatar changed elsewhere. Review it before saving again.")
            case .missingReceipt: AppLocalization.string("No upload receipt was found. Check your avatar before choosing a photo again.")
            case .refreshRequired: AppLocalization.string("Couldn't refresh your avatar. Try again.")
            case .failure(let message): message
            }
        }
    }

    func clearAvatarIssue() {
        if avatarIssue != .refreshRequired { avatarIssue = nil }
    }

    #if DEBUG
    // Keep the shell's readiness check and all other profile consumers on fixtures.
    @ObservationIgnored var allowsLocalProfileTest = false

    private func usesProfileFixture(_ session: SessionStore) -> Bool {
        let process = ProcessInfo.processInfo
        guard process.arguments.contains("--ui-testing-authenticated") else { return false }
        #if targetEnvironment(simulator)
        let required = ["--ui-testing-profile-live", "--ui-testing-time-poll-live",
                        "--ui-testing-local-api", "--ui-testing-ephemeral-credentials"]
        let endpoint = "http://127.0.0.1:3942"
        if allowsLocalProfileTest, required.allSatisfy(process.arguments.contains),
           process.environment["SIDESEAT_API_BASE_URL_OVERRIDE"] == endpoint,
           let configuration = try? AppEnvironment.load(from: .main),
           configuration.deployment == .development, configuration.apiBaseURL.absoluteString == endpoint,
           let token = process.environment["SIDESEAT_QA_ACCESS_TOKEN"], !token.isEmpty,
           token != "ui-test-access-token", session.accessToken == token { return false }
        #endif
        return true
    }
    #endif

    func reset() {
        activeLoad = nil
        loadedLogin = nil
        activePrivacy = nil
        pendingPrivacy = nil
        privacyIssue = nil
        activeAvatar = nil
        avatarAttempts.removeAll()
        retiredAvatarDrafts.removeAll()
        avatarRefreshNotice = nil
        avatarIssue = nil
        avatarUnconfirmed = false
        profile = nil
        lastSchoolChange = nil
        isLoading = false
        isSaving = false
        issue = nil
    }

    func load(using session: SessionStore) async {
        let login = PlanLogin(session)
        if let loadedLogin, loadedLogin != login { reset() }
        guard activeAvatar == nil, activePrivacy == nil else { return }
        loadedLogin = login
        let request = UUID()
        activeLoad = request
        isLoading = true
        issue = nil
        defer {
            if activeLoad == request {
                activeLoad = nil
                isLoading = false
            }
        }

        #if DEBUG
        if usesProfileFixture(session) {
            let arguments = ProcessInfo.processInfo.arguments
            if arguments.contains("--ui-testing-required-setup") {
                install(.uiTestingRequiredSetupFixture)
            } else if arguments.contains("--ui-testing-pending-profile") {
                install(.uiTestingPendingFixture)
            } else if arguments.contains("--ui-testing-rejected-profile") {
                install(.uiTestingRejectedFixture)
            } else if arguments.contains("--ui-testing-unverified-profile") {
                install(.uiTestingUnverifiedFixture)
            } else {
                install(.uiTestingFixture)
            }
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCurrentProfile> = try await session.sendAuthorized(
                "api/v1/me"
            )
            guard activeLoad == request, login == PlanLogin(session) else { return }
            guard response.data.id == login.userID else { throw APIClientError.invalidResponse }
            install(response.data)
            pendingPrivacy = nil
            privacyIssue = nil
            avatarUnconfirmed = false
            avatarRefreshNotice = nil
            avatarIssue = nil
        } catch {
            guard activeLoad == request, login == PlanLogin(session) else { return }
            issue = error.localizedDescription
        }
    }

    func save(_ request: NativeProfileUpdateRequest, using session: SessionStore) async -> Bool {
        if request.isPrivacyOnly {
            guard pendingPrivacy == nil else { return false }
            return await savePrivacy(request, checkingOnly: false, using: session)
        }
        guard !isSaving else { return false }
        isSaving = true
        issue = nil
        lastSchoolChange = nil
        defer { isSaving = false }

        #if DEBUG
        if usesProfileFixture(session) {
            let current = profile ?? .uiTestingFixture
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-slow-profile-save") {
                try? await Task.sleep(for: .seconds(5))
            }
            let changedSchool = request.school.map {
                StudentIdentityDisplay.schoolCode($0) != StudentIdentityDisplay.schoolCode(current.school)
            } ?? false
            install(current.applying(request))
            if changedSchool {
                lastSchoolChange = NativeProfileSchoolChangeSummary(
                    archivedCourseCount: 2,
                    removedCalendarEntryCount: 2,
                    closedPostCount: 1,
                    expiredInvitationCount: 0
                )
            }
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeProfileUpdateResult> = try await session.sendAuthorized(
                "api/v1/me/profile",
                method: .patch,
                body: request,
                idempotencyKey: UUID().uuidString
            )
            install(response.data.profile)
            lastSchoolChange = response.data.schoolChange
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    func retryPrivacyRead(using session: SessionStore) async -> Bool {
        guard let pendingPrivacy else { return false }
        return await savePrivacy(pendingPrivacy, checkingOnly: true, using: session)
    }

    private func savePrivacy(
        _ change: NativeProfileUpdateRequest, checkingOnly: Bool, using session: SessionStore
    ) async -> Bool {
        let login = PlanLogin(session)
        guard !isSaving, loadedLogin == login, let current = profile, current.id == login.userID else { return false }
        let operation = UUID()
        activePrivacy = operation
        activeLoad = nil
        isLoading = false
        isSaving = true
        clearPrivacyIssue()
        defer {
            if activePrivacy == operation {
                activePrivacy = nil
                isSaving = false
            }
        }
        @MainActor func isCurrent() -> Bool { activePrivacy == operation && login == PlanLogin(session) }

        if !checkingOnly {
            #if DEBUG
            if usesProfileFixture(session) {
                if ProcessInfo.processInfo.arguments.contains("--ui-testing-slow-profile-save") {
                    try? await Task.sleep(for: .seconds(5))
                }
                guard isCurrent() else { return false }
                install(current.applying(change))
                return true
            }
            #endif
            do {
                let result: APIEnvelope<NativeProfileUpdateResult> = try await session.sendAuthorized(
                    "api/v1/me/profile", method: .patch, body: change, idempotencyKey: UUID().uuidString
                )
                guard isCurrent() else { return false }
                let saved = result.data.profile
                if saved.id == current.id, change.matchesPrivacy(saved.privacy) {
                    install(saved)
                    return true
                }
            } catch {
                guard isCurrent() else { return false }
                if let error = error as? APIClientError, !error.shouldPreserveIdempotencyKey {
                    privacyIssue = .saveFailed
                    return false
                }
            }
        }

        // A missing or inconsistent receipt does not authorize another write. Read the
        // current choices, including edits made elsewhere, even after reopening the sheet.
        do {
            let result: APIEnvelope<NativeCurrentProfile> = try await session.sendAuthorized("api/v1/me")
            guard isCurrent() else { return false }
            guard result.data.id == current.id else { throw APIClientError.invalidResponse }
            install(result.data)
            pendingPrivacy = nil
            let confirmed = change.matchesPrivacy(result.data.privacy)
            privacyIssue = confirmed ? nil : .review
            return confirmed
        } catch {
            guard isCurrent() else { return false }
            pendingPrivacy = change
            privacyIssue = .refreshRequired
            return false
        }
    }

    func saveLanguages(
        _ languages: [NativeCoordinationLanguage],
        using session: SessionStore
    ) async -> Bool {
        guard !isSaving, !languages.isEmpty else { return false }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let current = profile ?? .uiTestingRequiredSetupFixture
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-slow-profile-save") {
                try? await Task.sleep(for: .seconds(5))
            }
            let campusComplete =
                !StudentIdentityDisplay.schoolCode(current.school).isEmpty &&
                !(current.studentStatus?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            let verificationComplete =
                current.verifiedStudent &&
                current.studentVerificationStatus.uppercased() == "VERIFIED"
            let readiness = NativeMVPReadiness(
                campusIdentityComplete: campusComplete,
                languagesComplete: true,
                verificationState: current.studentVerificationStatus,
                ready: campusComplete && verificationComplete,
                canUseApp: current.readiness?.canUseApp
            )
            install(current.withMVPState(languages: languages, readiness: readiness))
            return true
        }
        #endif

        struct Request: Encodable, Sendable {
            let languages: [NativeCoordinationLanguage]
        }

        do {
            let response: APIEnvelope<NativeCurrentProfile> = try await session.sendAuthorized(
                "api/v1/me/languages",
                method: .put,
                body: Request(languages: languages),
                idempotencyKey: UUID().uuidString
            )
            install(response.data)
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    func updateUsername(_ username: String, using session: SessionStore) async -> Bool {
        guard !isSaving else { return false }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            install((profile ?? .uiTestingFixture).applyingUsername(
                username.lowercased(),
                updatedAt: Date().ISO8601Format()
            ))
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeCurrentProfile> = try await session.sendAuthorized(
                "api/v1/me/username",
                method: .patch,
                body: NativeProfileUsernameUpdateRequest(username: username),
                idempotencyKey: UUID().uuidString
            )
            install(response.data)
            return true
        } catch {
            issue = error.localizedDescription
            return false
        }
    }

    func requestStudentVerification(email: String, using session: SessionStore) async -> NativeStudentVerificationResult? {
        guard !isSaving else { return nil }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        let normalized = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let result = NativeStudentVerificationResult(
                status: "EMAIL_PENDING",
                delivery: "skipped",
                verifyUrl: "http://127.0.0.1:3000/api/student-verification/verify?token=ui-testing",
                message: AppLocalization.string( "Email delivery is disabled in this test build. Use the verification link below to finish now.")
            )
            install((profile ?? .uiTestingFixture).applyingVerification(status: result.status, verifiedStudent: false))
            return result
        }
        #endif

        do {
            let response: APIEnvelope<NativeStudentVerificationResult> = try await session.sendAuthorized(
                "api/student-verification/request",
                method: .post,
                body: NativeStudentVerificationRequest(email: normalized),
                idempotencyKey: UUID().uuidString
            )
            if let current = profile {
                install(current.applyingVerification(
                    status: response.data.status,
                    verifiedStudent: response.data.status.uppercased() == "VERIFIED"
                ))
            }
            return response.data
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }

    func submitStudentProof(
        _ proof: NativeStudentProofDraft,
        email: String,
        using session: SessionStore
    ) async -> NativeStudentVerificationResult? {
        guard !isSaving else { return nil }
        isSaving = true
        issue = nil
        defer { isSaving = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let result = NativeStudentVerificationResult(
                status: "MANUAL_REVIEW_REQUIRED",
                delivery: nil,
                verifyUrl: nil,
                message: AppLocalization.string( "Your school document was submitted for review.")
            )
            install((profile ?? .uiTestingFixture).applyingVerification(status: result.status, verifiedStudent: false))
            return result
        }
        #endif

        do {
            let normalizedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let response: APIEnvelope<NativeStudentVerificationResult> = try await session.uploadAuthorized(
                "api/student-verification/manual-review",
                file: MultipartUploadFile(
                    fieldName: "file",
                    fileName: proof.fileName,
                    mimeType: proof.mimeType,
                    data: proof.data
                ),
                fields: normalizedEmail.isEmpty ? [:] : ["email": normalizedEmail],
                idempotencyKey: UUID().uuidString
            )
            if let current = profile {
                install(current.applyingVerification(status: response.data.status, verifiedStudent: false))
            }
            return response.data
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }

    func saveSystemAvatar(_ id: String, using session: SessionStore) async -> Bool {
        guard NativeSystemAvatar.all.contains(where: { $0.id == id }) else { return false }
        return await performAvatarAction(.preset(id), using: session)
    }

    func uploadAvatar(
        _ draft: NativeProfileAvatarDraft, using session: SessionStore, now: ContinuousClock.Instant = .now
    ) async -> Bool {
        guard !isSaving, !retiredAvatarDrafts.contains(draft.id) else { return false }
        let digest = SHA256.hash(data: draft.data)
        let attempt: AvatarAttempt
        // A missing receipt may still be in flight. A fresh selection may write with
        // its original key until the initial deadline. An uncertain request only reads.
        if let prior = avatarAttempts[digest], prior.unconfirmedDraft != nil || now < prior.deadline {
            attempt = prior
        } else {
            attempt = AvatarAttempt(digest: digest, key: draft.id, deadline: now.advanced(by: .seconds(86_400)))
        }
        return await performAvatarAction(.photo(draft, attempt), using: session)
    }

    func retryAvatarRefresh(using session: SessionStore) async {
        guard avatarIssue == .refreshRequired else { return }
        _ = await performAvatarAction(.refresh, using: session)
    }

    func reconcileDismissedAvatar(using session: SessionStore) async {
        guard avatarUnconfirmed, avatarIssue != .refreshRequired else { return }
        _ = await performAvatarAction(.refresh, using: session)
    }

    private enum AvatarAction {
        case preset(String), photo(NativeProfileAvatarDraft, AvatarAttempt), refresh
    }

    private func performAvatarAction(_ action: AvatarAction, using session: SessionStore) async -> Bool {
        let login = PlanLogin(session)
        guard !isSaving, loadedLogin == login, let current = profile, current.id == login.userID else { return false }
        if avatarIssue == .refreshRequired {
            guard case .refresh = action else { return false }
        }

        // Even a lost receipt can mean a committed write. Discard pre-write reads now.
        activeLoad = nil
        isLoading = false
        let request = UUID()
        activeAvatar = request
        isSaving = true
        clearAvatarIssue()
        defer {
            if activeAvatar == request {
                activeAvatar = nil
                isSaving = false
            }
        }
        @MainActor func isCurrent() -> Bool { activeAvatar == request && login == PlanLogin(session) }

        @MainActor func refreshActualAvatar() async {
            do {
                let response: APIEnvelope<NativeCurrentProfile> = try await session.sendAuthorized("api/v1/me")
                guard isCurrent() else { return }
                guard response.data.id == current.id else { throw APIClientError.invalidResponse }
                install(response.data)
                avatarIssue = avatarRefreshNotice
                avatarRefreshNotice = nil
                avatarUnconfirmed = false
            } catch {
                guard isCurrent() else { return }
                avatarIssue = .refreshRequired
            }
        }

        do {
            let updated: NativeCurrentProfile
            switch action {
            case .refresh:
                await refreshActualAvatar()
                return false
            case .preset(let id):
                #if DEBUG
                if usesProfileFixture(session) {
                    updated = current.applyingAvatar(url: id)
                    break
                }
                #endif
                struct Selection: Codable, Sendable { let avatarId: String }
                let response: APIEnvelope<Selection> = try await session.sendAuthorized(
                    "api/profile/avatar", method: .post, body: Selection(avatarId: id)
                )
                updated = current.applyingAvatar(url: response.data.avatarId)
            case .photo(let draft, let attempt):
                if let previous = attempt.unconfirmedDraft, previous != draft.id {
                    retiredAvatarDrafts.insert(previous)
                }
                #if DEBUG
                if usesProfileFixture(session) {
                    updated = current.applyingAvatar(url: "https://cdn.sideseat.test/avatars/ui-avatar.jpg")
                    break
                }
                #endif
                let response: APIEnvelope<NativeProfileAvatarUpload> = try await session.uploadAuthorized(
                    "api/v1/me/avatar",
                    file: MultipartUploadFile(
                        fieldName: "file",
                        fileName: draft.fileName,
                        mimeType: draft.mimeType,
                        data: draft.data
                    ),
                    idempotencyKey: attempt.key.uuidString,
                    avatarReplayOnly: attempt.unconfirmedDraft != nil
                )
                updated = response.data.profile
            }
            guard isCurrent() else { return false }
            guard updated.id == current.id else { throw APIClientError.invalidResponse }
            if case .photo(let draft, _) = action { retiredAvatarDrafts.insert(draft.id) }
            // A confirmed change ends the previous intent, including a return to a preset.
            retiredAvatarDrafts.formUnion(avatarAttempts.values.compactMap(\.unconfirmedDraft))
            avatarAttempts.removeAll()
            install(updated)
            avatarUnconfirmed = false
            return true
        } catch let error as APIClient.AvatarReceiptError {
            guard isCurrent(), case .photo(let draft, var attempt) = action else { return false }
            retiredAvatarDrafts.insert(draft.id)
            attempt.unconfirmedDraft = nil
            avatarAttempts[attempt.digest] = error == .missing ? attempt : nil
            avatarRefreshNotice = error == .missing ? .missingReceipt : .changed
            avatarUnconfirmed = false
            await refreshActualAvatar()
        } catch {
            guard isCurrent() else { return false }
            let apiError = error as? APIClientError
            var uncertain = error is CancellationError || apiError?.shouldPreserveIdempotencyKey == true
            if case .photo(let draft, var attempt) = action {
                if attempt.unconfirmedDraft != nil || apiError?.statusCode == 404 ||
                    apiError?.statusCode == 401 || apiError?.statusCode == 403 || session.isOffline {
                    uncertain = true
                }
                if uncertain {
                    attempt.unconfirmedDraft = draft.id
                    avatarAttempts[attempt.digest] = attempt
                }
            }
            if uncertain {
                avatarUnconfirmed = true
                avatarIssue = .unconfirmed
            } else {
                avatarIssue = .failure(error.localizedDescription)
            }
        }
        return false
    }

    private func install(_ nextProfile: NativeCurrentProfile) {
        // An older read cannot undo a saved change or repopulate its cache.
        activeLoad = nil
        isLoading = false
        let previous = profile
        profile = nextProfile
        if let previous, previous.id == nextProfile.id,
           previous.school != nextProfile.school || previous.verifiedStudent != nextProfile.verifiedStudent ||
           previous.privacy.hideFromDiscovery != nextProfile.privacy.hideFromDiscovery {
            NotificationCenter.default.post(name: .sideSeatAudienceChanged, object: nextProfile.id)
        }
        if let readiness = nextProfile.readiness {
            MVPReadinessCache.store(readiness, userID: nextProfile.id)
        }
    }
}

@MainActor
@Observable
final class PublicProfileStore {
    private(set) var profile: NativePublicProfile?
    private(set) var isLoading = false
    private(set) var issue: String?

    func load(userID: String, using session: SessionStore) async {
        isLoading = true
        issue = nil
        defer { isLoading = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"),
           !ProcessInfo.processInfo.arguments.contains("--ui-testing-public-profile-live") {
            profile = .uiTestingFixture
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativePublicProfile> = try await session.sendAuthorized(
                "api/v1/users/\(userID)/profile"
            )
            profile = response.data
        } catch {
            issue = error.localizedDescription
        }
    }

    func applyOpenedConnection(_ connectionID: String) {
        guard let current = profile else { return }
        profile = NativePublicProfile(
            mode: current.mode == "public" || current.mode == "classmate" ? "connection" : current.mode,
            connectionId: connectionID,
            metVia: current.metVia,
            viewerCanMessage: current.viewerCanMessage,
            myContactRemark: current.myContactRemark,
            profile: current.profile,
            sharedCourses: current.sharedCourses,
            peerCourses: current.peerCourses
        )
    }
}

private extension NativeCurrentProfile {
    static var uiTestingRequiredSetupFixture: NativeCurrentProfile {
        uiTestingFixture.withMVPState(
            languages: [],
            readiness: NativeMVPReadiness(
                campusIdentityComplete: true,
                languagesComplete: false,
                verificationState: "UNVERIFIED",
                ready: false
            ),
            verifiedStudent: false,
            verificationStatus: "UNVERIFIED"
        )
    }

    func withMVPState(
        languages: [NativeCoordinationLanguage],
        readiness: NativeMVPReadiness,
        verifiedStudent nextVerifiedStudent: Bool? = nil,
        verificationStatus nextVerificationStatus: String? = nil
    ) -> NativeCurrentProfile {
        NativeCurrentProfile(
            appearance: appearance,
            id: id,
            username: username,
            nickname: nickname,
            email: email,
            phone: phone,
            avatarUrl: avatarUrl,
            tagline: tagline,
            school: school,
            studentStatus: studentStatus,
            degreeLevel: degreeLevel,
            major: major,
            semester: semester,
            graduationYear: graduationYear,
            gender: gender,
            onboardingComplete: onboardingComplete,
            isGuest: isGuest,
            verifiedStudent: nextVerifiedStudent ?? verifiedStudent,
            studentVerificationStatus: nextVerificationStatus ?? studentVerificationStatus,
            usernameUpdatedAt: usernameUpdatedAt,
            usernameChangePolicy: usernameChangePolicy,
            productTutorialDismissedAt: productTutorialDismissedAt,
            locale: locale,
            languages: languages,
            readiness: readiness,
            displayName: displayName,
            schoolSummary: schoolSummary,
            contacts: contacts,
            privacy: privacy,
            counts: counts
        )
    }
}
