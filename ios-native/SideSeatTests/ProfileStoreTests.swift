import Foundation
import Testing
import UIKit
@testable import SideSeat

@Suite("Profile stores")
struct ProfileStoreTests {
    @Test("Cancelling a picker keeps a proof but an invalid replacement clears it")
    func replaceVerificationProof() {
        let prior = NativeStudentProofDraft(fileName: "first.pdf", mimeType: "application/pdf", data: Data([1]))
        let pdf = URL(fileURLWithPath: "/synthetic/new.pdf")
        let unsupported = URL(fileURLWithPath: "/synthetic/new.txt")
        let cancelled = StudentProofSelection.prepare(.failure(CocoaError(.userCancelled)), replacing: prior)
        #expect(cancelled.proof?.fileName == prior.fileName)
        #expect(cancelled.issue == nil)
        let replacements = [
            StudentProofSelection.prepare(.success([pdf]), replacing: prior) { _ in Data() },
            StudentProofSelection.prepare(.success([pdf]), replacing: prior) { _ in Data(count: 4 * 1024 * 1024 + 1) },
            StudentProofSelection.prepare(.success([unsupported]), replacing: prior) { _ in Data([2]) },
            StudentProofSelection.prepare(.failure(CocoaError(.fileReadNoPermission)), replacing: prior)
        ]
        for result in replacements {
            #expect(result.proof == nil)
            #expect(result.issue != nil)
        }
        let usable = StudentProofSelection.prepare(.success([pdf]), replacing: prior) { _ in Data([2]) }
        #expect(usable.proof?.fileName == pdf.lastPathComponent)
    }

    @Test("Only an explicit null recovery binding warrants a reminder before logout")
    func recoveryEmailReminder() throws {
        func binding(_ json: String) throws -> RecoveryEmailBinding {
            try JSONDecoder().decode(APIEnvelope<RecoveryEmailBinding>.self, from: Data(json.utf8)).data
        }
        let missing = try binding(#"{"data":{"email":null}}"#)
        let verified = try binding(#"{"data":{"email":"kept@example.invalid"}}"#)
        #expect(missing.email == nil)
        #expect(verified.email == "kept@example.invalid")
        #expect(missing.reminderEnd() == nil)
        let window = try binding(#"{"data":{"email":null,"transitionEndsAt":"2027-01-31T12:00:00.000Z"}}"#)
        let end = try Date("2027-01-31T12:00:00Z", strategy: Date.ISO8601FormatStyle())
        #expect(window.reminderEnd(at: end.addingTimeInterval(-1)) == end)
        #expect(window.reminderEnd(at: end) == nil)
        let malformed = try binding(#"{"data":{"email":null,"transitionEndsAt":"invalid"}}"#)
        #expect(malformed.reminderEnd(at: end) == nil)
        let completed = try binding(#"{"data":{"email":"kept@example.invalid","transitionEndsAt":"2027-01-31T12:00:00.000Z"}}"#)
        #expect(completed.reminderEnd(at: end.addingTimeInterval(-1)) == nil)
        for invalid in [#"{"data":{}}"#, #"{"data":{"email":""}}"#, #"{"data":{"email":false}}"#, "{}"] {
            #expect(throws: DecodingError.self) { _ = try binding(invalid) }
        }
    }

    @Test("Nickname edits leave unrelated academic details out of the PATCH")
    func profileDraftPatchesOnlyChangedFields() throws {
        let profile = NativeCurrentProfile.uiTestingFixture.applying(
            NativeProfileUpdateRequest(semester: 20)
        )
        let initial = ProfileEditDraft(profile: profile)
        var edited = initial
        edited.nickname = " Updated name "

        let data = try JSONEncoder().encode(edited.updateRequest(comparedTo: initial))
        let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: String])
        #expect(fields == ["nickname": "Updated name"])
    }

    @Test("Clearing contact handles sends an empty value instead of dropping the edit")
    func profileDraftClearsContactHandle() throws {
        let profile = NativeCurrentProfile.uiTestingFixture.applying(
            NativeProfileUpdateRequest(wechatHandle: "old_handle")
        )
        let initial = ProfileEditDraft(profile: profile)
        var edited = initial
        edited.wechatHandle = "  \n"

        let data = try JSONEncoder().encode(edited.updateRequest(comparedTo: initial))
        let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: String])
        #expect(fields == ["wechatHandle": ""])
    }

    @Test("Student-status changes include the matching year or semester")
    func profileDraftKeepsAcademicTransitionsTogether() {
        let initial = ProfileEditDraft(profile: .uiTestingFixture)
        var alumni = initial
        alumni.studentStatus = "ALUMNI"
        alumni.graduationYear = 2025
        let alumniRequest = alumni.updateRequest(comparedTo: initial)
        #expect(alumniRequest.studentStatus == "ALUMNI")
        #expect(alumniRequest.graduationYear == 2025)
        #expect(alumniRequest.semester == nil)

        var student = alumni
        student.studentStatus = "CURRENT_STUDENT"
        student.semester = 1
        let studentRequest = student.updateRequest(comparedTo: alumni)
        #expect(studentRequest.studentStatus == "CURRENT_STUDENT")
        #expect(studentRequest.semester == 1)
        #expect(studentRequest.graduationYear == nil)
    }

    @Test("All twenty original avatars are bundled and localized for offline display")
    @MainActor
    func bundledSystemAvatars() {
        #expect(NativeSystemAvatar.all.count == 20)
        #expect(Set(NativeSystemAvatar.all.map(\.id)).count == 20)
        for avatar in NativeSystemAvatar.all {
            #expect(UIImage(named: avatar.assetName) != nil)
            #expect(NativeAvatarSource.resolve(avatar.id) == .preset(avatar.id))
            #expect(NativeAvatarSource.resolve("/avatars/\(avatar.id).jpeg") == .preset(avatar.id))
            #expect(NativeAvatarSource.resolve("/avatars/companions-v1/\(avatar.id).svg") == .preset(avatar.id))
            for language in [AppLanguage.simplifiedChinese, .german] {
                let translated = AppLocalization.localizationBundle(for: language)
                    .localizedString(forKey: avatar.nameKey, value: nil, table: nil)
                #expect(translated != avatar.nameKey)
                #expect(!translated.isEmpty)
            }
        }
    }

    @Test("Preset resolution preserves custom photos and has one consistent fallback")
    func resolvesSystemAndCustomAvatars() throws {
        let photo = try #require(URL(string: "https://example.public.blob.vercel-storage.com/avatars/custom/user/p01.jpeg"))
        #expect(NativeAvatarSource.resolve(photo.absoluteString) == .remote(photo))
        #expect(NativeAvatarSource.resolve(nil) == .preset("p01"))
        #expect(NativeAvatarSource.resolve("") == .preset("p01"))
        #expect(NativeAvatarSource.resolve("p99") == .preset("p01"))
    }

    @Test("Saves a selected system avatar through the existing bearer-authenticated endpoint")
    @MainActor
    func saveSystemAvatar() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        var choice = ProfileAvatarSelection(originalPreset: nil)
        choice.choosePreset("p03")
        choice.beginPhoto()
        let stale = try #require(choice.requestID)
        choice.choosePreset("p05")
        choice.finishPhoto(nil, for: stale)
        #expect(choice.presetID == "p05")
        #expect(!choice.unreadable)
        let saved = await choice.save(
            upload: { await current.uploadAvatar($0, using: session) },
            preset: { await current.saveSystemAvatar($0, using: session) }
        )
        #expect(saved)
        #expect(await transport.uploadedAvatarPath == nil)
        #expect(current.profile?.avatarUrl == "p05")
        #expect(await transport.savedSystemAvatarID == "p05")
        #expect(await transport.systemAvatarAuthorization == "Bearer access-token")
        #expect(!current.isSaving)
        #expect(current.issue == nil)
    }

    @Test("Normalizes school identity codes for branded verified badges")
    func schoolIdentityCodes() {
        #expect(StudentIdentityDisplay.schoolCode("TUM") == "TUM")
        #expect(StudentIdentityDisplay.schoolCode("Technical University of Munich") == "TUM")
        #expect(StudentIdentityDisplay.schoolCode("Ludwig-Maximilians-Universität München") == "LMU")
        #expect(StudentIdentityDisplay.logoAssetName("TUM") == "SchoolLogoTUM")
        #expect(StudentIdentityDisplay.logoAssetName("LMU") == "SchoolLogoLMU")
        #expect(StudentIdentityDisplay.logoAssetName("University of Augsburg") == "SchoolLogoUOA")
    }

    @Test("Maps every school verification state to one consistent presentation")
    func schoolIdentityStates() {
        #expect(StudentIdentityDisplay.tone(verifiedStudent: true, status: "VERIFIED") == .verified)
        #expect(StudentIdentityDisplay.tone(verifiedStudent: false, status: "EMAIL_PENDING") == .pending)
        #expect(StudentIdentityDisplay.tone(verifiedStudent: false, status: "MANUAL_REVIEW_REQUIRED") == .pending)
        #expect(StudentIdentityDisplay.tone(verifiedStudent: false, status: "REJECTED") == .rejected)
        #expect(StudentIdentityDisplay.tone(verifiedStudent: false, status: "UNVERIFIED") == .neutral)
        #expect(!StudentIdentityDisplay.canManageVerification(verifiedStudent: true, status: "VERIFIED"))
        #expect(StudentIdentityDisplay.canManageVerification(verifiedStudent: false, status: "EMAIL_PENDING"))
        #expect(StudentIdentityDisplay.canManageVerification(verifiedStudent: false, status: "REJECTED"))
        #expect(StudentIdentityDisplay.canManageVerification(verifiedStudent: false, status: "UNVERIFIED"))
    }

    @Test("Changing school clears the locally mirrored verification identity")
    func changingSchoolClearsVerificationIdentity() {
        let changed = NativeCurrentProfile.uiTestingFixture.applying(
            NativeProfileUpdateRequest(school: "LMU")
        )

        #expect(changed.school == "LMU")
        #expect(changed.schoolSummary.schoolShort == "LMU")
        #expect(changed.email == nil)
        #expect(!changed.verifiedStudent)
        #expect(changed.studentVerificationStatus == "UNVERIFIED")
    }

    @Test("Editing the same school keeps the locally mirrored verification identity")
    func keepingSchoolKeepsVerificationIdentity() {
        let unchanged = NativeCurrentProfile.uiTestingFixture.applying(
            NativeProfileUpdateRequest(school: "Technical University of Munich")
        )

        #expect(unchanged.schoolSummary.schoolShort == "TUM")
        #expect(unchanged.email == "test-001@tum.de")
        #expect(unchanged.verifiedStudent)
        #expect(unchanged.studentVerificationStatus == "VERIFIED")
    }

    @Test("Loads current and public profile DTOs")
    @MainActor
    func loadProfiles() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let current = CurrentProfileStore()
        await current.load(using: session)
        #expect(current.profile?.username == "test_001")
        #expect(current.profile?.schoolSummary.schoolShort == "TUM")
        #expect(await transport.loadedMe)
        #expect(await current.save(
            NativeProfileUpdateRequest(
                nickname: "Native Edited",
                bio: "Updated from Swift",
                gender: "PRIVATE",
                major: "Mathematics",
                semester: 4,
                wechatHandle: "wx_native",
                whatsappHandle: "+4915112345678",
                telegramHandle: "@tg_native",
                instagramHandle: "ig_native",
                contactInfoOptIn: true,
                hideFromDiscovery: true,
                hideFromCourseMembers: true
            ),
            using: session
        ))
        #expect(current.profile?.displayName == "Native Edited")
        #expect(current.profile?.tagline == "Updated from Swift")
        #expect(current.profile?.contacts.wechatHandle == "wx_native")
        #expect(current.profile?.privacy.contactInfoOptIn == true)
        #expect(current.profile?.privacy.hideFromDiscovery == true)
        #expect(await transport.updatedProfilePath == "/api/v1/me/profile")
        #expect(await transport.updatedNickname == "Native Edited")
        #expect(await transport.writeKeys.count == 1)

        let publicStore = PublicProfileStore()
        await publicStore.load(userID: "peer-1", using: session)
        #expect(publicStore.profile?.profile.username == "test_002")
        #expect(publicStore.profile?.mode == "connection")
        #expect(await transport.loadedPublicProfilePath == "/api/v1/users/peer-1/profile")
    }

    @Test("Surfaces archived course counts after a school change")
    @MainActor
    func capturesSchoolChangeSummary() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let current = CurrentProfileStore()
        await current.load(using: session)
        #expect(await current.save(
            NativeProfileUpdateRequest(school: "LMU"),
            using: session
        ))
        #expect(current.profile?.school == "LMU")
        #expect(current.lastSchoolChange == NativeProfileSchoolChangeSummary(
            archivedCourseCount: 2,
            removedCalendarEntryCount: 2,
            closedPostCount: 1,
            expiredInvitationCount: 0
        ))
    }

    @Test("A delayed profile read cannot roll back a new school, privacy, avatar or a reset")
    @MainActor
    func delayedProfileRead() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        for change in ["school", "avatar", "reset"] {
            await transport.pauseNextRead()
            let pending = Task { await current.load(using: session) }
            await transport.waitForRead()
            switch change {
            case "school":
                #expect(await current.save(NativeProfileUpdateRequest(school: "LMU"), using: session))
            case "avatar":
                #expect(await current.saveSystemAvatar("p05", using: session))
            default:
                current.reset()
            }
            await transport.releaseRead()
            await pending.value
            if change == "reset" {
                #expect(current.profile == nil)
                #expect(current.lastSchoolChange == nil)
            } else {
                #expect(current.profile?.school == "LMU")
                #expect(current.profile?.privacy.hideFromCourseMembers == true)
                #expect(current.lastSchoolChange?.archivedCourseCount == 2)
                if change == "avatar" { #expect(current.profile?.avatarUrl == "p05") }
            }
            #expect(!current.isLoading)
            #expect(current.issue == nil)
        }
    }

    @Test("Keeps the cached profile when a refresh fails")
    @MainActor
    func keepCachedProfileAfterRefreshFailure() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let current = CurrentProfileStore()
        await current.load(using: session)
        let cachedProfileID = try #require(current.profile?.id)

        await transport.failFutureProfileLoads()
        await current.load(using: session)

        #expect(current.profile?.id == cachedProfileID)
        #expect(current.issue != nil)
        #expect(!current.isLoading)
    }

    @Test("A lost privacy receipt reads back the server's choices without overwriting the other device")
    @MainActor
    func privacyLostReceipt() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        await transport.setPrivacy(hideDiscovery: true)
        await transport.loseNextPrivacyReceipt()
        let change = NativeProfileUpdateRequest(hideFromCourseMembers: true)
        #expect(await current.save(change, using: session))
        #expect(current.profile?.privacy.hideFromDiscovery == true)
        #expect(current.profile?.privacy.hideFromCourseMembers == true)
        #expect(current.profile?.privacy.contactInfoOptIn == false)
        #expect(current.issue == nil)
        #expect(await transport.profileReads == 2)
        #expect(await transport.privacyPatches == [["hideFromCourseMembers": true]])
    }

    @Test("A successful profile response with different privacy values cannot silently dismiss the editor")
    @MainActor
    func privacyUnexpectedConfirmation() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        await transport.setPrivacy(hideDiscovery: true)
        await transport.ignoreNextPrivacyWrite()
        #expect(await current.save(NativeProfileUpdateRequest(hideFromCourseMembers: true), using: session) == false)
        #expect(current.profile?.privacy.hideFromDiscovery == true)
        #expect(current.profile?.privacy.hideFromCourseMembers == false)
        #expect(await transport.profileReads == 2)
        #expect(await transport.writeKeys.count == 1)
    }

    @Test("A delayed privacy response cannot refill a reset profile")
    @MainActor
    func privacyResetDuringSave() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        await transport.setPrivacy(hideDiscovery: false)
        await transport.pauseNextPrivacyPatch()
        let change = NativeProfileUpdateRequest(hideFromCourseMembers: true)
        let saving = Task { await current.save(change, using: session) }
        await transport.waitForRead()
        current.reset()
        await transport.releaseRead()
        #expect(await saving.value == false)
        #expect(current.profile == nil)
        #expect(!current.isSaving)
        #expect(current.issue == nil)
    }

    @Test("A privacy draft omits untouched and reverted settings, including when a changed value is false")
    @MainActor
    func privacyDraftPatch() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        await transport.setPrivacy(hideDiscovery: false, hideMembers: true, allowExchange: true)
        let current = CurrentProfileStore()
        await current.load(using: session)
        let original = ProfilePrivacyDraft(try #require(current.profile?.privacy))
        var draft = original
        draft.isDiscoverable.toggle()
        draft.isDiscoverable.toggle()
        #expect(draft.changes(from: original) == nil)
        draft.isVisibleToCourseMembers = true
        let request = try #require(draft.changes(from: original))
        #expect(request.isPrivacyOnly)
        #expect(!NativeProfileUpdateRequest(nickname: "Other", hideFromCourseMembers: false).isPrivacyOnly)
        await transport.setPrivacy(hideDiscovery: true, hideMembers: true, allowExchange: false)
        #expect(await current.save(request, using: session))
        #expect(await transport.privacyPatches == [["hideFromCourseMembers": false]])
        #expect(current.profile?.privacy.hideFromDiscovery == true)
        #expect(current.profile?.privacy.hideFromCourseMembers == false)
        #expect(current.profile?.privacy.contactInfoOptIn == false)
    }

    @Test("An offline privacy check stays read-only across reopen and cannot undo a later decision")
    @MainActor
    func privacyReadRetry() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        await transport.setPrivacy(hideDiscovery: false, hideMembers: true)
        let current = CurrentProfileStore()
        await current.load(using: session)
        await transport.loseNextPrivacyReceipt()
        await transport.failFutureProfileLoads()
        let change = NativeProfileUpdateRequest(hideFromCourseMembers: false)
        #expect(await current.save(change, using: session) == false)
        current.clearPrivacyIssue()
        #expect(current.privacyIssue == .refreshRequired)
        #expect(current.issue == nil)
        #expect(await current.save(change, using: session) == false)
        #expect(await current.retryPrivacyRead(using: session) == false)
        #expect(current.privacyIssue == .refreshRequired)
        await transport.setPrivacy(hideDiscovery: true, hideMembers: true)
        await transport.resumeProfileLoads()
        #expect(await current.retryPrivacyRead(using: session) == false)
        #expect(current.privacyIssue == .review)
        #expect(await transport.privacyPatches == [["hideFromCourseMembers": false]])
        let baseline = ProfilePrivacyDraft(try #require(current.profile?.privacy))
        #expect(!baseline.isVisibleToCourseMembers && !baseline.isDiscoverable)
        var next = baseline
        next.allowsContactExchange = true
        let second = try #require(next.changes(from: baseline))
        #expect(await current.save(second, using: session))
        #expect(current.privacyIssue == nil)
        #expect(current.profile?.privacy.hideFromCourseMembers == true)
        #expect(current.profile?.privacy.hideFromDiscovery == true)
        #expect(await transport.privacyPatches == [["hideFromCourseMembers": false], ["contactInfoOptIn": true]])
    }

    @Test("A stale privacy reply cannot overwrite a new login and repeated taps produce one patch")
    @MainActor
    func privacyChangedLogin() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        await transport.setPrivacy(hideDiscovery: false)
        let current = CurrentProfileStore()
        await current.load(using: session)
        let change = NativeProfileUpdateRequest(hideFromCourseMembers: true)
        await transport.pauseNextPrivacyPatch()
        let previous = Task { await current.save(change, using: session) }
        await transport.waitForRead()
        #expect(await current.save(change, using: session) == false)
        await session.login(identifier: "test_001", password: "Password123")
        await current.load(using: session)
        await transport.releaseRead()
        #expect(await previous.value == false)
        #expect(current.privacyIssue == nil)
        #expect(current.profile?.privacy.hideFromCourseMembers == false)
        #expect(await transport.privacyPatches.count == 1)
    }

    @Test("Photo replacements and cancellation invalidate older transfers including a reselected asset")
    @MainActor
    func avatarPhotoRace() throws {
        let photo = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        var choice = ProfileAvatarSelection(originalPreset: "p02")
        choice.choosePreset("p05")
        choice.beginPhoto()
        let a = try #require(choice.requestID)
        #expect(!choice.canSave)
        choice.beginPhoto()
        let b = try #require(choice.requestID)
        choice.beginPhoto()
        let latest = try #require(choice.requestID)
        choice.finishPhoto(photo, for: a)
        choice.finishPhoto(nil, for: b)
        #expect(choice.requestID == latest)
        #expect(!choice.canSave && !choice.unreadable)
        choice.finishPhoto(photo, for: latest)
        #expect(choice.preview?.id == photo.id)
        #expect(choice.presetID == nil)
        choice.beginPhoto()
        let broken = try #require(choice.requestID)
        #expect(choice.preview == nil)
        let unreadable = ProfileAvatarPreprocessor.makeDraft(from: Data([0, 1, 2]))
        choice.finishPhoto(unreadable, for: broken)
        #expect(choice.unreadable && !choice.canSave)
        #expect(choice.presetID == "p02")
        choice.beginPhoto()
        let cancelled = try #require(choice.requestID)
        choice.cancel()
        choice.finishPhoto(photo, for: cancelled)
        #expect(choice.preview == nil && choice.requestID == nil)
        #expect(!choice.canSave && !choice.unreadable)
    }

    @Test("A photo is previewed locally, discarded on cancel and uploaded only on explicit save")
    @MainActor
    func previewAndSaveAvatar() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let original = try #require(current.profile)
        let image = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 24)).pngData { context in
            UIColor.blue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 32, height: 24))
        }
        let photo = try #require(ProfileAvatarPreprocessor.makeDraft(from: image))
        var choice = ProfileAvatarSelection(originalPreset: NativeSystemAvatar.presetID(for: original.avatarUrl))
        func save(_ choice: ProfileAvatarSelection) async -> Bool {
            await choice.save(
                upload: { await current.uploadAvatar($0, using: session) },
                preset: { await current.saveSystemAvatar($0, using: session) }
            )
        }
        choice.beginPhoto()
        let first = try #require(choice.requestID)
        choice.finishPhoto(photo, for: first)
        let preview = try #require(choice.preview)
        #expect(UIImage(data: preview.data) != nil)
        #expect(preview.mimeType == "image/jpeg")
        #expect(choice.canSave)
        #expect(current.profile?.avatarUrl == original.avatarUrl)
        choice.cancel()
        #expect(choice.preview == nil)
        #expect(await save(choice) == false)
        #expect(await transport.uploadedAvatarPath == nil)
        #expect(await transport.savedSystemAvatarID == nil)
        choice.beginPhoto()
        let second = try #require(choice.requestID)
        choice.finishPhoto(photo, for: second)
        let failed = await choice.save(upload: { _ in false }, preset: { _ in false })
        #expect(!failed && choice.canSave)
        #expect(choice.preview?.id == preview.id)
        #expect(await save(choice))
        #expect(await transport.uploadedAvatarBody?.range(of: preview.data) != nil)
        #expect(await transport.writeKeys.count == 1)
        #expect(await transport.savedSystemAvatarID == nil)
        #expect(current.profile?.avatarUrl == "https://cdn.sideseat.test/avatars/user-1/avatar.jpg")
    }

    @Test("A lost avatar receipt keeps its retry key and its error inside the avatar picker")
    @MainActor
    func avatarReceiptRetry() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(current.issue == nil)
        #expect(await current.uploadAvatar(draft, using: session))
        let other = NativeProfileAvatarDraft(id: UUID(), data: draft.data, mimeType: draft.mimeType, fileName: draft.fileName)
        #expect(await current.uploadAvatar(other, using: session))
        let keys = await transport.writeKeys
        try #require(keys.count == 3)
        #expect(keys[0] == keys[1])
        #expect(keys[1] != keys[2])
        #expect(await transport.avatarReplayHeaders == [nil, "true", nil])
    }

    @Test("An absent avatar receipt requires a new selection, keeping the key of a possible late commit")
    @MainActor
    func avatarExpiredReceipt() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        await transport.replyToAvatar(404, ProfileTestTransport.missingReceipt)
        await transport.failFutureProfileLoads()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(current.avatarIssue == .refreshRequired)
        await transport.resumeProfileLoads()
        await current.retryAvatarRefresh(using: session)
        #expect(current.avatarIssue == .missingReceipt)
        #expect(!current.avatarUnconfirmed)
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(await transport.profileReads == 3)
        let next = NativeProfileAvatarDraft(id: UUID(), data: draft.data, mimeType: draft.mimeType, fileName: "renamed.jpg")
        #expect(await current.uploadAvatar(next, using: session))
        #expect(await transport.avatarReplayHeaders == [nil, "true", nil])
        #expect(await transport.writeKeys == Array(repeating: draft.id.uuidString, count: 3))
    }

    @Test("Avatar reselection does not extend the initial 24-hour window or unlock an uncertain upload")
    @MainActor
    func avatarReselectionDeadline() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let start = ContinuousClock.Instant.now
        let nearExpiry = start.advanced(by: .seconds(86_390))
        let deadline = start.advanced(by: .seconds(86_400))
        func photo() -> NativeProfileAvatarDraft {
            NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        }
        let first = photo(), second = photo(), third = photo(), fourth = photo(), fifth = photo()
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(first, using: session, now: start) == false)
        await transport.replyToAvatar(404, ProfileTestTransport.missingReceipt)
        #expect(await current.uploadAvatar(second, using: session, now: nearExpiry) == false)
        #expect(await current.uploadAvatar(first, using: session, now: nearExpiry) == false)
        #expect(await current.uploadAvatar(second, using: session, now: nearExpiry) == false)
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(third, using: session, now: nearExpiry) == false)
        await transport.replyToAvatar(404, ProfileTestTransport.missingReceipt)
        #expect(await current.uploadAvatar(fourth, using: session, now: deadline) == false)
        #expect(await current.uploadAvatar(third, using: session, now: deadline) == false)
        #expect(await current.uploadAvatar(fourth, using: session, now: deadline) == false)
        #expect(await current.uploadAvatar(fifth, using: session, now: deadline))
        #expect(await transport.avatarReplayHeaders == [nil, "true", nil, "true", nil])
        #expect(await transport.writeKeys == Array(repeating: first.id.uuidString, count: 4) + [fifth.id.uuidString])
    }

    @Test("An avatar conflict retires the old draft without unlocking a different unresolved image")
    @MainActor
    func avatarReselectionPerImage() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        func photo(_ byte: UInt8, _ name: String) -> NativeProfileAvatarDraft {
            NativeProfileAvatarDraft(id: UUID(), data: Data([byte]), mimeType: "image/jpeg", fileName: name)
        }
        let a = photo(1, "same.jpg"), b = photo(2, "same.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(a, using: session) == false)
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(b, using: session) == false)
        let again = photo(1, "renamed.jpg")
        await transport.conflictNextAvatarReceipt()
        #expect(await current.uploadAvatar(again, using: session) == false)
        #expect(current.avatarIssue == .changed)
        #expect(await current.uploadAvatar(a, using: session) == false)
        #expect(await current.uploadAvatar(again, using: session) == false)
        #expect(await current.uploadAvatar(photo(2, "different.jpg"), using: session))
        #expect(await transport.avatarReplayHeaders == [nil, nil, "true", "true"])
        #expect(await transport.writeKeys == [a.id.uuidString, b.id.uuidString, a.id.uuidString, b.id.uuidString])
    }

    @Test("Saving a preset or switching login separates a later selection of the same photo")
    @MainActor
    func avatarReselectionBoundaries() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        func photo() -> NativeProfileAvatarDraft {
            NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        }
        let first = photo(), second = photo(), third = photo()
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(first, using: session) == false)
        #expect(await current.saveSystemAvatar("p05", using: session))
        #expect(await current.uploadAvatar(first, using: session) == false)
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(second, using: session) == false)
        await session.login(identifier: "test_001", password: "Password123")
        await current.load(using: session)
        #expect(await current.uploadAvatar(third, using: session))
        #expect(await transport.avatarReplayHeaders == [nil, nil, nil])
        #expect(await transport.writeKeys == [first.id.uuidString, second.id.uuidString, third.id.uuidString])
    }

    @Test("Ambiguous 404s and a missing refresh endpoint never unlock a new avatar write")
    @MainActor
    func avatarAmbiguousReceipt() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        for reply in [
            "Not found",
            #"{"error":{"code":"NOT_FOUND","message":"Missing","retryable":false}}"#,
            #"{"error":{"code":"NOT_FOUND","message":"Later","field":"Idempotency-Key","retryable":true}}"#,
            #"{"error":{"code":"OTHER","message":"Missing","field":"Idempotency-Key","retryable":false}}"#
        ] {
            await transport.replyToAvatar(404, reply)
            #expect(await current.uploadAvatar(draft, using: session) == false)
            #expect(current.avatarUnconfirmed)
            #expect(current.avatarIssue == .unconfirmed)
        }
        await transport.failNextRefreshWithMissingReceipt()
        await transport.expireAvatarToken()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(current.avatarUnconfirmed)
        #expect(current.avatarIssue == .unconfirmed)
        #expect(await current.uploadAvatar(draft, using: session))
        #expect(await transport.profileReads == 1)
        #expect(await transport.avatarReplayHeaders == [nil, "true", "true", "true", "true", "true"])
        #expect(await transport.writeKeys == Array(repeating: draft.id.uuidString, count: 6))
    }

    @Test("An avatar replay remains read-only on both sides of access token refresh")
    @MainActor
    func avatarReplayThroughRefresh() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        await current.load(using: session)
        await transport.expireAvatarToken()
        #expect(await current.uploadAvatar(draft, using: session))
        #expect(await transport.avatarReplayHeaders == [nil, "true", "true"])
        #expect(await transport.writeKeys == Array(repeating: draft.id.uuidString, count: 3))
    }

    @Test("A superseded avatar receipt reads the actual profile without resending the photo")
    @MainActor
    func avatarReceiptConflict() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        #expect(await current.saveSystemAvatar("p05", using: session))
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        await transport.conflictNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(await transport.writeKeys.count == 2)
        #expect(await transport.profileReads == 2)
        #expect(current.profile?.avatarUrl == nil)
        #expect(current.issue == nil)
    }

    @Test("Only one avatar write starts and a delayed response cannot refill a reset profile")
    @MainActor
    func avatarLateResponse() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.pauseNextAvatarUpload()
        let saving = Task { await current.uploadAvatar(draft, using: session) }
        await transport.waitForRead()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        current.reset()
        await transport.releaseRead()
        #expect(await saving.value == false)
        #expect(await transport.writeKeys.count == 1)
        #expect(current.profile == nil)
        #expect(current.issue == nil)
    }

    @Test("Only an explicit tap after an uncertain save can restore the original preset")
    @MainActor
    func restoreAvatarAfterUnconfirmedChange() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        #expect(await current.saveSystemAvatar("p05", using: session))
        var choice = ProfileAvatarSelection(originalPreset: "p05")
        choice.choosePreset("p05", afterUnconfirmedChange: current.avatarUnconfirmed)
        #expect(!choice.canSave)
        await transport.pauseNextRead()
        let oldRead = Task { await current.load(using: session) }
        await transport.waitForRead()
        await transport.loseNextAvatarReceipt()
        #expect(await current.saveSystemAvatar("p02", using: session) == false)
        await transport.releaseRead()
        await oldRead.value
        #expect(current.profile?.avatarUrl == "p05")
        #expect(await transport.savedSystemAvatarID == "p02")
        #expect(current.avatarIssue == .unconfirmed)
        #expect(current.issue == nil)
        current.clearAvatarIssue()
        #expect(current.avatarIssue == nil)
        #expect(!choice.canSave)
        choice.choosePreset("p05", afterUnconfirmedChange: current.avatarUnconfirmed)
        #expect(choice.canSave)
        let saved = await choice.save(
            upload: { _ in false },
            preset: { await current.saveSystemAvatar($0, using: session) }
        )
        #expect(saved)
        #expect(await transport.savedSystemAvatarID == "p05")
        #expect(!current.avatarUnconfirmed)
        choice.choosePreset("p05", afterUnconfirmedChange: current.avatarUnconfirmed)
        #expect(!choice.canSave)
    }

    @Test("After an avatar conflict only a profile read can be retried until the current avatar is known")
    @MainActor
    func avatarConflictReadRetry() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.conflictNextAvatarReceipt()
        await transport.failFutureProfileLoads()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        current.clearAvatarIssue()
        #expect(current.avatarIssue == .refreshRequired)
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(await current.saveSystemAvatar("p05", using: session) == false)
        await transport.resumeProfileLoads()
        await current.retryAvatarRefresh(using: session)
        #expect(current.avatarIssue == .changed)
        #expect(current.issue == nil)
        #expect(await transport.profileReads == 3)
        #expect(await transport.writeKeys.count == 1)
        #expect(await transport.savedSystemAvatarID == nil)
    }

    @Test("An avatar error from the previous login cannot affect the new session")
    @MainActor
    func avatarChangedLogin() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.pauseNextAvatarUpload()
        await transport.loseNextAvatarReceipt()
        let first = Task { await current.uploadAvatar(draft, using: session) }
        await transport.waitForRead()
        await session.login(identifier: "test_001", password: "Password123")
        await transport.releaseRead()
        #expect(await first.value == false)
        #expect(current.avatarIssue == nil)
        #expect(!current.avatarUnconfirmed)
        #expect(await current.uploadAvatar(draft, using: session) == false)
        #expect(await transport.writeKeys.count == 1)
        await current.load(using: session)
        #expect(await current.saveSystemAvatar("p05", using: session))
    }

    @Test("Dismissing an uncertain photo reads the actual avatar before reopening without a second upload")
    @MainActor
    func avatarDismissedAfterLostReceipt() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let current = CurrentProfileStore()
        await current.load(using: session)
        #expect(await current.saveSystemAvatar("p05", using: session))
        let draft = NativeProfileAvatarDraft(id: UUID(), data: Data([1]), mimeType: "image/jpeg", fileName: "a.jpg")
        await transport.loseNextAvatarReceipt()
        #expect(await current.uploadAvatar(draft, using: session) == false)
        await current.reconcileDismissedAvatar(using: session)
        #expect(current.profile?.avatarUrl == nil)
        #expect(current.avatarIssue == nil)
        #expect(!current.avatarUnconfirmed)
        #expect(await transport.profileReads == 2)
        #expect(await transport.writeKeys.count == 1)
    }

    @Test("Uploads the current profile avatar")
    @MainActor
    func uploadCurrentAvatar() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let current = CurrentProfileStore()
        await current.load(using: session)
        let draft = NativeProfileAvatarDraft(
            id: UUID(uuidString: "22222222-2222-2222-2222-222222222222")!,
            data: Data([1, 2, 3, 4, 5]),
            mimeType: "image/jpeg",
            fileName: "avatar-test.jpg"
        )

        #expect(await current.uploadAvatar(draft, using: session))
        #expect(current.profile?.avatarUrl == "https://cdn.sideseat.test/avatars/user-1/avatar.jpg")
        #expect(await transport.uploadedAvatarPath == "/api/v1/me/avatar")
        #expect(await transport.uploadedAvatarContentType == "multipart/form-data")
        #expect(await transport.uploadedAvatarBodyContainsFilename)
        #expect(await transport.writeKeys.count == 1)
    }

    @Test("Updates the current login username")
    @MainActor
    func updateCurrentUsername() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let current = CurrentProfileStore()
        await current.load(using: session)

        #expect(await current.updateUsername("native_001", using: session))
        #expect(current.profile?.username == "native_001")
        #expect(current.profile?.canChangeUsernameNow == true)
        #expect(current.profile?.usernameChangesRemaining == 2)
        #expect(current.profile?.usernameNextAllowedAt == nil)
        #expect(await transport.updatedUsernamePath == "/api/v1/me/username")
        #expect(await transport.updatedUsername == "native_001")
        #expect(await transport.writeKeys.count == 1)
    }

    @Test("Tracks the three-change weekly username allowance")
    func tracksWeeklyUsernameAllowance() {
        let changedAt = Date().ISO8601Format()
        var profile = NativeCurrentProfile.uiTestingFixture

        profile = profile.applyingUsername("test_001a", updatedAt: changedAt)
        #expect(profile.usernameChangesRemaining == 2)
        #expect(profile.canChangeUsernameNow)

        profile = profile.applyingUsername("test_001b", updatedAt: changedAt)
        profile = profile.applyingUsername("test_001c", updatedAt: changedAt)
        #expect(profile.usernameChangesRemaining == 0)
        #expect(!profile.canChangeUsernameNow)
        #expect(profile.usernameNextAllowedAt != nil)
    }

    @Test("An older refresh cannot re-block the selected namesake after a successful unblock")
    @MainActor
    func delayedBlockListAfterUnblock() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = BlockedUsersStore()
        await store.load(using: session)
        let first = try #require(store.blocks.first)
        #expect(store.blocks.map(\.identityLabel) == ["Alex · @first", "Alex · @second"])

        await transport.pauseNextRead()
        let oldList = Task { await store.load(using: session) }
        await transport.waitForRead()
        #expect(await store.unblock(first, using: session))
        await transport.releaseRead()
        await oldList.value
        #expect(store.blocks.map(\.blockedId) == ["peer-b"])
        #expect(!store.isLoading && !store.isMutating)
        #expect(store.issue == nil)
    }

    @Test("Lost unblock receipts are scoped to each selected relationship and do not clear a later block")
    @MainActor
    func retryUnblockAfterLostReceipt() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = BlockedUsersStore()
        await store.load(using: session)
        let first = try #require(store.blocks.first)
        let second = try #require(store.blocks.last)
        await transport.loseNextUnblockReceipt()
        #expect(await store.unblock(first, using: session) == false)
        #expect(store.issue != nil)
        await transport.loseNextUnblockReceipt()
        #expect(await store.unblock(second, using: session) == false)
        await transport.setBlock("a-new", for: "peer-a")

        #expect(await store.unblock(first, using: session) == false)
        #expect(store.issue == nil)
        #expect(store.blocks.map(\.id) == ["a-new"])
        #expect(await store.unblock(first, using: session) == false)
        let replacement = try #require(store.blocks.first)
        #expect(await store.unblock(replacement, using: session))
        #expect(store.blocks.isEmpty)
        let keys = await transport.writeKeys
        try #require(keys.count == 4)
        #expect(keys[0] != keys[1])
        #expect(keys[0] == keys[2])
        #expect(keys[2] != keys[3])
    }

    @Test("A missing block reconciles the whole list and preserves a replacement with the same peer ID")
    @MainActor
    func unblockAfterAnotherDeviceRemovedBlock() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = BlockedUsersStore()
        await store.load(using: session)
        let first = try #require(store.blocks.first)
        await transport.setBlock("a-new", for: "peer-a")
        await transport.setBlock(nil, for: "peer-b")
        #expect(await store.unblock(first, using: session) == false)
        #expect(store.blocks.map(\.id) == ["a-new"])
        #expect(store.issue == nil)
        let replacement = try #require(store.blocks.first)
        await transport.setBlock(nil, for: "peer-a")
        #expect(await store.unblock(replacement, using: session))
        #expect(store.blocks.isEmpty && store.issue == nil)
    }

    @Test("An old unblock confirmation and its retry key cannot cross a login boundary")
    @MainActor
    func unblockDoesNotCrossLogin() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = BlockedUsersStore()
        await store.load(using: session)
        let first = try #require(store.blocks.first)
        await transport.loseNextUnblockReceipt()
        #expect(await store.unblock(first, using: session) == false)
        await session.login(identifier: "test_001", password: "Password123")
        #expect(await store.unblock(first, using: session) == false)
        #expect(await transport.writeKeys.count == 1)
        await transport.setBlock(first.id, for: first.blockedId)
        await store.load(using: session)
        let current = try #require(store.blocks.first)
        #expect(await store.unblock(current, using: session))
        let keys = await transport.writeKeys
        try #require(keys.count == 2)
        #expect(keys[0] != keys[1])
    }

    @Test("A delayed feedback list cannot remove a new submission")
    @MainActor
    func delayedFeedbackListAfterCreation() async {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = FeedbackStore()
        await transport.pauseNextRead()
        let oldList = Task { await store.load(using: session) }
        await transport.waitForRead()
        store.insertCreated(NativeFeedbackPost(
            id: "created", topic: "idea", title: "Timetable", message: "Show the time zone",
            createdAt: "2026-12-29T08:30:00Z", score: 0, commentCount: 0, up: 0, down: 0,
            myVote: nil, comments: [],
            author: NativeFeedbackAuthor(id: "user-1", username: "test_001", nickname: nil, avatarUrl: nil)
        ))
        await transport.releaseRead()
        await oldList.value
        #expect(store.posts.map(\.id) == ["created"])
        #expect(store.hasLoaded && !store.isLoading)
        #expect(store.issue == nil)
    }

    @Test("A delayed refresh cannot undo a follow-up or reset a truncated support thread's total")
    @MainActor
    func feedbackRefreshAfterComment() async {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = FeedbackStore()
        let id = "ticket-1"
        await store.loadDetail(id: id, using: session)
        #expect(store.detail?.commentCount == 51)
        await transport.pauseNextRead()
        let stale = Task { await store.loadDetail(id: id, using: session) }
        await transport.waitForRead()
        let key = UUID()
        let reply = NativeFeedbackCommentRequest(body: "More details")
        #expect(await store.comment(id: id, request: reply, requestID: key, using: session))
        await transport.releaseRead()
        await stale.value
        #expect(store.detail?.commentCount == 52)
        #expect(store.detail?.comments?.count == 50)
        #expect(store.detail?.comments?.last?.body == reply.body)
        #expect(await store.comment(id: id, request: reply, requestID: key, using: session))
        #expect(store.detail?.commentCount == 52)
        #expect(store.detail?.comments?.filter { $0.body == reply.body }.count == 1)
        #expect(!store.isLoading && store.issue == nil)
    }

    @Test("Refresh keeps the current conversation offline, receives new replies and hides removed content")
    @MainActor
    func feedbackRefreshAfterRemoval() async {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = FeedbackStore()
        let id = "ticket-1"
        await store.loadDetail(id: id, using: session)
        let original = store.detail
        #expect(original != nil)
        await transport.setFeedbackDetail(status: 503)
        await store.loadDetail(id: id, using: session)
        #expect(store.detail == original)
        #expect(store.detailRefreshIssue != nil && store.issue == nil)
        await transport.setFeedbackDetail(status: 200, total: 52)
        await store.loadDetail(id: id, using: session)
        #expect(store.detail?.comments?.last?.id == "support-52")
        #expect(store.detailRefreshIssue == nil)

        await transport.pauseNextRead()
        let stale = Task { await store.loadDetail(id: id, using: session) }
        await transport.waitForRead()
        await transport.setFeedbackDetail(status: 404)
        await store.loadDetail(id: id, using: session)
        await transport.releaseRead()
        await stale.value
        #expect(store.detail == nil && store.issue != nil)
        #expect(!store.isLoading)

        await transport.setFeedbackDetail(status: 200)
        await store.loadDetail(id: id, using: session)
        // A replay of an old accepted write is not evidence that the thread
        // still exists. Do not ignore a pending read proving its removal.
        await transport.setFeedbackDetail(status: 404)
        await transport.pauseNextRead()
        let removal = Task { await store.loadDetail(id: id, using: session) }
        await transport.waitForRead()
        await transport.setFeedbackDetail(status: 200)
        let reply = NativeFeedbackCommentRequest(body: "More details")
        #expect(await store.comment(id: id, request: reply, requestID: UUID(), using: session))
        await transport.releaseRead()
        await removal.value
        #expect(store.detail == nil && store.issue != nil)

        await store.loadDetail(id: id, using: session)
        await transport.setFeedbackDetail(status: 403)
        #expect(await store.comment(id: id, request: reply, requestID: UUID(), using: session) == false)
        #expect(store.detail == nil && store.issue != nil)
    }

    @Test("A changed feedback topic, partially typed text and an uncertain receipt need discard confirmation")
    @MainActor
    func feedbackDiscardProtection() async {
        let draft = FeedbackDraft()
        #expect(!draft.hasChanges)
        draft.topic = "bug"
        #expect(draft.hasChanges)
        draft.topic = "idea"
        draft.title = "UI"
        #expect(draft.hasChanges && !draft.canSubmit)
        draft.title = ""
        #expect(!draft.hasChanges)
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        draft.message = "Show the time zone"
        #expect(draft.hasChanges)
        await transport.loseNextFeedbackReceipt()
        #expect(await draft.submit(using: session) == nil)
        draft.message = ""
        #expect(draft.hasChanges)
    }

    @Test("An unchanged feedback retry recovers the first receipt, while an edited ticket uses a fresh key")
    @MainActor
    func retryFeedbackAfterLostAcknowledgement() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let draft = FeedbackDraft()
        draft.message = "Show the time zone"
        await transport.loseNextFeedbackReceipt()
        #expect(await draft.submit(using: session) == nil)
        #expect(draft.issue != nil && draft.canSubmit)
        draft.message += "  "
        let first = await draft.submit(using: session)
        #expect(first?.id == "ticket-1")
        #expect(first?.message == "Show the time zone")
        #expect(draft.issue == nil)
        #expect(await transport.feedbackTicketCount == 1)

        // A second tap on the completed form is ignored. A new form is independent.
        #expect(await draft.submit(using: session) == nil)
        let copy = FeedbackDraft()
        copy.message = "Show the time zone"
        let separate = await copy.submit(using: session)
        #expect(separate?.id == "ticket-2")

        let other = FeedbackDraft()
        other.message = "Make the dates clearer"
        await transport.loseNextFeedbackReceipt()
        #expect(await other.submit(using: session) == nil)
        other.title = "Calendar"
        let second = await other.submit(using: session)
        #expect(second?.title == "Calendar")
        let keys = await transport.writeKeys
        try #require(keys.count == 5)
        #expect(keys[0] == keys[1])
        #expect(keys[1] != keys[2])
        #expect(keys[2] != keys[3])
        #expect(keys[3] != keys[4])
    }

    @Test("Feedback retries replay original scalars and preview the first line exactly as the API does")
    @MainActor
    func retryFeedbackKeepsOriginalScalarsAndFirstLine() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let draft = FeedbackDraft()
        let original = "Café 👋🏽   \r\nPlease show the time zone"
        draft.message = original
        await transport.loseNextFeedbackReceipt()
        #expect(await draft.submit(using: session) == nil)
        draft.message = "Cafe\u{301} 👋🏽   \r\nPlease show the time zone"
        let result = await draft.submit(using: session)
        let post = try #require(result)
        #expect(post.id == "ticket-1")
        #expect(post.title == "Café 👋🏽")
        #expect(Data(post.message.utf8) == Data(original.utf8))
        for separator in ["\r", "\n", "\u{2028}", "\u{2029}"] {
            let next = FeedbackDraft()
            next.message = "Café  \(separator)Please show the time zone"
            let created = await next.submit(using: session)
            #expect(created?.title == "Café")
        }
    }

    @Test("Returning to an earlier ticket after two lost responses recovers its original receipt and content")
    @MainActor
    func feedbackRetryAfterTwoLostReceipts() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let draft = FeedbackDraft()
        let original = "Café 👋🏽 after class"
        draft.message = original
        await transport.loseNextFeedbackReceipt()
        #expect(await draft.submit(using: session) == nil)
        draft.title = "Another issue"
        await transport.loseNextFeedbackReceipt()
        #expect(await draft.submit(using: session) == nil)
        draft.title = " "
        draft.message = " \nCafe\u{301} 👋🏽 after class "
        let restored = await draft.submit(using: session)
        #expect(restored?.id == "ticket-1")
        #expect(await transport.feedbackTicketCount == 2)
        let keys = await transport.writeKeys
        try #require(keys.count == 3)
        #expect(keys[0] != keys[1] && keys[0] == keys[2])
    }

    @Test("Comment retries survive edits and refresh, and only a confirmed receipt permits a new identical message")
    @MainActor
    func feedbackCommentRetryAfterEdits() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = FeedbackStore()
        let id = "ticket-1"
        await store.loadDetail(id: id, using: session)
        func send(_ text: String) async -> Bool {
            // A new edit gets a new UI revision, including when reverting to a previous draft.
            await store.comment(id: id, request: .init(body: text), requestID: UUID(), using: session)
        }
        let first = "Café ☕"
        await transport.loseNextFeedbackReceipt()
        #expect(await send(first) == false)
        await transport.loseNextFeedbackReceipt()
        #expect(await send("Another reply") == false)
        await store.loadDetail(id: id, using: session)
        #expect(await send("  Cafe\u{301} ☕\n"))
        let delivered = try #require(store.detail?.comments?.last)
        #expect(Data(delivered.body.utf8) == Data(first.utf8))
        #expect(await send(first))
        #expect(store.detail?.comments?.last?.id != delivered.id)
        #expect(await send("Another reply"))
        let keys = await transport.writeKeys
        try #require(keys.count == 5)
        #expect(keys[0] == keys[2] && keys[1] == keys[4])
        #expect(Set(keys).count == 3)
        #expect(await transport.feedbackCommentCount == 3)
    }

    @Test("An expired ticket or reply cannot silently post again or cross a sign-in")
    @MainActor
    func feedbackRetryLifetimeAndLogin() async throws {
        let transport = ProfileTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let draft = FeedbackDraft()
        draft.message = "Show the time zone"
        let store = FeedbackStore()
        await store.loadDetail(id: "ticket-1", using: session)
        let start = Date()
        func send(_ date: Date) async -> Bool {
            await store.comment(id: "ticket-1", request: .init(body: "A private reply"),
                                requestID: UUID(), using: session, now: date)
        }
        for offset in [0.0, 86_399.0] {
            let date = start.addingTimeInterval(offset)
            await transport.loseNextFeedbackReceipt()
            #expect(await draft.submit(using: session, now: date) == nil)
            await transport.loseNextFeedbackReceipt()
            #expect(await send(date) == false)
        }
        let expired = start.addingTimeInterval(86_400)
        #expect(await draft.submit(using: session, now: expired) == nil)
        #expect(await send(expired) == false)
        #expect(draft.issue != nil && store.issue != nil && store.detail != nil)
        #expect(draft.message == "Show the time zone")
        await session.login(identifier: "test_001", password: "Password123")
        #expect(await draft.submit(using: session) == nil)
        #expect(await send(start) == false)
        let keys = await transport.writeKeys
        try #require(keys.count == 4)
        #expect(keys[0] == keys[2] && keys[1] == keys[3])
        #expect(await transport.feedbackTicketCount == 1)
        #expect(await transport.feedbackCommentCount == 1)
    }

    @Test("Feedback form limits count emoji the same way as the API")
    @MainActor
    func feedbackTextLimits() {
        let draft = FeedbackDraft()
        draft.title = "👋🏽?"
        draft.message = String(repeating: "👋🏽", count: 2_000)
        #expect(draft.canSubmit)
        draft.message += "!"
        #expect(!draft.canSubmit)
        draft.message = "Show the time zone"
        draft.title = String(repeating: "👋🏽", count: 61)
        #expect(!draft.canSubmit)
    }

    @Test("Private follow-ups preserve emoji and whitespace-trimmed API limits")
    func feedbackCommentTextLimits() {
        let exact = String(repeating: "👋🏽", count: 600)
        #expect(NativeFeedbackCommentRequest(body: "  " + exact + "  ").isValid)
        let over = NativeFeedbackCommentRequest(body: exact + "📅")
        #expect(over.exceedsLimit && !over.isValid)
        #expect(over.body == exact + "📅")
        #expect(!NativeFeedbackCommentRequest(body: " a ").isValid)
        #expect(!NativeFeedbackCommentRequest(body: "📅").isValid)
        #expect(NativeFeedbackCommentRequest(body: "👋🏽").isValid)
    }

    @MainActor
    private func makeSession(transport: ProfileTestTransport) -> SessionStore {
        SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ProfileMemoryCredentialStore(),
            device: NativeDevice(
                id: "profile-test-device",
                name: "Test iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
    }
}

@Suite("Feedback presentation state")
struct FeedbackPresentationStateTests {
    @Test("Switches and clears votes without drifting counters")
    func switchesAndClearsVotes() {
        let original = makePost(up: 3, down: 1, myVote: nil)

        let upvoted = original.applyingVote("UP")
        #expect(upvoted.up == 4)
        #expect(upvoted.down == 1)
        #expect(upvoted.score == 3)
        #expect(upvoted.myVote == "UP")

        let downvoted = upvoted.applyingVote("DOWN")
        #expect(downvoted.up == 3)
        #expect(downvoted.down == 2)
        #expect(downvoted.score == 1)
        #expect(downvoted.myVote == "DOWN")

        let cleared = downvoted.applyingVote(nil)
        #expect(cleared.up == 3)
        #expect(cleared.down == 1)
        #expect(cleared.score == 2)
        #expect(cleared.myVote == nil)
    }

    @Test("Appends a comment once and updates the visible count")
    func appendsCommentIdempotently() {
        let comment = NativeFeedbackComment(
            id: "comment-1",
            body: "This would help.",
            isOfficial: false,
            createdAt: "2026-08-10T12:05:00.000Z",
            author: makeAuthor()
        )

        let once = makePost().appending(comment)
        let twice = once.appending(comment)
        #expect(once.commentCount == 1)
        #expect(twice.commentCount == 1)
        #expect(twice.comments?.map(\.id) == ["comment-1"])
    }

    private func makePost(
        up: Int = 0,
        down: Int = 0,
        myVote: String? = nil
    ) -> NativeFeedbackPost {
        NativeFeedbackPost(
            id: "feedback-1",
            topic: "idea",
            title: "Calendar improvement",
            message: "Make shared schedules easier to compare.",
            createdAt: "2026-08-10T12:00:00.000Z",
            score: up - down,
            commentCount: 0,
            up: up,
            down: down,
            myVote: myVote,
            comments: [],
            author: makeAuthor()
        )
    }

    private func makeAuthor() -> NativeFeedbackAuthor {
        NativeFeedbackAuthor(
            id: "user-1",
            username: "test_001",
            nickname: "Test User",
            avatarUrl: nil
        )
    }
}

private actor ProfileMemoryCredentialStore: CredentialStore {
    private var token: String?
    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private actor ProfileTestTransport: APITransport {
    private(set) var loadedMe = false
    private(set) var loadedPublicProfilePath: String?
    private(set) var updatedProfilePath: String?
    private(set) var updatedNickname: String?
    private(set) var uploadedAvatarPath: String?
    private(set) var savedSystemAvatarID: String?
    private(set) var systemAvatarAuthorization: String?
    private(set) var uploadedAvatarContentType: String?
    private(set) var uploadedAvatarBodyContainsFilename = false
    private(set) var uploadedAvatarBody: Data?
    private(set) var updatedUsernamePath: String?
    private(set) var updatedUsername: String?
    private(set) var writeKeys: [String] = []
    private(set) var profileReads = 0
    private(set) var privacyPatches: [[String: Bool]] = []
    private var privacy: [String: Bool] = [:]
    private var losePrivacyReceipt = false
    private var ignorePrivacyWrite = false
    private var pausePrivacy = false
    func setPrivacy(hideDiscovery: Bool, hideMembers: Bool = false, allowExchange: Bool = false) {
        privacy = ["hideFromDiscovery": hideDiscovery, "hideFromCourseMembers": hideMembers, "contactInfoOptIn": allowExchange]
    }
    func loseNextPrivacyReceipt() { losePrivacyReceipt = true }
    func ignoreNextPrivacyWrite() { ignorePrivacyWrite = true }
    func pauseNextPrivacyPatch() { pausePrivacy = true }
    static let missingReceipt = #"{"error":{"code":"NOT_FOUND","message":"Missing","field":"Idempotency-Key","retryable":false}}"#
    private(set) var avatarReplayHeaders: [String?] = []
    private var avatarReply: (Int, String)?
    private var missingRefresh = false
    func failNextRefreshWithMissingReceipt() { missingRefresh = true }
    func replyToAvatar(_ status: Int, _ body: String) { avatarReply = (status, body) }
    func expireAvatarToken() {
        avatarReply = (401, #"{"error":{"code":"UNAUTHORIZED","message":"Expired","retryable":false}}"#)
    }
    private var loseAvatarReceipt = false
    private var conflictAvatarReceipt = false
    private var pauseAvatar = false
    func loseNextAvatarReceipt() { loseAvatarReceipt = true }
    func conflictNextAvatarReceipt() { conflictAvatarReceipt = true }
    func pauseNextAvatarUpload() { pauseAvatar = true }
    private var shouldFailProfileLoads = false
    private var loseFeedbackReceipt = false
    private var feedbackIDs: [String: String] = [:]
    private var feedbackBodies: [String: [String: Data]] = [:]
    private var feedbackReplies: [String: Data] = [:]
    var feedbackTicketCount: Int { feedbackIDs.count }
    var feedbackCommentCount: Int { feedbackReplies.count }

    func loseNextFeedbackReceipt() { loseFeedbackReceipt = true }
    private var feedbackDetail = (status: 200, total: 51)
    func setFeedbackDetail(status: Int, total: Int = 51) { feedbackDetail = (status, total) }

    private var blockIDs = ["peer-a": "a", "peer-b": "b"]
    private var unblockReceipts: [String: String] = [:]
    private var loseUnblockReceipt = false
    func loseNextUnblockReceipt() { loseUnblockReceipt = true }
    func setBlock(_ id: String?, for peer: String) { blockIDs[peer] = id }

    private var pauseRead = false
    private var reading: CheckedContinuation<Void, Never>?
    private var blockedRead: CheckedContinuation<Void, Never>?

    func pauseNextRead() { pauseRead = true }
    func waitForRead() async {
        if blockedRead == nil { await withCheckedContinuation { reading = $0 } }
    }
    func releaseRead() {
        blockedRead?.resume()
        blockedRead = nil
    }

    func failFutureProfileLoads() {
        shouldFailProfileLoads = true
    }

    func resumeProfileLoads() {
        shouldFailProfileLoads = false
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let blockSnapshot = blockIDs
        let feedback = feedbackDetail
        if (request.httpMethod == "GET" && pauseRead) || (request.url?.path == "/api/v1/me/avatar" && pauseAvatar)
            || (request.url?.path == "/api/v1/me/profile" && pausePrivacy) {
            pauseRead = false
            pauseAvatar = false
            pausePrivacy = false
            await withCheckedContinuation { continuation in
                blockedRead = continuation
                reading?.resume()
                reading = nil
            }
        }
        switch request.url?.path {
        case "/api/v1/me/blocks":
            let rows = blockSnapshot.sorted { $0.key < $1.key }.map { peer, id in
                ["id": id, "blockedId": peer, "nickname": "Alex",
                 "username": peer == "peer-a" ? "first" : "second", "createdAt": "2026-12-28T00:00:00Z"]
            }
            let body = try JSONSerialization.data(withJSONObject: ["data": ["blocks": rows]])
            return response(request, 200, String(decoding: body, as: UTF8.self))
        case "/api/v1/me/blocks/peer-a", "/api/v1/me/blocks/peer-b":
            #expect(request.httpMethod == "DELETE")
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            let url = try #require(request.url)
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
            let selected = try #require(items?.first(where: { $0.name == "blockId" })?.value)
            let peer = url.lastPathComponent
            recordKey(request)
            if let original = unblockReceipts[key] {
                #expect(selected == original)
            } else {
                guard blockIDs[peer] == selected else {
                    return response(request, 404, #"{"error":{"code":"NOT_FOUND","message":"Block gone","retryable":false}}"#)
                }
                blockIDs[peer] = nil
                unblockReceipts[key] = selected
                if loseUnblockReceipt {
                    loseUnblockReceipt = false
                    throw URLError(.networkConnectionLost)
                }
            }
            return response(request, 200, #"{"data":{"unblocked":true,"blockedId":"\#(peer)"}}"#)
        case "/api/v1/feedback" where request.httpMethod == "POST":
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            recordKey(request)
            let fields = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
            let bytes = fields.mapValues { Data($0.utf8) }
            if let original = feedbackBodies[key], original != bytes {
                return response(request, 409, #"{"error":{"code":"IDEMPOTENCY_CONFLICT","message":"Different payload","retryable":false}}"#)
            }
            feedbackBodies[key] = bytes
            let id = feedbackIDs[key] ?? "ticket-\(feedbackIDs.count + 1)"
            feedbackIDs[key] = id
            if loseFeedbackReceipt {
                loseFeedbackReceipt = false
                throw URLError(.networkConnectionLost)
            }
            return response(request, 201, #"{"data":{"id":"\#(id)"}}"#)
        case "/api/v1/feedback" where request.httpMethod == "GET":
            return response(request, 200, #"{"data":{"posts":[]}}"#)
        case "/api/v1/feedback/ticket-1", "/api/v1/feedback/ticket-1/comments":
            guard feedback.status == 200 else {
                return response(request, feedback.status, #"{"error":{"code":"NOT_FOUND","message":"Unavailable","retryable":false}}"#)
            }
            let author = #"{"id":"user-1","username":"test_001"}"#
            if request.httpMethod == "POST" {
                let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
                recordKey(request)
                let fields = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
                let text = try #require(fields["body"])
                let bytes = Data(text.utf8)
                if let original = feedbackReplies[key], original != bytes {
                    return response(request, 409, #"{"error":{"code":"IDEMPOTENCY_CONFLICT","message":"Different payload","retryable":false}}"#)
                }
                feedbackReplies[key] = bytes
                if loseFeedbackReceipt {
                    loseFeedbackReceipt = false
                    throw URLError(.networkConnectionLost)
                }
                let quoted = String(decoding: try JSONEncoder().encode(text), as: UTF8.self)
                return response(request, 201, #"{"data":{"comment":{"id":"\#(key)","body":\#(quoted),"isOfficial":false,"createdAt":"2026-12-30T12:00:00Z","author":\#(author)}}}"#)
            }
            let comments = (1...feedback.total).suffix(50).map { index in
                #"{"id":"support-\#(index)","body":"Reply \#(index)","isOfficial":true,"createdAt":"2026-12-29T12:00:00Z","author":{"id":"support","username":"Support"}}"#
            }.joined(separator: ",")
            return response(request, 200, #"{"data":{"post":{"id":"ticket-1","topic":"idea","title":"Calendar","message":"Show the time zone","createdAt":"2026-12-28T12:00:00Z","score":0,"commentCount":\#(feedback.total),"comments":[\#(comments)],"author":\#(author)}}}"#)
        case "/api/v1/auth/refresh" where missingRefresh:
            missingRefresh = false
            return response(request, 404, Self.missingReceipt)
        case "/api/v1/auth/login", "/api/v1/auth/refresh":
            return response(
                request,
                200,
                #"{"data":{"user":{"id":"user-1","username":"test_001","nickname":"Test User","gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/me":
            loadedMe = true
            profileReads += 1
            if shouldFailProfileLoads {
                throw URLError(.timedOut)
            }
            return try profileResponse(
                request,
                200,
                #"{"data":{"id":"user-1","username":"test_001","nickname":"Test User","email":"test-001@tum.de","phone":null,"avatarUrl":null,"tagline":"Library regular","school":"TUM","degreeLevel":"BACHELOR","major":"Informatics","semester":3,"gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","usernameUpdatedAt":null,"locale":"en","displayName":"Test User","schoolSummary":{"schoolShort":"TUM","degreeLabel":"Bachelor","major":"Informatics","semester":3},"lifePhotos":[],"contacts":{"wechatHandle":null,"whatsappHandle":null,"telegramHandle":null,"instagramHandle":null},"privacy":{"discoverByCourse":true,"discoverByMajor":true,"discoverBySemester":true,"allowInvitationNotes":true,"contactInfoOptIn":false,"hideFromCourseMembers":false,"hideFromDiscovery":false},"counts":{"blocked":0}}}"#
            )
        case "/api/v1/me/profile":
            updatedProfilePath = request.url?.path
            let requestBody = try bodyJSON(request)
            updatedNickname = requestBody["nickname"] as? String
            recordKey(request)
            if !privacy.isEmpty {
                let patch = try JSONDecoder().decode([String: Bool].self, from: request.httpBody ?? Data())
                privacyPatches.append(patch)
                if !ignorePrivacyWrite { privacy.merge(patch) { _, value in value } }
                ignorePrivacyWrite = false
                if losePrivacyReceipt {
                    losePrivacyReceipt = false
                    throw URLError(.networkConnectionLost)
                }
            }
            let changedSchool = requestBody["school"] as? String == "LMU"
            let school = changedSchool ? "LMU" : "TUM"
            let schoolChange = changedSchool
                ? #"{"archivedCourseCount":2,"removedCalendarEntryCount":2,"closedPostCount":1,"expiredInvitationCount":0}"#
                : nil
            let schoolChangeField = schoolChange.map { ",\"schoolChange\":\($0)" } ?? ""
            return try profileResponse(
                request,
                200,
                """
                {"data":{"id":"user-1","username":"test_001","nickname":"Native Edited","email":"test-001@tum.de","phone":null,"avatarUrl":null,"tagline":"Updated from Swift","school":"\(school)","degreeLevel":"BACHELOR","major":"Mathematics","semester":4,"gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","usernameUpdatedAt":null,"locale":"en","displayName":"Native Edited","schoolSummary":{"schoolShort":"\(school)","degreeLabel":"Bachelor","major":"Mathematics","semester":4},"lifePhotos":[],"contacts":{"wechatHandle":"wx_native","whatsappHandle":"+4915112345678","telegramHandle":"@tg_native","instagramHandle":"ig_native"},"privacy":{"discoverByCourse":true,"discoverByMajor":true,"discoverBySemester":true,"allowInvitationNotes":true,"contactInfoOptIn":true,"hideFromCourseMembers":true,"hideFromDiscovery":true},"counts":{"blocked":0}\(schoolChangeField)}}
                """
            )
        case "/api/profile/avatar":
            #expect(request.httpMethod == "POST")
            savedSystemAvatarID = try bodyJSON(request)["avatarId"] as? String
            systemAvatarAuthorization = request.value(forHTTPHeaderField: "Authorization")
            if loseAvatarReceipt {
                loseAvatarReceipt = false
                throw URLError(.networkConnectionLost)
            }
            return response(request, 200, #"{"success":true,"data":{"avatarId":"p05"}}"#)
        case "/api/v1/me/avatar":
            avatarReplayHeaders.append(request.value(forHTTPHeaderField: "Idempotency-Replay-Only"))
            uploadedAvatarPath = request.url?.path
            uploadedAvatarContentType = request.value(forHTTPHeaderField: "Content-Type")?
                .split(separator: ";")
                .first
                .map(String.init)
            uploadedAvatarBody = request.httpBody
            uploadedAvatarBodyContainsFilename = request.httpBody.flatMap { body in
                String(data: body, encoding: .utf8)?.contains(#"filename="avatar-test.jpg""#)
            } ?? false
            recordKey(request)
            if let (status, body) = avatarReply {
                avatarReply = nil
                return response(request, status, body)
            }
            if loseAvatarReceipt {
                loseAvatarReceipt = false
                throw URLError(.networkConnectionLost)
            }
            if conflictAvatarReceipt {
                conflictAvatarReceipt = false
                return response(request, 409, #"{"error":{"code":"STATE_CONFLICT","message":"Avatar changed","retryable":false}}"#)
            }
            return response(
                request,
                201,
                #"{"data":{"avatar":{"url":"https://cdn.sideseat.test/avatars/user-1/avatar.jpg","contentType":"image/jpeg","width":512,"height":512,"byteSize":5},"profile":{"id":"user-1","username":"test_001","nickname":"Test User","email":"test-001@tum.de","phone":null,"avatarUrl":"https://cdn.sideseat.test/avatars/user-1/avatar.jpg","tagline":"Library regular","school":"TUM","degreeLevel":"BACHELOR","major":"Informatics","semester":3,"gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","usernameUpdatedAt":null,"locale":"en","displayName":"Test User","schoolSummary":{"schoolShort":"TUM","degreeLabel":"Bachelor","major":"Informatics","semester":3},"lifePhotos":[],"contacts":{"wechatHandle":null,"whatsappHandle":null,"telegramHandle":null,"instagramHandle":null},"privacy":{"discoverByCourse":true,"discoverByMajor":true,"discoverBySemester":true,"allowInvitationNotes":true,"contactInfoOptIn":false,"hideFromCourseMembers":false,"hideFromDiscovery":false},"counts":{"blocked":0}}}}"#
            )
        case "/api/v1/me/username":
            updatedUsernamePath = request.url?.path
            updatedUsername = try bodyJSON(request)["username"] as? String
            recordKey(request)
            return response(
                request,
                200,
                #"{"data":{"id":"user-1","username":"native_001","nickname":"Test User","email":"test-001@tum.de","phone":null,"avatarUrl":null,"tagline":"Library regular","school":"TUM","degreeLevel":"BACHELOR","major":"Informatics","semester":3,"gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","usernameUpdatedAt":"2026-08-07T02:00:00.000Z","usernameChangePolicy":{"limit":3,"windowDays":7,"changesUsed":1,"changesRemaining":2,"nextAllowedAt":null},"locale":"en","displayName":"Test User","schoolSummary":{"schoolShort":"TUM","degreeLabel":"Bachelor","major":"Informatics","semester":3},"lifePhotos":[],"contacts":{"wechatHandle":null,"whatsappHandle":null,"telegramHandle":null,"instagramHandle":null},"privacy":{"discoverByCourse":true,"discoverByMajor":true,"discoverBySemester":true,"allowInvitationNotes":true,"contactInfoOptIn":false,"hideFromCourseMembers":false,"hideFromDiscovery":false},"counts":{"blocked":0}}}"#
            )
        case "/api/v1/users/peer-1/profile":
            loadedPublicProfilePath = request.url?.path
            return response(
                request,
                200,
                #"{"data":{"mode":"connection","connectionId":"connection-1","metVia":"Software Engineering","viewerCanMessage":true,"myContactRemark":null,"profile":{"id":"peer-1","username":"test_002","displayName":"Mina","nickname":"Mina","gender":"PRIVATE","avatarUrl":null,"tagline":"At the library","school":"TUM","degreeLevel":"BACHELOR","major":"Informatics","semester":3,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","schoolSummary":{"schoolShort":"TUM","degreeLabel":"Bachelor","major":"Informatics","semester":3},"lifePhotos":[]},"sharedCourses":[{"id":"course-1","code":"IN0001","name":"Software Engineering"}],"peerCourses":[{"id":"course-1","code":"IN0001","name":"Software Engineering"}]}}"#
            )
        default:
            return response(
                request,
                404,
                #"{"error":{"code":"NOT_FOUND","message":"Missing","retryable":false,"requestId":"request-1"}}"#
            )
        }
    }

    private func bodyJSON(_ request: URLRequest) throws -> [String: Any] {
        let body = try #require(request.httpBody)
        return try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }

    private func profileResponse(_ request: URLRequest, _ status: Int, _ body: String) throws -> (Data, URLResponse) {
        if privacy.isEmpty { return response(request, status, body) }
        let json = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any]
        var profile = try #require(json?["data"] as? [String: Any])
        var settings = try #require(profile["privacy"] as? [String: Any])
        for (key, value) in privacy { settings[key] = value }
        profile["privacy"] = settings
        let result = try JSONSerialization.data(withJSONObject: ["data": profile])
        return response(request, status, String(decoding: result, as: UTF8.self))
    }

    private func recordKey(_ request: URLRequest) {
        if let key = request.value(forHTTPHeaderField: "Idempotency-Key") {
            writeKeys.append(key)
        }
    }

    private func response(_ request: URLRequest, _ status: Int, _ body: String) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}
