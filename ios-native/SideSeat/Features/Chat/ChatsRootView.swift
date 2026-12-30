import SwiftUI
import UIKit

enum ChatCreationSymbol {
    static let addFriend = "person.crop.circle.badge.plus"
    static let newGroup = "person.2.badge.plus"
}

struct ChatsRootView: View {
    @Environment(SessionStore.self) private var session
    @Environment(RouterPath.self) private var router
    @Environment(DeepLinkRouter.self) private var deepLinkRouter
    @Environment(InboxNotificationsStore.self) private var notifications
    @Environment(\.dynamicTypeSize) private var typeSize
    @Bindable var store: InboxStore

    var body: some View {
        ZStack {
            if store.payload != nil {
                List {
                    messageShortcuts
                        .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 12, trailing: 20))
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                    if let issue = store.issue {
                        Section {
                            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                                Text(issue)
                                    .font(.footnote)
                                    .foregroundStyle(SideSeatTheme.danger)
                                SSSecondaryButton(
                                    title: AppLocalization.string("Try again"),
                                    expands: false,
                                    accessibilityID: "inbox-retry"
                                ) {
                                    Task { await loadInboxAndPrefetch() }
                                }
                                .disabled(store.isLoading)
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("inbox-issue-banner")
                        }
                    }
                    if store.visibleConversations.isEmpty {
                        SSEmptyState(
                            title: "No conversations",
                            systemImage: "bubble.left.and.bubble.right",
                            description: store.messageRequests.isEmpty
                                ? "Send a message about an intention to start a conversation."
                                : "Your greetings are in New greetings.",
                            actionTitle: AppLocalization.string("Open Together"),
                            actionAccessibilityID: "inbox-open-together"
                        ) {
                            deepLinkRouter.handleAppPath("/together")
                        }
                        .frame(maxWidth: .infinity, minHeight: 260)
                        .ssListPageStateRow()
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("inbox-empty")
                    } else if store.hasNoSearchMatches {
                        Section {
                            SSEmptyState(
                                title: "No matches",
                                systemImage: "magnifyingglass",
                                description: "Try a different name or message.",
                                actionTitle: AppLocalization.string("Clear search"),
                                actionAccessibilityID: "inbox-clear-search"
                            ) { store.searchQuery = "" }
                            .frame(maxWidth: .infinity, minHeight: 260)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("inbox-empty-no-matches")
                        }
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                    } else {
                        let rows = store.pinned + store.recent
                        Text("Recent")
                            .font(.headline.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                            .accessibilityAddTraits(.isHeader)
                            .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 12, trailing: 20))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                        ForEach(rows) { row in
                            inboxRow(row, isFirst: row.id == rows.first?.id,
                                isLast: row.id == rows.last?.id)
                        }
                    }
                }
                .listStyle(.plain)
                .listSectionSpacing(.compact)
                .environment(\.defaultMinListRowHeight, 60)
                .scrollContentBackground(.hidden)
                .contentMargins(.bottom, SideSeatTheme.rootScrollBottomClearance, for: .scrollContent)
                .scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("inbox-list")
            } else if let issue = store.issue {
                ContentUnavailableView {
                    Label("Messages unavailable", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(issue)
                } actions: {
                    SSPrimaryButton(
                        title: AppLocalization.string("Try again"),
                        fill: .product,
                        height: 44
                    ) {
                        Task { await loadInboxAndPrefetch() }
                    }
                    .frame(maxWidth: 220)
                }
            } else {
                SSLoadingState("Loading messages")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(SideSeatTheme.bgGrouped)
        .ssRootNavigationTitle("Messages")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { deepLinkRouter.handleAppRoute(.plans) } label: {
                    Image(systemName: "calendar.badge.clock")
                }
                .buttonStyle(SSActionButtonStyle(size: .toolbar))
                .accessibilityLabel("Coordinate a time")
                .accessibilityIdentifier("inbox-time-poll")
            }.ssStandaloneAction()
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            InboxSearchHeader(text: $store.searchQuery)
        }
        .ssRootSearchSurface()
        .refreshable { await loadInboxAndPrefetch() }
        .onAppear {
            Task { await loadInboxAndPrefetch() }
        }
        .onChange(of: router.path.count) { previous, current in
            if previous > 0, current == 0 {
                Task { await loadInboxAndPrefetch() }
            }
        }
    }

    private var messageShortcuts: some View {
        let stacked = typeSize >= .xLarge
        let layout = stacked
            ? AnyLayout(VStackLayout(spacing: 0))
            : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            messageShortcut(title: "New greetings", symbol: "hand.wave.fill",
                count: store.messageRequests.count, identifier: "inbox-message-requests") {
                router.navigate(to: .messageRequests)
            }
            Divider()
                .overlay(SideSeatTheme.separator)
                .padding(stacked ? .horizontal : .vertical, 16)
                .accessibilityHidden(true)
            messageShortcut(title: "Notifications", symbol: "bell.fill",
                count: notifications.unreadCount, identifier: "inbox-notifications") {
                router.navigate(to: .notifications)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 8)
        .background(SideSeatTheme.surface,
            in: RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox-shortcuts")
    }

    private func messageShortcut(title: LocalizedStringKey, symbol: String, count: Int,
                                 identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            // Keep a single text subtree across size changes. The icon shares
            // the label's Dynamic Type style and may grow beyond its minimum.
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Image(systemName: symbol)
                    .foregroundStyle(SideSeatTheme.surface)
                    .padding(8)
                    .frame(minWidth: 36, minHeight: 36)
                    .background(SideSeatTheme.textPrimary,
                        in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title)
                        .foregroundStyle(SideSeatTheme.textPrimary)
                    if count > 0 {
                        Text(String(count))
                            .monospacedDigit()
                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 56, maxHeight: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(SSPressButtonStyle())
        .accessibilityLabel(title)
        .accessibilityValue(String(count))
        .accessibilityIdentifier(identifier)
    }

    private func loadInboxAndPrefetch() async {
        let login = PlanLogin(session)
        await store.load(using: session)
        guard !Task.isCancelled, login == PlanLogin(session) else { return }
        await notifications.refresh(using: session)
        guard !Task.isCancelled, login == PlanLogin(session), let payload = store.payload else { return }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif
        Task {
            guard login == PlanLogin(session) else { return }
            await DirectChatPreloader.primeAndPrefetch(
                payload: payload,
                using: session
            )
        }
    }

    private func inboxRow(_ row: NativeInboxConversation, isFirst: Bool, isLast: Bool) -> some View {
        InboxConversationButton(title: row.displayName, actions: inboxActions(row)) {
            if let route = row.route {
                if row.unreadCount > 0 {
                    ChatUnreadLaunch.stage(conversationID: row.id, unreadCount: row.unreadCount)
                }
                if row.kind == .direct {
                    store.clearManualReminder(conversationID: row.id)
                } else if store.isUnread(row) {
                    store.clearUnread(conversationID: row.id)
                }
                router.navigate(to: route)
            }
        } label: {
            HStack(spacing: 12) {
                if row.usesCompositeAvatar {
                    GroupCompositeAvatar(
                        members: row.compositeAvatarMembers,
                        size: 44
                    )
                } else {
                    InitialAvatar(
                        name: row.displayName,
                        url: row.avatarUrl,
                        size: 44
                    )
                }
                VStack(alignment: .leading, spacing: 6) {
                    let headingLayout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                        : AnyLayout(HStackLayout(spacing: 8))
                    headingLayout {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(row.displayName)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(SideSeatTheme.textPrimary)
                                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                                .fixedSize(horizontal: false, vertical: true)
                            if row.isSelfNotes != true && row.peer?.isPlus == true { SSPlusBadge() }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if let date = Date.sideSeatInboxISO8601(row.lastActivityAt) {
                            Text(InboxActivityFormatting.label(for: date))
                                .font(.caption)
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
                                .accessibilityIdentifier("inbox-date-visual-\(row.id)")
                        }
                    }
                    let previewLayout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                        : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
                    previewLayout {
                        InboxMessagePreview(
                            text: row.listPreview(currentUserID: session.currentUser?.id),
                            identifier: "inbox-preview-visual-\(row.id)"
                        )
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if row.unreadCount > 0 {
                            Text(row.unreadCount > 99 ? "99+" : "\(row.unreadCount)")
                                .font(.caption.weight(.bold))
                                .fixedSize()
                                .foregroundStyle(SideSeatTheme.onAttention)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(SideSeatTheme.attention))
                                .accessibilityLabel(AppLocalization.string("\(row.unreadCount) unread"))
                        } else if store.manuallyUnreadIDs.contains(row.id) {
                            Circle()
                                .fill(SideSeatTheme.attention)
                                .frame(width: 10, height: 10)
                                .accessibilityLabel("Marked as unread")
                                .accessibilityIdentifier("inbox-manual-unread-\(row.id)")
                        }
                    }
                }
            }
            .padding(.vertical, 18)
            .contentShape(Rectangle())
        }
        .disabled(row.route == nil)
        .opacity(row.route == nil ? 0.55 : 1)
        .accessibilityIdentifier("inbox-row-\(row.id)")
        .accessibilityLabel(Text(verbatim: [
            row.displayName,
            row.unreadCount > 0 ? AppLocalization.string("\(row.unreadCount) unread") : nil,
        ].compactMap { $0 }.joined(separator: ", ")))
        .accessibilityValue([
            row.pinned ? AppLocalization.string("Pinned") : nil,
            store.manuallyUnreadIDs.contains(row.id) ? AppLocalization.string("Marked as unread") : nil,
        ].compactMap { $0 }.joined(separator: ", "))
        .listRowInsets(EdgeInsets(top: 0, leading: 36, bottom: 0, trailing: 36))
        .modifier(InboxListRowStyle(pinned: row.pinned, isFirst: isFirst, isLast: isLast, inset: 20))
        .accessibilityActions {
            ForEach(inboxActions(row)) { action in
                Button(role: action.role == .destructive ? .destructive : nil,
                       action: action.perform) {
                    Label(action.title, systemImage: action.systemImage)
                }
                .disabled(store.isMutating)
            }
        }
    }

    private func inboxActions(_ row: NativeInboxConversation) -> [SSLongPressAction] {
        var actions = [
            SSLongPressAction(
                id: "inbox-row-\(row.id)-read-menu",
                title: AppLocalization.string(store.isUnread(row) ? "Mark as read" : "Mark as unread"),
                systemImage: store.isUnread(row) ? "envelope.open" : "envelope.badge",
                perform: { Task { await store.toggleUnread(row, using: session) } }
            ),
            SSLongPressAction(
                id: "inbox-row-\(row.id)-pin-menu",
                title: row.pinned
                    ? AppLocalization.string("Unpin")
                    : AppLocalization.string("Pin"),
                systemImage: row.pinned ? "pin.slash.fill" : "pin.fill",
                perform: {
                    Task { await store.togglePin(row, using: session) }
                }
            ),
        ]
        if row.supportsHide {
            actions.append(
                SSLongPressAction(
                    id: "inbox-row-\(row.id)-hide-menu",
                    title: AppLocalization.string("Hide"),
                    systemImage: "eye.slash",
                    role: .destructive,
                    perform: {
                        Task { await store.hide(row, using: session) }
                    }
                )
            )
        }
        return actions
    }
}

private struct InboxMessagePreview: View {
    let text: String
    let identifier: String
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let limit = dynamicTypeSize.isAccessibilitySize ? 48 : 80
        SSMeasuredListText(
            text: text.prefix(limit + 1).count > limit ? String(text.prefix(limit)) + "…" : text,
            identifier: identifier
        )
    }
}

// SwiftUI's pressed Button can still activate when a horizontal swipe ends
// inside this wide row on iOS 17. Only a completed tap should open a chat.
private struct InboxTapStyle: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .onTapGesture { configuration.trigger() }
            .accessibilityAction { configuration.trigger() }
    }
}

private struct InboxConversationButton<Content: View>: View {
    let title: String
    let actions: [SSLongPressAction]
    let action: () -> Void
    @ViewBuilder var label: () -> Content

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.isEnabled) private var enabled
    @Environment(\.layoutDirection) private var direction
    @State private var showsMenu = false

    private func revealActions() {
        guard enabled, !showsMenu else { return }
        UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        showsMenu = true
    }

    var body: some View {
        let button = Button {
            guard enabled, !showsMenu else { return }
            action()
        } label: { label() }
        .buttonStyle(InboxTapStyle())
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.48, maximumDistance: 14)
                .onEnded { if $0 { revealActions() } }
        )
        // Use the same non-destructive menu for a trailing swipe and a long
        // press. Give vertical movement to List, even on a diagonal drag.
        .simultaneousGesture(
            DragGesture(minimumDistance: 24).onEnded { drag in
                let travel = drag.translation
                let towardLeading = direction == .rightToLeft ? travel.width : -travel.width
                guard towardLeading >= 44, towardLeading > abs(travel.height) * 2 else { return }
                revealActions()
            }
        )

        // Preserve the row and its accessibility elements when the preferred
        // text size changes. Only the menu presentation needs to adapt.
        SSAnchoredActionMenuTarget(
            isPresented: menuBinding(accessible: false), sourceCornerRadius: 16, minimumMenuWidth: 180,
            menuAccessibilityLabel: title, menuAccessibilityIdentifier: "long-press-action-menu"
        ) { button } actions: { actions }
        .ssLongPressActionMenu(isPresented: menuBinding(accessible: true), title: title, actions: actions)
    }

    private func menuBinding(accessible: Bool) -> Binding<Bool> {
        Binding(
            get: { showsMenu && typeSize.isAccessibilitySize == accessible },
            set: { if typeSize.isAccessibilitySize == accessible { showsMenu = $0 } }
        )
    }
}

struct MessageRequestsView: View {
    @Environment(SessionStore.self) private var session
    @Environment(RouterPath.self) private var router
    @Bindable var store: InboxStore
    @State private var searchQuery = ""

    private var requests: [NativeMutualOpportunity] {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return store.messageRequests.filter {
            query.isEmpty || $0.peer.displayName.localizedCaseInsensitiveContains(query)
                || ($0.messageRequest?.body.localizedCaseInsensitiveContains(query) ?? false)
        }
    }

    var body: some View {
        List {
            if let issue = store.issue {
                Section {
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                        Text(issue).font(.footnote).foregroundStyle(SideSeatTheme.danger)
                        Button("Try again") { Task { await store.load(using: session) } }
                            .disabled(store.isLoading)
                    }
                }
            }
            if store.payload == nil && store.isLoading {
                SSLoadingState("Loading messages").ssListPageStateRow()
            } else if store.messageRequests.isEmpty {
                SSEmptyState(
                    title: "No new greetings",
                    systemImage: "bubble.left.and.bubble.right",
                    description: "New greetings will appear here."
                )
                .frame(maxWidth: .infinity, minHeight: 260)
                .ssListPageStateRow()
                .accessibilityIdentifier("message-requests-empty")
            } else if requests.isEmpty {
                SSEmptyState(title: "No matches", systemImage: "magnifyingglass",
                    description: "Try a different name or message.")
                    .frame(maxWidth: .infinity, minHeight: 260)
                    .ssListPageStateRow()
            } else {
                ForEach(requests) { messageRequestRow($0) }
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .environment(\.defaultMinListRowHeight, 60)
        .contentMargins(.bottom, 88, for: .scrollContent)
        .navigationTitle("New greetings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: SideSeatTheme.BrandChrome.rootTitleSpacing) {
                    Image(systemName: "hand.wave.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .frame(width: SideSeatTheme.BrandChrome.rootMarkSize,
                            height: SideSeatTheme.BrandChrome.rootMarkSize)
                        .background(SideSeatTheme.fillTertiary,
                            in: RoundedRectangle(cornerRadius: SideSeatTheme.BrandChrome.rootMarkRadius,
                                style: .continuous))
                        .accessibilityHidden(true)
                    Text("New greetings")
                        .font(.headline.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("new-greetings-navigation-title")
            }
        }
        .accessibilityIdentifier("message-requests-list")
        .safeAreaInset(edge: .top, spacing: 0) {
            InboxSearchHeader(text: $searchQuery)
        }
        .ssRootSearchSurface()
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.load(using: session) }
        .onAppear { Task { await store.load(using: session) } }
    }

    private func messageRequestRow(_ opportunity: NativeMutualOpportunity) -> some View {
        Button { router.navigate(to: opportunity.conversationRoute) } label: {
            HStack(spacing: 12) {
                InitialAvatar(name: opportunity.peer.displayName, url: opportunity.peer.avatarUrl, size: 44)
                VStack(alignment: .leading, spacing: 3) {
                    HStack {
                        Text(opportunity.peer.displayName)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if opportunity.peer.isPlus == true { SSPlusBadge() }
                        Spacer(minLength: 8)
                        if let value = opportunity.messageRequest?.createdAt,
                           let date = Date.sideSeatInboxISO8601(value) {
                            Text(InboxActivityFormatting.label(for: date))
                                .font(.caption)
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        }
                    }
                    Text(opportunity.messageRequest?.body ?? "")
                        .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong).lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(SSPressButtonStyle())
        .modifier(InboxListRowStyle())
        .accessibilityIdentifier("message-request-\(opportunity.id)")
    }

}

/// Owns the search surface so its fill appears with the page, instead of the navigation
/// drawer installing its glass background after the push or tab transition.
private struct InboxSearchHeader: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Binding var text: String
    @State private var isFocused = false

    var body: some View {
        HStack(spacing: 12) {
            InboxSearchTextField(text: $text, isFocused: $isFocused)
                .frame(minHeight: 44)
                .background(SideSeatTheme.fillSubtle,
                    in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous))
            if isFocused {
                Button {
                    text = ""
                    isFocused = false
                } label: {
                    if typeSize.isAccessibilitySize {
                        Image(systemName: "xmark")
                            .font(.title3)
                            .frame(minWidth: 44, minHeight: 44)
                    } else {
                        Text("Cancel").frame(minHeight: 44)
                    }
                }
                .foregroundStyle(SideSeatTheme.textPrimary)
                .accessibilityLabel("Cancel")
                .accessibilityIdentifier("inbox-search-cancel")
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .background(SideSeatTheme.bgGrouped)
    }
}

/// Keeps native text editing, clear control, and the search-field accessibility role.
private struct InboxSearchTextField: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool

    func makeUIView(context: Context) -> UISearchTextField {
        let field = UISearchTextField()
        field.accessibilityIdentifier = "inbox-search-field"
        field.accessibilityTraits.insert(.searchField)
        field.borderStyle = .none
        field.backgroundColor = .clear
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        let searchIcon = UIImageView(image: UIImage(systemName: "magnifyingglass",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .regular)))
        searchIcon.frame = CGRect(x: 0, y: 0, width: 20, height: 20)
        searchIcon.contentMode = .center
        field.leftView = searchIcon
        field.leftViewMode = .always
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.returnKeyType = .search
        field.clearButtonMode = .whileEditing
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.textChanged), for: .editingChanged)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: UISearchTextField, context: Context) {
        context.coordinator.parent = self
        // A single short hint stays readable as the keyboard or Dynamic Type
        // changes the width. VoiceOver also announces the scope of the search.
        let purpose = AppLocalization.string("Search messages")
        let placeholder = AppLocalization.string("Search")
        if field.placeholder != placeholder {
            field.attributedPlaceholder = NSAttributedString(
                string: placeholder, attributes: [.foregroundColor: UIColor.secondaryLabel])
        }
        field.accessibilityLabel = purpose
        if field.text != text { field.text = text }
        if !isFocused && field.isFirstResponder { field.resignFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UISearchTextField, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let lineHeight = uiView.font?.lineHeight ?? UIFont.preferredFont(forTextStyle: .body).lineHeight
        return CGSize(width: width, height: max(44, ceil(lineHeight) + 16))
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: InboxSearchTextField

        init(parent: InboxSearchTextField) { self.parent = parent }

        @objc func textChanged(_ field: UISearchTextField) { parent.text = field.text ?? "" }

        func textFieldDidBeginEditing(_ textField: UITextField) { parent.isFocused = true }
        func textFieldDidEndEditing(_ textField: UITextField) { parent.isFocused = false }
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            textField.resignFirstResponder()
            return true
        }
    }
}

/// Shared geometry for normal chats and pending greetings.
private struct InboxListRowStyle: ViewModifier {
    @Environment(\.displayScale) private var displayScale
    var pinned = false
    var isFirst = false
    var isLast = false
    var inset: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .listRowSeparator(.hidden)
            .listRowBackground(
                UnevenRoundedRectangle(
                    topLeadingRadius: isFirst ? SideSeatTheme.cardRadius : 0,
                    bottomLeadingRadius: isLast ? SideSeatTheme.cardRadius : 0,
                    bottomTrailingRadius: isLast ? SideSeatTheme.cardRadius : 0,
                    topTrailingRadius: isFirst ? SideSeatTheme.cardRadius : 0,
                    style: .continuous
                )
                    .fill(pinned ? SideSeatTheme.Chat.pinnedRow : SideSeatTheme.surface)
                    .overlay(alignment: .bottom) {
                        if !isLast {
                            Rectangle()
                                .fill(SideSeatTheme.Chat.inboxSeparator)
                                .frame(height: 1 / displayScale)
                                .padding(.leading, 16 + 44 + 12)
                                .padding(.trailing, 16)
                                .accessibilityHidden(true)
                        }
                    }
                    .padding(.horizontal, inset)
            )
    }
}

private extension Date {
    static func sideSeatInboxISO8601(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}

/// One conversation destination: a first-message timeline becomes the normal chat after reply.
struct IntentionChatView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @State var opportunity: NativeMutualOpportunity
    @State private var store = MutualOpportunityStore()
    @State private var draft = ChatComposerDraft()
    @State private var focus = ChatComposerFocusController()
    @State private var lengthIssue = false
    @State private var showIntentionDetails = false

    private var request: NativeOpportunityMessageRequest? { opportunity.messageRequest }
    private var isMine: Bool { request?.isIncoming != true }
    private var canReply: Bool {
        request?.isIncoming == true && request?.status == "PENDING" && !opportunity.isUnavailable
    }
    private var isWorking: Bool { store.mutatingIDs.contains(opportunity.id) }

    var body: some View {
        Group {
            if let connectionID = opportunity.coordination?.connectionId {
                DirectChatView(connectionID: connectionID)
            } else {
                pendingConversation
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled, opportunity.coordination == nil {
                await refresh()
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
            }
        }
    }

    private var pendingConversation: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: SideSeatTheme.spaceLG) {
                    Button { showIntentionDetails = true } label: {
                        HStack(spacing: SideSeatTheme.spaceMD) {
                            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                                Label(opportunity.messageActivityTitle, systemImage: opportunity.peerActivityTopic.systemImage)
                                    .font(.subheadline.weight(.semibold))
                                Text(opportunity.messageTimeSummary).font(.footnote).foregroundStyle(.secondary)
                                Text("View intention details").font(.caption).foregroundStyle(SideSeatTheme.utilityAction)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        }
                        .padding(SideSeatTheme.spaceMD)
                        .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("intention-chat-context")

                    if let request {
                        if let date = Date.sideSeatChatISO8601(request.createdAt) {
                            Text(date.formatted(.dateTime.month().day().hour().minute().locale(AppLocalization.selectedLanguage.locale)))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                            if isMine { Spacer(minLength: 40) }
                            if !isMine {
                                InitialAvatar(name: opportunity.peer.displayName, url: opportunity.peer.avatarUrl, size: 32)
                            }
                            Text(request.body)
                                .font(.body)
                                .foregroundStyle(isMine ? SideSeatTheme.Chat.ownBubbleForeground : SideSeatTheme.textPrimary)
                                .textSelection(.enabled)
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .background(isMine ? SideSeatTheme.Chat.ownBubble : SideSeatTheme.Chat.peerBubble,
                                    in: ChatBubbleShape(isMine: isMine, connectsAbove: false, connectsBelow: false))
                                .accessibilityIdentifier("intention-chat-first-message")
                            if !isMine { Spacer(minLength: 40) }
                        }
                    }
                }
                .padding(SideSeatTheme.spaceMD)
            }
            .refreshable { await refresh() }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let issue = store.issue {
                Text(issue).font(.footnote).foregroundStyle(SideSeatTheme.danger).padding(SideSeatTheme.spaceSM)
            }
            if canReply {
                VStack(spacing: SideSeatTheme.spaceXS) {
                    Text(AppLocalization.string("Replying opens a chat with this person."))
                        .font(.footnote).foregroundStyle(.secondary)
                    if lengthIssue {
                        Text("Keep your message within 500 characters.").font(.footnote).foregroundStyle(SideSeatTheme.danger)
                    }
                    HStack(alignment: .bottom, spacing: SideSeatTheme.spaceSM) {
                        ChatComposerTextInput(draft: draft, placeholder: AppLocalization.string("Write a reply…"),
                            isBlocked: isWorking, focusController: focus) { body in
                            let reply = GreetingText(body)
                            lengthIssue = reply.exceedsLimit
                            guard reply.canSubmit, canReply, !isWorking else { return }
                            let login = session.authorizationGeneration
                            let target = opportunity
                            draft.submit(using: focus) { _, accepted in
                                guard session.authorizationGeneration == login, target.id == opportunity.id, canReply,
                                      let updated = await store.interact("REPLY", opportunity: target, body: reply.value, using: session),
                                      session.authorizationGeneration == login, target.id == opportunity.id else { return }
                                accepted()
                                focus.blur()
                                opportunity = updated
                            }
                        }
                    }
                }
                .padding(SideSeatTheme.spaceMD)
                .background(SideSeatTheme.surface)
            } else {
                Label(AppLocalization.string(isMine ? "Your message has been sent. You can continue chatting after they reply." : "This intention is no longer available."), systemImage: isMine ? "clock" : "info.circle")
                    .font(.footnote).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(SideSeatTheme.spaceMD)
                    .background(SideSeatTheme.surface)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("intention-chat-waiting")
            }
        }
        .background(SideSeatTheme.Chat.canvas)
        .sheet(isPresented: $showIntentionDetails) {
            IntentionDetailsSheet(opportunity: opportunity)
        }
        .navigationTitle(opportunity.peer.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canReply {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Ignore") {
                        Task {
                            if await store.interact("IGNORE", opportunity: opportunity, using: session) != nil { dismiss() }
                        }
                    }
                    .disabled(isWorking)
                    .accessibilityIdentifier("message-request-ignore-\(opportunity.id)")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("intention-chat")
    }

    private func refresh() async {
        guard !isWorking else { return }
        if let updated = await store.refreshConversation(opportunity, using: session),
           updated.version >= opportunity.version, updated != opportunity {
            opportunity = updated
            NotificationCenter.default.post(name: .sideSeatTogetherNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
        }
    }
}


struct IntentionDetailsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let opportunity: NativeMutualOpportunity

    var body: some View {
        NavigationStack {
            ScrollView {
                MutualOpportunityCard(opportunity: opportunity, isWorking: false,
                    onBookmark: {}, onMessage: {}, onOpenConversation: {}, showsActions: false)
                    .padding(SideSeatTheme.spaceMD)
            }
            .background(SideSeatTheme.bgGrouped)
            .navigationTitle("Intention details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction().accessibilityIdentifier("intention-details-done")
                }.ssStandaloneAction()
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("intention-details-sheet")
    }
}
