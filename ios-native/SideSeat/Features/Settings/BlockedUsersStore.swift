import Foundation
import Observation

struct NativeBlockedUser: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let blockedId: String
    let nickname: String?
    let username: String
    let avatarUrl: String?
    let createdAt: String

    var displayName: String {
        let trimmed = nickname?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? username : trimmed
    }

    var handle: String? {
        guard displayName != username, displayName != "@\(username)" else { return nil }
        return "@\(username)"
    }

    var identityLabel: String {
        guard let handle else { return displayName }
        return "\(displayName) · \(handle)"
    }
}

struct NativeBlockedUserList: Decodable, Sendable {
    let blocks: [NativeBlockedUser]
}

struct NativeUnblockUserResult: Decodable, Sendable {
    let unblocked: Bool
    let blockedId: String
}

@MainActor
@Observable
final class BlockedUsersStore {
    private struct Login: Equatable {
        let sessionID: ObjectIdentifier
        let generation: UInt64
        let userID: String?

        @MainActor init(_ session: SessionStore) {
            sessionID = ObjectIdentifier(session)
            generation = session.authorizationGeneration
            userID = session.currentUser?.id
        }
    }

    @ObservationIgnored private var owner: Login?
    @ObservationIgnored private var pendingKeys: [String: String] = [:]
    private(set) var blocks: [NativeBlockedUser] = []
    private var activeLoad: UUID?
    var isLoading: Bool { activeLoad != nil }
    private(set) var hasLoaded = false
    private(set) var isMutating = false
    private(set) var issue: String?

    #if DEBUG
    private var didLoadFixture = false
    #endif

    func clearIssue() {
        issue = nil
    }

    func load(using session: SessionStore) async {
        await load(using: session, excluding: nil)
    }

    private func load(using session: SessionStore, excluding removedID: String?) async {
        let login = Login(session)
        if owner != login {
            owner = login
            activeLoad = nil
            pendingKeys.removeAll()
            blocks = []
            hasLoaded = false
            isMutating = false
            #if DEBUG
            didLoadFixture = false
            #endif
        }
        guard !isLoading || removedID != nil else { return }
        let request = UUID()
        activeLoad = request
        issue = nil
        defer {
            if activeLoad == request {
                activeLoad = nil
                hasLoaded = true
            }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-blocked-users-load-error"), !hasLoaded {
                issue = AppLocalization.string("The network connection failed. Please try again.")
                return
            }
            if !didLoadFixture {
                didLoadFixture = true
                blocks = [
                    NativeBlockedUser(
                        id: "ui-block-1",
                        blockedId: "ui-blocked-user",
                        nickname: "Blocked Peer",
                        username: "blocked_peer",
                        avatarUrl: nil,
                        createdAt: "2026-07-01T12:00:00.000Z"
                    )
                ]
            }
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeBlockedUserList> = try await session.sendAuthorized(
                "api/v1/me/blocks"
            )
            guard activeLoad == request, login == Login(session) else { return }
            blocks = response.data.blocks.filter { $0.id != removedID }
            let currentIDs = Set(blocks.map(\.id))
            pendingKeys = pendingKeys.filter { currentIDs.contains($0.key) }
        } catch {
            guard activeLoad == request, login == Login(session) else { return }
            issue = error.localizedDescription
        }
    }

    @discardableResult
    func unblock(_ block: NativeBlockedUser, using session: SessionStore) async -> Bool {
        let login = Login(session)
        guard !isMutating, owner == login,
              blocks.contains(where: { $0.id == block.id && $0.blockedId == block.blockedId }) else {
            return false
        }
        isMutating = true
        issue = nil
        defer { if owner == login { isMutating = false } }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            blocks.removeAll { $0.id == block.id }
            return true
        }
        #endif

        let retryKey = pendingKeys[block.id]
        var refresh = retryKey != nil
        let key = retryKey ?? UUID().uuidString
        do {
            let _: APIEnvelope<NativeUnblockUserResult> = try await session.sendAuthorized(
                "api/v1/me/blocks/\(block.blockedId)",
                method: .delete,
                queryItems: [URLQueryItem(name: "blockId", value: block.id)],
                idempotencyKey: key
            )
        } catch APIClientError.server(status: 404, payload: _) {
            // The selected relationship is already gone, possibly replaced.
            refresh = true
        } catch {
            guard owner == login, login == Login(session) else { return false }
            pendingKeys[block.id] = (error as? APIClientError)?.shouldPreserveIdempotencyKey == false ? nil : key
            issue = error.localizedDescription
            return false
        }
        guard owner == login, login == Login(session) else { return false }
        pendingKeys[block.id] = nil
        blocks.removeAll { $0.id == block.id }
        // A replay confirms only the original removal. Replace any older
        // refresh with a fresh read, keeping other changes and newer blocks.
        if refresh || isLoading {
            await load(using: session, excluding: block.id)
        }
        return owner == login && login == Login(session) && issue == nil &&
            !blocks.contains { $0.blockedId == block.blockedId }
    }
}
