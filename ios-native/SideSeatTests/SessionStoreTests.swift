import CryptoKit
import Foundation
import Testing
import UserNotifications
@testable import SideSeat

@Suite("Authenticated networking", .serialized)
struct SessionStoreTests {
    @Test("The app language follows first-party support links without replacing the destination")
    func supportLinkLanguage() throws {
        let page = try #require(URL(string: "https://sideseat.de/support?topic=app&lang=zh-CN#billing"))
        for language in [AppLanguage.german, .simplifiedChinese, .english] {
            let output = AppLocalization.localizedSupportURL(page, language: language)
            #expect(output.absoluteString == "https://sideseat.de/support?topic=app&lang=\(language.rawValue)#billing")
        }
        let external = try #require(URL(string: "https://sideseat.de.example.invalid/support?lang=en"))
        #expect(AppLocalization.localizedSupportURL(external, language: .german) == external)
    }

    @Test("Closing the tutorial does not wait for dismissal synchronization")
    @MainActor
    func tutorialClosesBeforeSynchronization() async throws {
        let transport = AuthTestTransport()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: MemoryCredentialStore(),
            device: .test
        )
        await store.login(identifier: "test_001", password: "Password123")
        let userID = try #require(store.currentUser?.id)
        defer {
            UserDefaults.standard.removeObject(forKey: "sideseat.productTutorial.dismissed." + userID)
            UserDefaults.standard.removeObject(forKey: "sideseat.productTutorial.step." + userID)
        }
        let controller = ProductTutorialController()
        var selectedTab: AppTab = .me
        controller.replay(for: userID) { selectedTab = $0 }
        controller.advance { selectedTab = $0 }
        let dismissal = Task {
            await controller.dismiss(using: store) { selectedTab = $0 }
        }
        await transport.waitUntilTutorialDismissStarted()
        #expect(!controller.isPresented)
        #expect(selectedTab == .discover)
        #expect(UserDefaults.standard.bool(forKey: "sideseat.productTutorial.dismissed." + userID))
        controller.replay(for: userID) { selectedTab = $0 }
        await transport.finishTutorialDismiss()
        await dismissal.value
        #expect(controller.isPresented)
        #expect(store.currentUser?.productTutorialDismissedAt == "2026-09-22T00:00:00Z")
    }

    @Test("Signup normalizes the username, signs in, and persists credentials")
    @MainActor
    func signupCompletesNativeAuthentication() async throws {
        let transport = AuthTestTransport()
        let credentialStore = MemoryCredentialStore()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        let issue = await store.signup(
            displayName: "Live Student",
            username: "  Mixed_CASE  ",
            password: "Password123",
            school: "TUM",
            studentStatus: "CURRENT_STUDENT",
            degreeLevel: "MASTER",
            semester: 3,
            graduationYear: nil
        )

        #expect(issue == nil)
        #expect(store.phase == .signedIn)
        #expect(store.currentUser?.id == "signup-user")
        #expect(store.currentUser?.username == "mixed_case")
        #expect(store.accessTokenForStreaming == "access-signup")
        #expect(await credentialStore.refreshToken() == "refresh-signup")
        #expect(try await credentialStore.cachedUser()?.id == "signup-user")
        #expect(
            await transport.signupCapture == SignupCapture(
                displayName: "Live Student",
                username: "mixed_case",
                school: "TUM",
                studentStatus: "CURRENT_STUDENT",
                degreeLevel: "MASTER",
                semester: 3,
                graduationYear: nil
            )
        )
    }

    @MainActor
    @Test("Retry signs in once after confirmed signup, but a missing signup response remains ambiguous")
    func signupResponseBoundary() async throws {
        for interruption in ["/api/auth/signup", "/api/v1/auth/login"] {
            let transport = AuthTestTransport(interruptOnce: interruption)
            let store = SessionStore(apiClient: APIClient(environment: .test, transport: transport),
                                     credentialStore: MemoryCredentialStore(), device: .test)
            var username: String?
            let issue = await store.signup(displayName: "Live Student", username: " MIXED_CASE ",
                                           password: "Password123", school: "TUM", studentStatus: "CURRENT_STUDENT",
                                           degreeLevel: "MASTER", semester: 3, graduationYear: nil,
                                           retryLogin: { username = $0 })
            #expect(issue != nil)
            #expect(store.currentUser == nil)
            if interruption == "/api/auth/signup" {
                #expect(username == nil)
            } else {
                #expect(username == "mixed_case")
                await store.login(identifier: try #require(username), password: "Password123")
                #expect(store.currentUser?.id == "signup-user")
            }
            #expect(await transport.registrationCount == 1)
        }
    }

    @Test("Password reset signs in with the returned username, not the private recovery address")
    @MainActor
    func passwordResetCompletesNativeAuthentication() async throws {
        let transport = AuthTestTransport()
        let credentialStore = MemoryCredentialStore()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        let sendIssue = await store.sendPasswordResetOTP(email: "  Student@TUM.DE  ")
        #expect(sendIssue == nil)
        #expect(await transport.passwordResetEmail == "student@tum.de")

        let resetIssue = await store.resetPassword(
            email: "  Student@TUM.DE  ",
            code: " 123456 ",
            password: "NewPassword123",
            confirmPassword: "NewPassword123"
        )

        #expect(resetIssue == nil)
        #expect(
            await transport.passwordResetCapture == PasswordResetCapture(
                email: "student@tum.de",
                code: "123456",
                password: "NewPassword123",
                confirmPassword: "NewPassword123"
            )
        )
        #expect(store.phase == .signedIn)
        #expect(store.currentUser?.id == "reset-user")
        #expect(store.currentUser?.username == "reset_student")
        #expect(store.accessTokenForStreaming == "access-reset")
        #expect(await credentialStore.refreshToken() == "refresh-reset")
    }

    @MainActor
    @Test("An interrupted deletion response does not imply cancellation or confirmed erasure")
    func deletionInterrupted() async throws {
        let transport = AuthTestTransport(interruptOnce: "/api/v1/me")
        let store = SessionStore(apiClient: APIClient(environment: .test, transport: transport),
                                 credentialStore: MemoryCredentialStore(), device: .test)
        await store.login(identifier: "test_001", password: "Password123")
        let username = try #require(store.currentUser?.username)
        let issue = await store.deleteAccount(confirmUsername: username)
        #expect(issue == AppLocalization.string("Deletion could not be confirmed. Reconnect and check your account before trying again."))
        #expect(store.currentUser?.username == username)
    }

    @Test("Password reset validation never reaches the network")
    @MainActor
    func passwordResetValidationStopsInvalidRequests() async {
        let transport = AuthTestTransport()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: MemoryCredentialStore(),
            device: .test
        )

        let invalidEmail = await store.sendPasswordResetOTP(email: "not-an-email")
        #expect(invalidEmail != nil)

        let mismatched = await store.resetPassword(
            email: "student@tum.de",
            code: "123456",
            password: "NewPassword123",
            confirmPassword: "DifferentPassword123"
        )
        #expect(mismatched == AppLocalization.string("Passwords do not match."))
        #expect(await transport.passwordResetEmail == nil)
        #expect(await transport.passwordResetCapture == nil)
    }

    @Test("Concurrent unauthorized requests share one refresh")
    @MainActor
    func concurrentUnauthorizedRequestsShareRefresh() async throws {
        let transport = AuthTestTransport()
        let credentialStore = MemoryCredentialStore()
        let client = APIClient(environment: .test, transport: transport)
        let store = SessionStore(
            apiClient: client,
            credentialStore: credentialStore,
            device: .test
        )

        await store.login(identifier: "test_001", password: "Password123")
        #expect(store.phase == .signedIn)

        async let first: APIEnvelope<TestValue> = store.sendAuthorized("api/v1/protected")
        async let second: APIEnvelope<TestValue> = store.sendAuthorized("api/v1/protected")
        let responses = try await (first, second)

        #expect(responses.0.data.value == "ok")
        #expect(responses.1.data.value == "ok")
        #expect(await transport.refreshCount == 1)
        #expect(await transport.expiredAccessCount == 2)
        #expect(await credentialStore.refreshToken() == "refresh-new")
    }

    @Test("Late data, documents and upload retries cannot outlive their login")
    @MainActor
    func delayedAuthorizedResponses() async throws {
        for scenario in AuthTestTransport.DelayedReply.allCases {
            let transport = AuthTestTransport()
            let credentials = MemoryCredentialStore()
            let store = SessionStore(
                apiClient: APIClient(environment: .test, transport: transport),
                credentialStore: credentials, device: .test
            )
            await store.login(identifier: "test_001", password: "Password123")
            await transport.delay(scenario)
            let pending = Task<APIEnvelope<TestValue>, Error> {
                if scenario == .read {
                    return try await store.sendAuthorized("api/v1/test-delayed")
                }
                return try await store.uploadAuthorized(
                    "api/v1/test-delayed",
                    file: MultipartUploadFile(
                        fieldName: "file", fileName: "proof.pdf", mimeType: "application/pdf",
                        data: Data([1, 2, 3])
                    ),
                    fields: [:], idempotencyKey: "test-old-proof"
                )
            }
            await transport.waitForDelayedRequest()
            await store.logout()
            let sameAccount = scenario == .read
            await store.login(identifier: sameAccount ? "test_001" : "test_002", password: "Password123")
            await transport.releaseDelayedRequest()
            do {
                _ = try await pending.value
                Issue.record("An old response escaped into the next login")
            } catch SessionError.authenticationRequired {}
            #expect(store.currentUser?.id == (sameAccount ? "user-1" : "user-2"))
            #expect(await credentials.refreshToken() == (sameAccount ? "refresh-old" : "refresh-user-2"))
            let refreshedBeforeSwitch = scenario == .retriedUpload
            #expect(await transport.refreshCount == (refreshedBeforeSwitch ? 1 : 0))
            let expected = refreshedBeforeSwitch ? ["Bearer access-old", "Bearer access-new"] : ["Bearer access-old"]
            #expect(await transport.delayedHeaders == expected)
        }
    }

    @Test("A same-login file retry preserves the idempotency key and refreshes exactly once")
    @MainActor
    func authorizedFileRefresh() async throws {
        let transport = AuthTestTransport()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: MemoryCredentialStore(), device: .test
        )
        await store.login(identifier: "test_001", password: "Password123")
        let response: APIEnvelope<TestValue> = try await store.uploadAuthorized(
            "api/v1/protected",
            file: MultipartUploadFile(
                fieldName: "file", fileName: "proof.pdf", mimeType: "application/pdf", data: Data([1])
            ),
            fields: [:], idempotencyKey: "test-same-proof"
        )
        #expect(response.data.value == "ok")
        #expect(await transport.refreshCount == 1)
        #expect(await transport.protectedKeys == ["test-same-proof", "test-same-proof"])
    }

    @Test("Authorized writes refresh once after unauthorized")
    @MainActor
    func authorizedWriteRefreshesOnce() async throws {
        let transport = AuthTestTransport()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: MemoryCredentialStore(),
            device: .test
        )
        await store.login(identifier: "test_001", password: "Password123")

        let response: APIEnvelope<TestValue> = try await store.sendAuthorized(
            "api/v1/protected",
            method: .post,
            body: TestBody(value: "safe-after-refresh"),
            idempotencyKey: "test-write-refresh"
        )

        #expect(response.data.value == "ok")
        #expect(await transport.refreshCount == 1)
        #expect(await transport.expiredAccessCount == 1)
    }

    @MainActor
    @Test("Foreground renews an active push lease daily and after clock rollback")
    func pushLeaseRenewal() {
        let now = Date()
        #expect(PushRegistration.needsRenewal(since: nil, now: now))
        #expect(!PushRegistration.needsRenewal(since: now.addingTimeInterval(-86_399), now: now))
        #expect(PushRegistration.needsRenewal(since: now.addingTimeInterval(-86_400), now: now))
        #expect(PushRegistration.needsRenewal(since: now.addingTimeInterval(30), now: now))
    }

    @MainActor
    @Test("A late registration with no receipt is revoked before a new account binds the same token")
    func delayedPushRegistration() async throws {
        let keys = ["sideseat.apns-device-token", "sideseat.push.registration", "sideseat.push.removals", "sideseat.push.installation"]
        let previous = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer {
            for (key, value) in zip(keys, previous) { UserDefaults.standard.set(value, forKey: key) }
        }
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        let transport = AuthTestTransport()
        let store = SessionStore(apiClient: APIClient(environment: .test, transport: transport),
                                 credentialStore: MemoryCredentialStore(), device: .test)
        let token = Data([0x03, 0x05])
        await store.login(identifier: "test_001", password: "Password123")
        let first = Task { await PushRegistration.syncDeviceToken(token, using: store) { .authorized } }
        await transport.waitForPush()
        await store.logout()
        #expect(!store.pushIsSynced)
        #expect(await transport.pushEvents == ["POST"])
        let pending = try #require(UserDefaults.standard.data(forKey: keys[2]))
        #expect(!String(decoding: pending, as: UTF8.self).contains("user-1"))
        #expect(PushDeviceTokenStore.currentToken == nil)
        #expect(!PushRegistration.acceptsRemoteNotification(tag: nil))
        await store.login(identifier: "test_002", password: "Password123")
        await PushRegistration.syncDeviceToken(token, using: store) { .authorized }
        #expect(await transport.pushEvents == ["POST"])
        await transport.dropPushReply()
        await first.value
        #expect(await transport.pushEvents == ["POST", "DELETE", "POST"])
        let generations = await transport.pushKeys
        #expect(generations.count == 3)
        if generations.count == 3 {
            #expect(generations[0] == generations[1])
            #expect(generations[1] != generations[2])
        }
        #expect(await transport.pushGenerations == [1, 1, 2])
        let ids = await transport.pushInstallationIDs
        #expect(Set(ids).count == 1)
        #expect(UUID(uuidString: ids.first ?? "") != nil)
        #expect(store.pushIsSynced)
        func tag(for key: String) -> String {
            let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
            return SHA256.hash(data: Data(("notice:" + hash).utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        }
        let currentTag = tag(for: try #require(generations.last))
        #expect(PushRegistration.acceptsRemoteNotification(tag: currentTag))
        #expect(!PushRegistration.acceptsRemoteNotification(tag: nil))
        #expect(!PushRegistration.acceptsRemoteNotification(tag: tag(for: generations[0])))
        await PushRegistration.syncDeviceToken(token, using: store) { .authorized }
        #expect(await transport.pushEvents == ["POST", "DELETE", "POST"])
        var record = try #require(UserDefaults.standard.data(forKey: keys[1]))
        var decoded = try #require(JSONSerialization.jsonObject(with: record) as? [String: Any])
        decoded.removeValue(forKey: "renewedAt")
        record = try JSONSerialization.data(withJSONObject: decoded)
        UserDefaults.standard.set(record, forKey: keys[1])
        await PushRegistration.syncDeviceToken(token, using: store) { .authorized }
        #expect(await transport.pushGenerations == [1, 1, 2, 2])
        #expect(PushRegistration.acceptsRemoteNotification(tag: currentTag))
        await store.logout()
        #expect(!PushRegistration.acceptsRemoteNotification(tag: currentTag))
        #expect(!store.pushIsSynced)
    }

    @Test("A delayed APNs callback cannot opt the device back in without permission")
    @MainActor
    func pushCallbackWithoutPermission() async throws {
        let keys = ["sideseat.apns-device-token", "sideseat.push.registration", "sideseat.push.removals", "sideseat.push.installation"]
        let previous = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer {
            for (key, value) in zip(keys, previous) { UserDefaults.standard.set(value, forKey: key) }
        }
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        let transport = AuthTestTransport()
        await transport.respondImmediatelyToPush()
        let store = SessionStore(apiClient: APIClient(environment: .test, transport: transport),
                                 credentialStore: MemoryCredentialStore(), device: .test)
        await store.login(identifier: "test_001", password: "Password123")
        let token = Data([0x08, 0x14])
        await PushRegistration.syncDeviceToken(token, using: store) { .notDetermined }
        await PushRegistration.syncDeviceToken(token, using: store) { .denied }
        #expect(await transport.pushEvents.isEmpty)
        #expect(PushDeviceTokenStore.currentToken == nil)
        #expect(!store.pushIsSynced)
        await PushRegistration.syncDeviceToken(token, using: store) { .authorized }
        #expect(store.pushIsSynced)
        #expect(await transport.pushEvents == ["POST"])
        await PushRegistration.syncDeviceToken(token, using: store) { .denied }
        #expect(!store.pushIsSynced)
        #expect(PushDeviceTokenStore.currentToken == nil)
        #expect(await transport.pushEvents == ["POST", "DELETE"])
        await PushRegistration.syncDeviceToken(token, using: store) { .provisional }
        #expect(store.pushIsSynced)
        #expect(await transport.pushGenerations == [1, 1, 2])
        // A slower, older callback or a read started under another login
        // cannot overwrite the latest device token.
        await PushRegistration.syncDeviceToken(Data([0x02]), using: store) {
            await PushRegistration.syncDeviceToken(Data([0x03]), using: store) { .ephemeral }
            return .authorized
        }
        #expect(PushDeviceTokenStore.currentToken == "03")
        #expect(await transport.pushGenerations == [1, 1, 2, 3, 2])
        await PushRegistration.syncDeviceToken(token, using: store) {
            await store.logout()
            await store.login(identifier: "test_002", password: "Password123")
            return .authorized
        }
        #expect(await transport.pushEvents == ["POST", "DELETE", "POST", "POST", "DELETE", "DELETE"])
        #expect(!store.pushIsSynced)
        #expect(PushDeviceTokenStore.currentToken == nil)
        await store.logout()
    }

    @Test("Denial retires the in-flight registration even when its response was lost")
    @MainActor
    func pushRevokeDuringRegistration() async {
        let keys = ["sideseat.apns-device-token", "sideseat.push.registration", "sideseat.push.removals", "sideseat.push.installation"]
        let previous = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer {
            for (key, value) in zip(keys, previous) { UserDefaults.standard.set(value, forKey: key) }
        }
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        let transport = AuthTestTransport()
        let store = SessionStore(apiClient: APIClient(environment: .test, transport: transport),
                                 credentialStore: MemoryCredentialStore(), device: .test)
        await store.login(identifier: "test_001", password: "Password123")
        let token = Data([0x02, 0x08])
        let first = Task { await PushRegistration.syncDeviceToken(token, using: store) { .authorized } }
        await transport.waitForPush()
        await PushRegistration.syncDeviceToken(token, using: store) { .denied }
        await transport.dropPushReply()
        await first.value
        #expect(!store.pushIsSynced)
        #expect(PushDeviceTokenStore.currentToken == nil)
        #expect(await transport.pushEvents == ["POST", "DELETE"])
        await PushRegistration.syncDeviceToken(token, using: store) { .authorized }
        #expect(await transport.pushGenerations == [1, 1, 2])
        #expect(store.pushIsSynced)
        await store.logout()
    }

    @Test("Logout followed by another login adopts only the new account")
    @MainActor
    func logoutThenLoginUsesNewAccount() async throws {
        let transport = AuthTestTransport()
        let credentialStore = MemoryCredentialStore()
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        await store.login(identifier: "test_001", password: "Password123")
        #expect(store.currentUser?.id == "user-1")
        #expect(await credentialStore.refreshToken() == "refresh-old")

        PushDeviceTokenStore.remember("test-apns-token")
        await store.logout()
        #expect(store.phase == .signedOut)
        #expect(store.currentUser == nil)
        #expect(store.accessTokenForStreaming == nil)
        #expect(await credentialStore.refreshToken() == nil)
        #expect(await transport.logoutPushToken == "test-apns-token")

        await store.login(identifier: "test_002", password: "Password123")
        #expect(store.phase == .signedIn)
        #expect(store.currentUser?.id == "user-2")
        #expect(store.currentUser?.username == "test_002")
        #expect(store.accessTokenForStreaming == "access-user-2")
        #expect(await credentialStore.refreshToken() == "refresh-user-2")
    }

    @Test("Cached identity is available while a slow refresh is still running")
    @MainActor
    func cachedIdentityPrecedesSlowNetworkRefresh() async {
        let transport = AuthTestTransport(refreshBehavior: .slowSuccess)
        let credentialStore = MemoryCredentialStore(
            token: "refresh-old",
            user: .sessionTest
        )
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        let restore = Task { await store.restoreSession() }
        await transport.waitUntilRefreshStarted()

        #expect(store.currentUser?.id == "user-1")
        #expect(store.canPresentAppShell)
        #expect(store.phase == .restoring)

        await restore.value
        #expect(store.phase == .signedIn)
        #expect(store.accessTokenForStreaming == "access-new")
        #expect(!store.isOffline)
    }

    @Test("Offline cold launch preserves the cached account and refresh token")
    @MainActor
    func offlineColdLaunchKeepsCachedSession() async throws {
        let transport = AuthTestTransport(refreshBehavior: .offline)
        let credentialStore = MemoryCredentialStore(
            token: "refresh-old",
            user: .sessionTest
        )
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        await store.restoreSession()

        #expect(store.phase == .signedIn)
        #expect(store.currentUser?.id == "user-1")
        #expect(store.canPresentAppShell)
        #expect(store.isOffline)
        #expect(store.accessTokenForStreaming == nil)
        #expect(await credentialStore.refreshToken() == "refresh-old")
        #expect(try await credentialStore.cachedUser()?.id == "user-1")
    }

    @Test("An offline cached account can answer the system prompt and revoke a previous binding")
    @MainActor
    func offlinePermissionRoundTrip() async {
        let keys = ["sideseat.apns-device-token", "sideseat.push.registration", "sideseat.push.removals", "sideseat.push.installation"]
        let previous = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer {
            for (key, value) in zip(keys, previous) { UserDefaults.standard.set(value, forKey: key) }
        }
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        let transport = AuthTestTransport(refreshBehavior: .offline)
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: MemoryCredentialStore(token: "refresh-old", user: .sessionTest), device: .test
        )
        await store.restoreSession()
        #expect(store.isOffline && !store.canMakeAuthenticatedRequests)
        PushDeviceTokenStore.remember("local-placeholder")
        var status = UNAuthorizationStatus.notDetermined
        var prompts = 0
        await PushRegistration.requestAndRegister(using: store, prompt: false, authorization: { status },
                                                  requestPermission: { prompts += 1 })
        #expect(prompts == 0)
        await PushRegistration.requestAndRegister(using: store, authorization: { status }, requestPermission: {
            prompts += 1
            status = .authorized
        })
        #expect(prompts == 1)
        #expect(!store.pushIsSynced)
        #expect(PushDeviceTokenStore.currentToken == "local-placeholder")
        await PushRegistration.requestAndRegister(using: store, prompt: false, authorization: { .denied })
        #expect(PushDeviceTokenStore.currentToken == nil)
        #expect(await transport.pushEvents.isEmpty)
    }

    @Test("An explicitly invalid refresh token clears the cached account")
    @MainActor
    func unauthorizedRefreshSignsOut() async throws {
        let transport = AuthTestTransport(refreshBehavior: .unauthorized)
        let credentialStore = MemoryCredentialStore(
            token: "expired-refresh",
            user: .sessionTest
        )
        let store = SessionStore(
            apiClient: APIClient(environment: .test, transport: transport),
            credentialStore: credentialStore,
            device: .test
        )

        await store.restoreSession()

        #expect(store.phase == .signedOut)
        #expect(store.currentUser == nil)
        #expect(!store.isOffline)
        #expect(await credentialStore.refreshToken() == nil)
        #expect(try await credentialStore.cachedUser() == nil)
    }

    @Test("API errors retain authoritative top-level recovery focus")
    func errorRecoverySurvivesClientDecoding() async throws {
        let client = APIClient(
            environment: .test,
            transport: RecoveryErrorTransport()
        )

        do {
            let _: APIEnvelope<TestValue> = try await client.send("api/v1/test-recovery")
            Issue.record("Expected the request to fail with a typed recovery payload.")
        } catch let error as APIClientError {
            guard case .server(let status, let payload) = error else {
                Issue.record("Expected a server error, got \(error).")
                return
            }
            #expect(status == 409)
            #expect(payload.code == "ACTION_PLAN_PENDING")
            #expect(payload.recovery?.action == "OPEN_PLAN")
            #expect(payload.recovery?.focus.type == "PLAN")
            #expect(payload.recovery?.focus.connectionId == "connection-1")
            #expect(payload.recovery?.focus.commitmentId == "commitment-1")
            #expect(payload.recovery?.focus.revisionId == "revision-1")
        }
    }

    @Test("OpenAPI date-time request fields are encoded as ISO 8601 strings")
    func openAPIDatesEncodeAsStrings() async throws {
        let transport = DateEncodingTransport()
        let client = APIClient(environment: .test, transport: transport)
        let start = Date(timeIntervalSince1970: 1_788_256_800)
        let end = start.addingTimeInterval(3_600)

        let _: APIEnvelope<TestValue> = try await client.send(
            "api/v1/test-date-encoding",
            method: .post,
            body: OpenAPIDateBody(startTime: start, endTime: end)
        )

        let encodedStart = try #require(await transport.startTime)
        let encodedEnd = try #require(await transport.endTime)
        let formatter = ISO8601DateFormatter()
        #expect(formatter.date(from: encodedStart) == start)
        #expect(formatter.date(from: encodedEnd) == end)
    }
}

private struct TestValue: Decodable, Sendable {
    let value: String
}

private actor RecoveryErrorTransport: APITransport {
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let data = Data(
            """
            {
              "error": {
                "code": "ACTION_PLAN_PENDING",
                "message": "Open the existing plan.",
                "retryable": false
              },
              "recovery": {
                "action": "OPEN_PLAN",
                "focus": {
                  "type": "PLAN",
                  "connectionId": "connection-1",
                  "commitmentId": "commitment-1",
                  "revisionId": "revision-1"
                }
              }
            }
            """.utf8
        )
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 409,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        return (data, response)
    }
}

private struct OpenAPIDateBody: Encodable, Sendable {
    let startTime: Date
    let endTime: Date
}

private actor DateEncodingTransport: APITransport {
    private(set) var startTime: String?
    private(set) var endTime: String?

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if let body = request.httpBody,
           let json = try JSONSerialization.jsonObject(with: body) as? [String: Any]
        {
            startTime = json["startTime"] as? String
            endTime = json["endTime"] as? String
        }
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(#"{"data":{"value":"ok"}}"#.utf8), response)
    }
}

#if DEBUG
@Suite("App environment test override")
struct AppEnvironmentOverrideTests {
    @Test("Development UI tests may use a loopback API")
    func acceptsExplicitLoopbackOverride() {
        let override = AppEnvironment.debugAPIBaseURLOverride(
            deployment: .development,
            arguments: ["SideSeat", "--ui-testing-local-api"],
            environment: ["SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3000"]
        )

        #expect(override == URL(string: "http://127.0.0.1:3000"))
    }

    @Test("The override requires the explicit UI-test launch flag")
    func rejectsMissingLaunchFlag() {
        let override = AppEnvironment.debugAPIBaseURLOverride(
            deployment: .development,
            arguments: ["SideSeat"],
            environment: ["SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3000"]
        )

        #expect(override == nil)
    }

    @Test("The override cannot redirect tests to a remote API")
    func rejectsRemoteURL() {
        let override = AppEnvironment.debugAPIBaseURLOverride(
            deployment: .development,
            arguments: ["SideSeat", "--ui-testing-local-api"],
            environment: ["SIDESEAT_API_BASE_URL_OVERRIDE": "https://api.sideseat.de"]
        )

        #expect(override == nil)
    }

    @Test("Production ignores all UI-test API overrides")
    func rejectsProductionOverride() {
        let override = AppEnvironment.debugAPIBaseURLOverride(
            deployment: .production,
            arguments: ["SideSeat", "--ui-testing-local-api"],
            environment: ["SIDESEAT_API_BASE_URL_OVERRIDE": "http://127.0.0.1:3000"]
        )

        #expect(override == nil)
    }
}
#endif

private struct TestBody: Encodable, Sendable {
    let value: String
}

private struct SignupCapture: Equatable, Sendable {
    let displayName: String
    let username: String
    let school: String
    let studentStatus: String
    let degreeLevel: String
    let semester: Int?
    let graduationYear: Int?
}

private struct PasswordResetCapture: Equatable, Sendable {
    let email: String
    let code: String
    let password: String
    let confirmPassword: String
}

private actor MemoryCredentialStore: CredentialStore {
    private var token: String?
    private var user: CurrentUser?

    init(token: String? = nil, user: CurrentUser? = nil) {
        self.token = token
        self.user = user
    }

    func refreshToken() -> String? {
        token
    }

    func save(refreshToken: String) {
        token = refreshToken
    }

    func cachedUser() async throws -> CurrentUser? {
        user
    }

    func saveCachedUser(_ user: CurrentUser) async throws {
        self.user = user
    }

    func clear() {
        token = nil
        user = nil
    }
}

private actor AuthTestTransport: APITransport {
    enum RefreshBehavior: Sendable {
        case slowSuccess
        case offline
        case unauthorized
    }

    enum DelayedReply: CaseIterable, Sendable {
        case read, upload, rejectedUpload, retriedUpload
    }
    private var delayedReply: DelayedReply?
    private var arrival: CheckedContinuation<Void, Never>?
    private var release: CheckedContinuation<Void, Never>?
    private(set) var delayedHeaders: [String] = []
    private(set) var protectedKeys: [String] = []

    func delay(_ reply: DelayedReply) {
        delayedReply = reply
    }

    func waitForDelayedRequest() async {
        if release == nil { await withCheckedContinuation { arrival = $0 } }
    }

    func releaseDelayedRequest() {
        release?.resume()
        release = nil
    }

    private var interruptOnce: String?
    private(set) var registrationCount = 0
    private let refreshBehavior: RefreshBehavior
    private(set) var refreshCount = 0
    private(set) var expiredAccessCount = 0
    private(set) var logoutPushToken: String?
    private(set) var pushEvents: [String] = []
    private(set) var pushKeys: [String] = []
    private(set) var pushInstallationIDs: [String] = []
    private(set) var pushGenerations: [Int] = []
    private var waitingForPush: CheckedContinuation<Void, Never>?
    private var pushReply: CheckedContinuation<Void, Never>?
    private var pauseFirstPush = true

    func respondImmediatelyToPush() { pauseFirstPush = false }

    func waitForPush() async {
        if pushReply == nil { await withCheckedContinuation { waitingForPush = $0 } }
    }

    func dropPushReply() {
        pushReply?.resume()
        pushReply = nil
    }

    private(set) var signupCapture: SignupCapture?
    private(set) var passwordResetEmail: String?
    private(set) var passwordResetCapture: PasswordResetCapture?
    private var refreshStarted = false
    private var refreshStartWaiters: [CheckedContinuation<Void, Never>] = []
    private var tutorialDismissContinuation: CheckedContinuation<Void, Never>?
    private var tutorialDismissStartWaiter: CheckedContinuation<Void, Never>?

    func waitUntilTutorialDismissStarted() async {
        if tutorialDismissContinuation != nil { return }
        await withCheckedContinuation { tutorialDismissStartWaiter = $0 }
    }

    func finishTutorialDismiss() {
        tutorialDismissContinuation?.resume()
        tutorialDismissContinuation = nil
    }

    init(refreshBehavior: RefreshBehavior = .slowSuccess, interruptOnce: String? = nil) {
        self.interruptOnce = interruptOnce
        self.refreshBehavior = refreshBehavior
    }

    func waitUntilRefreshStarted() async {
        if refreshStarted { return }
        await withCheckedContinuation { continuation in
            refreshStartWaiters.append(continuation)
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let path = request.url?.path ?? ""
        if path == "/api/auth/signup" { registrationCount += 1 }
        if interruptOnce == path {
            interruptOnce = nil
            throw URLError(.networkConnectionLost)
        }
        switch path {
        case "/api/v1/me/product-tutorial/dismiss":
            await withCheckedContinuation { continuation in
                tutorialDismissContinuation = continuation
                tutorialDismissStartWaiter?.resume()
                tutorialDismissStartWaiter = nil
            }
            return response(
                for: request, status: 200,
                body: #"{"data":{"saved":true,"productTutorialDismissedAt":"2026-09-22T00:00:00Z"}}"#
            )
        case "/api/auth/signup":
            let body = jsonBody(from: request)
            signupCapture = SignupCapture(
                displayName: body?["displayName"] as? String ?? "",
                username: body?["username"] as? String ?? "",
                school: body?["school"] as? String ?? "",
                studentStatus: body?["studentStatus"] as? String ?? "",
                degreeLevel: body?["degreeLevel"] as? String ?? "",
                semester: body?["semester"] as? Int,
                graduationYear: body?["graduationYear"] as? Int
            )
            return response(
                for: request,
                status: 201,
                body: #"{"data":{"userId":"signup-user","onboardingComplete":true}}"#
            )
        case "/api/auth/forgot-password/send-otp":
            passwordResetEmail = jsonBody(from: request)?["email"] as? String
            return response(for: request, status: 200, body: #"{"data":{"sent":true}}"#)
        case "/api/auth/forgot-password/reset":
            let body = jsonBody(from: request)
            passwordResetCapture = PasswordResetCapture(
                email: body?["email"] as? String ?? "",
                code: body?["code"] as? String ?? "",
                password: body?["password"] as? String ?? "",
                confirmPassword: body?["confirmPassword"] as? String ?? ""
            )
            return response(for: request, status: 200, body: #"{"data":{"userId":"reset-user","username":"reset_student"}}"#)
        case "/api/v1/auth/login":
            let identifier = loginIdentifier(from: request)
            if identifier == "mixed_case" {
                return response(
                    for: request,
                    status: 200,
                    body: authBody(
                        access: "access-signup",
                        refresh: "refresh-signup",
                        userID: "signup-user",
                        username: "mixed_case"
                    )
                )
            }
            if identifier == "test_002" {
                return response(
                    for: request,
                    status: 200,
                    body: authBody(
                        access: "access-user-2",
                        refresh: "refresh-user-2",
                        userID: "user-2",
                        username: "test_002"
                    )
                )
            }
            if identifier == "reset_student" {
                return response(
                    for: request,
                    status: 200,
                    body: authBody(
                        access: "access-reset",
                        refresh: "refresh-reset",
                        userID: "reset-user",
                        username: "reset_student"
                    )
                )
            }
            return response(for: request, status: 200, body: authBody(access: "access-old", refresh: "refresh-old"))
        case "/api/v1/push/devices":
            pushEvents.append(request.httpMethod ?? "")
            pushKeys.append(jsonBody(from: request)?["revocationKey"] as? String ?? "")
            pushInstallationIDs.append(jsonBody(from: request)?["installationId"] as? String ?? "")
            pushGenerations.append(jsonBody(from: request)?["generation"] as? Int ?? 0)
            if request.httpMethod == "DELETE" {
                return response(for: request, status: 200, body: #"{"data":{"removed":true}}"#)
            }
            if pauseFirstPush && pushEvents.count == 1 {
                await withCheckedContinuation { continuation in
                    pushReply = continuation
                    waitingForPush?.resume()
                    waitingForPush = nil
                }
                throw URLError(.networkConnectionLost)
            }
            return response(for: request, status: 201, body: #"{"data":{"saved":true}}"#)
        case "/api/v1/auth/logout":
            logoutPushToken = jsonBody(from: request)?["pushToken"] as? String
            return response(for: request, status: 200, body: #"{"data":{"revoked":true}}"#)
        case "/api/v1/auth/refresh":
            refreshCount += 1
            markRefreshStarted()
            switch refreshBehavior {
            case .slowSuccess:
                try await Task.sleep(for: .milliseconds(120))
                return response(for: request, status: 200, body: authBody(access: "access-new", refresh: "refresh-new"))
            case .offline:
                throw URLError(.notConnectedToInternet)
            case .unauthorized:
                return response(
                    for: request,
                    status: 401,
                    body: #"{"error":{"code":"REFRESH_TOKEN_EXPIRED","message":"The session has expired.","field":null,"retryable":false,"requestId":"request-refresh"}}"#
                )
            }
        case "/api/v1/test-delayed":
            delayedHeaders.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
            let expired = #"{"error":{"code":"UNAUTHORIZED","message":"Expired","field":null,"retryable":false,"requestId":"old"}}"#
            if delayedReply == .retriedUpload, delayedHeaders.count == 1 {
                return response(for: request, status: 401, body: expired)
            }
            if let reply = delayedReply {
                delayedReply = nil
                await withCheckedContinuation { continuation in
                    release = continuation
                    arrival?.resume()
                    arrival = nil
                }
                if reply == .rejectedUpload { return response(for: request, status: 401, body: expired) }
            }
            return response(for: request, status: 200, body: #"{"data":{"value":"old"}}"#)
        case "/api/v1/protected":
            protectedKeys.append(request.value(forHTTPHeaderField: "Idempotency-Key") ?? "")
            if request.value(forHTTPHeaderField: "Authorization") == "Bearer access-new" {
                return response(for: request, status: 200, body: #"{"data":{"value":"ok"}}"#)
            }
            expiredAccessCount += 1
            try await Task.sleep(for: .milliseconds(80))
            return response(
                for: request,
                status: 401,
                body: #"{"error":{"code":"UNAUTHORIZED","message":"Expired","field":null,"retryable":false,"requestId":"request-1"}}"#
            )
        default:
            return response(for: request, status: 404, body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":null,"retryable":false,"requestId":"request-2"}}"#)
        }
    }

    private func markRefreshStarted() {
        refreshStarted = true
        let waiters = refreshStartWaiters
        refreshStartWaiters.removeAll()
        waiters.forEach { $0.resume() }
    }

    private func response(
        for request: URLRequest,
        status: Int,
        body: String
    ) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }

    private func loginIdentifier(from request: URLRequest) -> String? {
        jsonBody(from: request)?["identifier"] as? String
    }

    private func jsonBody(from request: URLRequest) -> [String: Any]? {
        guard let data = request.httpBody else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    private func authBody(
        access: String,
        refresh: String,
        userID: String = "user-1",
        username: String = "test_001"
    ) -> String {
        """
        {"data":{"user":{"id":"\(userID)","username":"\(username)","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"\(access)","accessExpiresIn":900,"refreshToken":"\(refresh)","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}
        """
    }
}

private extension AppEnvironment {
    static let test = AppEnvironment(
        deployment: .development,
        apiBaseURL: URL(string: "https://api.sideseat.test")!,
        bundleIdentifier: "app.sideseat.mobile.tests",
        appVersion: "1.0.0",
        buildNumber: "1"
    )
}

private extension NativeDevice {
    static let test = NativeDevice(
        id: "device-1",
        name: "Test iPhone",
        appVersion: "1.0.0",
        platformVersion: "26.5"
    )
}

private extension CurrentUser {
    static let sessionTest = CurrentUser(
        id: "user-1",
        username: "test_001",
        nickname: "Test User",
        email: nil,
        phone: nil,
        avatarUrl: nil,
        tagline: nil,
        school: "TUM",
        studentStatus: "CURRENT_STUDENT",
        degreeLevel: nil,
        major: nil,
        semester: nil,
        graduationYear: nil,
        gender: "UNSPECIFIED",
        onboardingComplete: true,
        isGuest: false,
        verifiedStudent: true,
        studentVerificationStatus: "VERIFIED",
        usernameUpdatedAt: nil,
        productTutorialDismissedAt: "2026-01-01T00:00:00.000Z",
        locale: "en"
    )
}
