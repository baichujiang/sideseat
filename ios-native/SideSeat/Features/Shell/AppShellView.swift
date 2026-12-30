import SwiftUI

struct AppShellTabDefinition: Identifiable, Equatable {
    let tab: AppTab
    let title: String
    let systemImage: String
    let selectedSystemImage: String

    var id: AppTab { tab }
}

private struct AppShellAuthenticatedLoadID: Equatable {
    let userID: String?
    let canMakeAuthenticatedRequests: Bool
}

enum AppShellNavigation {
    /// Product information architecture is stable. Experiment assignment may
    /// change what appears inside Together, but never renames or reorders the
    /// app's primary destinations.
    static let tabs: [AppShellTabDefinition] = [
        .init(
            tab: .discover,
            title: "Together",
            systemImage: "person.2",
            selectedSystemImage: "person.2.fill"
        ),
        .init(
            tab: .plans,
            title: "Plans",
            systemImage: "checkmark.circle",
            selectedSystemImage: "checkmark.circle.fill"
        ),
        .init(
            tab: .home,
            title: "Calendar",
            systemImage: "calendar",
            selectedSystemImage: "calendar"
        ),
        .init(
            tab: .chats,
            title: "Messages",
            systemImage: "bubble.left.and.bubble.right",
            selectedSystemImage: "bubble.left.and.bubble.right.fill"
        ),
        .init(
            tab: .me,
            title: "Me",
            systemImage: "person",
            selectedSystemImage: "person.fill"
        ),
    ]
}

struct AppShellView: View {
    let readinessProfile: CurrentProfileStore
    @State private var enteredFromLink = false
    @Environment(SessionStore.self) private var session
    @Environment(DeepLinkRouter.self) private var deepLinkRouter
    @Environment(\.scenePhase) private var scenePhase
    @State private var selectedTab: AppTab = .discover
    @State private var routers = TabRouter()
    @State private var inboxStore = InboxStore()
    @State private var notifications = InboxNotificationsStore()
    @State private var v2Store = ActionToPlanV2Store.shared
    @State private var productTutorial = ProductTutorialController()
    @State private var cancellationNotices = PlanCancellationNoticeStore()
    @State private var foregroundPushNotice: ForegroundPushNotice?
    @State private var foregroundPushDismissTask: Task<Void, Never>?

    init(readinessProfile: CurrentProfileStore) {
        self.readinessProfile = readinessProfile
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        let initialTab: AppTab =
            if arguments.contains("--ui-testing-chats")
                || arguments.contains("--ui-testing-unread-jump")
            {
                .chats
            } else if arguments.contains("--ui-testing-discover") {
                .discover
            } else {
                .home
            }
        _selectedTab = State(initialValue: initialTab)
        if arguments.contains("--ui-testing-retained-together-route") {
            let seededRouters = TabRouter()
            seededRouters.router(for: .discover).navigate(to: .exploreIntents)
            _routers = State(initialValue: seededRouters)
        }
        #endif
    }

    private var cancellationAwareSurface: some View {
        shellSurface
        .task(id: "\(session.authorizationGeneration):\(session.currentUser?.id ?? ""):\(scenePhase == .active):\(session.canMakeAuthenticatedRequests)") {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await cancellationNotices.refresh(using: session)
                do { try await Task.sleep(for: .seconds(15)) } catch { break }
            }
        }
        .alert("Plan update", isPresented: Binding(get: { cancellationNotices.visibleNotice(using: session) != nil }, set: { _ in }),
               presenting: cancellationNotices.visibleNotice(using: session)) { notice in
            Button("View details") {
                guard cancellationNotices.acknowledge(using: session, noticeID: notice.id) else { return }
                deepLinkRouter.handleAppRoute(.directChat(connectionID: notice.plan.connectionId, focus: .plan(commitmentID: notice.plan.commitmentId ?? notice.plan.id, revisionID: notice.plan.id)))
            }
            Button("Got it", role: .cancel) { cancellationNotices.acknowledge(using: session, noticeID: notice.id) }
        } message: { notice in Text(notice.summary) }
    }

    private var notificationAwareSurface: some View {
        cancellationAwareSurface
        .environment(notifications)
        .task(id: notifications.nextInvitationExpiry) {
            guard let deadline = notifications.nextInvitationExpiry else { return }
            do { try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow))) }
            catch { return }
            notifications.expireInvitations()
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatPlansNeedsRefresh)) { _ in
            Task { await notifications.refresh(using: session) }
        }
    }

    private var recoverySurface: some View {
        // Token refresh must not cancel the transaction that requested it.
        let recoveryEpoch = PlusTransactionDelivery.recoveryEpoch(for: session)
        return notificationAwareSurface
        .environment(routers)
        .task(id: recoveryEpoch) {
            await PlusTransactionDelivery.listen(using: session)
        }
        .task(id: scenePhase == .active ? recoveryEpoch : nil) {
            guard scenePhase == .active else { return }
            await PlusTransactionDelivery.recoverWhileActive(using: session)
        }
    }

    var body: some View {
        recoverySurface
        .task {
            routePendingDeepLink()
        }
        .onChange(of: deepLinkRouter.pendingRoute) {
            routePendingDeepLink()
        }
        .onChange(of: deepLinkRouter.navigationEpoch) {
            routePendingDeepLink()
        }
        .onChange(of: session.phase) {
            if session.phase == .signedOut {
                cancellationNotices.reset()
                dismissForegroundPush()
                inboxStore.reset()
                notifications.reset()
                v2Store.resetAssignment()
                routers.resetAll()
                selectedTab = .discover
                productTutorial.evaluateAutoShow(for: nil)
            } else if session.phase == .signedIn {
                evaluateTutorial()
                routePendingDeepLink()
                if session.canMakeAuthenticatedRequests {
                    Task {
                        await inboxStore.load(using: session)
                        await v2Store.loadAssignment(using: session)
                    }
                }
            }
        }
        .onChange(of: session.currentUser?.id) {
            notifications.activate(accountID: session.currentUser?.id)
            guard session.phase == .signedIn else { return }
            evaluateTutorial()
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, session.canMakeAuthenticatedRequests else { return }
            Task {
                await inboxStore.load(using: session)
                await notifications.refresh(using: session)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatInboxConversationRead)) { note in
            guard let id = note.userInfo?["conversationID"] as? String else { return }
            if let cursor = note.userInfo?["lastReadMessageID"] as? String,
               let account = note.userInfo?["accountID"] as? String {
                if !inboxStore.applyDirectReceipt(conversationID: id, messageID: cursor, account: account),
                   account == session.currentUser?.id {
                    Task { await inboxStore.load(using: session) }
                }
            } else {
                inboxStore.clearUnread(conversationID: id)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatInboxConversationUpdated)) { note in
            inboxStore.applyOutboundPreview(from: note)
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatInboxNeedsRefresh)) { _ in
            guard session.canMakeAuthenticatedRequests else { return }
            Task { await inboxStore.load(using: session) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatForegroundPushReceived)) { note in
            if let notice = note.object as? ForegroundPushNotice, notice.isDirectPlanCancellation {
                Task { await cancellationNotices.refresh(using: session) }
                return
            }
            guard let notice = note.object as? ForegroundPushNotice,
                  !ActiveChatPresentation.isDisplaying(notice)
            else { return }
            presentForegroundPush(notice)
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideseatReplayProductTutorial)) { note in
            let userID = (note.userInfo?["userID"] as? String) ?? session.currentUser?.id
            guard let userID else { return }
            productTutorial.replay(for: userID) { tab in
                selectedTab = tab
            }
        }
        .task {
            #if DEBUG
            guard session.phase == .signedIn else { return }
            let arguments = ProcessInfo.processInfo.arguments
            if let deepLinkArgument = arguments.first(where: {
                $0.hasPrefix("--ui-testing-deep-link=")
            }) {
                await Task.yield()
                let path = String(deepLinkArgument.dropFirst("--ui-testing-deep-link=".count))
                deepLinkRouter.handleAppPath(path)
                routePendingDeepLink()
            } else if arguments.contains("--ui-testing-unread-jump") {
                await Task.yield()
                ChatUnreadLaunch.stage(conversationID: "ui-connection", unreadCount: 12)
                routers.router(for: .chats).navigate(to: .directChat(connectionID: "ui-connection"))
            }
            #endif
            if session.phase == .signedIn {
                evaluateTutorial()
            }
        }
        .task(
            id: AppShellAuthenticatedLoadID(
                userID: session.currentUser?.id,
                canMakeAuthenticatedRequests: session.canMakeAuthenticatedRequests
            )
        ) {
            guard session.canMakeAuthenticatedRequests else { return }
            notifications.activate(accountID: session.currentUser?.id)
            await inboxStore.load(using: session)
            await v2Store.loadAssignment(using: session)
            await notifications.refresh(using: session)
        }
    }

    private var shellSurface: some View {
        TabView(selection: $selectedTab) {
            ForEach(AppShellNavigation.tabs) { item in
                tab(
                    item.tab,
                    title: LocalizedStringKey(item.title),
                    systemImage: item.systemImage,
                    selectedSystemImage: item.selectedSystemImage,
                    badge: badgeLabel(for: item.tab)
                ) {
                    rootView(for: item.tab)
                }
            }
        }
        .overlay {
            if productTutorial.isPresented {
                ProductTutorialOverlay(
                    controller: productTutorial,
                    session: session,
                    selectTab: { tab in
                        withAnimation(.spring(response: 0.32, dampingFraction: 0.9)) {
                            selectedTab = tab
                        }
                    }
                )
                .transition(
                    .asymmetric(
                        insertion: .opacity.combined(with: .move(edge: .bottom)),
                        removal: .opacity.combined(with: .scale(scale: 0.98))
                    )
                )
                .zIndex(20)
            }
        }
        .overlay(alignment: .top) {
            if let foregroundPushNotice {
                foregroundPushBanner(foregroundPushNotice)
                    .padding(.horizontal, 12)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .zIndex(30)
            }
        }
        .animation(.spring(response: 0.36, dampingFraction: 0.88), value: productTutorial.isPresented)
        .animation(.spring(response: 0.32, dampingFraction: 0.9), value: foregroundPushNotice)
    }

    @ViewBuilder
    private func rootView(for tab: AppTab) -> some View {
        switch tab {
        case .discover:
            if readinessProfile.profile?.readiness?.ready == true
                || (session.isOffline && MVPReadinessCache.ready(userID: session.currentUser?.id ?? "") == true) {
                TogetherRootView()
            } else {
                RequiredSetupView(profileStore: readinessProfile, onEnter: { selectedTab = .chats })
                    .task { if session.canMakeAuthenticatedRequests { await readinessProfile.load(using: session) } }
            }
        case .plans:
            PlansRootView().id(session.currentUser?.id)
        case .home:
            HomeRootView()
        case .chats:
            ChatsRootView(store: inboxStore)
        case .me:
            MeRootView()
        }
    }

    private func badgeLabel(for tab: AppTab) -> String? {
        switch tab {
        case .plans: inboxStore.planBadgeLabel
        case .chats: inboxStore.messageBadgeLabel
        case .discover, .home, .me: nil
        }
    }

    private func foregroundPushBanner(_ notice: ForegroundPushNotice) -> some View {
        Button {
            if let url = notice.navigationURL {
                deepLinkRouter.handleNotificationURL(url)
            }
            dismissForegroundPush()
        } label: {
            HStack(spacing: 11) {
                Image(
                    systemName: notice.isMutualOpportunity
                        ? "person.2.fill"
                        : notice.isPlanUpdate ? "calendar.badge.clock" : "bubble.left.fill"
                )
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .frame(width: 32, height: 32)
                    .background(SideSeatTheme.fillTertiary, in: Circle())

                VStack(alignment: .leading, spacing: 2) {
                    Text(notice.title.isEmpty ? AppLocalization.string( "SideSeat") : notice.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !notice.body.isEmpty {
                        Text(notice.body)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if notice.navigationURL != nil {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .stroke(SideSeatTheme.separator.opacity(0.7), lineWidth: 0.5)
            }
            .shadow(color: .black.opacity(0.12), radius: 14, y: 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(SSPressButtonStyle())
        .accessibilityIdentifier("foreground-push-notice")
        .accessibilityLabel("\(notice.title), \(notice.body)")
    }

    private func presentForegroundPush(_ notice: ForegroundPushNotice) {
        foregroundPushDismissTask?.cancel()
        foregroundPushNotice = notice
        foregroundPushDismissTask = Task {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            await MainActor.run {
                if foregroundPushNotice == notice {
                    foregroundPushNotice = nil
                }
            }
        }
    }

    private func dismissForegroundPush() {
        foregroundPushDismissTask?.cancel()
        foregroundPushDismissTask = nil
        foregroundPushNotice = nil
    }

    private func tab<Content: View>(
        _ tab: AppTab,
        title: LocalizedStringKey,
        systemImage: String,
        selectedSystemImage: String,
        badge: String? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        NavigationStack(path: routers.binding(for: tab)) {
            content()
                .withAppDestinations(inboxStore: inboxStore, readinessProfile: readinessProfile, onMessages: { deepLinkRouter.handleAppPath("/inbox") })
        }
        .environment(routers.router(for: tab))
        .tabItem {
            Label(
                title,
                systemImage: selectedTab == tab ? selectedSystemImage : systemImage
            )
        }
        .badge(badge.map { Text(verbatim: $0) })
        .tag(tab)
    }

    private func evaluateTutorial() {
        let canPresent = readinessProfile.profile?.readiness?.ready == true
            && !enteredFromLink && deepLinkRouter.pendingRoute == nil
        productTutorial.evaluateAutoShow(for: canPresent ? session.currentUser : nil)
    }

    private func routePendingDeepLink() {
        guard session.phase == .signedIn else { return }
        let route = deepLinkRouter.consumePendingRoute()
        let explicitTab = deepLinkRouter.consumePendingTab()
        guard route != nil || explicitTab != nil else { return }
        let tab: AppTab
        if let explicitTab {
            tab = explicitTab
        } else if let route {
            tab = MVPRoutePolicy.tab(for: route)
        } else {
            return
        }
        enteredFromLink = true
        productTutorial.evaluateAutoShow(for: nil)
        selectedTab = tab
        if let route {
            switch route {
            case .plans: routers.router(for: .plans).reset()
            case .timePoll(let token): routers.router(for: .plans).openPlan(token: token)
            default: routers.router(for: tab).navigate(to: route)
            }
        } else if tab == .plans {
            routers.router(for: .plans).reset()
        }
    }
}

private extension View {
    func withAppDestinations(inboxStore: InboxStore, readinessProfile: CurrentProfileStore, onMessages: @escaping () -> Void) -> some View {
        navigationDestination(for: AppRoute.self) { route in
            switch MVPRoutePolicy.disposition(for: route) {
            case .legacyUnavailable:
                MVPUnavailableView()
            case .allowed:
                switch route {
                case .courses:
                    CourseListView()
                case .archivedCourses:
                    ArchivedCourseListView()
                case .plans:
                    PlansRootView()
                case .planHistory:
                    PlansRootView(isHistory: true)
                case .intentionHistory:
                    IntentionHistoryView()
                case .exploreIntents:
                    if readinessProfile.profile?.readiness?.ready == true {
                        ExploreIntentListView()
                    } else {
                        RequiredSetupView(profileStore: readinessProfile, onEnter: onMessages)
                    }
                case .settings:
                    SettingsRootView()
                case .blockedUsers:
                    BlockedUsersView()
                case .feedback:
                    FeedbackRootView()
                case .feedbackDetail(let id):
                    FeedbackDetailView(feedbackID: id)
                case .scheduleShare(let token):
                    ScheduleShareRecipientView(token: token)
                case .timePoll(let token):
                    TimePollDetailView(token: token)
                        .toolbar(.visible, for: .navigationBar)
                        .toolbar(.hidden, for: .tabBar)
                case .eventShare(let token):
                    CalendarEventShareRecipientView(token: token)
                case .messageRequests:
                    MessageRequestsView(store: inboxStore)
                case .notifications:
                    InboxNotificationsView()
                case .intentionChat(let opportunity):
                    IntentionChatView(opportunity: opportunity)
                        .toolbar(.hidden, for: .tabBar)
                case .directChat(let id, let focus):
                    DirectChatView(connectionID: id, initialFocus: focus)
                        .toolbar(.visible, for: .navigationBar)
                        .toolbar(.hidden, for: .tabBar)
                case .course(let id):
                    CourseDetailView(courseID: id)
                default:
                    MVPUnavailableView()
                }
            }
        }
    }
}

private struct MVPUnavailableView: View {
    var body: some View {
        ContentUnavailableView {
            Label("SideSeat", systemImage: "link")
        } description: {
            Text("Details are no longer available.")
        }
        .padding()
        .accessibilityIdentifier("mvp-route-unavailable")
    }
}
