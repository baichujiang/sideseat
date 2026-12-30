import Foundation
import Network
import Observation

@MainActor
@Observable
final class DirectChatStore {
    private(set) var conversation: NativeDirectConversation?
    private(set) var messages: [NativeDirectMessage] = []
    private(set) var isLoading = false
    private(set) var isLoadingOlder = false
    private(set) var olderIssue: String?
    private(set) var isSending = false
    private(set) var hasMoreOlder = false
    private(set) var issue: String?
    private(set) var sendIssue: String?
    private(set) var pendingRemoteCount = 0
    /// Opening jump target when inbox unread exceeded ~one screen (WeChat-style).
    private(set) var unreadJumpCount = 0
    private(set) var unreadJumpMessageID: String?
    private(set) var sendStatuses: [String: NativeMessageSendStatus] = [:]
    private(set) var replyTarget: NativeDirectMessage?
    private(set) var connectionActions: NativeConnectionActionsPayload?
    private(set) var actionIssue: String?
    private(set) var isMutatingConnectionAction = false
    private(set) var isActingOnPlan = false
    private(set) var planIssue: String?
    private(set) var planRecoveryRoute: AppRoute?
    private var planMutationKeys: [String: String] = [:]
    @ObservationIgnored private var responseAttempts = PlanResponseAttempts()
    @ObservationIgnored private var confirmedAnswers: [String: [PlanResponseAttempts.Kind: UUID]] = [:]
    private(set) var outcomeFeedback: [String: PlansStore.ResponseFeedback] = [:]
    private(set) var hasCachedSnapshot = false

    private var nextCursor: String?
    private var realtimeCursor: String?
    private var streamTask: Task<Void, Never>?
    private var initialSideEffectsTask: Task<Void, Never>?
    private var cacheWriteTask: Task<Void, Never>?
    private var connectionID: String = ""
    private var apiBaseURL: URL?
    private var currentUserID: String = ""
    private var conversationEpoch = UUID()
    @ObservationIgnored private var conversationLogin: PlanLogin?
    /// Set while prepending history so scroll policy does not treat it as new arrivals.
    private var suppressNextScrollDecision = false
    private var lastAcknowledgedMessageID: String?
    private var readEpoch = UUID()
    private var rejectedReceiptID: String?
    private var readUpgradeRequired = false
    private let cache: DirectChatCache

    private static let unrepliedDirectMessageLimit = 2

    init(cache: DirectChatCache = .shared) {
        self.cache = cache
    }

    /// Messages sent before the conversation completes its first mutual reply.
    var unrepliedStreak: Int {
        guard !isUnrepliedGateExempt else { return 0 }
        guard let peerID = conversation?.peer.id, !currentUserID.isEmpty else { return 0 }
        let countable = messages.filter {
            sendStatuses[$0.id] != .failed
                && $0.type != "ACTION_INTEREST_CARD"
                && $0.type != "MUTUAL_OPPORTUNITY_CARD"
        }
        return Self.countUnrepliedStreak(
            messagesNewestFirst: countable.reversed(),
            viewerID: currentUserID,
            peerID: peerID
        )
    }

    var isUnrepliedSendBlocked: Bool {
        unrepliedStreak >= Self.unrepliedDirectMessageLimit
    }

    /// Soft hint while under the unreplied send limit and awaiting a peer reply.
    var showUnrepliedHint: Bool {
        guard !isUnrepliedGateExempt else { return false }
        guard let peerID = conversation?.peer.id, !currentUserID.isEmpty else { return false }
        if isUnrepliedSendBlocked { return false }
        let countable = messages.filter {
            sendStatuses[$0.id] != .failed
                && $0.type != "ACTION_INTEREST_CARD"
                && $0.type != "MUTUAL_OPPORTUNITY_CARD"
        }
        guard let newest = countable.last else { return true }
        return newest.sender.id != peerID
    }

    private var isUnrepliedGateExempt: Bool {
        if conversation?.isSelfNotes == true { return true }
        if conversation?.replyLimitUnlocked == true { return true }
        if let peerID = conversation?.peer.id, !currentUserID.isEmpty {
            let countable = messages.filter {
                sendStatuses[$0.id] != .failed
                    && $0.type != "ACTION_INTEREST_CARD"
                    && $0.type != "MUTUAL_OPPORTUNITY_CARD"
            }
            if Self.hasMutualExchange(
                messages: countable,
                viewerID: currentUserID,
                peerID: peerID
            ) {
                return true
            }
        }
        return false
    }

    nonisolated static func countUnrepliedStreak(
        messagesNewestFirst: [NativeDirectMessage],
        viewerID: String,
        peerID: String
    ) -> Int {
        guard !viewerID.isEmpty, !peerID.isEmpty, viewerID != peerID else { return 0 }
        if hasMutualExchange(
            messages: messagesNewestFirst,
            viewerID: viewerID,
            peerID: peerID
        ) {
            return 0
        }
        var unreplied = 0
        for message in messagesNewestFirst
        where message.type != "ACTION_INTEREST_CARD"
            && message.type != "MUTUAL_OPPORTUNITY_CARD"
        {
            if message.sender.id == viewerID, message.type != "SYSTEM" {
                unreplied += 1
            }
        }
        return unreplied
    }

    nonisolated static func hasMutualExchange(
        messages: [NativeDirectMessage],
        viewerID: String,
        peerID: String
    ) -> Bool {
        guard !viewerID.isEmpty, !peerID.isEmpty, viewerID != peerID else { return false }
        var viewerHasSent = false
        var peerHasSent = false
        for message in messages
        where message.type != "SYSTEM"
            && message.type != "ACTION_INTEREST_CARD"
            && message.type != "MUTUAL_OPPORTUNITY_CARD"
        {
            if message.sender.id == viewerID { viewerHasSent = true }
            if message.sender.id == peerID { peerHasSent = true }
            if viewerHasSent, peerHasSent { return true }
        }
        return false
    }

    func stop() {
        readEpoch = UUID()
        streamTask?.cancel()
        streamTask = nil
        initialSideEffectsTask?.cancel()
        initialSideEffectsTask = nil
        lastAcknowledgedMessageID = nil
    }

    func waitForInitialSideEffects() async {
        await initialSideEffectsTask?.value
    }

    func load(
        connectionID: String,
        using session: SessionStore,
        apiBaseURL: URL,
        enableRealtime: Bool = true
    ) async {
        stop()
        let login = PlanLogin(session)
        let switched = self.connectionID != connectionID || conversationLogin != login
        let previousSnapshot = switched && cacheWriteTask != nil ? cacheSnapshot() : nil
        let previousAccount = currentUserID
        if switched {
            cacheWriteTask?.cancel()
            cacheWriteTask = nil
            clearPendingUploads()
            conversationLogin = login
            conversationEpoch = UUID()
            responseAttempts = PlanResponseAttempts()
            confirmedAnswers.removeAll()
            outcomeFeedback.removeAll()
            planMutationKeys.removeAll()
            isActingOnPlan = false
            planIssue = nil
            isLoadingOlder = false
            olderIssue = nil
            rejectedReceiptID = nil
            readUpgradeRequired = false
            isSending = false
            sendIssue = nil
            conversation = nil
            messages = []
            sendStatuses = [:]
            replyTarget = nil
            connectionActions = nil
            nextCursor = nil
            realtimeCursor = nil
            hasMoreOlder = false
            clearUnreadJump()
        }
        self.connectionID = connectionID
        self.apiBaseURL = apiBaseURL
        currentUserID = session.currentUser?.id ?? ""
        let epoch = conversationEpoch
        func isCurrent() -> Bool { epoch == conversationEpoch && login == PlanLogin(session) }
        hasCachedSnapshot = false
        isLoading = true
        issue = nil
        pendingRemoteCount = 0
        suppressNextScrollDecision = false

        let stagedUnread = ChatUnreadLaunch.take(conversationID: connectionID)

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let fixture = NativeDirectMessagePageData.uiTestingFixture(connectionID: connectionID)
            conversation = fixture.connection
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-cached-chat-refresh") {
                messages = Array(fixture.messages.suffix(2))
                hasCachedSnapshot = true
                isLoading = false
            } else {
                messages = fixture.messages
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-flexible-timing") {
                messages.append(NativeDirectMessage(
                    id: "ui-flexible-source", connectionId: connectionID, sender: fixture.connection.peer,
                    type: "MUTUAL_OPPORTUNITY_CARD", body: nil, createdAt: Date().ISO8601Format(),
                    mutualOpportunity: NativeMutualOpportunitySource(id: "ui-flexible-opportunity",
                        policyVersion: "MUTUAL_OPPORTUNITY_V1", topic: "COFFEE",
                        context: NativeActionContext(version: 1, sourceKind: "MUTUAL_OPPORTUNITY",
                            sourceId: "ui-flexible-opportunity", title: "Coffee together", startsAt: nil, endsAt: nil,
                            location: nil, planType: "CUSTOM", participantIds: ["ui-test-user", fixture.connection.peer.id],
                            author: NativeActionContextAuthor(id: fixture.connection.peer.id, displayName: "Peer"), course: nil,
                            timeContext: NativeIntentTimePreference(kind: "UNDECIDED")))))
            }
            if let introduction = MutualOpportunityStore.fixtureChatMessages[connectionID] {
                messages = introduction
            }
            hasMoreOlder = false
            nextCursor = nil
            realtimeCursor = "ui-cursor"
            currentUserID = "ui-test-user"
            applyUnreadJump(unreadCount: stagedUnread)
            await loadConnectionActions(using: session)
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-cached-chat-refresh") {
                try? await Task.sleep(for: .milliseconds(1_200))
                guard !Task.isCancelled else { return }
                messages = fixture.messages
            }
            if let canceled = UITestingChatFixtures.canceledPlan, canceled.connectionId == connectionID {
                messages = messages.map { $0.planRequest?.id == canceled.id ? $0.replacingPlanRequest(canceled) : $0 }
            }
            isLoading = false
            return
        }
        #endif

        // Flush the old thread before another write can cancel its debounced
        // snapshot. An in-flight row restores as failed with its original key.
        if let previousSnapshot {
            await cache.save(accountID: previousAccount, connectionID: previousSnapshot.conversation.id,
                             snapshot: previousSnapshot)
            guard isCurrent() else { return }
        }
        if !switched, conversation?.id == connectionID {
            hasCachedSnapshot = true
            isLoading = false
        } else if !currentUserID.isEmpty,
           let snapshot = await cache.load(
               accountID: currentUserID,
               connectionID: connectionID
           )
        {
            guard isCurrent() else { return }
            restore(snapshot)
            hasCachedSnapshot = true
            applyUnreadJump(unreadCount: stagedUnread)
            isLoading = false
        }

        guard isCurrent() else { return }
        if enableRealtime {
            startRealtime(using: session)
        }
        scheduleInitialSideEffects(using: session)

        do {
            let page = try await fetchPage(cursor: nil, using: session)
            guard isCurrent() else { return }
            applyNetworkPage(page)
            applyUnreadJump(unreadCount: stagedUnread)
            issue = nil
            isLoading = false
            await persistCache()
        } catch {
            guard isCurrent() else { return }
            issue = error.localizedDescription
            if Self.shouldDiscardCachedConversation(after: error) {
                await discardCachedConversation()
            }
            isLoading = false
        }
    }

    private nonisolated static func shouldDiscardCachedConversation(
        after error: Error
    ) -> Bool {
        guard let apiError = error as? APIClientError else { return false }
        if apiError.statusCode == 403 || apiError.statusCode == 404 {
            return true
        }
        guard case .server(_, let payload) = apiError else { return false }
        return payload.code == "SAFETY_UNAVAILABLE"
            || payload.code == "CONTENT_RESTRICTED"
    }

    private func discardCachedConversation() async {
        let account = currentUserID
        let thread = connectionID
        conversationEpoch = UUID()
        clearPendingUploads()
        isSending = false
        isActingOnPlan = false
        isLoadingOlder = false
        sendIssue = nil
        responseAttempts = PlanResponseAttempts()
        confirmedAnswers.removeAll()
        outcomeFeedback.removeAll()
        planMutationKeys.removeAll()
        let pendingCacheWrite = cacheWriteTask
        pendingCacheWrite?.cancel()
        cacheWriteTask = nil
        stop()
        conversation = nil
        messages = []
        sendStatuses = [:]
        replyTarget = nil
        connectionActions = nil
        nextCursor = nil
        realtimeCursor = nil
        hasMoreOlder = false
        hasCachedSnapshot = false
        pendingRemoteCount = 0
        planRecoveryRoute = nil
        clearUnreadJump()
        await pendingCacheWrite?.value
        if !account.isEmpty, !thread.isEmpty {
            await cache.remove(accountID: account, connectionID: thread)
        }
    }

    func clearUnreadJump() {
        unreadJumpCount = 0
        unreadJumpMessageID = nil
    }

    private func applyUnreadJump(unreadCount: Int) {
        guard ChatUnreadJumpPolicy.shouldShowJump(unreadCount: unreadCount) else {
            clearUnreadJump()
            return
        }
        let targetID = ChatUnreadJumpPolicy.firstUnreadMessageID(
            messages: messages.map { (id: $0.id, senderID: $0.sender.id) },
            unreadCount: unreadCount,
            currentUserID: currentUserID
        )
        guard let targetID else {
            clearUnreadJump()
            return
        }
        unreadJumpCount = unreadCount
        unreadJumpMessageID = targetID
    }

    func resumeRealtimeIfNeeded(using session: SessionStore) {
        guard streamTask == nil,
              apiBaseURL != nil,
              !connectionID.isEmpty,
              !ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
        else { return }
        startRealtime(using: session)
    }

    func loadOlder(using session: SessionStore) async {
        guard hasMoreOlder, let nextCursor, !isLoadingOlder else { return }
        let epoch = conversationEpoch
        let generation = session.authorizationGeneration
        isLoadingOlder = true
        olderIssue = nil
        defer { if epoch == conversationEpoch { isLoadingOlder = false } }
        do {
            let page = try await fetchPage(cursor: nextCursor, using: session)
            guard epoch == conversationEpoch, generation == session.authorizationGeneration else { return }
            let existing = Set(messages.map(\.id))
            let older = page.data.messages.filter { !existing.contains($0.id) }
            // Even a completely overlapping page can retract a cached message.
            if !older.isEmpty { suppressNextScrollDecision = true }
            messages = NativeDirectMessage.honoringRetractions(older + messages, known: page.data.messages)
            discardRetractedReply()
            hasMoreOlder = page.meta.hasMore
            self.nextCursor = page.meta.nextCursor
            scheduleCachePersist()
        } catch {
            guard epoch == conversationEpoch, generation == session.authorizationGeneration else { return }
            olderIssue = error.localizedDescription
            issue = error.localizedDescription
            if Self.shouldDiscardCachedConversation(after: error) {
                await discardCachedConversation()
            }
        }
    }

    /// Finds the newest chat card for a plan, paging backward when the card is
    /// older than the initial message window.
    func messageID(forPlanID planID: String, loadingOlderUsing session: SessionStore) async -> String? {
        await messageID(
            forPlanCommitmentID: planID,
            revisionID: planID,
            loadingOlderUsing: session
        )
    }

    /// Finds the newest card for an exact Plan focus. A revision id wins when
    /// present; a commitment-only focus falls back to the legacy id until the
    /// additive commitment metadata is available on every Plan DTO.
    func messageID(
        forPlanCommitmentID commitmentID: String,
        revisionID: String?,
        loadingOlderUsing session: SessionStore
    ) async -> String? {
        if let messageID = Self.messageID(
            forPlanCommitmentID: commitmentID,
            revisionID: revisionID,
            in: messages
        ) {
            return messageID
        }

        defer { suppressNextScrollDecision = false }
        while hasMoreOlder {
            let previousCount = messages.count
            let previousCursor = nextCursor
            await loadOlder(using: session)

            if let messageID = Self.messageID(
                forPlanCommitmentID: commitmentID,
                revisionID: revisionID,
                in: messages
            ) {
                return messageID
            }

            guard messages.count > previousCount || nextCursor != previousCursor else {
                break
            }
        }
        return nil
    }

    nonisolated static func messageID(
        forPlanID planID: String,
        in messages: [NativeDirectMessage]
    ) -> String? {
        messageID(
            forPlanCommitmentID: planID,
            revisionID: planID,
            in: messages
        )
    }

    /// Chat history can contain a request card followed by a confirmed card for
    /// the same immutable revision. Present only the newest rich card while
    /// retaining every non-Plan message in timeline order.
    nonisolated static func presentationMessages(
        from messages: [NativeDirectMessage]
    ) -> [NativeDirectMessage] {
        var seenRevisionIDs = Set<String>()
        var retained: [NativeDirectMessage] = []
        retained.reserveCapacity(messages.count)
        for message in messages.reversed() {
            let isPlanCard = message.type == "PLAN_REQUEST_CARD" || message.type == "PLAN_CONFIRMED_CARD"
            guard isPlanCard, let revisionID = message.planRequestId ?? message.planRequest?.id else {
                retained.append(message)
                continue
            }
            if seenRevisionIDs.insert(revisionID).inserted {
                retained.append(message)
            }
        }
        return retained.reversed()
    }

    nonisolated static func messageID(
        forPlanCommitmentID commitmentID: String,
        revisionID: String?,
        in messages: [NativeDirectMessage]
    ) -> String? {
        return messages.last { message in
            let matches = if let revisionID {
                message.planRequestId == revisionID || message.planRequest?.id == revisionID
            } else {
                message.planRequest?.commitmentId == commitmentID
            }
            guard matches else {
                return false
            }
            return message.type == "PLAN_REQUEST_CARD" || message.type == "PLAN_CONFIRMED_CARD"
        }?.id
    }

    nonisolated static func messageID(
        forActionContextID contextID: String,
        in messages: [NativeDirectMessage]
    ) -> String? {
        messages.last {
            $0.type == "ACTION_INTEREST_CARD" && $0.actionContextId == contextID
        }?.id
    }

    nonisolated static func actionContextID(
        for focus: DirectChatFocus?,
        in messages: [NativeDirectMessage]
    ) -> String? {
        guard let focus else { return nil }
        switch focus {
        case .actionContext(let id):
            return id
        case .message(let id):
            return messages.last(where: { $0.id == id })?.actionContextId
        case .plan(let commitmentID, let revisionID):
            return messages.last(where: {
                if let revisionID {
                    return $0.planRequestId == revisionID || $0.planRequest?.id == revisionID
                }
                return $0.planRequest?.commitmentId == commitmentID
            })?.actionContextId
        case .actionInterest(let id):
            return messages.last(where: {
                ($0.actionInterestId == id || $0.actionInterest?.id == id)
                    && $0.type == "ACTION_INTEREST_CARD"
            })?.actionContextId
        }
    }

    func messageID(
        forActionContextID contextID: String,
        loadingOlderUsing session: SessionStore
    ) async -> String? {
        if let id = Self.messageID(forActionContextID: contextID, in: messages) { return id }
        defer { suppressNextScrollDecision = false }
        while hasMoreOlder {
            let previousCount = messages.count
            let previousCursor = nextCursor
            await loadOlder(using: session)
            if let id = Self.messageID(forActionContextID: contextID, in: messages) { return id }
            guard messages.count > previousCount || nextCursor != previousCursor else { break }
        }
        return nil
    }

    func messageID(
        forActionInterestID interestID: String,
        loadingOlderUsing session: SessionStore
    ) async -> String? {
        if let messageID = Self.messageID(forActionInterestID: interestID, in: messages) {
            return messageID
        }

        defer { suppressNextScrollDecision = false }
        while hasMoreOlder {
            let previousCount = messages.count
            let previousCursor = nextCursor
            await loadOlder(using: session)
            if let messageID = Self.messageID(forActionInterestID: interestID, in: messages) {
                return messageID
            }
            guard messages.count > previousCount || nextCursor != previousCursor else { break }
        }
        return nil
    }

    func messageID(
        forMessageID messageID: String,
        loadingOlderUsing session: SessionStore
    ) async -> String? {
        if messages.contains(where: { $0.id == messageID }) { return messageID }
        defer { suppressNextScrollDecision = false }
        while hasMoreOlder {
            let previousCount = messages.count
            let previousCursor = nextCursor
            await loadOlder(using: session)
            if messages.contains(where: { $0.id == messageID }) { return messageID }
            guard messages.count > previousCount || nextCursor != previousCursor else { break }
        }
        return nil
    }

    nonisolated static func messageID(
        forActionInterestID interestID: String,
        in messages: [NativeDirectMessage]
    ) -> String? {
        messages.last {
            ($0.actionInterestId == interestID || $0.actionInterest?.id == interestID)
                && $0.type == "ACTION_INTEREST_CARD"
        }?.id
    }

    /// Retries a failed optimistic text send in place.
    @discardableResult
    func retryFailedSend(_ messageID: String, using session: SessionStore) async -> Bool {
        guard conversationLogin == PlanLogin(session), conversation?.id == connectionID else { return false }
        if messageID.hasPrefix("local-attachment-") {
            return await retryFailedAttachment(messageID, using: session)
        }
        guard
            messageID.hasPrefix("local-"), currentUserID == session.currentUser?.id,
            let message = messages.first(where: { $0.id == messageID }),
            message.sender.id == currentUserID, message.connectionId == connectionID,
            sendStatuses[messageID] == .failed,
            message.type == "TEXT",
            let body = message.body?.trimmingCharacters(in: .whitespacesAndNewlines),
            !body.isEmpty,
            !isSending
        else { return false }

        let epoch = conversationEpoch
        let login = PlanLogin(session)
        isSending = true
        sendIssue = nil
        sendStatuses[messageID] = .sending
        scheduleCachePersist()
        defer { if epoch == conversationEpoch { isSending = false } }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            sendStatuses[messageID] = .sent
            return true
        }
        #endif

        do {
            let response: APIEnvelope<NativeDirectMessage> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/messages",
                method: .post,
                body: NativeDirectTextMessageRequest(
                    body: body,
                    replyToId: message.replyTo?.id,
                    actionContextId: message.actionContextId
                ),
                idempotencyKey: messageID
            )
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            try validateTextReceipt(response.data)
            messages.removeAll { $0.id == messageID }
            sendStatuses.removeValue(forKey: messageID)
            upsert(response.data)
            return true
        } catch {
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            sendStatuses[messageID] = .failed
            scheduleCachePersist()
            noteSendFailure(error)
            return false
        }
    }

    private func validateTextReceipt(_ message: NativeDirectMessage) throws {
        guard !message.id.isEmpty, !message.id.hasPrefix("local-"), message.type == "TEXT",
              message.sender.id == currentUserID, message.connectionId == connectionID else {
            throw APIClientError.invalidResponse
        }
    }

    @discardableResult
    func sendText(
        _ raw: String,
        replyTo: NativeDirectMessage? = nil,
        actionContextID: String? = nil,
        useCurrentReply: Bool = true,
        onEnqueued: (@MainActor () -> Void)? = nil,
        using session: SessionStore
    ) async -> Bool {
        guard let delivery = enqueueText(raw, replyTo: replyTo, actionContextID: actionContextID,
                                         useCurrentReply: useCurrentReply, onEnqueued: onEnqueued, using: session)
        else { return false }
        return await delivery.value
    }

    /// Accept or refuse the editor's draft in the same UIKit event. Only
    /// delivery may be deferred, as another character can arrive before a Task runs.
    @discardableResult
    func enqueueText(
        _ raw: String,
        replyTo: NativeDirectMessage? = nil,
        actionContextID: String? = nil,
        useCurrentReply: Bool = true,
        onEnqueued: (@MainActor () -> Void)? = nil,
        using session: SessionStore
    ) -> Task<Bool, Never>? {
        let body = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let login = PlanLogin(session)
        guard !body.isEmpty, login == conversationLogin, conversation?.id == connectionID else { return nil }
        if isUnrepliedSendBlocked {
            sendIssue = AppLocalization.string( "Wait for a reply before sending more messages.")
            return nil
        }
        sendIssue = nil

        let reply = replyTo ?? (useCurrentReply ? replyTarget : nil)
        if let reply, reply.connectionId != connectionID || isRetracted(reply) { return nil }
        let replyToId = reply?.id

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let optimistic = NativeDirectMessage(
                id: "ui-local-\(UUID().uuidString)",
                connectionId: connectionID.isEmpty ? "ui-connection" : connectionID,
                sender: NativeChatAuthor(
                    id: currentUserID,
                    username: "test_001",
                    nickname: "Test User",
                    avatarUrl: nil
                ),
                type: "TEXT",
                body: body,
                createdAt: ISO8601DateFormatter().string(from: Date()),
                replyTo: reply?.asReplyReference()
            )
            messages.append(optimistic)
            sendStatuses[optimistic.id] = .sent
            pendingRemoteCount = 0
            clearReply(ifMatching: replyToId)
            onEnqueued?()
            publishInboxPreview(for: optimistic)
            return Task { true }
        }
        #endif

        // The optimistic ID is retained in the per-account chat cache. It
        // also identifies this logical send after a lost response or restart.
        guard currentUserID == session.currentUser?.id, !connectionID.isEmpty else { return nil }
        let epoch = conversationEpoch
        let localID = "local-\(UUID().uuidString)"
        let optimistic = NativeDirectMessage(
            id: localID,
            connectionId: connectionID,
            sender: NativeChatAuthor(
                id: currentUserID,
                username: session.currentUser?.username ?? "me",
                nickname: session.currentUser?.nickname,
                avatarUrl: session.currentUser?.avatarUrl
            ),
            type: "TEXT",
            body: body,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            actionContextId: actionContextID,
            replyTo: reply?.asReplyReference()
        )
        messages.append(optimistic)
        sendStatuses[localID] = .sending
        pendingRemoteCount = 0
        clearReply(ifMatching: replyToId)
        onEnqueued?()
        scheduleCachePersist()

        return Task {
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            return await deliverText(optimistic, epoch: epoch, login: login, using: session)
        }
    }

    private func deliverText(
        _ pending: NativeDirectMessage, epoch: UUID, login: PlanLogin, using session: SessionStore
    ) async -> Bool {
        let localID = pending.id
        do {
            let response: APIEnvelope<NativeDirectMessage> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/messages",
                method: .post,
                body: NativeDirectTextMessageRequest(
                    body: pending.body ?? "",
                    replyToId: pending.replyTo?.id,
                    actionContextId: pending.actionContextId
                ),
                idempotencyKey: localID
            )
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            try validateTextReceipt(response.data)
            // The optimistic row already handled the visible scroll. Replacing its
            // local ID with the server ID must not start a second animation.
            suppressNextScrollDecision = true
            messages.removeAll { $0.id == localID }
            sendStatuses.removeValue(forKey: localID)
            upsert(response.data)
            return true
        } catch {
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            sendStatuses[localID] = .failed
            scheduleCachePersist()
            noteSendFailure(error)
            return false
        }
    }

    // Before the upload is acknowledged there is no remote URL to retry.
    // Keep file bytes in this conversation only, never in the disk snapshot.
    @ObservationIgnored private var pendingUploads: [String: MultipartUploadFile] = [:]

    private func clearPendingUploads() {
        pendingUploads.removeAll()
    }

    @discardableResult
    func sendImage(
        data: Data,
        mimeType: String,
        fileName: String,
        caption: String? = nil,
        actionContextID: String? = nil,
        using session: SessionStore
    ) async -> Bool {
        let file = MultipartUploadFile(fieldName: "file", fileName: fileName, mimeType: mimeType, data: data)
        return await sendAttachment(image: file, caption: caption, actionContextID: actionContextID, using: session)
    }

    @discardableResult
    func sendLocation(
        latitude: Double,
        longitude: Double,
        name: String? = nil,
        actionContextID: String? = nil,
        using session: SessionStore
    ) async -> Bool {
        let pin = NativeChatLocation(latitude: latitude, longitude: longitude, name: name)
        return await sendAttachment(location: pin, actionContextID: actionContextID, using: session)
    }

    private func sendAttachment(
        image: MultipartUploadFile? = nil, caption: String? = nil, location: NativeChatLocation? = nil,
        actionContextID: String?, using session: SessionStore
    ) async -> Bool {
        guard !isSending, conversationLogin == PlanLogin(session), currentUserID == session.currentUser?.id,
              conversation?.id == connectionID, !connectionID.isEmpty else { return false }
        if isUnrepliedSendBlocked {
            sendIssue = AppLocalization.string("Wait for a reply before sending more messages.")
            return false
        }
        let reply = replyTarget
        guard reply == nil || reply?.connectionId == connectionID else { return false }
        // Older app versions used a different, unrecorded random key per POST.
        // Only new drafts are known to be safe to replay using their local ID.
        let localID = "local-attachment-\(UUID().uuidString)"
        let draft = NativeDirectMessage(
            id: localID, connectionId: connectionID,
            sender: NativeChatAuthor(
                id: currentUserID, username: session.currentUser?.username ?? "me",
                nickname: session.currentUser?.nickname, avatarUrl: session.currentUser?.avatarUrl
            ),
            type: image == nil ? "LOCATION" : "IMAGE", body: caption,
            createdAt: ISO8601DateFormatter().string(from: Date()), location: location,
            actionContextId: actionContextID, replyTo: reply?.asReplyReference()
        )
        pendingUploads[localID] = image
        messages.append(draft)
        pendingRemoteCount = 0
        clearReply(ifMatching: reply?.id)
        return await submitAttachment(draft, using: session)
    }

    func canRetryAttachment(_ message: NativeDirectMessage, using session: SessionStore) -> Bool {
        guard sendStatuses[message.id] == .failed, message.id.hasPrefix("local-attachment-"),
              !message.isDeleted, message.connectionId == connectionID, conversation?.id == connectionID,
              conversationLogin == PlanLogin(session),
              message.sender.id == currentUserID, currentUserID == session.currentUser?.id else { return false }
        switch message.type {
        case "LOCATION": return message.location != nil
        case "IMAGE": return pendingUploads[message.id] != nil || message.imageUrl?.hasPrefix("https://") == true
        default: return false
        }
    }

    private func retryFailedAttachment(_ messageID: String, using session: SessionStore) async -> Bool {
        guard !isSending, let draft = messages.first(where: { $0.id == messageID }),
              canRetryAttachment(draft, using: session) else { return false }
        // An upload-only attempt has never sent a message. A previous POST,
        // however, might already occupy the last slot and needs its receipt.
        if pendingUploads[messageID] != nil && isUnrepliedSendBlocked {
            sendIssue = AppLocalization.string("Wait for a reply before sending more messages.")
            return false
        }
        return await submitAttachment(draft, using: session)
    }

    private func submitAttachment(_ draft: NativeDirectMessage, using session: SessionStore) async -> Bool {
        let epoch = conversationEpoch
        let generation = session.authorizationGeneration
        let localID = draft.id
        func isCurrent() -> Bool {
            epoch == conversationEpoch && generation == session.authorizationGeneration &&
                currentUserID == session.currentUser?.id && connectionID == draft.connectionId &&
                conversation?.id == draft.connectionId
        }
        isSending = true
        sendIssue = nil
        sendStatuses[localID] = .sending
        scheduleCachePersist()
        defer { if epoch == conversationEpoch { isSending = false } }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let sent = NativeDirectMessage(
                id: "ui-\(localID)", connectionId: draft.connectionId, sender: draft.sender,
                type: draft.type, body: draft.body, createdAt: draft.createdAt,
                imageUrl: draft.type == "IMAGE" ? "https://example.com/ui-uploaded.jpg" : nil,
                location: draft.location, actionContextId: draft.actionContextId, replyTo: draft.replyTo
            )
            pendingUploads[localID] = nil
            messages.removeAll { $0.id == localID }
            sendStatuses[localID] = nil
            upsert(sent)
            return true
        }
        #endif

        do {
            let body: any Encodable & Sendable
            if let pin = draft.location {
                body = NativeDirectLocationMessageRequest(
                    locationLat: pin.latitude, locationLng: pin.longitude, locationName: pin.name,
                    replyToId: draft.replyTo?.id, actionContextId: draft.actionContextId
                )
            } else {
                let imageURL: String
                if let file = pendingUploads[localID] {
                    let upload: APIEnvelope<NativeChatImageUpload> = try await session.uploadAuthorized(
                        "api/connections/\(draft.connectionId)/chat-images", file: file,
                        idempotencyKey: "upload-\(localID)"
                    )
                    guard isCurrent(), let index = messages.firstIndex(where: { $0.id == localID }) else { return false }
                    guard upload.data.url.hasPrefix("https://") else { throw APIClientError.invalidResponse }
                    imageURL = upload.data.url
                    // A lost message receipt must retry the exact original URL and body.
                    messages[index] = NativeDirectMessage(
                        id: localID, connectionId: draft.connectionId, sender: draft.sender,
                        type: draft.type, body: draft.body, createdAt: draft.createdAt,
                        imageUrl: imageURL, actionContextId: draft.actionContextId, replyTo: messages[index].replyTo
                    )
                    pendingUploads[localID] = nil
                    scheduleCachePersist()
                } else if let url = draft.imageUrl {
                    imageURL = url
                } else {
                    throw APIClientError.invalidResponse
                }
                body = NativeDirectImageMessageRequest(
                    imageUrl: imageURL, body: draft.body,
                    replyToId: draft.replyTo?.id, actionContextId: draft.actionContextId
                )
            }
            let response: APIEnvelope<NativeDirectMessage> = try await session.sendAuthorized(
                "api/v1/connections/\(draft.connectionId)/messages",
                method: .post, body: body, idempotencyKey: localID
            )
            guard isCurrent() else { return false }
            guard response.data.connectionId == draft.connectionId, response.data.sender.id == currentUserID,
                  response.data.type == draft.type else { throw APIClientError.invalidResponse }
            messages.removeAll { $0.id == localID }
            sendStatuses[localID] = nil
            upsert(response.data)
            return true
        } catch {
            guard isCurrent() else { return false }
            sendStatuses[localID] = .failed
            scheduleCachePersist()
            noteSendFailure(error)
            return false
        }
    }

    private func noteSendFailure(_ error: Error) {
        if let apiError = error as? APIClientError,
           case .server(_, let payload) = apiError,
           payload.code == "PEER_REPLY_REQUIRED"
        {
            sendIssue = AppLocalization.string( "Wait for a reply before sending more messages.")
            return
        }
        sendIssue = error.localizedDescription
    }

    @discardableResult
    func deleteMessage(_ messageID: String, using session: SessionStore) async -> Bool {
        let epoch = conversationEpoch
        let login = PlanLogin(session)
        guard login == conversationLogin, let existing = messages.first(where: { $0.id == messageID }),
              existing.sender.id == currentUserID,
              existing.supportsUserDeletion,
              !existing.isDeleted
        else { return false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            upsert(existing.tombstoned(at: "2026-07-17T12:10:00.000Z"))
            if replyTarget?.id == messageID { clearReply() }
            return true
        }
        #endif

        do {
            struct DeleteResult: Decodable, Sendable { let id: String }
            let _: APIEnvelope<DeleteResult> = try await session.sendAuthorized(
                "api/connections/\(connectionID)/messages/\(messageID)",
                method: .delete
            )
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            upsert(existing.tombstoned())
            if replyTarget?.id == messageID { clearReply() }
            return true
        } catch {
            guard epoch == conversationEpoch, login == PlanLogin(session) else { return false }
            sendIssue = error.localizedDescription
            return false
        }
    }

    #if DEBUG
    private var reportAttemptsForTesting = 0
    private var savedReportsForTesting: [NativeMessageReportRequest] = []

    /// Counts only the in-memory fixture. Do not expose report text in accessibility diagnostics.
    var reportReceiptForTesting: String? {
        guard reportAttemptsForTesting > 0 else { return nil }
        let count = savedReportsForTesting.count
        let length = savedReportsForTesting.last?.details.utf16.count ?? 0
        return "attempts=\(reportAttemptsForTesting) saved=\(count) utf16=\(length)"
    }
    #endif

    /// Returns `nil` on success, or an error message on failure.
    func reportMessage(
        _ message: NativeDirectMessage,
        reason: NativeReportReason,
        details: String,
        using session: SessionStore
    ) async -> String? {
        guard message.sender.id != currentUserID, !message.isDeleted else {
            return AppLocalization.string( "You can't report your own content.")
        }

        let request = NativeMessageReportRequest(
            reportedUserId: message.sender.id,
            messageId: message.id,
            reason: reason,
            details: details
        )
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-report-fail-once"),
               message.id.hasPrefix("ui-") {
                reportAttemptsForTesting += 1
                guard reportAttemptsForTesting > 1 else {
                    return AppLocalization.string("The network connection failed. Please try again.")
                }
                savedReportsForTesting.append(request)
                return nil
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-slow-report") {
                try? await Task.sleep(for: .seconds(5))
            }
            return nil
        }
        #endif

        do {
            let _: APIEnvelope<NativeReportResult> = try await session.sendAuthorized(
                "api/reports",
                method: .post,
                body: request
            )
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func loadConnectionActions(using session: SessionStore) async {
        actionIssue = nil
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            connectionActions = NativeConnectionActionsPayload(
                remark: nil,
                peerId: "ui-peer",
                isSelfNotes: false,
                friendLink: NativeConnectionLinkState(status: "NONE", role: "none"),
                contactExchange: NativeConnectionExchangeState(status: "NONE", role: "none", cooldownUntil: nil)
            )
            return
        }
        #endif
        do {
            let response: APIEnvelope<NativeConnectionActionsPayload> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/actions"
            )
            connectionActions = response.data
        } catch {
            actionIssue = error.localizedDescription
        }
    }

    @discardableResult
    func updateRemark(_ remark: String?, using session: SessionStore) async -> Bool {
        guard !isMutatingConnectionAction else { return false }
        isMutatingConnectionAction = true
        actionIssue = nil
        defer { isMutatingConnectionAction = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            applyRemark(remark)
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeConnectionRemarkResult> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/contact-remark",
                method: .patch,
                body: NativeConnectionRemarkPatch(remark: remark),
                idempotencyKey: UUID().uuidString
            )
            applyRemark(response.data.remark)
            return true
        } catch {
            actionIssue = error.localizedDescription
            return false
        }
    }

    private func applyRemark(_ remark: String?) {
        connectionActions = NativeConnectionActionsPayload(
            remark: remark,
            peerId: connectionActions?.peerId,
            isSelfNotes: connectionActions?.isSelfNotes,
            friendLink: connectionActions?.friendLink,
            contactExchange: connectionActions?.contactExchange
        )
        if let current = conversation, !current.isSelfNotes {
            conversation = NativeDirectConversation(
                id: current.id,
                isSelfNotes: current.isSelfNotes,
                replyLimitUnlocked: current.replyLimitUnlocked,
                displayName: remark ?? current.peer.displayName,
                peer: current.peer
            )
        }
        scheduleCachePersist()
        NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
    }

    @discardableResult
    func performFriendLink(action: String, using session: SessionStore) async -> Bool {
        guard !isMutatingConnectionAction else { return false }
        isMutatingConnectionAction = true
        actionIssue = nil
        defer { isMutatingConnectionAction = false }
        return await mutateLinkAction(
            path: "api/v1/connections/\(connectionID)/friend-link",
            action: action,
            using: session
        ) { result in
            connectionActions = NativeConnectionActionsPayload(
                remark: connectionActions?.remark,
                peerId: connectionActions?.peerId,
                isSelfNotes: connectionActions?.isSelfNotes,
                friendLink: NativeConnectionLinkState(status: result.status, role: result.role),
                contactExchange: connectionActions?.contactExchange
            )
        }
    }

    @discardableResult
    func performContactExchange(action: String, using session: SessionStore) async -> Bool {
        guard !isMutatingConnectionAction else { return false }
        isMutatingConnectionAction = true
        actionIssue = nil
        defer { isMutatingConnectionAction = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let state: (status: String, role: String) = switch action {
            case "request": ("PENDING", "requester")
            case "accept": ("ACCEPTED", "responder")
            case "decline": ("DECLINED", "responder")
            case "cancel": ("CANCELED", "requester")
            default: ("NONE", "none")
            }
            connectionActions = NativeConnectionActionsPayload(
                remark: connectionActions?.remark,
                peerId: connectionActions?.peerId,
                isSelfNotes: connectionActions?.isSelfNotes,
                friendLink: connectionActions?.friendLink,
                contactExchange: NativeConnectionExchangeState(
                    status: state.status,
                    role: state.role,
                    cooldownUntil: nil
                )
            )
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeConnectionExchangeResult> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/contact-exchange",
                method: .post,
                body: NativeConnectionActionRequest(action: action),
                idempotencyKey: UUID().uuidString
            )
            connectionActions = NativeConnectionActionsPayload(
                remark: connectionActions?.remark,
                peerId: connectionActions?.peerId,
                isSelfNotes: connectionActions?.isSelfNotes,
                friendLink: connectionActions?.friendLink,
                contactExchange: NativeConnectionExchangeState(
                    status: response.data.status,
                    role: response.data.role,
                    cooldownUntil: response.data.cooldownUntil
                )
            )
            return true
        } catch {
            actionIssue = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func endConnection(using session: SessionStore) async -> Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return true
        }
        #endif
        do {
            let _: APIEnvelope<NativeConnectionEndResult> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/end",
                method: .post,
                idempotencyKey: UUID().uuidString
            )
            return true
        } catch {
            actionIssue = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func blockPeer(using session: SessionStore) async -> Bool {
        guard let peerID = conversation?.peer.id ?? connectionActions?.peerId else { return false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            await completeLocalBlockEffects()
            return true
        }
        #endif
        do {
            let _: APIEnvelope<NativeConnectionBlockResult> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/block",
                method: .post,
                body: NativeConnectionBlockRequest(
                    blockedId: peerID,
                    connectionId: connectionID,
                    reason: nil
                ),
                idempotencyKey: UUID().uuidString
            )
            await completeLocalBlockEffects()
            return true
        } catch {
            actionIssue = error.localizedDescription
            return false
        }
    }

    private func completeLocalBlockEffects() async {
        await HomeScheduleCache.shared.clear()
        await discardCachedConversation()
        NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
        NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
        NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
    }

    func refreshMessages(using session: SessionStore) async {
        await reloadHistory(using: session)
    }

    @discardableResult
    func sendScheduleShare(using session: SessionStore) async -> Bool {
        guard !isSending else { return false }
        isSending = true
        sendIssue = nil
        defer { isSending = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            seedLocalScheduleShareCard()
            return true
        }
        #endif

        do {
            struct EmptyBody: Encodable, Sendable {}
            let response: APIEnvelope<NativeScheduleShareCreatePayload> = try await session.sendAuthorized(
                "api/v1/connections/\(connectionID)/schedule-shares",
                method: .post,
                body: EmptyBody(),
                idempotencyKey: UUID().uuidString
            )
            upsert(response.data.message)
            sendStatuses[response.data.message.id] = .sent
            return true
        } catch {
            sendIssue = error.localizedDescription
            return false
        }
    }

    /// UI-testing / local seed after Plan sheet send (server creates the card message).
    func seedLocalPlanCard(title: String = "图书馆自习") {
        let now = ISO8601DateFormatter().string(from: Date())
        let meAuthor = NativePlanAuthor(
            id: currentUserID.isEmpty ? "ui-test-user" : currentUserID,
            username: "test_001",
            nickname: "测试用户",
            avatarUrl: nil
        )
        let peerAuthor = NativePlanAuthor(
            id: conversation?.peer.id ?? "ui-peer",
            username: conversation?.peer.username ?? "test_002",
            nickname: conversation?.peer.nickname ?? conversation?.displayName,
            avatarUrl: conversation?.peer.avatarUrl
        )
        let plan = NativePlanRequest(
            id: "ui-local-plan-\(UUID().uuidString)",
            connectionId: connectionID.isEmpty ? "ui-connection" : connectionID,
            status: "PENDING",
            planType: "CUSTOM",
            title: title,
            location: nil,
            message: nil,
            startTime: now,
            endTime: now,
            proposer: meAuthor,
            receiver: peerAuthor,
            counterOfId: nil,
            availabilityShareId: nil,
            scheduleShareLinkId: nil,
            createdAt: now,
            updatedAt: now
        )
        let message = NativeDirectMessage(
            id: "ui-local-plan-msg-\(UUID().uuidString)",
            connectionId: plan.connectionId,
            sender: NativeChatAuthor(
                id: meAuthor.id,
                username: meAuthor.username,
                nickname: meAuthor.nickname,
                avatarUrl: nil
            ),
            type: "PLAN_REQUEST_CARD",
            body: nil,
            createdAt: now,
            planRequestId: plan.id,
            planRequest: plan
        )
        upsert(message)
    }

    func seedLocalScheduleShareCard() {
        let message = NativeDirectMessage(
            id: "ui-local-schedule-shared",
            connectionId: connectionID.isEmpty ? "ui-connection" : connectionID,
            sender: NativeChatAuthor(
                id: currentUserID.isEmpty ? "ui-test-user" : currentUserID,
                username: "test_001",
                nickname: "测试用户",
                avatarUrl: nil
            ),
            type: "SCHEDULE_SHARE_CARD",
            body: "https://example.com/share/view/ui-token",
            createdAt: ISO8601DateFormatter().string(from: Date())
        )
        upsert(message)
    }

    @discardableResult
    func acceptPlan(_ plan: NativePlanRequest, using session: SessionStore) async -> Bool {
        await mutatePlan(plan, action: "accept", method: .post, using: session)
    }

    /// Compatibility for callers that only hold a legacy PlanRequest id.
    @discardableResult
    func acceptPlan(_ planID: String, using session: SessionStore) async -> Bool {
        if let plan = messages.last(where: { $0.planRequest?.id == planID })?.planRequest {
            return await acceptPlan(plan, using: session)
        }
        guard !isActingOnPlan else { return false }
        isActingOnPlan = true
        planIssue = nil
        defer { isActingOnPlan = false }
        let mutationKey = "\(planID):accept"
        let key = planMutationKeys[mutationKey] ?? UUID().uuidString
        planMutationKeys[mutationKey] = key
        do {
            let _: APIEnvelope<NativePlanEnvelopePayload> = try await session.sendAuthorized(
                "api/v1/plans/\(planID)/accept",
                method: .post,
                idempotencyKey: key
            )
            planMutationKeys[mutationKey] = nil
            await reloadHistory(using: session)
            await publishPlanMutationEffects(didAccept: true)
            return true
        } catch let error as APIClientError {
            if !error.shouldPreserveIdempotencyKey {
                planMutationKeys[mutationKey] = nil
            }
            planIssue = error.localizedDescription
            return false
        } catch {
            planIssue = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func declinePlan(_ plan: NativePlanRequest, using session: SessionStore) async -> Bool {
        await mutatePlan(plan, action: "decline", method: .post, using: session)
    }

    func invalidateCancellation() {
        planIssue = AppLocalization.string("This plan changed. Review it before cancelling.")
    }

    @discardableResult
    func cancelPlan(_ plan: NativePlanRequest, reasonCode: String?, note: String, using session: SessionStore) async -> Bool {
        guard !isActingOnPlan, currentUserID == session.currentUser?.id, plan.connectionId == connectionID else { return false }
        let context = conversationEpoch
        let generation = session.authorizationGeneration
        func isCurrent() -> Bool {
            context == conversationEpoch && generation == session.authorizationGeneration &&
                currentUserID == session.currentUser?.id
        }
        let latest = messages.last(where: { $0.planRequest?.id == plan.id })?.planRequest
        guard let input = DirectPlanCancellationInput(shown: plan, latest: latest, reasonCode: reasonCode, note: note) else {
            invalidateCancellation()
            return false
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            let cancellation = NativePlanCancellation(actorId: currentUserID, reasonCode: input.reasonCode,
                note: input.note.isEmpty ? nil : input.note, canceledAt: Date().formatted(.iso8601),
                wasConfirmed: input.expectedStatus == "ACCEPTED")
            return await mutatePlan(plan, action: "withdraw", method: .delete, using: session, fixtureCancellation: cancellation)
        }
        #endif
        isActingOnPlan = true
        planIssue = nil
        defer { if context == conversationEpoch { isActingOnPlan = false } }
        let key = input.retryKey(for: plan.id)
        let token = planMutationKeys[key] ?? UUID().uuidString
        planMutationKeys[key] = token
        do {
            let response: APIEnvelope<NativePlanEnvelopePayload> = try await session.sendAuthorized(
                "api/v1/plans/\(plan.id)/cancel", method: .post,
                body: input, idempotencyKey: token)
            guard isCurrent() else { return false }
            let canceled = response.data.plan
            guard canceled.id == plan.id, canceled.connectionId == connectionID, canceled.status == "CANCELED" else {
                throw APIClientError.invalidResponse
            }
            // A cancellation edits this exact revision. Page one may be offline
            // or omit the card the user reached by scrolling back through chat.
            messages = messages.map { message in
                guard message.planRequest?.id == canceled.id else { return message }
                return message.replacingPlanRequest(canceled)
            }
            outcomeFeedback[canceled.id] = nil
            scheduleCachePersist()
            planMutationKeys[key] = nil
            await publishPlanMutationEffects(didAccept: true)
            return isCurrent()
        } catch {
            guard isCurrent() else { return false }
            if let error = error as? APIClientError, !error.shouldPreserveIdempotencyKey { planMutationKeys[key] = nil }
            if case APIClientError.server(409, _) = error {
                await reloadHistory(using: session)
                if isCurrent() { invalidateCancellation() }
                return false
            }
            planIssue = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func withdrawPlan(_ plan: NativePlanRequest, using session: SessionStore) async -> Bool {
        await mutatePlan(plan, action: "withdraw", method: .delete, using: session)
    }

    @discardableResult
    func recordOutcome(_ value: String, for plan: NativePlanRequest, using session: SessionStore) async -> Bool {
        await recordPrivateResponse(value, kind: .outcome, for: plan, using: session)
    }

    @discardableResult
    func recordMeetAgain(_ value: String, for plan: NativePlanRequest, using session: SessionStore) async -> Bool {
        await recordPrivateResponse(value, kind: .meetAgain, for: plan, using: session)
    }

    private func recordPrivateResponse(
        _ value: String, kind: PlanResponseAttempts.Kind, for plan: NativePlanRequest, using session: SessionStore
    ) async -> Bool {
        guard !isActingOnPlan, currentUserID == session.currentUser?.id,
              plan.connectionId == connectionID, plan.cancellation == nil,
              kind == .outcome ? plan.isOutcomeEligible() : plan.showsMeetAgain else { return false }
        let epoch = conversationEpoch
        let generation = session.authorizationGeneration
        func isCurrent() -> Bool {
            epoch == conversationEpoch && generation == session.authorizationGeneration &&
                currentUserID == session.currentUser?.id
        }
        isActingOnPlan = true
        planIssue = nil
        defer { if epoch == conversationEpoch { isActingOnPlan = false } }

        if kind == .outcome { outcomeFeedback[plan.id] = nil }
        // A private answer doesn't append a message. Replacing the whole history
        // with page one would remove the very card being edited in an older page.
        func merge(_ savedValue: String) {
            var applied = false
            messages = messages.map { message in
                guard let card = message.planRequest, card.id == plan.id, card.isOutcomeEligible(),
                      card.cancellation == nil, card.viewerOutcome == plan.viewerOutcome else { return message }
                switch kind {
                case .outcome:
                    applied = true
                    return message.replacingPlanRequest(card.replacingViewerOutcome(with: savedValue))
                case .meetAgain:
                    guard card.viewerMeetAgain == plan.viewerMeetAgain else { return message }
                    applied = true
                    return message.replacingPlanRequest(card.replacingViewerMeetAgain(with: savedValue))
                }
            }
            if applied { confirmedAnswers[plan.id, default: [:]][kind] = UUID() }
            if kind == .outcome { outcomeFeedback[plan.id] = .init(issue: nil) }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            merge(value)
            return true
        }
        #endif

        let key = responseAttempts.key(for: plan.id, kind: kind, value: value, session: session)
        do {
            let receipt = try await PlanResponseAttempts.submit(value, kind: kind, for: plan.id, key: key, using: session)
            guard isCurrent() else { return false }
            responseAttempts.finish(key, for: plan.id, kind: kind)
            merge(receipt.value)
            scheduleCachePersist()
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            if kind == .outcome {
                NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
            }
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
            return true
        } catch {
            guard isCurrent() else { return false }
            responseAttempts.failed(key, for: plan.id, kind: kind, error: error)
            if !(error is CancellationError) && !Task.isCancelled {
                if kind == .outcome {
                    outcomeFeedback[plan.id] = .init(issue: error.localizedDescription)
                } else {
                    planIssue = error.localizedDescription
                }
            }
            return false
        }
    }

    private func mutatePlan(
        _ plan: NativePlanRequest,
        action: String,
        method: HTTPMethod,
        using session: SessionStore,
        fixtureCancellation: NativePlanCancellation? = nil
    ) async -> Bool {
        guard !isActingOnPlan else { return false }
        isActingOnPlan = true
        planIssue = nil
        planRecoveryRoute = nil
        defer { isActingOnPlan = false }

        let usesV2 = plan.usesActionCoordinationV2
        let path: String
        if usesV2, action == "withdraw" {
            path = "api/v1/action-coordination/v2/plans/\(plan.id)"
        } else if usesV2 {
            path = "api/v1/action-coordination/v2/plans/\(plan.id)/\(action)"
        } else {
            path = "api/v1/plans/\(plan.id)/\(action)"
        }
        let mutationKey = "\(plan.id):\(action)"
        let idempotencyKey = planMutationKeys[mutationKey] ?? UUID().uuidString
        planMutationKeys[mutationKey] = idempotencyKey

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            messages = messages.map { message in
                guard message.planRequestId == plan.id, var updatedPlan = message.planRequest else { return message }
                let status = action == "accept" ? "ACCEPTED" : (action == "withdraw" ? "CANCELED" : "DECLINED")
                updatedPlan = NativePlanRequest(
                    cancellation: fixtureCancellation,
                    id: updatedPlan.id,
                    connectionId: updatedPlan.connectionId,
                    commitmentId: updatedPlan.commitmentId,
                    originContextId: updatedPlan.originContextId,
                    coordinationPolicy: updatedPlan.coordinationPolicy,
                    status: status,
                    planType: updatedPlan.planType,
                    title: updatedPlan.title,
                    location: updatedPlan.location,
                    message: updatedPlan.message,
                    startTime: updatedPlan.startTime,
                    endTime: updatedPlan.endTime,
                    proposer: updatedPlan.proposer,
                    receiver: updatedPlan.receiver,
                    counterOfId: updatedPlan.counterOfId,
                    availabilityShareId: updatedPlan.availabilityShareId,
                    scheduleShareLinkId: updatedPlan.scheduleShareLinkId,
                    origin: updatedPlan.origin,
                    viewerOutcome: updatedPlan.viewerOutcome,
                    viewerMeetAgain: updatedPlan.viewerMeetAgain,
                    meetAgainAvailable: updatedPlan.meetAgainAvailable,
                    createdAt: updatedPlan.createdAt,
                    updatedAt: updatedPlan.updatedAt
                )
                if fixtureCancellation != nil { UITestingChatFixtures.canceledPlan = updatedPlan }
                return NativeDirectMessage(
                    id: message.id,
                    connectionId: message.connectionId,
                    sender: message.sender,
                    type: status == "ACCEPTED" ? "PLAN_CONFIRMED_CARD" : message.type,
                    body: message.body,
                    createdAt: message.createdAt,
                    imageUrl: message.imageUrl,
                    location: message.location,
                    availabilityShareId: message.availabilityShareId,
                    planRequestId: message.planRequestId,
                    planRequest: updatedPlan,
                    replyTo: message.replyTo,
                    deletedAt: message.deletedAt
                )
            }
            await publishPlanMutationEffects(didAccept: action == "accept" || fixtureCancellation?.wasConfirmed == true)
            planMutationKeys[mutationKey] = nil
            return true
        }
        #endif

        do {
            if usesV2 {
                let _: Components.Schemas.ActionPlanMutationEnvelope = try await session.sendAuthorized(
                    path, method: method, idempotencyKey: idempotencyKey
                )
            } else {
                let _: APIEnvelope<NativePlanEnvelopePayload> = try await session.sendAuthorized(
                    path, method: method, idempotencyKey: idempotencyKey
                )
            }
            await reloadHistory(using: session)
            await publishPlanMutationEffects(didAccept: action == "accept")
            planMutationKeys[mutationKey] = nil
            return true
        } catch let error as APIClientError {
            if case .server(_, let payload) = error,
               payload.recovery?.action == "OPEN_PLAN",
               let focus = payload.recovery?.focus,
               let connectionID = focus.connectionId,
               let commitmentID = focus.commitmentId
            {
                planRecoveryRoute = .directChat(
                    connectionID: connectionID,
                    focus: .plan(commitmentID: commitmentID, revisionID: focus.revisionId)
                )
            }
            if !error.shouldPreserveIdempotencyKey {
                planMutationKeys[mutationKey] = nil
            }
            planIssue = error.localizedDescription
            return false
        } catch {
            planIssue = error.localizedDescription
            return false
        }
    }

    private func publishPlanMutationEffects(didAccept: Bool) async {
        if didAccept {
            await HomeScheduleCache.shared.clear()
            NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
        }
        NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
        NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
    }

    private func mutateLinkAction(
        path: String,
        action: String,
        using session: SessionStore,
        apply: (NativeConnectionLinkResult) -> Void
    ) async -> Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            apply(NativeConnectionLinkResult(
                status: action == "request" ? "PENDING" : (action == "accept" ? "ACCEPTED" : "DECLINED"),
                role: action == "request" ? "requester" : "responder"
            ))
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeConnectionLinkResult> = try await session.sendAuthorized(
                path,
                method: .post,
                body: NativeConnectionActionRequest(action: action),
                idempotencyKey: UUID().uuidString
            )
            apply(response.data)
            return true
        } catch {
            actionIssue = error.localizedDescription
            return false
        }
    }

    func isRetracted(_ message: NativeDirectMessage) -> Bool {
        message.isDeleted || messages.contains {
            $0.connectionId == message.connectionId && (
                ($0.id == message.id && $0.isDeleted) ||
                ($0.replyTo?.id == message.id && $0.replyTo?.deletedAt != nil)
            )
        }
    }

    private func discardRetractedReply() {
        if let replyTarget, isRetracted(replyTarget) { clearReply() }
    }

    func beginReply(to message: NativeDirectMessage) {
        guard !isRetracted(message), message.connectionId == connectionID else { return }
        replyTarget = message
    }

    func clearReply() {
        replyTarget = nil
    }

    private func clearReply(ifMatching messageID: String?) {
        guard let messageID, replyTarget?.id == messageID else { return }
        replyTarget = nil
    }

    func noteSendIssue(_ message: String) {
        sendIssue = message
    }

    func clearActionIssue() {
        actionIssue = nil
    }

    /// After Plan/Schedule sheets reload history, push the newest outbound card into the inbox row.
    func publishLatestOutboundToInbox() {
        guard let last = messages.last else { return }
        guard last.sender.id == currentUserID || last.sender.id == "ui-test-user" else { return }
        publishInboxPreview(for: last)
    }

    func clearPendingRemoteCount() {
        pendingRemoteCount = 0
    }

    func noteRemoteArrivalWhileScrolledUp(count: Int) {
        guard count > 0 else { return }
        pendingRemoteCount += count
    }

    func consumeScrollDecision(
        previousIDs: Set<String>,
        isNearBottom: Bool
    ) -> ChatScrollDecision {
        if suppressNextScrollDecision {
            suppressNextScrollDecision = false
            return ChatScrollPolicy.decisionIgnoringPagination()
        }
        return ChatScrollPolicy.decision(
            previousIDs: previousIDs,
            nextMessages: messages,
            currentUserID: currentUserID,
            isNearBottom: isNearBottom
        )
    }

    private func restore(_ snapshot: DirectChatCacheSnapshot) {
        conversation = snapshot.conversation
        messages = NativeDirectMessage.honoringRetractions(snapshot.messages)
        sendStatuses = snapshot.sendStatuses.mapValues { status in
            status == .sending ? .failed : status
        }
        hasMoreOlder = snapshot.hasMoreOlder
        nextCursor = snapshot.nextCursor
        realtimeCursor = snapshot.realtimeCursor
    }

    private func applyNetworkPage(_ page: NativeDirectMessagePageResponse) {
        conversation = page.data.connection
        let reconciled = DirectChatPageReconciler.reconcile(
            cached: messages,
            sendStatuses: sendStatuses,
            remote: page.data.messages,
            hasMore: page.meta.hasMore,
            accountID: currentUserID
        )
        messages = reconciled.messages
        discardRetractedReply()
        sendStatuses = reconciled.sendStatuses
        hasMoreOlder = page.meta.hasMore
        nextCursor = page.meta.nextCursor
        realtimeCursor = page.meta.realtimeCursor
    }

    private func scheduleInitialSideEffects(using session: SessionStore) {
        initialSideEffectsTask?.cancel()
        initialSideEffectsTask = Task { [weak self] in
            guard let self else { return }
            await self.loadConnectionActions(using: session)
        }
    }

    private func cacheSnapshot(savedAt: Date = Date()) -> DirectChatCacheSnapshot? {
        guard let conversation,
              !currentUserID.isEmpty,
              !connectionID.isEmpty,
              !ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
        else { return nil }
        return DirectChatCacheSnapshot(
            conversation: conversation,
            messages: messages,
            sendStatuses: sendStatuses,
            hasMoreOlder: hasMoreOlder,
            nextCursor: nextCursor,
            realtimeCursor: realtimeCursor,
            savedAt: savedAt
        )
    }

    private func persistCache() async {
        guard let snapshot = cacheSnapshot() else { return }
        cacheWriteTask?.cancel()
        cacheWriteTask = nil
        await cache.save(
            accountID: currentUserID,
            connectionID: connectionID,
            snapshot: snapshot
        )
    }

    private func scheduleCachePersist() {
        guard let snapshot = cacheSnapshot() else { return }
        let accountID = currentUserID
        let connectionID = connectionID
        let cache = cache
        cacheWriteTask?.cancel()
        cacheWriteTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 100_000_000)
            guard !Task.isCancelled else { return }
            await cache.save(
                accountID: accountID,
                connectionID: connectionID,
                snapshot: snapshot
            )
            if !Task.isCancelled { self?.cacheWriteTask = nil }
        }
    }

    private func fetchPage(cursor: String?, using session: SessionStore) async throws -> NativeDirectMessagePageResponse {
        let epoch = conversationEpoch
        let generation = session.authorizationGeneration
        let unresolved = responseAttempts.unresolved
        let beforeRead = confirmedAnswers
        let feedbackAtRead = outcomeFeedback
        let idsAtRead = Set(messages.map(\.id))
        var queryItems: [URLQueryItem] = [
            URLQueryItem(name: "limit", value: cursor == nil ? "30" : "50"),
            URLQueryItem(name: "readCursor", value: "message")
        ]
        if let cursor {
            queryItems.append(URLQueryItem(name: "cursor", value: cursor))
        }
        var page: NativeDirectMessagePageResponse = try await session.sendAuthorized(
            "api/v1/connections/\(connectionID)/messages",
            queryItems: queryItems
        )
        guard epoch == conversationEpoch, generation == session.authorizationGeneration else { throw CancellationError() }
        guard page.data.connection.id == connectionID,
              page.data.messages.allSatisfy({ $0.connectionId == connectionID })
        else { throw APIClientError.invalidResponse }
        if cursor == nil {
            // A slow first-page response can predate a successful POST or SSE.
            // Keep the new IDs; pre-existing rows still follow the server page.
            let incoming = Set(page.data.messages.map(\.id))
            let arrivals = messages.filter {
                !$0.id.hasPrefix("local-") && !idsAtRead.contains($0.id) && !incoming.contains($0.id)
            }
            if !arrivals.isEmpty {
                page = .init(data: .init(connection: page.data.connection, messages: page.data.messages + arrivals),
                             meta: page.meta)
            }
        }
        let cards = page.data.messages.compactMap(\.planRequest)
        responseAttempts.confirm(cards, since: unresolved, using: session)
        for card in cards {
            guard let previous = feedbackAtRead[card.id], previous.issue != nil,
                  previous == outcomeFeedback[card.id],
                  let current = messages.first(where: { $0.planRequest?.id == card.id })?.planRequest else { continue }
            if card.viewerOutcome != current.viewerOutcome || !card.isOutcomeEligible() || card.cancellation != nil {
                outcomeFeedback[card.id] = nil
            }
        }
        // A canceled revision is terminal. A page already in flight may still
        // contain its former time and status. Never recreate omitted cards.
        var terminal: [String: NativePlanRequest] = [:]
        if !cards.isEmpty {
            for message in messages {
                if let plan = message.planRequest, plan.connectionId == connectionID,
                   plan.status == "CANCELED" || plan.cancellation != nil { terminal[plan.id] = plan }
            }
        }
        guard beforeRead != confirmedAnswers || !terminal.isEmpty else { return page }

        // A cached card can be edited while this page is in flight. Preserve only
        // the fields confirmed since the read started. The incoming page still
        // owns cancellations, other messages, and all later cross-device edits.
        let refreshed = page.data.messages.map { incoming in
            if let plan = incoming.planRequest, plan.connectionId == connectionID,
               plan.cancellation == nil, ["PENDING", "ACCEPTED"].contains(plan.status),
               let canceled = terminal[plan.id] {
                return incoming.replacingPlanRequest(canceled)
            }
            guard var card = incoming.planRequest, card.isOutcomeEligible(), card.cancellation == nil,
                  let latest = confirmedAnswers[card.id], latest != beforeRead[card.id],
                  let current = messages.first(where: { $0.planRequest?.id == card.id })?.planRequest,
                  current.isOutcomeEligible(), current.cancellation == nil else { return incoming }
            if latest[.outcome] != beforeRead[card.id]?[.outcome], let value = current.viewerOutcome {
                card = card.replacingViewerOutcome(with: value)
            }
            if latest[.meetAgain] != beforeRead[card.id]?[.meetAgain],
               current.viewerOutcome == card.viewerOutcome, let value = current.viewerMeetAgain {
                card = card.replacingViewerMeetAgain(with: value)
            }
            return incoming.replacingPlanRequest(card)
        }
        return .init(data: .init(connection: page.data.connection, messages: refreshed), meta: page.meta)
    }

    /// Only the visible timeline supplies a cursor. Its SwiftUI task owns
    /// both the bounded retry and any subsequent path observation.
    @discardableResult
    func markVisibleMessageRead(
        _ messageID: String,
        using session: SessionStore,
        retryDelay: Duration = .milliseconds(2_500),
        recoveryPaths: AsyncStream<Bool>? = nil,
        whileVisible: () -> Bool = { true }
    ) async -> Bool {
        let chat = connectionID
        let account = currentUserID
        let epoch = session.authorizationGeneration
        let visibleEpoch = readEpoch
        func current() -> Bool {
            !Task.isCancelled && visibleEpoch == readEpoch && epoch == session.authorizationGeneration &&
            !chat.isEmpty && !account.isEmpty && account == session.currentUser?.id &&
            chat == connectionID && account == currentUserID && !messageID.hasPrefix("local-") &&
            !readUpgradeRequired && rejectedReceiptID != messageID && whileVisible() &&
            messages.contains(where: { $0.id == messageID && $0.connectionId == chat })
        }
        guard current() else { return false }
        if lastAcknowledgedMessageID == messageID { return true }

        func acknowledge() {
            lastAcknowledgedMessageID = messageID
            NotificationCenter.default.post(
                name: .sideSeatInboxConversationRead,
                object: nil,
                userInfo: ["conversationID": chat, "lastReadMessageID": messageID, "accountID": account]
            )
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            acknowledge()
            return true
        }
        #endif

        struct ReadBody: Encodable, Sendable { let lastReadMessageId: String }
        struct ReadResult: Decodable, Sendable { let readAt: String }
        enum Outcome { case acknowledged, transient, stopped }
        func attempt() async -> Outcome {
            guard current() else { return .stopped }
            if lastAcknowledgedMessageID == messageID { return .acknowledged }
            do {
                let _: APIEnvelope<ReadResult> = try await session.sendAuthorized(
                    "api/v1/connections/\(chat)/read",
                    method: .post,
                    body: ReadBody(lastReadMessageId: messageID)
                )
                guard current() else { return .stopped }
                acknowledge()
                return .acknowledged
            } catch {
                guard current(), let api = error as? APIClientError else { return .stopped }
                if case .server(_, let payload) = api, payload.code == "CLIENT_UPDATE_REQUIRED" {
                    readUpgradeRequired = true
                    return .stopped
                }
                if case .transport = api { return .transient }
                if let status = api.statusCode {
                    if status == 408 || status == 429 || (500...599).contains(status) { return .transient }
                    if (400...499).contains(status) && status != 401 { rejectedReceiptID = messageID }
                }
                return .stopped
            }
        }

        let initial = await attempt()
        guard initial == .transient else { return initial == .acknowledged }
        do { try await Task.sleep(for: retryDelay) } catch { return false }
        let retry = await attempt()
        guard retry == .transient else { return retry == .acknowledged }

        // A path may already have recovered by the time the second failure
        // arrives. Try once per connected period, never on a polling timer.
        let paths: AsyncStream<Bool>
        var monitor: NWPathMonitor?
        if let recoveryPaths {
            paths = recoveryPaths
        } else {
            let (events, sender) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(2))
            let observer = NWPathMonitor()
            observer.pathUpdateHandler = { path in sender.yield(path.status == .satisfied) }
            observer.start(queue: DispatchQueue(label: "app.sideseat.chat.read"))
            monitor = observer
            paths = events
        }
        defer { monitor?.cancel() }
        var online = false
        for await connected in paths {
            guard current() else { return false }
            defer { online = connected }
            guard connected, !online else { continue }
            let result = await attempt()
            if result != .transient { return result == .acknowledged }
        }
        return false
    }

    private func startRealtime(using session: SessionStore) {
        streamTask?.cancel()
        guard let apiBaseURL else { return }
        let connectionID = connectionID
        let initialCursor = realtimeCursor
        streamTask = Task { [weak self] in
            var cursor = initialCursor
            var backoff: UInt64 = 500_000_000
            while !Task.isCancelled {
                do {
                    try await self?.consumeStream(
                        apiBaseURL: apiBaseURL,
                        connectionID: connectionID,
                        lastEventID: cursor,
                        using: session
                    ) { next in
                        cursor = next
                        backoff = 500_000_000
                    }
                    // Clean end of stream — reconnect with current cursor.
                    try await Task.sleep(nanoseconds: 250_000_000)
                } catch is CancellationError {
                    break
                } catch SessionError.authenticationRequired {
                    // Refresh failed / signed out — stop spinning on 401.
                    break
                } catch let error as APIClientError {
                    if Self.shouldDiscardCachedConversation(after: error) {
                        await self?.discardCachedConversation()
                        break
                    }
                    if case .server(_, let payload) = error, payload.code == "STREAM_REAUTH" {
                        backoff = 250_000_000
                    }
                    try? await Task.sleep(nanoseconds: backoff)
                    backoff = min(backoff * 2, 8_000_000_000)
                } catch {
                    try? await Task.sleep(nanoseconds: backoff)
                    backoff = min(backoff * 2, 8_000_000_000)
                }
            }
        }
    }

    private func consumeStream(
        apiBaseURL: URL,
        connectionID: String,
        lastEventID: String?,
        using session: SessionStore,
        onCursor: @MainActor (String) -> Void
    ) async throws {
        guard let accessToken = session.accessTokenForStreaming else {
            throw SessionError.authenticationRequired
        }
        var components = URLComponents(
            url: apiBaseURL.appending(path: "api/v1/connections/\(connectionID)/events"),
            resolvingAgainstBaseURL: false
        )
        if let lastEventID, !lastEventID.isEmpty {
            components?.queryItems = [URLQueryItem(name: "cursor", value: lastEventID)]
        }
        guard let url = components?.url else { throw APIClientError.invalidResponse }

        var request = URLRequest(url: url)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("ios", forHTTPHeaderField: "X-SideSeat-Platform")
        if let lastEventID, !lastEventID.isEmpty {
            request.setValue(lastEventID, forHTTPHeaderField: "Last-Event-ID")
        }
        request.timeoutInterval = 60 * 30

        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            if http.statusCode == 401 {
                // Refresh for the next reconnect attempt; throw retryable (not auth-fatal).
                do {
                    _ = try await session.refreshAccessTokenForStreaming()
                } catch {
                    throw SessionError.authenticationRequired
                }
                throw APIClientError.server(
                    status: 503,
                    payload: APIErrorPayload(
                        code: "STREAM_REAUTH",
                        message: "Realtime stream reauthorizing.",
                        field: nil,
                        retryable: true,
                        requestId: nil
                    )
                )
            }
            if http.statusCode == 409 {
                await reloadHistory(using: session)
            }
            throw APIClientError.server(
                status: http.statusCode,
                payload: APIErrorPayload(
                    code: "STREAM_ERROR",
                    message: "Realtime stream failed.",
                    field: nil,
                    retryable: true,
                    requestId: nil
                )
            )
        }

        var decoder = ChatSSEClient.ByteDecoder()
        for try await byte in bytes {
            if Task.isCancelled { break }
            let events = decoder.append(byte)
            for event in events {
                if let id = event.id {
                    await MainActor.run { onCursor(id) }
                }
                await handleSSEData(event.data, using: session, onCursor: onCursor)
            }
        }
    }

    private func handleSSEData(
        _ data: String,
        using session: SessionStore,
        onCursor: @MainActor (String) -> Void
    ) async {
        guard let payload = data.data(using: .utf8),
              let event = try? JSONDecoder().decode(NativeChatRealtimeEvent.self, from: payload)
        else { return }

        onCursor(event.cursor)
        realtimeCursor = event.cursor

        switch event.type {
        case "CHAT_MESSAGE_UPSERTED":
            if let message = event.message {
                upsert(message)
            }
        case "CHAT_MESSAGE_REMOVED":
            if let messageID = event.messageId {
                messages.removeAll { $0.id == messageID }
                sendStatuses.removeValue(forKey: messageID)
            }
        case "STREAM_RESET":
            await reloadHistory(using: session)
        case "STREAM_REVOKED":
            await discardCachedConversation()
            return
        case "STREAM_ERROR":
            break
        default:
            if event.reloadHistory == true {
                await reloadHistory(using: session)
            }
        }
        scheduleCachePersist()
    }

    private func reloadHistory(using session: SessionStore) async {
        let epoch = conversationEpoch
        let generation = session.authorizationGeneration
        do {
            let page = try await fetchPage(cursor: nil, using: session)
            guard epoch == conversationEpoch, generation == session.authorizationGeneration else { return }
            applyNetworkPage(page)
            scheduleCachePersist()
        } catch {
            guard epoch == conversationEpoch, generation == session.authorizationGeneration else { return }
            issue = error.localizedDescription
            if Self.shouldDiscardCachedConversation(after: error) {
                await discardCachedConversation()
            }
        }
    }

    private func upsert(_ message: NativeDirectMessage) {
        guard message.connectionId == connectionID else { return }
        let previous = messages
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            messages[index] = message
        } else {
            messages.append(message)
            messages.sort(by: Self.messageOrder)
        }
        messages = NativeDirectMessage.honoringRetractions(messages, known: previous)
        discardRetractedReply()
        guard let message = messages.first(where: { $0.id == message.id }) else { return }
        sendStatuses[message.id] = .sent
        if message.sender.id == currentUserID || message.sender.id == "ui-test-user" {
            publishInboxPreview(for: message)
        }
        scheduleCachePersist()
    }

    private static func messageOrder(_ lhs: NativeDirectMessage, _ rhs: NativeDirectMessage) -> Bool {
        let left = lhs.createdDate ?? .distantPast
        let right = rhs.createdDate ?? .distantPast
        return left == right ? lhs.id < rhs.id : left < right
    }

    private func publishInboxPreview(for message: NativeDirectMessage) {
        let conversationID = message.connectionId.isEmpty ? connectionID : message.connectionId
        guard !conversationID.isEmpty, !message.id.hasPrefix("local-"), message.sender.id == currentUserID else { return }
        let last = message.asInboxLastMessage()
        NotificationCenter.default.post(
            name: .sideSeatInboxConversationUpdated,
            object: nil,
            userInfo: [
                "conversationID": conversationID,
                "lastMessageID": last.id,
                "type": last.type,
                "body": last.body as Any,
                "imageUrl": last.imageUrl as Any,
                "deletedAt": last.deletedAt as Any,
                "createdAt": last.createdAt,
                "senderID": last.sender.id,
                "senderUsername": last.sender.username,
                "senderNickname": last.sender.nickname as Any,
                "senderAvatarUrl": last.sender.avatarUrl as Any
            ]
        )
    }
}
