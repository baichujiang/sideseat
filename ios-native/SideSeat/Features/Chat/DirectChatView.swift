import Combine
import MapKit
import PhotosUI
import SwiftUI
import UIKit

struct DirectChatView: View {
    @Environment(SessionStore.self) private var session
    let connectionID: String
    var initialFocus: DirectChatFocus? = nil

    private struct ConversationIdentity: Hashable {
        let connectionID: String
        let login: UInt64
    }

    var body: some View {
        // A replaced navigation destination must not inherit the previous
        // contact's text, selected quote, UIKit editor or in-flight sends.
        DirectChatConversationView(connectionID: connectionID, initialFocus: initialFocus)
            .id(ConversationIdentity(connectionID: connectionID, login: session.authorizationGeneration))
    }
}

private struct DirectChatConversationView: View {
    @Environment(SessionStore.self) private var session
    @Environment(AppContainer.self) private var container
    @Environment(RouterPath.self) private var router
    @Environment(DeepLinkRouter.self) private var deepLinkRouter
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var messageLineHeight: CGFloat = 20.5
    @State private var planHeaderHeight: CGFloat = 0
    @State private var composerHeight: CGFloat = ChatComposerUIKitTextView.minimumHeight + 34
    @State private var composerTextHeight: CGFloat = ChatComposerUIKitTextView.minimumHeight
    @State private var latestControlHeight: CGFloat = 0
    @State private var unreadControlHeight: CGFloat = 0
    @State private var messageViewportHeight: CGFloat = 0
    @State private var messageBottomY: CGFloat?
    @State private var readingAnchorsByTextSize: [DynamicTypeSize: String] = [:]
    @State private var planNavigationIssue: String?
    @State private var retryHeaderPlan: NativePlanRequest?
    @State private var planMessageAfterKeyboardDismissal: String?
    @AccessibilityFocusState private var focusedMessageForAccessibility: String?

    let connectionID: String
    let initialFocus: DirectChatFocus?

    @State private var store = DirectChatStore()
    @State private var conversationPlans = ConversationPlansStore()
    @State private var showsConversationPlans = false
    @State private var repeatPlan: NativePlanRequest?
    @State private var hasLeftInitialFocus = false
    @State private var selectedHeaderPlan: NativePlanRequest?
    @State private var arrangementNow = Date()
    @State private var composerDraft = ChatComposerDraft()
    @State private var isNearBottom = true
    @State private var keyboardBottomAnchor = ChatKeyboardBottomAnchorState()
    @State private var hasPreparedInitialViewport = false
    @State private var hasCompletedInitialLoad = false
    @State private var isInitialViewportVisible = false
    @State private var knownMessageIDs: Set<String> = []
    @State private var pendingDelete: NativeDirectMessage?
    @State private var pendingReport: NativeDirectMessage?
    @State private var actionNotice: ChatTransientNotice?
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var previewImageURL: URL?
    @State private var locationCapture = ChatLocationCapture()
    @State private var showLocationPicker = false
    @State private var showChatInfo = false
    @State private var chatInfoResult: ChatInfoResult?

    private enum ChatInfoResult {
        case message(String)
        case conversationClosed
    }
    @State private var showParticipantContext = false
    @State private var showContextDetails = false
    @State private var showPlanCreate = false
    @State private var showScheduleShare = false
    @State private var isAttachmentTrayVisible = false
    @State private var openedScheduleShareToken: ScheduleShareNavToken?
    @State private var counterPlan: NativePlanRequest?
    @State private var cancelingPlan: NativePlanRequest?
    @State private var actionPlanDraft: ActionPlanPresentation?
    @State private var scrollToMessageID: String?
    @State private var initialFocusMessageID: String?
    // A replacement page can contain the cancellation under a new message ID.
    @State private var focusedPlan: (messageID: String, planID: String)?
    private var focusedPlanMessageID: String? { focusedPlan?.messageID }
    @State private var hasResolvedInitialFocus: Bool
    @State private var hasPositionedInitialTarget: Bool
    @State private var composerFocus = ChatComposerFocusController()
    @Environment(\.dismiss) private var dismiss

    private struct ScheduleShareNavToken: Identifiable, Hashable {
        let id: String
    }

    private struct ActionPlanPresentation: Identifiable, Hashable {
        let target: PlanSubmissionTarget
        let draft: NativePlanDraft
        var id: String { "\(target):\(draft.id)" }
    }

    private struct InitialChatTaskKey: Hashable {
        let connectionID: String
        let focus: DirectChatFocus?
    }

    private struct VisibleReadKey: Equatable {
        let messageID: String?
        let accountID: String?
        let login: UInt64
    }

    private struct MessageReadingGeometry: Equatable {
        let textSize: DynamicTypeSize
        let isAtTop: Bool
    }

    private struct ConversationPlansTaskKey: Hashable {
        let connectionID: String?
        let plans: [NativePlanRequest]
    }

    init(connectionID: String, initialFocus: DirectChatFocus? = nil) {
        self.connectionID = connectionID
        self.initialFocus = initialFocus
        _hasResolvedInitialFocus = State(initialValue: initialFocus == nil)
        _hasPositionedInitialTarget = State(initialValue: initialFocus == nil)
    }

    private func resolveMessageID(for focus: DirectChatFocus) async -> String? {
        switch focus {
        case .message(let id):
            await store.messageID(forMessageID: id, loadingOlderUsing: session)
        case .plan(let commitmentID, let revisionID):
            await store.messageID(
                forPlanCommitmentID: commitmentID,
                revisionID: revisionID,
                loadingOlderUsing: session
            )
        case .actionInterest(let id):
            await store.messageID(forActionInterestID: id, loadingOlderUsing: session)
        case .actionContext(let id):
            await store.messageID(forActionContextID: id, loadingOlderUsing: session)
        }
    }

    private var activeActionContextID: String? {
        DirectChatStore.actionContextID(for: initialFocus, in: store.messages)
    }

    private var conversationContext: ConversationContextSelection? {
        ConversationContextSelection.resolve(
            focus: hasLeftInitialFocus ? nil : initialFocus,
            messages: store.messages
        )
    }

    private var chatLayout: some View {
        // Keep fixed controls outside the message scroll view so they never cover plan actions.
        GeometryReader { geometry in
            let minimumMessages = max(88, messageLineHeight * 2)
            let composerChrome = max(34, composerHeight - composerTextHeight)
            let controls = latestControlHeight + unreadControlHeight
            let inputLimit = max(ChatComposerUIKitTextView.minimumHeight,
                                 geometry.size.height - planHeaderHeight - controls - minimumMessages - composerChrome)
            VStack(spacing: 0) {
                arrangementHeader(maximumHeight: max(44, geometry.size.height - composerHeight - controls - minimumMessages))
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { planHeaderHeight = $0 }
                unreadMessagesControl
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { unreadControlHeight = $0 }
                ZStack {
                    if hasPreparedInitialViewport {
                        GeometryReader { viewport in
                            messageList(viewportHeight: viewport.size.height)
                        }
                        .opacity(isInitialViewportVisible ? 1 : 0)
                        .allowsHitTesting(isInitialViewportVisible)
                        .accessibilityHidden(!isInitialViewportVisible)
                    }
                    if !hasPreparedInitialViewport || !isInitialViewportVisible {
                        SSLoadingState("Loading conversation").accessibilityIdentifier("chat-initial-loading")
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                latestMessagesControl
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { latestControlHeight = $0 }
                composer(maximumInputHeight: inputLimit)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
            }
        }
    }

    private var unreadMessagesControl: some View {
        // Keep the entire hit target clear of plan text and actions, including
        // when an incoming card is scrolled partway beneath the fixed header.
        VStack(spacing: 0) {
            if store.unreadJumpCount > 0, let target = store.unreadJumpMessageID {
                ChatUnreadJumpButton(count: store.unreadJumpCount) {
                    store.clearUnreadJump()
                    scrollToMessageID = target
                }
                .padding(.trailing, 12)
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .opacity(isInitialViewportVisible ? 1 : 0)
        .allowsHitTesting(isInitialViewportVisible)
        .accessibilityHidden(!isInitialViewportVisible)
    }

    var body: some View {
        chatLayout
            .background(SideSeatTheme.Chat.canvas)
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("direct-chat")
            #if DEBUG
            .accessibilityValue(store.reportReceiptForTesting
                ?? (ProcessInfo.processInfo.arguments.contains("--ui-testing-chat-layout-diagnostics") ? String(describing: dynamicTypeSize) : ""))
            #endif
            .toolbar {
                ToolbarItem(placement: .principal) {
                    directChatTitle
                }.ssStandaloneAction()
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        composerFocus.blur()
                        showChatInfo = true
                    } label: {
                        Image(systemName: "ellipsis")
                            .symbolRenderingMode(.hierarchical)
                            .font(.system(size: 17, weight: .semibold))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
                    .accessibilityIdentifier("direct-chat-actions")
                    .accessibilityLabel("Chat actions")
                }.ssStandaloneAction()
            }
            .task(id: InitialChatTaskKey(connectionID: connectionID, focus: initialFocus)) {
                ActiveChatPresentation.begin("connection:\(connectionID)")
                keyboardBottomAnchor = ChatKeyboardBottomAnchorState()
                hasPreparedInitialViewport = false
                hasCompletedInitialLoad = false
                isInitialViewportVisible = false
                knownMessageIDs = []
                initialFocusMessageID = nil
                focusedPlan = nil
                hasResolvedInitialFocus = initialFocus == nil
                hasPositionedInitialTarget = initialFocus == nil
                hasLeftInitialFocus = false
                selectedHeaderPlan = nil
                await store.load(
                    connectionID: connectionID,
                    using: session,
                    apiBaseURL: container.environment.apiBaseURL
                )
                if let initialFocus {
                    let resolvedMessageID = await resolveMessageID(for: initialFocus)
                    initialFocusMessageID = resolvedMessageID
                    if let message = store.messages.first(where: { $0.id == resolvedMessageID && $0.connectionId == connectionID }),
                       let plan = message.planRequest, plan.connectionId == connectionID {
                        focusedPlan = (message.id, plan.id)
                    }
                    hasResolvedInitialFocus = true
                }
                hasCompletedInitialLoad = true
                if !hasPreparedInitialViewport {
                    prepareInitialViewport(messageIDs: store.messages.map(\.id))
                }
            }
            .onDisappear {
                ActiveChatPresentation.end("connection:\(connectionID)")
                isAttachmentTrayVisible = false
                composerFocus.blur()
                store.stop()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active {
                    store.resumeRealtimeIfNeeded(using: session)
                    arrangementNow = Date()
                    Task { await refreshConversationPlans() }
                } else {
                    store.stop()
                }
            }
            .task(id: ConversationPlansTaskKey(connectionID: store.conversation?.id, plans: store.messages.compactMap(\.planRequest))) {
                if store.conversation != nil { await refreshConversationPlans() }
            }
            .onReceive(NotificationCenter.default.publisher(for: .sideSeatPlansNeedsRefresh)) { _ in
                Task { await refreshConversationPlans() }
            }
            .onReceive(Timer.publish(every: 60, on: .main, in: .common).autoconnect()) { arrangementNow = $0 }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
                guard let target = planMessageAfterKeyboardDismissal else { return }
                planMessageAfterKeyboardDismissal = nil
                Task { @MainActor in
                    await Task.yield()
                    scrollToMessageID = target
                }
            }
            .onChange(of: store.messages.map(\.id)) { _, messageIDs in
                if !hasPreparedInitialViewport, !messageIDs.isEmpty {
                    guard initialFocus == nil || hasResolvedInitialFocus else { return }
                    prepareInitialViewport(messageIDs: messageIDs)
                    return
                }
                guard hasPreparedInitialViewport else { return }
                guard hasCompletedInitialLoad || store.hasCachedSnapshot else {
                    knownMessageIDs = Set(messageIDs)
                    return
                }
                handleMessageChange()
            }
            .onChange(of: store.planRecoveryRoute) { _, route in
                guard let route else { return }
                router.replaceTop(with: route)
            }
            .onChange(of: selectedPhoto) { _, item in
                guard let item else { return }
                isAttachmentTrayVisible = false
                Task { await sendPhoto(item) }
            }
            .ssActionPrompt(
                isPresented: pendingDeletePromptPresented,
                title: AppLocalization.string("Delete this message?"),
                systemImage: "trash.fill",
                tint: SideSeatTheme.danger,
                onDismiss: { pendingDelete = nil },
                accessibilityIdentifier: "chat-delete-prompt",
                actions: { pendingDeletePromptActions }
            )
            .sheet(isPresented: Binding(
                get: { pendingReport != nil },
                set: { if !$0 { pendingReport = nil } }
            )) {
                ChatReportSheet { reason, details in
                    guard let message = pendingReport else { return AppLocalization.string("Message unavailable.") }
                    let failure = await store.reportMessage(
                        message,
                        reason: reason,
                        details: details,
                        using: session
                    )
                    if failure == nil {
                        pendingReport = nil
                        showActionNotice(AppLocalization.string("Report sent"), systemImage: "checkmark.shield")
                    }
                    return failure
                }
            }
            .fullScreenCover(isPresented: Binding(
                get: { previewImageURL != nil },
                set: { if !$0 { previewImageURL = nil } }
            )) {
                ChatImagePreviewView(url: previewImageURL) {
                    previewImageURL = nil
                }
            }
            .sheet(isPresented: $showParticipantContext) {
                if let conversation = store.conversation {
                    ParticipantContextSheet(
                        conversation: conversation,
                        selection: conversationContext
                    )
                }
            }
            .sheet(isPresented: $showContextDetails) {
                if let conversationContext {
                    ConversationContextSheet(
                        selection: conversationContext,
                        canMakePlan: store.conversation?.isSelfNotes != true
                            && !store.isUnrepliedSendBlocked
                    ) {
                        Task { @MainActor in
                            await Task.yield()
                            presentPrimaryPlan()
                        }
                    }
                }
            }
            .sheet(isPresented: $showPlanCreate) {
                PlanCreateSheet(
                    target: activeActionContextID.map(PlanSubmissionTarget.actionContext)
                        ?? .legacyConnection(connectionID: connectionID),
                    recipientName: store.conversation?.displayName
                ) { result in
                    finishPlanSubmission(result)
                }
            }
            .sheet(item: $repeatPlan) { plan in
                PlanCreateSheet(target: .legacyConnection(connectionID: connectionID),
                                recipientName: store.conversation?.displayName,
                                draft: NativePlanDraft(repeating: plan)) { result in
                    finishPlanSubmission(result, uiTestingTitle: plan.title)
                }
            }
            .sheet(isPresented: $showsConversationPlans) {
                ConversationPlansSheet(groups: arrangementGroups, viewerID: viewerID, now: arrangementNow) { plan in
                    Task { await openPlanInChat(plan, select: true) }
                }
            }
            .sheet(item: $actionPlanDraft) { presentation in
                PlanCreateSheet(
                    target: presentation.target,
                    recipientName: store.conversation?.displayName,
                    draft: presentation.draft
                ) { result in
                    finishPlanSubmission(
                        result,
                        uiTestingTitle: presentation.draft.title
                    )
                }
            }
            .sheet(isPresented: $showLocationPicker) {
                ChatLocationShareSheet(capture: locationCapture) { location in
                    let sent = await store.sendLocation(
                        latitude: location.latitude,
                        longitude: location.longitude,
                        name: location.name,
                        actionContextID: activeActionContextID,
                        using: session
                    )
                    if sent {
                        isNearBottom = true
                        NotificationCenter.default.post(
                            name: .sideSeatChatScrollToBottom,
                            object: nil,
                            userInfo: ["animated": true]
                        )
                    }
                    return sent
                }
            }
            .sheet(item: $cancelingPlan) { plan in
                PlanCancellationSheet(plan: plan, issue: store.planIssue) { reason, note in
                    await store.cancelPlan(plan, reasonCode: reason, note: note, using: session)
                }
            }
            .onChange(of: cancellationStatus) { _, latest in
                guard let shown = cancelingPlan, let latest, latest != shown.status,
                      !store.isActingOnPlan else { return }
                cancelingPlan = nil
                store.invalidateCancellation()
            }
            .sheet(item: $counterPlan) { plan in
                PlanCreateSheet(
                    target: .counter(for: plan),
                    recipientName: store.conversation?.displayName,
                    counterOf: plan
                ) { result in
                    finishPlanSubmission(result, uiTestingTitle: plan.title)
                }
            }
            .sheet(isPresented: $showScheduleShare) {
                ScheduleShareComposeSheet(
                    connectionID: connectionID,
                    recipientName: store.conversation?.displayName
                ) {
                    Task {
                        #if DEBUG
                        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
                            store.seedLocalScheduleShareCard()
                        } else {
                            await store.refreshMessages(using: session)
                            store.publishLatestOutboundToInbox()
                        }
                        #else
                        await store.refreshMessages(using: session)
                        store.publishLatestOutboundToInbox()
                        #endif
                        NotificationCenter.default.post(
                            name: .sideSeatChatScrollToBottom,
                            object: nil,
                            userInfo: ["animated": true]
                        )
                    }
                }
            }
            // Older availability cards are still actionable. Keep this thread's
            // scroll position and avoid a second navigation push on iOS 17.
            .sheet(item: $openedScheduleShareToken) { item in
                NavigationStack {
                    ScheduleShareRecipientView(token: item.id, onReturnToChat: { openedScheduleShareToken = nil })
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Close", systemImage: "xmark") { openedScheduleShareToken = nil }
                                    .ssToolbarAction()
                                    .accessibilityIdentifier("schedule-share-close")
                            }.ssStandaloneAction()
                        }
                }
            }
            // Keep the conversation mounted while inspecting its details.
            // Pushing a new destination could stall layout on iOS 17 and
            // restart the thread load on return, losing the search target.
            .sheet(isPresented: $showChatInfo, onDismiss: applyChatInfoResult) {
                NavigationStack {
                    DirectChatInfoView(
                        store: store,
                        onSelectMessage: { messageID in
                            chatInfoResult = .message(messageID)
                            showChatInfo = false
                        },
                        onViewProfile: { _ in },
                        onConversationClosed: {
                            chatInfoResult = .conversationClosed
                            showChatInfo = false
                        }
                    )
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done", systemImage: "checkmark") { showChatInfo = false }
                                .ssToolbarAction()
                                .accessibilityIdentifier("direct-chat-info-done")
                        }.ssStandaloneAction()
                    }
                }
            }
    }

    private func applyChatInfoResult() {
        defer { chatInfoResult = nil }
        switch chatInfoResult {
        case let .message(messageID): scrollToMessageID = messageID
        case .conversationClosed: closeChat()
        case nil: break
        }
    }

    private func closeChat() {
        dismiss()
    }

    private var canAcknowledgeTimeline: Bool {
        guard scenePhase == .active, hasCompletedInitialLoad, isInitialViewportVisible,
              messageViewportHeight > 0, let bottom = messageBottomY,
              bottom >= 0, bottom <= messageViewportHeight + 12 else { return false }
        return !showsConversationPlans && repeatPlan == nil && pendingDelete == nil && pendingReport == nil
            && previewImageURL == nil && !showLocationPicker && !showChatInfo
            && !showParticipantContext && !showContextDetails && !showPlanCreate && !showScheduleShare
            && openedScheduleShareToken == nil
            && counterPlan == nil && cancelingPlan == nil && actionPlanDraft == nil
    }

    private func messageList(viewportHeight: CGFloat) -> some View {
        let displayedMessages = DirectChatStore.presentationMessages(from: store.messages)
        let receiptID = canAcknowledgeTimeline && session.canMakeAuthenticatedRequests
            ? displayedMessages.last(where: { !$0.id.hasPrefix("local-") })?.id
            : nil
        let receipt = VisibleReadKey(messageID: receiptID, accountID: session.currentUser?.id,
                                     login: session.authorizationGeneration)
        let usesLazyLayout = store.messages.count > ChatMessageStack<EmptyView>.eagerMessageLimit
        // Keep the bottom fixed in the layout pass that prepends history. A
        // later scrollTo can expose the first row before it corrects the offset.
        let anchorCachedPage = store.hasCachedSnapshot && keyboardBottomAnchor.isPinned
        let startAtBottom = initialFocus == nil && (anchorCachedPage || (usesLazyLayout && !isInitialViewportVisible))
        let textSize = dynamicTypeSize
        return ScrollViewReader { proxy in
            ZStack(alignment: .bottom) {
                ScrollView {
                    ChatMessageStack(usesLazyLayout: usesLazyLayout) {
                        if store.isLoadingOlder {
                            ProgressView()
                                .padding(.vertical, 8)
                        } else if store.hasMoreOlder {
                            Button("Load earlier messages") {
                                let anchorID = store.messages.first?.id
                                releaseMessageListBottomPin()
                                Task {
                                    await store.loadOlder(using: session)
                                    if let anchorID {
                                        proxy.scrollTo(anchorID, anchor: .top)
                                    }
                                }
                            }
                            .font(.footnote)
                            .padding(.vertical, 6)
                            .accessibilityIdentifier("chat-load-older")
                        }

                        ForEach(Array(displayedMessages.enumerated()), id: \.element.id) { index, message in
                            let previous = index > 0 ? displayedMessages[index - 1] : nil
                            let next = index + 1 < displayedMessages.count ? displayedMessages[index + 1] : nil
                            let connectsAbove = ChatMessageGrouping.isContinuation(
                                previousSenderID: previous?.sender.id,
                                previousDate: previous?.createdDate,
                                senderID: message.sender.id,
                                date: message.createdDate
                            )
                            let connectsBelow = ChatMessageGrouping.isContinuation(
                                previousSenderID: message.sender.id,
                                previousDate: message.createdDate,
                                senderID: next?.sender.id ?? "",
                                date: next?.createdDate
                            )
                            VStack(spacing: 0) {
                                if ChatMessageGrouping.shouldShowTimestamp(
                                    previousDate: previous?.createdDate,
                                    date: message.createdDate
                                ), let date = message.createdDate {
                                    ChatTimelineTimestamp(date: date)
                                }

                                let isMine = message.sender.id == (session.currentUser?.id ?? "ui-test-user")
                                let peer = store.conversation?.peer
                                let avatarURL: String? = {
                                    if let url = message.sender.avatarUrl, !url.isEmpty { return url }
                                    if message.sender.id == peer?.id { return peer?.avatarUrl }
                                    return nil
                                }()
                                if focusedPlanMessageID == message.id {
                                    HStack {
                                        Spacer(minLength: 0)
                                        Label(AppLocalization.string("Selected plan"), systemImage: "scope")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                            .padding(.horizontal, 9)
                                            .frame(minHeight: 28)
                                            .background(SideSeatTheme.fillTertiary, in: Capsule())
                                            .accessibilityIdentifier("chat-focused-plan-\(message.id)")
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.top, 8)
                                    .padding(.bottom, 2)
                                }

                                DirectMessageBubble(
                                    message: message,
                                    isMine: isMine,
                                    showSenderName: false,
                                    showAvatar: !connectsBelow,
                                    connectsAbove: connectsAbove,
                                    connectsBelow: connectsBelow,
                                    avatarURL: avatarURL,
                                    currentUserID: session.currentUser?.id ?? "ui-test-user",
                                    status: store.sendStatuses[message.id],
                                    canRetryAttachment: store.canRetryAttachment(message, using: session),
                                    isActingOnPlan: store.isActingOnPlan,
                                    outcomeFeedback: message.planRequest.flatMap { store.outcomeFeedback[$0.id] },
                                    canProposeFromAction: canProposePlan(from: message),
                                    mutualOpportunityPlanState: mutualOpportunityPlanState(for: message),
                                    onOpenProfile: {
                                        guard store.conversation?.isSelfNotes != true else { return }
                                        composerFocus.blur()
                                        showParticipantContext = true
                                    },
                                    onReply: {
                                        beginReply(to: message)
                                    },
                                    onRetry: {
                                        Task { _ = await store.retryFailedSend(message.id, using: session) }
                                    },
                                    onDelete: {
                                        presentDeleteConfirmation(for: message)
                                    },
                                    onReport: {
                                        presentReportSheet(for: message)
                                    },
                                    onCopy: { text in
                                        copyMessageText(text)
                                    },
                                    onOpenImage: { url in
                                        previewImageURL = url
                                    },
                                    onAcceptPlan: { plan in
                                        Task { _ = await store.acceptPlan(plan, using: session) }
                                    },
                                    onDeclinePlan: { plan in
                                        Task { _ = await store.declinePlan(plan, using: session) }
                                    },
                                    onWithdrawPlan: { plan in
                                        cancelingPlan = plan
                                    },
                                    onCounterPlan: { plan in
                                        counterPlan = plan
                                    },
                                    onRecordPlanOutcome: { value, plan in
                                        Task {
                                            _ = await store.recordOutcome(
                                                value,
                                                for: plan,
                                                using: session
                                            )
                                        }
                                    },
                                    onRepeatPlan: { plan in
                                        composerFocus.blur()
                                        repeatPlan = plan
                                    },
                                    onProposeFromAction: { interest, contextID in
                                        guard let contextID else { return }
                                        actionPlanDraft = ActionPlanPresentation(
                                            target: .actionContext(contextID: contextID),
                                            draft: NativePlanDraft(
                                                context: interest.context,
                                                interestID: interest.id
                                            )
                                        )
                                    },
                                    onProposeFromMutualOpportunity: { opportunity in
                                        actionPlanDraft = ActionPlanPresentation(
                                            target: .legacyConnection(connectionID: connectionID),
                                            draft: opportunity.planDraft
                                        )
                                    },
                                    onOpenCalendar: {
                                        deepLinkRouter.handleAppPath("/home")
                                    },
                                    onOpenScheduleShare: { token in
                                        openedScheduleShareToken = ScheduleShareNavToken(id: token)
                                    }
                                )
                                .id("chat-message-content-\(message.id)")
                                .padding(.top, focusedPlanMessageID == message.id ? 2 : (connectsAbove ? 2 : 8))
                            }
                            .accessibilityFocused($focusedMessageForAccessibility, equals: message.id)
                            .id(message.id)
                            .onGeometryChange(for: MessageReadingGeometry.self) { geometry in
                                let bounds = geometry.frame(in: .named("direct-chat-viewport"))
                                return MessageReadingGeometry(textSize: textSize, isAtTop: bounds.minY <= 24 && bounds.maxY > 24)
                            } action: { reading in
                                if reading.isAtTop { readingAnchorsByTextSize[reading.textSize] = message.id }
                            }
                        }
                        Color.clear.frame(height: 12).padding(.bottom, 10).id(ChatScrollAnchor.bottomID)
                            .onGeometryChange(for: CGFloat.self) { geometry in
                                geometry.frame(in: .named("direct-chat-viewport")).maxY
                            } action: { bottom in
                                messageBottomY = bottom
                                updateMessageBottomVisibility()
                            }
                            .task(id: receipt) {
                                guard let receiptID else { return }
                                // Let geometry settle after a new row is inserted or a
                                // sheet closes. Leaving the viewport cancels this task.
                                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                                await store.markVisibleMessageRead(receiptID, using: session) {
                                    canAcknowledgeTimeline && session.canMakeAuthenticatedRequests &&
                                    receipt.login == session.authorizationGeneration
                                }
                            }
                    }
                    .padding(.horizontal, 12)
                    .padding(.top, 10)
                    // A short cached stack has no scroll range on iOS 17.
                    // Give its last bubble the same bottom edge as a full page.
                    .frame(minHeight: usesLazyLayout ? nil : viewportHeight, alignment: .bottom)
                    .background {
                        ChatScrollPanObserver {
                            releaseMessageListBottomPin()
                            isNearBottom = false
                        }
                    }
                }
                .contentShape(Rectangle())
                .simultaneousGesture(
                    TapGesture().onEnded {
                        guard composerFocus.isFocused else { return }
                        composerFocus.blur()
                    }
                )
                .defaultScrollAnchor(startAtBottom ? .bottom : nil)
                .scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("chat-message-list")
                .coordinateSpace(name: "direct-chat-viewport")
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: {
                    messageViewportHeight = $0
                    updateMessageBottomVisibility()
                }

                VStack(spacing: 8) {
                    if let actionNotice {
                        ChatTransientNoticeView(notice: actionNotice)
                    }


                }
                .padding(.bottom, 10)
            }
            .onChange(of: scrollToMessageID) { _, messageID in
                guard let messageID else { return }
                releaseMessageListBottomPin()
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("chat-message-content-\(messageID)", anchor: .top)
                }
                scrollToMessageID = nil
                focusedMessageForAccessibility = messageID
            }
            .onChange(of: dynamicTypeSize) { oldSize, newSize in
                let wasPinned = keyboardBottomAnchor.isPinned
                let anchor = readingAnchorsByTextSize[oldSize]
                Task { @MainActor in
                    // Font metrics and measured fixed controls settle in separate
                    // layout passes. Retain the actual reading message across both.
                    for _ in 0..<2 {
                        await Task.yield()
                        guard dynamicTypeSize == newSize else { return }
                        if wasPinned {
                            proxy.scrollTo(ChatScrollAnchor.bottomID, anchor: .bottom)
                        } else if let anchor {
                            proxy.scrollTo("chat-message-content-\(anchor)", anchor: .top)
                        }
                        try? await Task.sleep(for: .milliseconds(60))
                    }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .sideSeatChatScrollToBottom)) { note in
                let animated = (note.userInfo?["animated"] as? Bool) ?? false
                isNearBottom = true
                pinMessageListToBottom()
                store.clearPendingRemoteCount()
                Task {
                    await ChatScrollAnchor.scrollToBottom(
                        proxy: proxy,
                        animated: animated
                    )
                }
            }
            .task(id: hasPreparedInitialViewport && (hasCompletedInitialLoad || store.hasCachedSnapshot)) {
                guard hasPreparedInitialViewport,
                      hasCompletedInitialLoad || store.hasCachedSnapshot,
                      !isInitialViewportVisible
                else { return }

                if let initialFocusMessageID {
                    releaseMessageListBottomPin()
                    isNearBottom = false
                    await Task.yield()
                    for attempt in 0..<3 {
                        var transaction = Transaction()
                        transaction.disablesAnimations = true
                        withTransaction(transaction) {
                            proxy.scrollTo("chat-message-content-\(initialFocusMessageID)", anchor: .top)
                        }
                        guard attempt < 2 else { break }
                        try? await Task.sleep(for: .milliseconds(60))
                    }
                    self.initialFocusMessageID = nil
                } else {
                    await ChatScrollAnchor.scrollToBottom(
                        proxy: proxy,
                        animated: false
                    )
                }
                hasPositionedInitialTarget = true
                await Task.yield()
                revealInitialViewport()
            }
            .chatKeyboardBottomAnchor(
                state: $keyboardBottomAnchor,
                isNearBottom: $isNearBottom,
                observesScrollPan: true
            ) { animated in
                Task {
                    await ChatScrollAnchor.scrollToBottom(
                        proxy: proxy,
                        animated: animated
                    )
                }
            }
        }
        .overlay {
            if store.isLoading && store.messages.isEmpty {
                SSLoadingState("Loading conversation")
            } else if let issue = store.issue, store.messages.isEmpty {
                ContentUnavailableView {
                    Label("Chat unavailable", systemImage: "exclamationmark.bubble")
                } description: {
                    Text(issue)
                }
            }
        }
    }

    private func composer(maximumInputHeight: CGFloat) -> some View {
        // A retraction can update a card in place without changing the timeline's IDs.
        // Keep only one quote target and never show a stale copy in the editor.
        let target = store.replyTarget
        let invalid = target.map { $0.connectionId != connectionID || store.isRetracted($0) } ?? false
        let replyDraft = invalid ? nil : target
        let usesInlineReplyPreview = replyDraft != nil && dynamicTypeSize.isAccessibilitySize && keyboardBottomAnchor.isKeyboardVisible
        return VStack(spacing: 6) {
            if store.isUnrepliedSendBlocked || store.showUnrepliedHint {
                UnrepliedReplyBanner(
                    blocked: store.isUnrepliedSendBlocked,
                    sent: min(store.unrepliedStreak, 2),
                    max: 2
                )
                .padding(.horizontal, 12)
                .accessibilityIdentifier("chat-unreplied-hint")
            }

            if let issue = store.sendIssue ?? store.planIssue ?? store.actionIssue {
                Text(issue)
                    .font(.caption)
                    .foregroundStyle(SideSeatTheme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .accessibilityIdentifier("chat-action-issue")
            }

            if let reply = replyDraft, !usesInlineReplyPreview {
                HStack(alignment: .top, spacing: 10) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(SideSeatTheme.accent)
                        .frame(width: 3, height: 38)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Replying to \(reply.sender.displayName)")
                            .font(.caption.weight(.semibold))
                            .accessibilityIdentifier("chat-reply-preview")
                        Text(reply.previewText)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 8)
                    Button {
                        store.clearReply()
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                            .ssIconButtonHitTarget()
                    }
                    .accessibilityLabel(AppLocalization.string("Cancel reply"))
                    .accessibilityIdentifier("chat-reply-cancel")
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .padding(.top, 8)
            }

            HStack(alignment: .bottom, spacing: 10) {
                if usesInlineLatestControl { latestMessagesButton(compact: true) }
                if let reply = replyDraft, usesInlineReplyPreview {
                    // Reuse the leading action slot at accessibility sizes so a
                    // quote never takes away the message viewport while typing.
                    HStack(spacing: 0) {
                        Button {
                            store.clearReply()
                        } label: {
                            Image(systemName: "arrowshape.turn.up.left.circle.fill")
                                .font(.system(size: 28))
                                .overlay(alignment: .topTrailing) {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.system(size: 12))
                                        .background(.bar, in: Circle())
                                }
                                .foregroundStyle(SideSeatTheme.utilityAction)
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
                        .accessibilityLabel(AppLocalization.string("Cancel reply"))
                        .accessibilityValue(AppLocalization.string("Replying to \(reply.sender.displayName)") + ": " + reply.previewText)
                        .accessibilityIdentifier("chat-reply-cancel")
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("chat-reply-preview")
                } else if !usesInlineLatestControl {
                    Button {
                        composerFocus.blur()
                        presentPrimaryPlan()
                    } label: {
                        Image(systemName: "calendar.badge.plus")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(SideSeatTheme.utilityAction)
                            .frame(width: 34, height: 34)
                            .ssIconButtonHitTarget()
                    }
                    .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, cornerRadius: 999, size: .icon))
                    .disabled(
                        store.conversation?.isSelfNotes == true
                            || store.isUnrepliedSendBlocked
                            || store.isActingOnPlan
                    )
                    .accessibilityIdentifier("chat-composer-plan")
                    .accessibilityLabel("Plan")
                }

                ChatComposerTextInput(
                    draft: composerDraft,
                    placeholder: replyDraft == nil ? AppLocalization.string("Message") : AppLocalization.string("Reply"),
                    isBlocked: store.isUnrepliedSendBlocked || store.conversation?.id != connectionID,
                    focusController: composerFocus,
                    maximumHeight: maximumInputHeight,
                    onMeasuredHeight: { composerTextHeight = $0 }
                ) { _ in sendDraft(reply: replyDraft) }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-composer")
        }
        .background(.bar)
        .onChange(of: invalid ? target?.id : nil, initial: true) { _, expired in
            guard let expired, store.replyTarget?.id == expired else { return }
            store.clearReply()
        }
    }

    /// Retained for rendering/data compatibility. MVP composer no longer exposes this tray.
    private var attachmentTray: some View {
        HStack(alignment: .top, spacing: 12) {
            PhotosPicker(selection: $selectedPhoto, matching: .images) {
                attachmentActionLabel(title: "Photo", systemImage: "photo")
            }
            .disabled(store.isSending || store.isUnrepliedSendBlocked)
            .accessibilityIdentifier("chat-composer-photo")

            Button {
                closeAttachmentTrayForDestination()
                showLocationPicker = true
            } label: {
                attachmentActionLabel(title: "Location", systemImage: "mappin.and.ellipse")
            }
            .disabled(store.isSending || store.isUnrepliedSendBlocked)
            .accessibilityIdentifier("chat-composer-location")

            Button {
                closeAttachmentTrayForDestination()
                showPlanCreate = true
            } label: {
                attachmentActionLabel(title: "Plan", systemImage: "calendar.badge.plus")
            }
            .disabled(store.isSending || store.isUnrepliedSendBlocked)
            .accessibilityIdentifier("chat-composer-plan-legacy")

            Button {
                closeAttachmentTrayForDestination()
                showScheduleShare = true
            } label: {
                attachmentActionLabel(title: "Share availability", systemImage: "calendar.badge.clock")
            }
            .disabled(store.isSending || store.isUnrepliedSendBlocked)
            .accessibilityIdentifier("chat-composer-schedule-share")
        }
        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-attachment-tray")
    }

    nonisolated private func attachmentActionLabel(
        title: LocalizedStringKey,
        systemImage: String
    ) -> some View {
        VStack(spacing: 5) {
            Image(systemName: systemImage)
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 44, height: 40)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
    }

    private func closeAttachmentTrayForDestination() {
        isAttachmentTrayVisible = false
        composerFocus.blur()
    }

    private func pinMessageListToBottom() {
        var updated = keyboardBottomAnchor
        updated.pinToBottom()
        keyboardBottomAnchor = updated
    }

    private func prepareInitialViewport(messageIDs: [String]) {
        knownMessageIDs = Set(messageIDs)
        if initialFocus == nil {
            isNearBottom = true
            pinMessageListToBottom()
        } else {
            isNearBottom = false
            releaseMessageListBottomPin()
        }
        hasPreparedInitialViewport = true
    }

    private func revealInitialViewport() {
        guard ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: hasPreparedInitialViewport,
            hasCompletedInitialLoad: hasCompletedInitialLoad,
            hasCachedSnapshot: store.hasCachedSnapshot,
            isVisible: isInitialViewportVisible,
            hasPositionedInitialTarget: hasPositionedInitialTarget
        )
        else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            isInitialViewportVisible = true
        }
    }

    private func releaseMessageListBottomPin() {
        var updated = keyboardBottomAnchor
        updated.userScrollBegan()
        keyboardBottomAnchor = updated
    }

    @ViewBuilder
    private var directChatTitle: some View {
        if let conversation = store.conversation {
            Button {
                guard !conversation.isSelfNotes else { return }
                composerFocus.blur()
                showParticipantContext = true
            } label: {
                HStack(spacing: 7) {
                    InitialAvatar(
                        name: conversation.displayName,
                        url: conversation.peer.avatarUrl,
                        size: 28
                    )
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 5) {
                            Text(conversation.displayName)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if !conversation.isSelfNotes && conversation.peer.isPlus == true { SSPlusBadge() }
                        }
                        if !conversation.isSelfNotes {
                            Text("@\(conversation.peer.username)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                }
                .frame(maxWidth: 190, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(SSPressButtonStyle())
            .disabled(conversation.isSelfNotes)
            .accessibilityIdentifier("direct-chat-title")
        } else {
            Text("Chat")
                .font(.headline)
                .accessibilityIdentifier("direct-chat-title")
        }
    }

    private func presentPrimaryPlan() {
        guard store.conversation?.isSelfNotes != true else { return }

        if let conversationContext {
            switch conversationContext.source {
            case .actionInterest(let interestID, let contextID):
                if let contextID {
                    actionPlanDraft = ActionPlanPresentation(
                        target: .actionContext(contextID: contextID),
                        draft: NativePlanDraft(
                            context: conversationContext.context,
                            interestID: interestID
                        )
                    )
                    return
                }
            case .mutualOpportunity(let opportunityID):
                actionPlanDraft = ActionPlanPresentation(
                    target: .legacyConnection(connectionID: connectionID),
                    draft: NativePlanDraft(
                        title: conversationContext.context.localizedTitle,
                        startTime: conversationContext.context.startsAt,
                        endTime: conversationContext.context.endsAt,
                        location: conversationContext.context.location,
                        planType: conversationContext.context.planType,
                        participantIds: conversationContext.context.participantIds,
                        origin: NativePlanOriginReference(
                            kind: "MUTUAL_OPPORTUNITY",
                            id: opportunityID
                        )
                    )
                )
                return
            case .plan:
                break
            }
        }

        showPlanCreate = true
    }

    private var viewerID: String { session.currentUser?.id ?? "ui-test-user" }

    private var arrangementSelection: (groups: [ConversationPlanGroup], focused: NativePlanRequest?) {
        ConversationPlanSelection.header(
            plans: conversationPlans.plans, messages: store.messages, connectionID: connectionID,
            selected: selectedHeaderPlan, focusedPlanID: hasLeftInitialFocus ? nil : focusedPlan?.planID,
            viewerID: viewerID, now: arrangementNow
        )
    }

    private var arrangementGroups: [ConversationPlanGroup] { arrangementSelection.groups }

    @ViewBuilder private func arrangementHeader(maximumHeight: CGFloat) -> some View {
        if store.conversation != nil {
            let selection = arrangementSelection
            let current = selection.groups.first?.primary
            let focused = selection.focused
            let isSourceFocus = !hasLeftInitialFocus && focused == nil && store.messages.contains {
                $0.id == initialFocusMessageID && ($0.actionInterest != nil || $0.mutualOpportunity != nil)
            }
            if let plan = focused ?? (isSourceFocus ? nil : current) {
                ConversationPlanBar(plan: plan, viewerID: viewerID, now: arrangementNow,
                                    showsAll: selection.groups.reduce(0) { $0 + $1.plans.count } > 1,
                                    isFocused: focused != nil && (focused?.id != current?.id || !ConversationPlanSelection.isCurrent(plan, at: arrangementNow)),
                                    hasCurrent: current != nil,
                                    maximumHeight: maximumHeight,
                                    onOpen: { Task { await openPlanInChat(plan) } },
                                    onAll: { composerFocus.blur(); showsConversationPlans = true },
                                    onCurrent: { if let current { Task { await returnToCurrentPlan(current) } } })
            } else if (conversationPlans.hasLoaded || isSourceFocus), let conversationContext {
                ConversationContextBar(selection: conversationContext, isFocused: isSourceFocus) {
                    composerFocus.blur()
                    showContextDetails = true
                }
                if isSourceFocus, let current {
                    Button { Task { await returnToCurrentPlan(current) } } label: {
                        Text("View current plans")
                            .font(.caption).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("conversation-view-current")
                }
            }
            if let planNavigationIssue, let retryHeaderPlan {
                Button(planNavigationIssue) { Task { await openPlanInChat(retryHeaderPlan, select: true) } }
                    .font(.caption).frame(minHeight: 44)
                    .accessibilityIdentifier("conversation-plan-navigation-retry")
            }
            if conversationPlans.issue != nil {
                Button("Plans could not be refreshed. Try again.") { Task { await refreshConversationPlans() } }
                    .font(.caption).frame(minHeight: 44)
                    .accessibilityIdentifier("conversation-plans-retry")
            }
        }
    }

    private func refreshConversationPlans() async {
        await conversationPlans.load(connectionID: connectionID, using: session,
                                     fixturePlans: store.messages.compactMap(\.planRequest))
    }

    private func openPlanInChat(_ plan: NativePlanRequest, select: Bool = false) async {
        let wasEditing = composerFocus.isFocused
        releaseMessageListBottomPin()
        isNearBottom = false
        composerFocus.blur()
        if let id = await store.messageID(forPlanID: plan.id, loadingOlderUsing: session) {
            if select { selectedHeaderPlan = plan; hasLeftInitialFocus = true }
            planNavigationIssue = nil
            retryHeaderPlan = nil
            focusedPlan = (id, plan.id)
            if wasEditing && keyboardBottomAnchor.isKeyboardVisible {
                planMessageAfterKeyboardDismissal = id
            } else {
                scrollToMessageID = id
            }
        } else {
            retryHeaderPlan = plan
            planNavigationIssue = AppLocalization.string("Plan could not be opened. Try again.")
        }
    }

    private var cancellationStatus: String? {
        guard let shown = cancelingPlan else { return nil }
        return store.messages.last(where: { $0.planRequest?.id == shown.id })?.planRequest?.status
    }

    private func returnToCurrentPlan(_ plan: NativePlanRequest) async {
        guard arrangementGroups.contains(where: { $0.primary.id == plan.id }) else {
            planNavigationIssue = AppLocalization.string("Plan could not be opened. Try again.")
            retryHeaderPlan = plan
            return
        }
        await openPlanInChat(plan, select: true)
    }

    private func returnToLatestMessages() {
        planMessageAfterKeyboardDismissal = nil
        hasLeftInitialFocus = true
        selectedHeaderPlan = nil
        focusedPlan = nil
        planNavigationIssue = nil
        retryHeaderPlan = nil
        focusedMessageForAccessibility = store.messages.last?.id
        NotificationCenter.default.post(name: .sideSeatChatScrollToBottom, object: nil, userInfo: ["animated": true])
    }

    private var isMessageBottomVisible: Bool {
        guard messageViewportHeight > 0, let messageBottomY else { return false }
        return messageBottomY >= 0 && messageBottomY <= messageViewportHeight + 24
    }

    private func updateMessageBottomVisibility() {
        isNearBottom = isMessageBottomVisible
        if isNearBottom {
            revealInitialViewport()
            store.clearPendingRemoteCount()
        }
    }

    private var shouldShowLatestMessages: Bool {
        isInitialViewportVisible && (!isMessageBottomVisible || store.pendingRemoteCount > 0)
    }

    private var usesInlineLatestControl: Bool {
        shouldShowLatestMessages && dynamicTypeSize.isAccessibilitySize && keyboardBottomAnchor.isKeyboardVisible
    }

    private func latestMessagesButton(compact: Bool) -> some View {
        Button(action: returnToLatestMessages) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down").font(.system(size: 16)).accessibilityHidden(true)
                if !compact {
                    Text(AppLocalization.string("Latest messages (compact)"))
                        .font(.caption.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                }
                if store.pendingRemoteCount > 0 { Text("\(store.pendingRemoteCount)").font(.caption) }
            }
            .padding(.horizontal, compact ? 6 : 12).frame(minWidth: 44, minHeight: 44)
            .background(SideSeatTheme.fillTertiary, in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
            .contentShape(Rectangle())
        }
        .buttonStyle(SSActionButtonStyle(softFill: false, horizontalPadding: 0)).foregroundStyle(SideSeatTheme.utilityAction)
        .accessibilityLabel(AppLocalization.string("Back to latest messages"))
        .accessibilityValue(store.pendingRemoteCount > 0 ? AppLocalization.string("\(store.pendingRemoteCount) new messages") : "")
        .accessibilityIdentifier("chat-new-messages")
    }

    @ViewBuilder private var latestMessagesControl: some View {
        if shouldShowLatestMessages && !usesInlineLatestControl {
            HStack {
                Spacer(minLength: 0)
                latestMessagesButton(compact: false)
            }
            .padding(.horizontal, 12).padding(.vertical, 4)
            .background(SideSeatTheme.Chat.canvas)
        }
    }

    private func beginReply(to message: NativeDirectMessage) {
        guard message.connectionId == connectionID, !store.isRetracted(message) else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        withAnimation(.easeOut(duration: 0.18)) {
            store.beginReply(to: message)
        }

        guard !composerFocus.isFocused else { return }
        Task { @MainActor in
            await Task.yield()
            composerFocus.focus()
        }
    }

    private func copyMessageText(_ text: String) {
        UIPasteboard.general.string = text
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(140))
            showActionNotice(AppLocalization.string("Copied"), systemImage: "checkmark")
        }
    }

    private var pendingDeletePromptPresented: Binding<Bool> {
        Binding(
            get: { pendingDelete != nil },
            set: { if !$0 { pendingDelete = nil } }
        )
    }

    private var pendingDeletePromptActions: [SSActionPromptAction] {
        guard let message = pendingDelete else { return [] }

        return [
            SSActionPromptAction(
                id: "chat-delete-cancel",
                title: AppLocalization.string("Cancel"),
                systemImage: "xmark",
                role: .cancel
            ) {
                pendingDelete = nil
            },
            SSActionPromptAction(
                id: "chat-delete-confirm",
                title: AppLocalization.string("Delete"),
                systemImage: "trash",
                role: .destructive
            ) {
                Task {
                    let deleted = await store.deleteMessage(message.id, using: session)
                    if deleted {
                        showActionNotice(
                            AppLocalization.string("Message deleted"),
                            systemImage: "trash"
                        )
                    }
                }
            },
        ]
    }

    private func presentDeleteConfirmation(for message: NativeDirectMessage) {
        UISelectionFeedbackGenerator().selectionChanged()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(140))
            pendingDelete = message
        }
    }

    private func presentReportSheet(for message: NativeDirectMessage) {
        UISelectionFeedbackGenerator().selectionChanged()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(140))
            pendingReport = message
        }
    }

    private func showActionNotice(_ text: String, systemImage: String) {
        let notice = ChatTransientNotice(text: text, systemImage: systemImage)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
            actionNotice = notice
        }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(4_000))
            guard actionNotice?.id == notice.id else { return }
            withAnimation(.easeIn(duration: 0.18)) {
                actionNotice = nil
            }
        }
    }

    private func sendDraft(reply: NativeDirectMessage?) {
        guard !store.isUnrepliedSendBlocked, store.conversation?.id == connectionID,
              reply?.id == store.replyTarget?.id else { return }
        guard composerDraft.canSend, !composerFocus.hasMarkedText else { return }
        store.enqueueText(
            composerDraft.text, replyTo: reply, actionContextID: activeActionContextID,
            useCurrentReply: false,
            onEnqueued: {
                composerDraft.clear()
                composerFocus.clearSubmittedText()
                isNearBottom = true
            },
            using: session
        )
    }

    private func sendPhoto(_ item: PhotosPickerItem) async {
        defer { selectedPhoto = nil }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let draftImage = await DiscoverImagePreprocessor.makeDraftAsync(from: data)
        else {
            store.noteSendIssue(AppLocalization.string("Could not prepare that photo."))
            return
        }
        guard draftImage.data.count <= 2 * 1024 * 1024 else {
            store.noteSendIssue(AppLocalization.string("Image is too large. Max 2 MB."))
            return
        }
        let caption = composerDraft.trimmedText
        let ok = await store.sendImage(
            data: draftImage.data,
            mimeType: draftImage.mimeType,
            fileName: "chat-\(draftImage.id.uuidString).jpg",
            caption: caption.isEmpty ? nil : caption,
            actionContextID: activeActionContextID,
            using: session
        )
        isNearBottom = true
        if ok {
            composerDraft.clear()
        }
        NotificationCenter.default.post(
            name: .sideSeatChatScrollToBottom,
            object: nil,
            userInfo: ["animated": true]
        )
    }

    private func finishPlanSubmission(
        _ result: PlanSubmissionResult,
        uiTestingTitle: String? = nil
    ) {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            store.seedLocalPlanCard(title: uiTestingTitle ?? AppLocalization.string("Plan"))
            NotificationCenter.default.post(
                name: .sideSeatChatScrollToBottom,
                object: nil,
                userInfo: ["animated": true]
            )
            return
        }
        #endif

        NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
        NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
        router.replaceTop(
            with: .directChat(
                connectionID: result.connectionID,
                focus: result.focus
            )
        )
    }

    private func handleMessageChange() {
        // A refresh may prepend older rows, including our own. They are
        // neither new arrivals nor a reason to interrupt someone reading history.
        var previousIDs = knownMessageIDs
        if store.hasCachedSnapshot, let overlap = store.messages.firstIndex(where: { knownMessageIDs.contains($0.id) }) {
            previousIDs.formUnion(store.messages[..<overlap].map(\.id))
        }
        let newlyConfirmed = store.messages.contains {
            !previousIDs.contains($0.id) && $0.type == "PLAN_CONFIRMED_CARD"
        }
        let decision = store.consumeScrollDecision(
            previousIDs: previousIDs,
            isNearBottom: isNearBottom
        )
        knownMessageIDs = Set(store.messages.map(\.id))
        if newlyConfirmed {
            Task { await HomeScheduleCache.shared.clear() }
            NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
        }
        switch decision {
        case .scrollToBottom(let animated):
            NotificationCenter.default.post(
                name: .sideSeatChatScrollToBottom,
                object: nil,
                userInfo: ["animated": animated]
            )
        case .retainPosition(let count):
            store.noteRemoteArrivalWhileScrolledUp(count: count)
        case .none:
            break
        }
    }

    private func mutualOpportunityPlanState(
        for message: NativeDirectMessage
    ) -> MutualOpportunityPlanState? {
        guard message.type == "MUTUAL_OPPORTUNITY_CARD",
              let opportunityID = message.mutualOpportunity?.id
        else { return nil }

        let sourcePlans = store.messages.compactMap(\.planRequest).filter { plan in
            plan.origin?.kind == "MUTUAL_OPPORTUNITY"
                && plan.origin?.id == opportunityID
        }
        if sourcePlans.contains(where: \.isAccepted) { return .arranged }
        if sourcePlans.contains(where: \.isPending) { return .waiting }
        return nil
    }

    private func canProposePlan(from message: NativeDirectMessage) -> Bool {
        guard let contextID = message.actionContextId else { return false }
        return !store.messages.contains { candidate in
            guard candidate.planRequest?.originContextId == contextID else { return false }
            return candidate.planRequest?.status == "PENDING" || candidate.planRequest?.status == "ACCEPTED"
        }
    }
}

struct ChatComposerTextInput: View {
    let draft: ChatComposerDraft
    @State private var editorHeight = ChatComposerUIKitTextView.minimumHeight

    let placeholder: String
    let isBlocked: Bool
    let focusController: ChatComposerFocusController
    let maximumHeight: CGFloat?
    let onMeasuredHeight: (CGFloat) -> Void
    let onSend: (String) -> Void

    init(
        draft: ChatComposerDraft,
        placeholder: String,
        isBlocked: Bool = false,
        focusController: ChatComposerFocusController,
        maximumHeight: CGFloat? = nil,
        onMeasuredHeight: @escaping (CGFloat) -> Void = { _ in },
        onSend: @escaping (String) -> Void
    ) {
        self.draft = draft
        self.placeholder = placeholder
        self.isBlocked = isBlocked
        self.focusController = focusController
        self.maximumHeight = maximumHeight
        self.onMeasuredHeight = onMeasuredHeight
        self.onSend = onSend
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            ChatComposerUIKitTextView(
                draft: draft,
                resetVersion: draft.resetVersion,
                isBlocked: isBlocked,
                accessibilityLabel: placeholder,
                focusController: focusController,
                availableHeight: maximumHeight,
                onHeightChange: { height in
                    guard abs(editorHeight - height) > 0.5 else { return }
                    editorHeight = height
                },
                onSend: submit
            )
            // Apply a smaller space budget immediately, before UIKit's deferred
            // content measurement catches up with a keyboard or quote change.
            .frame(height: min(editorHeight, max(ChatComposerUIKitTextView.minimumHeight, maximumHeight ?? .infinity)))
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { onMeasuredHeight($0) }
        }
            .overlay(alignment: .topLeading) {
                // Placeholder text must not add height after a draft is entered.
                // Long localized placeholders otherwise defeat the input budget.
                if draft.isEmpty {
                    Text(placeholder)
                        .font(.body).lineLimit(1)
                        .foregroundStyle(SideSeatTheme.placeholderText)
                        .padding(.top, 1)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .frame(minHeight: 40)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                SideSeatTheme.Chat.controlFill,
                in: RoundedRectangle(
                    cornerRadius: SideSeatTheme.Chat.composerRadius,
                    style: .continuous
                )
            )
            .contentShape(Rectangle())
            .onTapGesture {
                guard !isBlocked else { return }
                focusController.focus()
            }
            .layoutPriority(1)

        Button {
            submit(draft.text)
        } label: {
            Image(systemName: "arrow.up.circle.fill")
                .font(.system(size: 30))
                .symbolRenderingMode(.hierarchical)
        }
        .disabled(!canSend || isBlocked)
        .accessibilityIdentifier("chat-composer-send")
    }

    private var canSend: Bool {
        draft.canSend && !isBlocked
    }

    private func submit(_ text: String) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !isBlocked, !focusController.hasMarkedText
        else { return }

        onSend(text)
    }
}

struct ChatComposerUIKitTextView: UIViewRepresentable {
    static var minimumHeight: CGFloat {
        ceil(UIFont.preferredFont(forTextStyle: .body).lineHeight)
    }

    private static var maximumHeight: CGFloat {
        ceil(UIFont.preferredFont(forTextStyle: .body).lineHeight * 4)
    }

    let draft: ChatComposerDraft
    let resetVersion: Int
    let isBlocked: Bool
    let accessibilityLabel: String
    let focusController: ChatComposerFocusController
    var availableHeight: CGFloat? = nil
    let onHeightChange: (CGFloat) -> Void
    let onSend: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView()
        textView.delegate = context.coordinator
        textView.backgroundColor = .clear
        textView.font = UIFont.preferredFont(forTextStyle: .body)
        textView.adjustsFontForContentSizeCategory = true
        textView.textColor = .label
        textView.tintColor = .tintColor
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.returnKeyType = .send
        textView.enablesReturnKeyAutomatically = true
        textView.keyboardDismissMode = .none
        textView.isScrollEnabled = false
        textView.showsVerticalScrollIndicator = false
        textView.accessibilityIdentifier = "chat-composer-field"
        textView.accessibilityLabel = context.coordinator.resolvedAccessibilityLabel(
            base: accessibilityLabel
        )
        textView.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        textView.setContentHuggingPriority(.defaultLow, for: .horizontal)
        textView.text = draft.text
        textView.selectedRange = NSRange(location: draft.text.utf16.count, length: 0)
        context.coordinator.rememberSelection(textView.selectedRange, in: textView)
        context.coordinator.appliedResetVersion = resetVersion
        focusController.attach(textView)
        return textView
    }

    static func dismantleUIView(_ uiView: UITextView, coordinator: Coordinator) {
        coordinator.parent.focusController.detach(uiView)
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        let heightLimitChanged = context.coordinator.parent.availableHeight != availableHeight
        context.coordinator.parent = self

        if context.coordinator.appliedResetVersion != resetVersion,
           textView.markedTextRange == nil
        {
            context.coordinator.appliedResetVersion = resetVersion
            let selectedRange = textView.selectedRange
            if textView.text != draft.text {
                textView.text = draft.text
            }
            textView.selectedRange = NSRange(
                location: min(selectedRange.location, textView.text.utf16.count),
                length: 0
            )
            context.coordinator.rememberSelection(textView.selectedRange, in: textView)
            context.coordinator.scheduleHeightUpdate(for: textView, force: true)
        }

        textView.isEditable = !isBlocked
        textView.accessibilityLabel = context.coordinator.resolvedAccessibilityLabel(
            base: accessibilityLabel
        )

        context.coordinator.scheduleHeightUpdate(for: textView, force: heightLimitChanged)
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ChatComposerUIKitTextView
        var appliedResetVersion = 0
        private var lastMeasuredWidth: CGFloat = 0
        private var lastReportedHeight = ChatComposerUIKitTextView.minimumHeight
        private var isHeightUpdateScheduled = false
        private var lastSelectedRange = NSRange(location: 0, length: 0)
        #if DEBUG
        private let recordsInputLatency = ProcessInfo.processInfo.arguments.contains(
            "--ui-testing-chat-input-diagnostics"
        )
        private var inputStartedAt: CFTimeInterval?
        private var inputSequence = 0
        private var measuredInputSequence = 0
        private var latestInputLatencyMilliseconds: Double?
        #endif

        init(parent: ChatComposerUIKitTextView) {
            self.parent = parent
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            let restoredSelection = clampedSelection(in: textView)
            textView.selectedRange = restoredSelection
            DispatchQueue.main.async { [weak self, weak textView] in
                guard let self, let textView, textView.isFirstResponder else { return }
                textView.selectedRange = restoredSelection
                self.rememberSelection(restoredSelection, in: textView)
            }
        }

        func textViewShouldBeginEditing(_ textView: UITextView) -> Bool {
            !parent.isBlocked
        }

        func textViewDidChange(_ textView: UITextView) {
            #if DEBUG
            let startedAt = inputStartedAt
            let sequence = inputSequence
            inputStartedAt = nil
            #endif
            // Text edits do not re-render SwiftUI while sendability stays the
            // same. A previous render's string is not a valid equality check.
            parent.draft.updateText(textView.text)
            rememberSelection(textView.selectedRange, in: textView)
            updateHeight(for: textView)
            #if DEBUG
            if recordsInputLatency, let startedAt {
                DispatchQueue.main.async { [weak self, weak textView] in
                    guard let self, let textView,
                          sequence == self.inputSequence
                    else { return }
                    self.measuredInputSequence = sequence
                    self.latestInputLatencyMilliseconds =
                        (CACurrentMediaTime() - startedAt) * 1_000
                    textView.accessibilityLabel = self.resolvedAccessibilityLabel(
                        base: self.parent.accessibilityLabel
                    )
                }
            }
            #endif
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard textView.isFirstResponder else { return }
            rememberSelection(textView.selectedRange, in: textView)
        }

        func textView(
            _ textView: UITextView,
            shouldChangeTextIn range: NSRange,
            replacementText replacement: String
        ) -> Bool {
            #if DEBUG
            if recordsInputLatency, replacement != "\n" {
                inputSequence &+= 1
                inputStartedAt = CACurrentMediaTime()
            }
            #endif
            guard replacement == "\n", textView.markedTextRange == nil else {
                return !parent.isBlocked
            }

            let message = textView.text ?? ""
            guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !parent.isBlocked
            else { return false }

            parent.onSend(message)
            return false
        }

        func resolvedAccessibilityLabel(base: String) -> String {
            #if DEBUG
            if recordsInputLatency, let latestInputLatencyMilliseconds {
                return "\(base) [input-sequence=\(measuredInputSequence);input-latency-ms=\(String(format: "%.3f", latestInputLatencyMilliseconds))]"
            }
            #endif
            return base
        }

        func rememberSelection(_ range: NSRange, in textView: UITextView) {
            let textLength = textView.text.utf16.count
            lastSelectedRange = NSRange(
                location: min(range.location, textLength),
                length: min(range.length, max(textLength - min(range.location, textLength), 0))
            )
        }

        private func clampedSelection(in textView: UITextView) -> NSRange {
            let textLength = textView.text.utf16.count
            let location = min(lastSelectedRange.location, textLength)
            return NSRange(
                location: location,
                length: min(lastSelectedRange.length, max(textLength - location, 0))
            )
        }

        func updateHeight(for textView: UITextView) {
            guard textView.bounds.width > 0 else { return }
            lastMeasuredWidth = textView.bounds.width
            let contentHeight = ceil(textView.contentSize.height)
            let limit = max(ChatComposerUIKitTextView.minimumHeight,
                            min(ChatComposerUIKitTextView.maximumHeight, parent.availableHeight ?? .infinity))
            let height = min(max(contentHeight, ChatComposerUIKitTextView.minimumHeight), limit)
            let shouldScroll = contentHeight > limit + 0.5
            if textView.isScrollEnabled != shouldScroll {
                textView.isScrollEnabled = shouldScroll
            }
            guard abs(lastReportedHeight - height) > 0.5 else { return }
            lastReportedHeight = height
            parent.onHeightChange(height)
        }

        func scheduleHeightUpdate(for textView: UITextView, force: Bool = false) {
            guard textView.bounds.width > 0,
                  (force || abs(lastMeasuredWidth - textView.bounds.width) > 0.5),
                  !isHeightUpdateScheduled
            else { return }

            isHeightUpdateScheduled = true
            DispatchQueue.main.async { [weak self, weak textView] in
                guard let self, let textView else { return }
                self.isHeightUpdateScheduled = false
                self.updateHeight(for: textView)
            }
        }
    }
}

private enum MutualOpportunityPlanState: Equatable {
    case waiting
    case arranged
}

/// Observe the host's own pan instead of competing with it via an ancestor
/// DragGesture. The latter can win even on the empty margin of a tall card.
private struct ChatScrollPanObserver: UIViewRepresentable {
    let onBegan: () -> Void

    func makeUIView(context: Context) -> Marker {
        let marker = Marker()
        marker.isUserInteractionEnabled = false
        marker.onBegan = onBegan
        return marker
    }

    func updateUIView(_ marker: Marker, context: Context) {
        marker.onBegan = onBegan
    }

    static func dismantleUIView(_ marker: Marker, coordinator: ()) {
        marker.observe(nil)
        marker.onBegan = nil
    }

    final class Marker: UIView {
        var onBegan: (() -> Void)?
        private weak var observedPan: UIPanGestureRecognizer?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var ancestor = window == nil ? nil : superview
            while let view = ancestor {
                if let scroll = view as? UIScrollView {
                    observe(scroll.panGestureRecognizer)
                    return
                }
                ancestor = view.superview
            }
            observe(nil)
        }

        func observe(_ pan: UIPanGestureRecognizer?) {
            guard observedPan !== pan else { return }
            observedPan?.removeTarget(self, action: #selector(panChanged(_:)))
            observedPan = pan
            pan?.addTarget(self, action: #selector(panChanged(_:)))
        }

        @objc private func panChanged(_ pan: UIPanGestureRecognizer) {
            if pan.state == .began { onBegan?() }
        }
    }
}

private struct DirectMessageBubble: View {
    let message: NativeDirectMessage
    let isMine: Bool
    var showSenderName: Bool = true
    let showAvatar: Bool
    let connectsAbove: Bool
    let connectsBelow: Bool
    var avatarURL: String? = nil
    let currentUserID: String
    let status: NativeMessageSendStatus?
    let canRetryAttachment: Bool
    let isActingOnPlan: Bool
    let outcomeFeedback: PlansStore.ResponseFeedback?
    let canProposeFromAction: Bool
    let mutualOpportunityPlanState: MutualOpportunityPlanState?
    let onOpenProfile: () -> Void
    let onReply: () -> Void
    let onRetry: () -> Void
    let onDelete: () -> Void
    let onReport: () -> Void
    let onCopy: (String) -> Void
    let onOpenImage: (URL) -> Void
    let onAcceptPlan: (NativePlanRequest) -> Void
    let onDeclinePlan: (NativePlanRequest) -> Void
    let onWithdrawPlan: (NativePlanRequest) -> Void
    let onCounterPlan: (NativePlanRequest) -> Void
    let onRecordPlanOutcome: (String, NativePlanRequest) -> Void
    let onRepeatPlan: (NativePlanRequest) -> Void
    let onProposeFromAction: (NativeActionInterest, String?) -> Void
    let onProposeFromMutualOpportunity: (NativeMutualOpportunitySource) -> Void
    let onOpenCalendar: () -> Void
    let onOpenScheduleShare: (String) -> Void

    private var canRetrySend: Bool {
        status == .failed && (canRetryAttachment || (message.type == "TEXT" && !(message.body?.isEmpty ?? true)))
    }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            if message.type == "MUTUAL_OPPORTUNITY_CARD" {
                Spacer(minLength: 20)
                contextualBubble
                Spacer(minLength: 20)
            } else {
                if !isMine {
                    if showAvatar {
                        Button(action: onOpenProfile) {
                            InitialAvatar(
                                name: message.sender.displayName,
                                url: avatarURL ?? message.sender.avatarUrl,
                                size: 32
                            )
                        }
                        .buttonStyle(SSPressButtonStyle())
                        .accessibilityIdentifier("chat-avatar-\(message.id)")
                        .accessibilityLabel(message.sender.displayName)
                    } else {
                        Color.clear
                            .frame(width: 32, height: 1)
                            .accessibilityHidden(true)
                    }
                }

                if isMine { Spacer(minLength: 48) }
                VStack(alignment: isMine ? .trailing : .leading, spacing: 4) {
                    if showSenderName, !isMine {
                        Button(action: onOpenProfile) {
                            Text(message.sender.displayName)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(SSPressButtonStyle())
                    }

                    contextualBubble

                    if status == .sending {
                        Text("Sending…")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    } else if status == .failed {
                        if canRetrySend {
                            Button(action: onRetry) {
                                Text("Not delivered · Tap to retry")
                                    .font(.caption2)
                                    .foregroundStyle(SideSeatTheme.danger)
                            }
                            .buttonStyle(SSPressButtonStyle())
                            .accessibilityIdentifier("chat-retry-\(message.id)")
                        } else {
                            Text("Not delivered")
                                .font(.caption2)
                                .foregroundStyle(SideSeatTheme.danger)
                        }
                    }
                }
                if !isMine { Spacer(minLength: 48) }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var contextualBubble: some View {
        let bubble = bubbleBody
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-bubble-\(message.id)")
        return Group {
            if message.planRequest != nil && !message.isDeleted {
                // A plan can fill several screens. Let the system coordinate
                // scrolling, context-menu activation and its nested buttons.
                bubble.contextMenu {
                    ForEach(messageContextMenuActions) { item in
                        Button(role: item.role == .destructive ? .destructive : nil, action: item.perform) {
                            Label(item.title, systemImage: item.systemImage)
                        }
                        .accessibilityIdentifier(item.id)
                    }
                }
            } else {
                ChatMessageContextMenuTarget(
                    isEnabled: !message.isDeleted,
                    edge: isMine ? .trailing : .leading
                ) {
                    bubble
                } actions: {
                    messageContextMenuActions
                }
            }
        }
        .accessibilityActions {
            if !message.isDeleted {
                Button(AppLocalization.string("Reply"), action: onReply)
                if !isMine { Button(AppLocalization.string("Report"), action: onReport) }
            }
        }
        .modifier(ChatDeleteAccessibilityAction(
            enabled: isMine && message.supportsUserDeletion && !message.isDeleted,
            action: onDelete
        ))
    }

    private var messageContextMenuActions: [SSLongPressAction] {
        guard !message.isDeleted else { return [] }

        var actions = [
            SSLongPressAction(
                id: "chat-reply-\(message.id)",
                title: AppLocalization.string("Reply"),
                systemImage: "arrowshape.turn.up.left",
                perform: onReply
            ),
        ]

        if message.type == "TEXT",
           let body = message.body?.trimmingCharacters(in: .whitespacesAndNewlines),
           !body.isEmpty
        {
            actions.append(
                SSLongPressAction(
                    id: "chat-copy-\(message.id)",
                    title: AppLocalization.string("Copy"),
                    systemImage: "doc.on.doc",
                    perform: { onCopy(body) }
                )
            )
        }

        if !isMine || message.supportsUserDeletion {
            actions.append(
                SSLongPressAction(
                    id: isMine ? "chat-delete-\(message.id)" : "chat-report-\(message.id)",
                    title: AppLocalization.string(isMine ? "Delete" : "Report"),
                    systemImage: isMine ? "trash" : "flag",
                    role: .destructive,
                    perform: isMine ? onDelete : onReport
                )
            )
        }
        return actions
    }

    @ViewBuilder
    private var bubbleBody: some View {
        if message.isDeleted {
            Text("Message deleted")
                .font(.body.italic())
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(bubbleFill, in: bubbleShape)
                .foregroundStyle(
                    isMine
                        ? SideSeatTheme.Chat.ownBubbleForeground.opacity(0.9)
                        : SideSeatTheme.textSecondaryStrong
                )
                .accessibilityIdentifier("chat-tombstone-\(message.id)")
        } else if message.type == "IMAGE" {
            VStack(alignment: isMine ? .trailing : .leading, spacing: 6) {
                if let reply = message.replyTo {
                    replyStrip(reply)
                        .padding(.horizontal, 4)
                }
                // A local draft's URL is the private upload reference for a
                // retry. Only a delivered message supplies the display URL.
                let displayURL = message.id.hasPrefix("local-") ? nil : message.imageUrl
                ChatMessageImageView(imageURL: displayURL) {
                    if let url = resolvableURL(displayURL) {
                        onOpenImage(url)
                    }
                }
                if let caption = message.body?.trimmingCharacters(in: .whitespacesAndNewlines), !caption.isEmpty {
                    Text(caption)
                        .font(.body)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(bubbleFill, in: bubbleShape)
                        .foregroundStyle(isMine ? SideSeatTheme.Chat.ownBubbleForeground : Color.primary)
                }
            }
        } else if message.type == "LOCATION" {
            VStack(alignment: isMine ? .trailing : .leading, spacing: 6) {
                if let reply = message.replyTo {
                    replyStrip(reply)
                }
                if let location = message.location {
                    ChatLocationBubble(location: location, isMine: isMine)
                } else {
                    Text(AppLocalization.string("Location"))
                        .font(.footnote.weight(.medium))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(SideSeatTheme.fillTertiary, in: Capsule())
                        .foregroundStyle(.secondary)
                }
            }
            .accessibilityIdentifier("chat-location-\(message.id)")
        } else if (message.type == "PLAN_REQUEST_CARD" || message.type == "PLAN_CONFIRMED_CARD"),
                  let plan = message.planRequest {
            PlanCardView(
                plan: plan,
                currentUserID: currentUserID,
                isActing: isActingOnPlan,
                outcomeFeedback: outcomeFeedback,
                onAccept: { onAcceptPlan(plan) },
                onDecline: { onDeclinePlan(plan) },
                onWithdraw: { onWithdrawPlan(plan) },
                onCounter: { onCounterPlan(plan) },
                onRecordOutcome: { onRecordPlanOutcome($0, plan) },
                onOpenCalendar: onOpenCalendar,
                onRepeat: { onRepeatPlan(plan) }
            )
        } else if message.type == "ACTION_INTEREST_CARD",
                  let interest = message.actionInterest {
            ActionInterestCard(
                interest: interest,
                canProposePlan: canProposeFromAction,
                onProposePlan: { onProposeFromAction(interest, message.actionContextId) }
            )
        } else if message.type == "MUTUAL_OPPORTUNITY_CARD",
                  let opportunity = message.mutualOpportunity {
            MutualOpportunitySourceCard(
                opportunity: opportunity,
                planState: mutualOpportunityPlanState
            ) {
                onProposeFromMutualOpportunity(opportunity)
            }
        } else if message.type == "TEXT", let plan = NativeSharedPlanMessage.parse(displayBody) {
            SharedPlanChatCard(token: plan.token, title: plan.title)
        } else if message.type == "SCHEDULE_SHARE_CARD",
                  let shareURL = message.body?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !shareURL.isEmpty {
            ScheduleShareCardView(shareURL: shareURL, onOpenToken: onOpenScheduleShare)
        } else if message.type == "SCHEDULE_SHARE_CARD"
            || message.type == "AVAILABILITY_CARD"
            || message.type == "PLAN_REQUEST_CARD"
            || message.type == "PLAN_CONFIRMED_CARD"
            || message.type == "ACTION_INTEREST_CARD"
            || message.type == "MUTUAL_OPPORTUNITY_CARD"
            || message.type == "SYSTEM" {
            Text(cardPreviewText(for: message))
                .font(.footnote.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(SideSeatTheme.fillTertiary, in: Capsule())
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("chat-card-\(message.id)")
        } else {
            VStack(alignment: .leading, spacing: 6) {
                if let reply = message.replyTo {
                    replyStrip(reply)
                }
                TimePollMessageContent(text: displayBody)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(bubbleFill, in: bubbleShape)
            .foregroundStyle(isMine ? SideSeatTheme.Chat.ownBubbleForeground : Color.primary)
        }
    }

    private var displayBody: String {
        guard let body = message.body else { return "" }
        return body
    }

    private func cardPreviewText(for message: NativeDirectMessage) -> String {
        switch message.type {
        case "SCHEDULE_SHARE_CARD": return AppLocalization.string("Shared availability")
        case "AVAILABILITY_CARD":
            return message.availabilityShareId == nil ? AppLocalization.string("Availability unavailable") : AppLocalization.string("Shared availability")
        case "PLAN_REQUEST_CARD": return AppLocalization.string("Plan invite")
        case "PLAN_CONFIRMED_CARD": return AppLocalization.string("Plan confirmed")
        case "ACTION_INTEREST_CARD": return AppLocalization.string("Action interest")
        case "MUTUAL_OPPORTUNITY_CARD": return AppLocalization.string("Together opportunity")
        case "SYSTEM":
            let body = message.body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return body.isEmpty ? AppLocalization.string("Update") : body
        default: return AppLocalization.string("Message")
        }
    }

    private var bubbleFill: Color {
        isMine ? SideSeatTheme.Chat.ownBubble : SideSeatTheme.Chat.peerBubble
    }

    private var bubbleShape: ChatBubbleShape {
        ChatBubbleShape(
            isMine: isMine,
            connectsAbove: connectsAbove,
            connectsBelow: connectsBelow
        )
    }

    private func replyStrip(_ reply: NativeDirectMessageReply) -> some View {
        HStack(alignment: .top, spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(isMine ? SideSeatTheme.Chat.ownBubbleForeground.opacity(0.72) : SideSeatTheme.accent)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(reply.sender.displayName)
                    .font(.caption2.weight(.semibold))
                Text(reply.previewText)
                    .font(.caption2)
                    .lineLimit(2)
                    .opacity(0.85)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(
            SideSeatTheme.Chat.quoteSurface,
            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
        )
        .accessibilityIdentifier("chat-quote-\(message.id)")
    }

    private func resolvableURL(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), url.scheme == "http" || url.scheme == "https" else {
            return nil
        }
        return url
    }
}

private struct ActionInterestCard: View {
    let interest: NativeActionInterest
    let canProposePlan: Bool
    let onProposePlan: () -> Void

    private var context: NativeActionContext { interest.context }

    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
            HStack(spacing: SideSeatTheme.spaceSM) {
                Image(systemName: context.sourceKind == "COURSE_ACTION" ? "book.closed.fill" : "person.2.fill")
                    .foregroundStyle(SideSeatTheme.utilityAction)
                Text(AppLocalization.string(context.sourceKind == "COURSE_ACTION" ? "Course action" : "Buddy action"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                Spacer(minLength: SideSeatTheme.spaceSM)
                Text(AppLocalization.string("Interested"))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.success)
            }

            Text(context.title)
                .font(.headline)
                .foregroundStyle(SideSeatTheme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            if let course = context.course {
                Label([course.code, course.name].compactMap { $0 }.joined(separator: " "), systemImage: "graduationcap")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
            if let start = context.startDate {
                Label(start.formatted(date: .abbreviated, time: .shortened), systemImage: "calendar")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
            if let location = context.location, !location.isEmpty {
                Label(location, systemImage: "mappin.and.ellipse")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }

            Button(action: onProposePlan) {
                Label("Propose plan", systemImage: "calendar.badge.plus")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .tint(SideSeatTheme.ProductAction.fill)
            .foregroundStyle(SideSeatTheme.ProductAction.foreground)
            .disabled(!canProposePlan)
            .accessibilityIdentifier("action-interest-propose-plan-\(interest.id)")
        }
        .padding(SideSeatTheme.spaceMD)
        .frame(maxWidth: 320, alignment: .leading)
        .background(SideSeatTheme.Chat.cardSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(SideSeatTheme.separator.opacity(0.4), lineWidth: 0.5)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("action-interest-card-\(interest.id)")
    }
}

private struct MutualOpportunitySourceCard: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let opportunity: NativeMutualOpportunitySource
    let planState: MutualOpportunityPlanState?
    let onProposePlan: () -> Void

    private var context: NativeActionContext { opportunity.context }

    var body: some View {
        SSFlowCard {
            SSFlowCardHeader(
                title: context.localizedTitle,
                subtitle: AppLocalization.string("About this intention"),
                systemImage: "person.2.fill",
                tint: SideSeatTheme.statusSuccessText
            )

            if let course = context.course {
                Label(
                    [course.code, course.name].compactMap { $0 }.joined(separator: " "),
                    systemImage: "graduationcap"
                )
                .font(.footnote)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
            if let start = context.startDate {
                Label(
                    start.formatted(
                        .dateTime.month(.abbreviated).day().hour().minute().locale(
                            AppLocalization.selectedLanguage.locale)),
                    systemImage: "calendar"
                )
                .font(.footnote)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }

            if context.startDate == nil {
                Label(context.timeContext?.summary ?? AppLocalization.string("Time to discuss"), systemImage: "calendar.badge.clock")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let planState {
                Label(
                    AppLocalization.string(
                        planState == .arranged
                            ? "Plan arranged"
                            : "Plan waiting for response"
                    ),
                    systemImage: planState == .arranged
                        ? "calendar.badge.checkmark"
                        : "hourglass"
                )
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(
                    planState == .arranged
                        ? SideSeatTheme.success
                        : SideSeatTheme.textSecondaryStrong
                )
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .accessibilityIdentifier(
                    "mutual-opportunity-plan-\(planState == .arranged ? "arranged" : "waiting")-\(opportunity.id)"
                )
            } else {
                SSPrimaryButton(
                    title: AppLocalization.string("Make a plan"),
                    fill: .product,
                    height: 46,
                    accessibilityID: "mutual-opportunity-propose-plan-\(opportunity.id)",
                    action: onProposePlan
                )
            }
        }
        .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? .infinity : 340, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mutual-opportunity-card-\(opportunity.id)")
    }
}

private struct ChatMessageImageView: View {
    let imageURL: String?
    let onTap: () -> Void

    var body: some View {
        Group {
            if isUITesting {
                placeholder
            } else if let imageURL, let url = URL(string: imageURL), url.scheme == "http" || url.scheme == "https" {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .scaledToFill()
                    case .failure:
                        placeholder
                    case .empty:
                        placeholder
                    @unknown default:
                        placeholder
                    }
                }
            } else {
                placeholder
            }
        }
        .frame(width: 220, height: 220)
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.Chat.bubbleRadius, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: SideSeatTheme.Chat.bubbleRadius, style: .continuous))
        .onTapGesture(perform: onTap)
        .accessibilityIdentifier("chat-image")
    }

    private var isUITesting: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated")
        #else
        false
        #endif
    }

    private var placeholder: some View {
        ZStack {
            SideSeatTheme.fillTertiary
            Image(systemName: "photo")
                .font(.title2)
                .foregroundStyle(.secondary)
        }
    }
}

private struct ChatLocationShareSheet: View {
    @Environment(\.dismiss) private var dismiss

    let capture: ChatLocationCapture
    let onSend: (NativeChatLocation) async -> Bool

    @State private var position: MapCameraPosition = .automatic
    @State private var coordinate: CLLocationCoordinate2D?
    @State private var locationName = ""
    @State private var isLoading = true
    @State private var isSending = false
    @State private var issue: String?
    @State private var hasLoadedCoordinate = false
    @State private var lookupID = UUID()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ZStack {
                    mapSurface

                    Image(systemName: "mappin.circle.fill")
                        .font(.system(size: 38, weight: .semibold))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(SideSeatTheme.HubTint.plans, Color.white)
                        .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
                        .offset(y: -18)

                    if isLoading {
                        ProgressView()
                            .padding(14)
                            .background(.regularMaterial, in: Circle())
                    }

                    VStack {
                        HStack {
                            Spacer()
                            Button {
                                Task { await loadCurrentLocation() }
                            } label: {
                                Image(systemName: "location.fill")
                                    .font(.body.weight(.semibold))
                                    .frame(width: 42, height: 42)
                                    .background(.regularMaterial, in: Circle())
                                    .ssIconButtonHitTarget()
                            }
                            .buttonStyle(SSPressButtonStyle())
                            .accessibilityLabel("Current location")
                            .accessibilityIdentifier("chat-location-current")
                        }
                        Spacer()
                    }
                    .padding(14)
                }
                .frame(maxHeight: .infinity)

                VStack(alignment: .leading, spacing: 5) {
                    Text(locationName.isEmpty ? AppLocalization.string("Pinned location") : locationName)
                        .font(.headline)
                        .lineLimit(2)
                    if let coordinate {
                        Text(Self.coordinateLabel(coordinate))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    if let issue {
                        Text(issue)
                            .font(.caption)
                            .foregroundStyle(SideSeatTheme.danger)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, SideSeatTheme.screenHorizontal)
                .padding(.vertical, SideSeatTheme.spaceMD)
                .background(SideSeatTheme.surface)
            }
            .background(SideSeatTheme.bgGrouped)
            .navigationTitle("Share location")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                SSPrimaryButton(
                    title: AppLocalization.string("Send location"),
                    isLoading: isSending,
                    fill: .product,
                    height: 48,
                    accessibilityID: "chat-location-send"
                ) {
                    Task { await send() }
                }
                .disabled(coordinate == nil || isLoading || isSending)
                .padding(.horizontal, SideSeatTheme.screenHorizontal)
                .padding(.vertical, SideSeatTheme.spaceSM)
                .background(.bar)
            }
            .task { await loadCurrentLocation() }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("chat-location-picker")
    }

    @ViewBuilder
    private var mapSurface: some View {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            ZStack {
                SideSeatTheme.fillTertiary
                Image(systemName: "map")
                    .font(.system(size: 74, weight: .ultraLight))
                    .foregroundStyle(SideSeatTheme.HubTint.plans.opacity(0.22))
            }
        } else {
            interactiveMap
        }
        #else
        interactiveMap
        #endif
    }

    private var interactiveMap: some View {
        Map(position: $position, interactionModes: [.pan, .zoom])
            .mapStyle(.standard(elevation: .flat))
            .onMapCameraChange(frequency: .onEnd) { context in
                guard hasLoadedCoordinate else { return }
                let next = context.region.center
                coordinate = next
                locationName = ""
                Task { await resolveName(for: next) }
            }
    }

    @MainActor
    private func loadCurrentLocation() async {
        guard !isLoading || coordinate == nil else { return }
        isLoading = true
        issue = nil
        do {
            let captured = try await capture.captureCurrentLocation()
            let next = CLLocationCoordinate2D(
                latitude: captured.latitude,
                longitude: captured.longitude
            )
            coordinate = next
            position = .region(
                MKCoordinateRegion(
                    center: next,
                    span: MKCoordinateSpan(latitudeDelta: 0.012, longitudeDelta: 0.012)
                )
            )
            await resolveName(for: next)
            hasLoadedCoordinate = true
        } catch {
            issue = error.localizedDescription
        }
        isLoading = false
    }

    @MainActor
    private func resolveName(for coordinate: CLLocationCoordinate2D) async {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            locationName = "Marienplatz, Munich"
            return
        }
        #endif

        let requestID = UUID()
        lookupID = requestID
        do {
            let placemark = try await CLGeocoder()
                .reverseGeocodeLocation(CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude))
                .first
            guard lookupID == requestID else { return }
            let parts = [placemark?.name, placemark?.locality]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            locationName = parts.reduce(into: [String]()) { unique, part in
                if !unique.contains(part) { unique.append(part) }
            }
            .prefix(2)
            .joined(separator: ", ")
        } catch {
            guard lookupID == requestID else { return }
            locationName = ""
        }
    }

    @MainActor
    private func send() async {
        guard let coordinate, !isSending else { return }
        isSending = true
        issue = nil
        let trimmedName = locationName.trimmingCharacters(in: .whitespacesAndNewlines)
        let sent = await onSend(
            NativeChatLocation(
                latitude: coordinate.latitude,
                longitude: coordinate.longitude,
                name: trimmedName.isEmpty ? nil : trimmedName
            )
        )
        isSending = false
        if sent {
            dismiss()
        } else {
            issue = AppLocalization.string("Could not share this location. Try again.")
        }
    }

    private static func coordinateLabel(_ coordinate: CLLocationCoordinate2D) -> String {
        String(format: "%.5f, %.5f", coordinate.latitude, coordinate.longitude)
    }
}

private struct ChatLocationBubble: View {
    let location: NativeChatLocation
    let isMine: Bool

    var body: some View {
        Button {
            openInMaps()
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                ChatLocationSnapshotView(location: location)
                    .frame(width: 220, height: 120)
                    .clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous))

                Text(location.name ?? AppLocalization.string("Location"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(isMine ? SideSeatTheme.Chat.ownBubbleForeground : Color.primary)
                Text("Open in Maps")
                    .font(.caption)
                    .foregroundStyle(
                        isMine
                            ? SideSeatTheme.Chat.ownBubbleForeground.opacity(0.78)
                            : SideSeatTheme.textSecondary
                    )
            }
            .padding(10)
            .background(
                RoundedRectangle(cornerRadius: SideSeatTheme.Chat.bubbleRadius, style: .continuous)
                    .fill(isMine ? SideSeatTheme.Chat.ownBubble : SideSeatTheme.Chat.peerBubble)
            )
        }
        .buttonStyle(SSPressButtonStyle())
        .accessibilityIdentifier("chat-location")
    }

    private func openInMaps() {
        var components = URLComponents(string: "http://maps.apple.com/")
        components?.queryItems = [
            URLQueryItem(name: "ll", value: "\(location.latitude),\(location.longitude)"),
            URLQueryItem(name: "q", value: location.name ?? "Location")
        ]
        if let url = components?.url {
            UIApplication.shared.open(url)
        }
    }
}

private struct ChatLocationSnapshotView: View {
    let location: NativeChatLocation
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                ZStack {
                    Color(red: 0.90, green: 0.93, blue: 0.92)
                    Image(systemName: "map")
                        .font(.system(size: 62, weight: .ultraLight))
                        .foregroundStyle(SideSeatTheme.HubTint.plans.opacity(0.20))
                }
            }

            Image(systemName: "mappin.circle.fill")
                .font(.system(size: 32, weight: .semibold))
                .symbolRenderingMode(.palette)
                .foregroundStyle(SideSeatTheme.HubTint.plans, Color.white)
                .shadow(color: .black.opacity(0.18), radius: 3, y: 2)
                .offset(y: -14)
        }
        .clipped()
        .task(id: "\(location.latitude),\(location.longitude)") {
            await loadSnapshot()
        }
        .accessibilityHidden(true)
    }

    @MainActor
    private func loadSnapshot() async {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") { return }
        #endif

        let options = MKMapSnapshotter.Options()
        options.region = MKCoordinateRegion(
            center: CLLocationCoordinate2D(
                latitude: location.latitude,
                longitude: location.longitude
            ),
            span: MKCoordinateSpan(latitudeDelta: 0.012, longitudeDelta: 0.012)
        )
        options.size = CGSize(width: 220, height: 120)
        options.scale = UIScreen.main.scale
        options.mapType = .standard
        guard let snapshot = try? await MKMapSnapshotter(options: options).start() else { return }
        image = snapshot.image
    }
}

private struct ChatImagePreviewView: View {
    let url: URL?
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                if let url {
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image):
                            image
                                .resizable()
                                .scaledToFit()
                        case .failure:
                            ContentUnavailableView("Photo unavailable", systemImage: "photo")
                                .foregroundStyle(.white)
                        default:
                            ProgressView()
                                .tint(.white)
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", systemImage: "checkmark", action: onClose).ssToolbarAction()
                        .foregroundStyle(.white)
                }.ssStandaloneAction()
            }
            .toolbarBackground(.hidden, for: .navigationBar)
        }
    }
}

private struct UnrepliedReplyBanner: View {
    let blocked: Bool
    let sent: Int
    let max: Int

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: blocked ? "hourglass" : "bubble.left.and.bubble.right")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(accent)
                .frame(width: 32, height: 32)
                .background(accent.opacity(0.14), in: Circle())

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(blocked ? "Waiting for a reply" : "Before they reply")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(blocked ? SideSeatTheme.warning : SideSeatTheme.textPrimary)
                    Spacer(minLength: 4)
                    Text("\(sent) / \(max)")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(blocked ? SideSeatTheme.warning : SideSeatTheme.textSecondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(accent.opacity(0.12), in: Capsule())
                }

                Text(
                    blocked
                        ? "Wait for a reply before sending more."
                        : "You can send up to 2 messages before they reply."
                )
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 5) {
                    ForEach(0..<max, id: \.self) { index in
                        Capsule()
                            .fill(index < sent ? accent.opacity(0.75) : SideSeatTheme.fillTertiary)
                            .frame(height: 4)
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: SideSeatTheme.Chat.bubbleRadius, style: .continuous)
                .fill(accent.opacity(0.08))
        )
        .overlay(
            RoundedRectangle(cornerRadius: SideSeatTheme.Chat.bubbleRadius, style: .continuous)
                .strokeBorder(accent.opacity(0.18), lineWidth: 1)
        )
    }

    private var accent: Color {
        blocked ? SideSeatTheme.warning : SideSeatTheme.accent
    }
}

private struct ChatDeleteAccessibilityAction: ViewModifier {
    let enabled: Bool
    let action: () -> Void

    func body(content: Content) -> some View {
        if enabled {
            content.accessibilityAction(named: Text(AppLocalization.string("Delete")), action)
        } else {
            content
        }
    }
}

extension Notification.Name {
    static let sideSeatChatScrollToBottom = Notification.Name("sideSeatChatScrollToBottom")
    static let sideSeatInboxConversationRead = Notification.Name("sideSeatInboxConversationRead")
    static let sideSeatInboxConversationUpdated = Notification.Name("sideSeatInboxConversationUpdated")
    static let sideSeatInboxNeedsRefresh = Notification.Name("sideSeatInboxNeedsRefresh")
    static let sideSeatForegroundPushReceived = Notification.Name("sideSeatForegroundPushReceived")
    static let sideSeatCalendarNeedsRefresh = Notification.Name("sideSeatCalendarNeedsRefresh")
    static let sideSeatPlansNeedsRefresh = Notification.Name("sideSeatPlansNeedsRefresh")
    static let sideSeatTogetherNeedsRefresh = Notification.Name("sideSeatTogetherNeedsRefresh")
    static let sideSeatDiscoverNeedsRefresh = Notification.Name("sideSeatDiscoverNeedsRefresh")
    static let sideseatReplayProductTutorial = Notification.Name("sideseatReplayProductTutorial")
}
