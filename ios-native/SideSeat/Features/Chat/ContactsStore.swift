import Foundation
import Observation

@MainActor
@Observable
final class ContactsStore {
    private(set) var contacts: [NativeContactRow] = []
    private(set) var searchHits: [NativeContactSearchHit] = []
    private(set) var isLoading = false
    private(set) var hasLoaded = false
    private(set) var isSearching = false
    private(set) var isMutating = false
    private(set) var issue: String?
    var searchQuery = ""

    #if DEBUG
    // Only the opt-in simulator contact test uses the real directory API.
    // Other authenticated fixtures, including live plan tests, stay synthetic.
    private func usesLoopbackRecipients(_ session: SessionStore) -> Bool {
        #if targetEnvironment(simulator)
        let process = ProcessInfo.processInfo
        let required = ["--ui-testing-authenticated", "--ui-testing-plan-recipients-local",
                        "--ui-testing-time-poll-live", "--ui-testing-local-api", "--ui-testing-ephemeral-credentials"]
        let endpoint = "http://127.0.0.1:3946"
        guard required.allSatisfy(process.arguments.contains),
              !process.arguments.contains("--ui-testing-plan-recipients"),
              process.environment["SIDESEAT_API_BASE_URL_OVERRIDE"] == endpoint,
              let configuration = try? AppEnvironment.load(from: .main),
              configuration.deployment == .development, configuration.apiBaseURL.absoluteString == endpoint,
              let token = process.environment["SIDESEAT_QA_ACCESS_TOKEN"], !token.isEmpty,
              token != "ui-test-access-token", session.accessToken == token else { return false }
        return true
        #else
        return false
        #endif
    }
    #endif

    func load(using session: SessionStore) async {
        isLoading = true
        issue = nil
        defer {
            isLoading = false
            hasLoaded = true
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated"), !usesLoopbackRecipients(session) {
            contacts = Self.uiTestingContacts
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeContactsPayload> = try await session.sendAuthorized("api/v1/contacts")
            contacts = response.data.contacts
        } catch {
            issue = error.localizedDescription
        }
    }

    func search(using session: SessionStore) async {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query.count >= 2 else {
            searchHits = []
            return
        }
        isSearching = true
        defer { isSearching = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            searchHits = Self.uiTestingContacts.map {
                NativeContactSearchHit(
                    id: $0.peer.id,
                    username: $0.peer.username,
                    nickname: $0.peer.nickname,
                    gender: nil,
                    avatarUrl: $0.peer.avatarUrl,
                    major: nil,
                    school: nil,
                    activeConnectionId: $0.connectionId
                )
            }.filter {
                $0.displayName.lowercased().contains(query.lowercased())
                    || $0.username.lowercased().contains(query.lowercased())
            }
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeContactSearchPayload> = try await session.sendAuthorized(
                "api/v1/contacts/search",
                queryItems: [URLQueryItem(name: "q", value: query)]
            )
            searchHits = response.data.hits
        } catch {
            issue = error.localizedDescription
        }
    }

    @discardableResult
    func add(peerID: String, using session: SessionStore) async -> String? {
        guard !isMutating else { return nil }
        isMutating = true
        issue = nil
        defer { isMutating = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return "ui-connection"
        }
        #endif

        do {
            let response: APIEnvelope<NativeContactAddResult> = try await session.sendAuthorized(
                "api/v1/contacts",
                method: .post,
                body: NativeContactAddRequest(peerId: peerID),
                idempotencyKey: UUID().uuidString
            )
            await load(using: session)
            return response.data.connectionId
        } catch {
            issue = error.localizedDescription
            return nil
        }
    }

    private static var uiTestingContacts: [NativeContactRow] {
        #if DEBUG
        UITestingChatFixtures.contacts
        #else
        []
        #endif
    }
}
