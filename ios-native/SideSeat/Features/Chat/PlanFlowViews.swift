import Combine
import SwiftUI

enum PlanNextStep: String, Sendable {
    case suggestActivity, chooseActivity, waitForActivity
    case fillAvailability, shareAvailability, chooseTime, confirm, waitForOrganizer, waitForReplies, viewPlan
    case publishPlan, shareInvitation, reviewReplies, declined, notIncluded, viewCalendar, recordOutcome

    var needsYou: Bool { [.suggestActivity, .chooseActivity, .fillAvailability, .shareAvailability, .chooseTime, .confirm, .shareInvitation, .publishPlan].contains(self) }
    var title: String {
        let key: String.LocalizationValue = switch self {
        case .suggestActivity: "Suggest an activity"
        case .chooseActivity: "Choose an activity for everyone"
        case .waitForActivity: "Waiting for the organizer to choose an activity"
        case .fillAvailability: "Fill in your free time"
        case .shareAvailability: "Invite friends to fill in"
        case .chooseTime: "Choose a time for everyone"
        case .confirm: "Does this time work for you?"
        case .waitForOrganizer: "Waiting for the organizer"
        case .waitForReplies: "Waiting for confirmations"
        case .viewPlan: "View plan"
        case .publishPlan: "Send final plan"
        case .shareInvitation: "Invite friends to confirm"
        case .reviewReplies: "Review replies and arrange the next step"
        case .declined: "You’ve replied that you can’t attend"
        case .notIncluded: "You’re not joining this plan"
        case .viewCalendar: "You’re all set"
        case .recordOutcome: "How did the activity go?"
        }
        return AppLocalization.string(key)
    }
    var action: String {
        let key: String.LocalizationValue = switch self {
        case .suggestActivity, .chooseActivity, .waitForActivity: "View activity ideas"
        case .fillAvailability: "Fill in my availability"
        case .shareAvailability: "Share with friends"
        case .chooseTime: "View timetable and choose"
        case .confirm: "View and confirm"
        case .waitForOrganizer: "View saved availability"
        case .waitForReplies: "View confirmation progress"
        case .viewPlan: "View plan"
        case .publishPlan: "Review and send"
        case .shareInvitation: "Share invitation"
        case .reviewReplies: "View confirmation progress"
        case .declined: "View my response"
        case .notIncluded: "View plan"
        case .viewCalendar: "View in Calendar"
        case .recordOutcome: "View activity feedback"
        }
        return AppLocalization.string(key)
    }
    var symbol: String {
        switch self {
        case .suggestActivity, .chooseActivity, .waitForActivity: "lightbulb"
        case .fillAvailability: "hand.tap"
        case .shareAvailability: "square.and.arrow.up"
        case .chooseTime: "calendar.badge.clock"
        case .confirm: "envelope.badge"
        case .waitForOrganizer, .waitForReplies: "hourglass"
        case .viewPlan, .viewCalendar: "calendar"
        case .publishPlan: "paperplane.fill"
        case .shareInvitation: "square.and.arrow.up"
        case .reviewReplies: "person.2.badge.gearshape"
        case .declined, .notIncluded: "person.crop.circle.badge.xmark"
        case .recordOutcome: "checkmark.bubble"
        }
    }
    /// Overview controls open a review surface; they do not execute the next step.
    var cardActionSymbol: String {
        switch self {
        case .suggestActivity, .chooseActivity, .waitForActivity: "lightbulb"
        case .fillAvailability, .waitForOrganizer: "calendar"
        case .publishPlan: "paperplane"
        case .shareAvailability, .shareInvitation: "square.and.arrow.up"
        case .chooseTime: "calendar.badge.clock"
        case .confirm: "envelope.open"
        case .waitForReplies, .reviewReplies: "person.2"
        case .viewPlan, .viewCalendar, .notIncluded: "calendar"
        case .declined: "text.bubble"
        case .recordOutcome: "checkmark.bubble"
        }
    }
}

/// The same short lifecycle appears in creation, availability and confirmation.
struct PlanJourneyProgress: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var phase: String
    var fixed = false
    private var labels: [String] { fixed ? ["Confirm together", "In your calendars"] : ["Find a time", "Confirm together", "In your calendars"] }
    private var current: Int { phase == "CONFIRMED" ? labels.count - 1 : phase == "INVITING" ? labels.count - 2 : 0 }

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
        layout {
            ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: index < current ? "checkmark.circle.fill" : "\(index + 1).circle\(index == current ? ".fill" : "")")
                        .accessibilityHidden(true)
                    Text(LocalizedStringKey(label)).fontWeight(index == current ? .semibold : .regular)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.caption)
                .foregroundStyle(index == current ? SideSeatTheme.textPrimary : SideSeatTheme.textSecondaryStrong)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plan-journey-progress")
    }
}

/// Commits use solid fills, editing utilities use soft fills, and navigation keeps its arrow.
enum PlanActionKind: Equatable { case commit, edit, utility, navigate, decline }

struct PlanActionLabel: View {
    @Environment(\.isEnabled) private var isEnabled
    let title: String
    let symbol: String
    var kind: PlanActionKind = .edit
    var isLoading = false

    private var foreground: Color {
        if !isEnabled { return SideSeatTheme.textSecondaryStrong }
        return kind == .commit ? SideSeatTheme.ProductAction.foreground
            : kind == .decline ? SideSeatTheme.danger : SideSeatTheme.textPrimary
    }

    private var fill: Color {
        switch kind {
        case .commit: isEnabled ? SideSeatTheme.ProductAction.fill : SideSeatTheme.Interaction.disabledFill
        case .edit, .utility: SideSeatTheme.fillTertiary
        case .navigate, .decline: .clear
        }
    }

    var body: some View {
        HStack(spacing: SideSeatTheme.spaceSM) {
            if isLoading {
                ProgressView().tint(foreground)
            } else {
                Image(systemName: symbol).accessibilityHidden(true)
                Text(title).fixedSize(horizontal: false, vertical: true)
                if kind == .navigate {
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.right").accessibilityHidden(true)
                }
            }
        }
        .font(.subheadline.weight(kind == .commit ? .semibold : .medium))
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .multilineTextAlignment(.center)
        .padding(.horizontal, SideSeatTheme.spaceMD).padding(.vertical, SideSeatTheme.spaceSM)
        .frame(maxWidth: .infinity, minHeight: 48)
        .foregroundStyle(foreground)
        .background(fill, in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore).accessibilityLabel(title)
    }
}

struct PlanActionButton: View {
    let title: String
    let symbol: String
    var kind: PlanActionKind = .edit
    var isLoading = false
    var accessibilityID: String? = nil
    let action: () -> Void

    var body: some View {
        Button(role: kind == .decline ? .destructive : nil, action: action) {
            PlanActionLabel(title: title, symbol: symbol, kind: kind, isLoading: isLoading)
        }
        .buttonStyle(SSPressButtonStyle()).disabled(isLoading)
        .ssAccessibilityIdentifier(accessibilityID)
    }
}

struct PlanShareActions: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let poll: NativeTimePoll
    let store: TimePollStore
    @State private var showsShare = false

    var body: some View {
        Button { showsShare = true } label: {
            Label("Share", systemImage: "square.and.arrow.up").labelStyle(.iconOnly)
        }.buttonStyle(SSActionButtonStyle(size: .icon)).accessibilityIdentifier("plan-share-open")
            .sheet(isPresented: $showsShare) { PlanShareSheet(poll: poll, store: store).dynamicTypeSize(typeSize) }
    }
}

// A covered detail screen can lose its SwiftUI task while a nested sheet
// remains interactive. Keep the plan current from the visible surface.
private struct PlanShareRefresh: ViewModifier {
    @Environment(SessionStore.self) private var session
    @Environment(\.scenePhase) private var phase
    let store: TimePollStore

    func body(content: Content) -> some View {
        content.task(id: phase) {
            guard phase == .active else { return }
            let login = PlanLogin(session)
            while !Task.isCancelled, store.poll != nil, login == PlanLogin(session) {
                await store.refreshIfDue(session: session)
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
            }
        }
    }
}

struct PlanShareSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let poll: NativeTimePoll
    let store: TimePollStore
    @State private var copied = false
    @State private var showsContacts = false
    @State private var sent = false

    var body: some View {
        ZStack {
            if let current = store.poll, current.token == poll.token { shareContent(current) }
        }
        .onChange(of: store.poll?.token, initial: true) { _, token in
            if token != poll.token { closeSharing() }
        }
        .onChange(of: PlanLogin(session)) { _, _ in closeSharing() }
        .modifier(PlanShareRefresh(store: store))
    }

    private func closeSharing() {
        showsContacts = false
        dismiss()
    }

    private func shareContent(_ poll: NativeTimePoll) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceXL) {
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                        Text(poll.title).font(.title3.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let start = poll.chosenStart, let end = poll.chosenEnd {
                            Text(unifiedPlanTimeLabel(start: start, end: end, timeZone: poll.timeZone))
                                .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("plan-share-summary")

                    if PlanContactSnapshot(poll) != nil {
                        SSManagementRow(
                            title: AppLocalization.string(sent ? "Sent · invite more" : "App friends"),
                            subtitle: AppLocalization.string("Choose contacts and send a plan card."),
                            systemImage: "person.crop.circle.badge.plus", showDivider: false,
                            accessibilityID: "plan-invite-contacts"
                        ) { showsContacts = true }
                        .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
                    }

                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                        Text("For friends without the App")
                            .font(.footnote).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                            .fixedSize(horizontal: false, vertical: true)
                        let layout = typeSize.isAccessibilitySize
                            ? AnyLayout(VStackLayout(spacing: SideSeatTheme.spaceSM))
                            : AnyLayout(HStackLayout(alignment: .top, spacing: SideSeatTheme.spaceSM))
                        layout {
                            ShareLink(item: poll.shareUrl) {
                                shareLabel("Share web link", symbol: "square.and.arrow.up")
                            }.accessibilityIdentifier("plan-share-primary")
                            Button {
                                guard let current = store.poll, current.token == poll.token else { return }
                                UIPasteboard.general.url = current.shareUrl; copied = true
                            } label: {
                                shareLabel(copied ? "Link copied" : "Copy link", symbol: copied ? "checkmark" : "doc.on.doc")
                            }
                            .accessibilityLabel(Text(copied ? "Link copied" : "Copy link"))
                            .accessibilityIdentifier("plan-copy-link")
                        }
                        .buttonStyle(SSActionButtonStyle())
                    }
                }
                .padding(SideSeatTheme.spaceLG)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(SideSeatTheme.bgGrouped)
            .navigationTitle("Share plan").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction() }.ssStandaloneAction() }
            .sheet(isPresented: $showsContacts) {
                if let current = store.poll, current.token == poll.token {
                    PlanContactInviteSheet(poll: current, store: store) {
                        sent = true
                    }.dynamicTypeSize(typeSize)
                }
            }
        }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(SideSeatTheme.bgGrouped)
        .presentationCornerRadius(SideSeatTheme.cardRadius)
        .dynamicTypeSize(typeSize)
    }

    private func shareLabel(_ title: String, symbol: String) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(HStackLayout(spacing: SideSeatTheme.spaceSM))
            : AnyLayout(VStackLayout(spacing: SideSeatTheme.spaceSM))
        return layout {
            Image(systemName: symbol).font(.title3).accessibilityHidden(true)
            Text(LocalizedStringKey(title))
        }
        .frame(maxWidth: .infinity, minHeight: 52)
        .accessibilityElement(children: .combine)
    }
}

struct PlanContactSelection {
    // Bind both identifiers. Reordering the list or replacing a row may
    // remove a recipient, but must never redirect a selection to another peer.
    private var selected: [String: String] = [:]

    static func label(for contact: NativeContactRow) -> String {
        "\(contact.displayName) · @\(contact.peer.username)"
    }

    static func results(in contacts: [NativeContactRow], query: String) -> [NativeContactRow] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return contacts.filter { term.isEmpty || label(for: $0).localizedCaseInsensitiveContains(term) }
    }

    func recipients(in contacts: [NativeContactRow], excluding sentTo: Set<String>) -> [NativeContactRow] {
        contacts.filter { contains($0) && !sentTo.contains($0.peer.id) }
    }

    func contains(_ contact: NativeContactRow) -> Bool { selected[contact.connectionId] == contact.peer.id }

    mutating func remove(_ contact: NativeContactRow) {
        if contains(contact) { selected[contact.connectionId] = nil }
    }

    @discardableResult
    mutating func reconcile(in contacts: [NativeContactRow], excluding sentTo: Set<String>) -> Bool {
        let valid = Set(recipients(in: contacts, excluding: sentTo).map(\.connectionId))
        guard valid.count != selected.count else { return false }
        selected = selected.filter { valid.contains($0.key) }
        return true
    }

    mutating func toggle(_ contact: NativeContactRow, excluding sentTo: Set<String>) {
        selected = selected.filter { !sentTo.contains($0.value) }
        if contains(contact) { remove(contact) }
        else if selected.count < 19 && !sentTo.contains(contact.peer.id) {
            selected[contact.connectionId] = contact.peer.id
        }
    }

    // A visible subset may be used for display, never to silently shrink a send.
    func completeBatch(in contacts: [NativeContactRow], excluding sentTo: Set<String>, directoryReady: Bool) -> [NativeContactRow]? {
        guard directoryReady, !selected.isEmpty else { return nil }
        let batch = recipients(in: contacts, excluding: sentTo)
        guard batch.count == selected.count, Set(batch.map(\.connectionId)).count == selected.count else { return nil }
        return batch
    }

    func request(in contacts: [NativeContactRow], excluding sentTo: Set<String>, version: Int) -> SharePlanContactsRequest? {
        guard let batch = completeBatch(in: contacts, excluding: sentTo, directoryReady: true) else { return nil }
        return SharePlanContactsRequest(recipients: batch, version: version)
    }
}

struct PlanContactInviteSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    let poll: NativeTimePoll
    let store: TimePollStore
    let onSent: () -> Void
    @State private var contacts = ContactsStore()
    @State private var search = ""
    @State private var selection = PlanContactSelection()
    @State private var sending = false
    @State private var issue: String?
    @State private var login: PlanLogin?
    @State private var reviewedPlan: PlanContactSnapshot?

    private var currentPlan: PlanContactSnapshot? { PlanContactSnapshot(store.poll) }
    private var canReview: Bool { reviewedPlan != nil && reviewedPlan == currentPlan && login == PlanLogin(session) }
    private var directoryReady: Bool { contacts.hasLoaded && !contacts.isLoading && contacts.issue == nil }
    private var sentTo: Set<String> { Set(store.poll?.sharedWithUserIds ?? []) }
    private var filtered: [NativeContactRow] {
        PlanContactSelection.results(in: contacts.contacts, query: search)
    }
    private var selected: [NativeContactRow] {
        selection.recipients(in: contacts.contacts, excluding: sentTo)
    }
    private var batch: [NativeContactRow]? {
        selection.completeBatch(in: contacts.contacts, excluding: sentTo, directoryReady: directoryReady && canReview)
    }

    var body: some View {
        NavigationStack {
            contactContent
                .searchable(text: $search, prompt: "Search contacts")
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if canReview && directoryReady { sendBar }
                }
                .navigationTitle("Invite contacts")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", systemImage: "xmark") { dismiss() }
                            .ssToolbarAction().disabled(sending)
                    }.ssStandaloneAction()
                }
        }
        .interactiveDismissDisabled(sending)
        .modifier(PlanShareRefresh(store: store))
        .task {
            guard login == nil else { return }
            login = PlanLogin(session)
            reviewedPlan = PlanContactSnapshot(poll)
            guard canReview else { return }
            await contacts.load(using: session)
        }
        .onChange(of: PlanLogin(session)) { _, _ in dismiss() }
        .onChange(of: store.poll?.token, initial: true) { _, token in
            if token != poll.token { dismiss() }
        }
        .onChange(of: currentPlan) { _, _ in checkPlan() }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { _ in checkPlan() }
        .onChange(of: sentTo) { _, _ in reconcileSelection() }
        .onChange(of: contacts.contacts) { _, _ in reconcileSelection() }
    }

    private func checkPlan() {
        guard let reviewedPlan, reviewedPlan != currentPlan else { return }
        self.reviewedPlan = nil
        selection = PlanContactSelection()
    }

    private func reconcileSelection() {
        if selection.reconcile(in: contacts.contacts, excluding: sentTo) {
            selection = PlanContactSelection()
            issue = AppLocalization.string("Your contacts or recipients changed. Review your selection before sending.")
        }
    }

    @ViewBuilder private var contactContent: some View {
        if login != PlanLogin(session) {
            ProgressView("Loading contacts")
        } else if !canReview {
            ContentUnavailableView("This plan changed. Reopen it before inviting contacts.", systemImage: "calendar.badge.exclamationmark")
                .accessibilityIdentifier("plan-contact-changed")
        } else if contacts.isLoading || !contacts.hasLoaded {
            ProgressView("Loading contacts")
        } else if let error = contacts.issue {
            ContentUnavailableView {
                Label("Couldn't load contacts", systemImage: "wifi.exclamationmark")
            } description: { Text(error) } actions: {
                Button("Retry") { Task { await contacts.load(using: session) } }
            }
        } else if contacts.contacts.isEmpty {
            ContentUnavailableView("No contacts yet", systemImage: "person.crop.circle.badge.plus",
                description: Text("Add friends to your contacts to invite them in the App. Use a web link for friends without the App."))
        } else {
            contactList
        }
    }

    private var contactList: some View {
        List {
            if !selected.isEmpty {
                Section("Selected recipients") {
                    ForEach(selected) { contact in removeButton(for: contact) }
                }
            }
            Section {
                ForEach(filtered) { contact in contactButton(for: contact) }
                if filtered.isEmpty { Text("No matching contacts").foregroundStyle(.secondary) }
            } header: { Text(poll.title) } footer: {
                Text(LocalizedStringKey(poll.planningPhase == "COLLECTING"
                    ? poll.hasFixedTime ? "Friends receive a plan card and suggest activities for the set time." : "Friends receive a plan card and fill their availability in the App."
                    : "Friends receive a plan card and decide whether to attend."))
            }
        }
    }

    private func removeButton(for contact: NativeContactRow) -> some View {
        Button {
            selection.remove(contact)
            issue = nil
        } label: {
            Label(PlanContactSelection.label(for: contact), systemImage: "minus.circle")
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityHint("Remove recipient")
        .accessibilityIdentifier("remove-recipient-\(contact.peer.id)")
        .disabled(sending)
    }

    private func contactButton(for contact: NativeContactRow) -> some View {
        let alreadySent = sentTo.contains(contact.peer.id)
        let chosen = selection.contains(contact)
        let value = AppLocalization.string(alreadySent ? "Already sent" : chosen ? "Selected" : "Not selected")
        return Button {
            selection.toggle(contact, excluding: sentTo)
            issue = nil
        } label: {
            HStack(spacing: SideSeatTheme.spaceSM) {
                InitialAvatar(name: contact.displayName, url: contact.peer.avatarUrl, size: 40)
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                    Text(contact.displayName).foregroundStyle(SideSeatTheme.textPrimary)
                    Text(verbatim: "@\(contact.peer.username)").font(.caption).foregroundStyle(.secondary)
                    if alreadySent { Text("Already sent").font(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
                Image(systemName: alreadySent || chosen ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(alreadySent ? SideSeatTheme.textSecondaryStrong : SideSeatTheme.utilityAction)
            }.padding(.vertical, SideSeatTheme.spaceXS)
        }
        .disabled(sending || alreadySent || (selected.count >= 19 && !chosen))
        .accessibilityIdentifier("plan-contact-\(contact.peer.id)")
        .accessibilityValue(value)
    }

    private var sendBar: some View {
        let count = selected.count
        let title: String
        switch count {
        case 0: title = AppLocalization.string("Send plan")
        case 1: title = AppLocalization.string("Send plan to 1 contact")
        default: title = String(format: AppLocalization.string("Send plan to %d contacts"), count)
        }
        return VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            if count >= 19 {
                Text("To choose someone else, remove one of the 19 selected contacts.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if let issue {
                Text(issue).font(.footnote).foregroundStyle(SideSeatTheme.danger)
                    .accessibilityIdentifier("plan-contact-error")
            }
            PlanActionButton(title: title, symbol: "paperplane.fill", kind: .commit, isLoading: sending,
                             accessibilityID: "plan-contact-send", action: sendSelected)
                .disabled(batch == nil || sending || !store.canMutate)
        }
        .padding(SideSeatTheme.spaceMD).background(SideSeatTheme.surface)
        .overlay(alignment: .top) { Divider() }
    }

    private func sendSelected() {
        guard let login, !sending, store.canMutate, let recipients = batch,
              let shown = store.poll, reviewedPlan == PlanContactSnapshot(shown) else { return }
        sending = true
        issue = nil
        Task { await send(recipients, from: shown, login: login) }
    }

    private func send(_ recipients: [NativeContactRow], from shown: NativeTimePoll, login: PlanLogin) async {
        defer { if login == PlanLogin(session) { sending = false } }
        do {
            try await store.shareContacts(recipients, from: shown, login: login, session: session)
            guard login == PlanLogin(session) else { return }
            onSent()
            dismiss()
        } catch {
            guard login == PlanLogin(session), !(error is CancellationError) else { return }
            issue = AppLocalization.string(String.LocalizationValue(error.localizedDescription))
            if (error as? APIClientError)?.statusCode == 404 {
                selection = PlanContactSelection()
                await store.load(session: session)
                guard login == PlanLogin(session), canReview else { return }
                await contacts.load(using: session)
            } else if (error as? APIClientError)?.statusCode == 409 || error is TimePollStore.ContactShareError {
                await store.load(session: session)
            }
        }
    }
}

struct SharedPlanChatCard: View {
    @Environment(SessionStore.self) private var session
    @Environment(DeepLinkRouter.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    let token: String
    let title: String
    @State private var store: TimePollStore

    init(token: String, title: String) {
        self.token = token; self.title = title
        _store = State(initialValue: TimePollStore(token: token))
    }

    var body: some View {
        Button { router.handleAppRoute(.timePoll(token: token)) } label: {
            SSFlowCard(contentPadding: 0, contentSpacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    SSActivityHeaderBand(topic: .study, verticalPadding: SideSeatTheme.spaceSM) {
                        Text(store.poll?.title ?? title).font(.headline)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                        if let poll = store.poll {
                            if let start = poll.chosenStart, let end = poll.chosenEnd {
                                Text(unifiedPlanTimeLabel(start: start, end: end, timeZone: poll.timeZone))
                                    .font(.subheadline).fixedSize(horizontal: false, vertical: true)
                            }
                            Text(poll.presentation(at: Date()).cardStatusTitle)
                                .font(.caption).foregroundStyle(.secondary)
                            Label(AppLocalization.string(poll.planningPhase == "COLLECTING" && poll.hasFixedTime ? "View activity ideas" : poll.presentation(at: Date()).nextStep == .fillAvailability ? "Fill my availability"
                                  : poll.presentation(at: Date()).nextStep == .confirm ? "View invitation" : "View plan"), systemImage: "arrow.right")
                                .font(.subheadline.weight(.semibold))
                        } else {
                            Label("View plan", systemImage: "calendar.badge.clock").font(.subheadline.weight(.semibold))
                        }
                    }.padding(SideSeatTheme.spaceMD)
                }
            }
        }.buttonStyle(SSPressButtonStyle())
            .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : 320, alignment: .leading)
            .accessibilityIdentifier("shared-plan-card-\(token)")
            .task { await store.load(session: session) }
            .onReceive(NotificationCenter.default.publisher(for: .sideSeatPlansNeedsRefresh)) { _ in
                Task { await store.load(session: session) }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                Task { await store.load(session: session) }
            }
    }
}

/// A flat identity header keeps the timetable as the dominant detail surface.
struct PlanDetailHeading: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let poll: NativeTimePoll
    let store: TimePollStore
    var showsSharing = true
    var showsStatus = true
    var statusIdentifier = "plan-display-status"
    var editTitle: (() -> Void)? = nil
    var editLocation: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
            HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                Group {
                    if let editTitle {
                        HStack(alignment: .firstTextBaseline, spacing: SideSeatTheme.spaceXS) {
                            title.accessibilityAction(named: Text("Edit"), editTitle)
                            Image(systemName: "pencil").font(.system(size: 12))
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong.opacity(0.6)).accessibilityHidden(true)
                        }.contentShape(Rectangle()).onTapGesture(perform: editTitle)
                    } else { title }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if showsSharing { PlanShareActions(poll: poll, store: store).fixedSize() }
            }
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceXS))
                : AnyLayout(HStackLayout(alignment: .center, spacing: SideSeatTheme.spaceSM))
            layout {
                if showsStatus { status.fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true) }
                metadata.frame(maxWidth: .infinity, alignment: .leading)
            }.font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private var title: some View {
        Text(poll.title).font(.title2.weight(.semibold))
            .fixedSize(horizontal: false, vertical: true)
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityIdentifier("time-poll-detail-title")
    }

    private var status: some View {
        let presentation = poll.presentation(at: Date())
        return PlanStatusBadge(status: presentation.status,
            needsYou: presentation.nextStep.needsYou, identifier: statusIdentifier,
            titleOverride: poll.planningPhase == "INVITING"
                ? (presentation.viewerHasConfirmed && presentation.nextStep == .waitForReplies
                    ? AppLocalization.string("Waiting for the organizer to send") : presentation.cardStatusTitle)
                : nil)
    }

    @ViewBuilder private var metadata: some View {
        if let editLocation {
            HStack(alignment: .firstTextBaseline, spacing: SideSeatTheme.spaceXS) {
                location.accessibilityAction(named: Text("Edit"), editLocation)
                Image(systemName: "pencil").font(.system(size: 12))
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong.opacity(0.6)).accessibilityHidden(true)
            }.contentShape(Rectangle()).onTapGesture(perform: editLocation)
        } else if let value = poll.location, !value.isEmpty {
            Label(value, systemImage: "mappin.and.ellipse").fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("plan-detail-location")
        }
    }

    private var location: some View {
        Label(poll.location?.isEmpty == false ? poll.location! : AppLocalization.string("Location (optional)"), systemImage: "mappin.and.ellipse")
            .fixedSize(horizontal: false, vertical: true).frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle()).accessibilityIdentifier("plan-detail-location")
    }
}


/// Shared display only: each caller retains its existing navigation and mutation actions.
struct PlanStatusBadge: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let status: PlanDisplayStatus
    var needsYou = false
    var identifier: String = "plan-display-status"
    var titleOverride: String? = nil

    private var foreground: Color {
        if status == .confirmed || status == .inProgress { return SideSeatTheme.statusSuccessText }
        if needsYou { return SideSeatTheme.statusWarningText }
        return SideSeatTheme.textSecondaryStrong
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                // In a narrow chat bubble the icon would split words such as “ausstehend”.
                Text(titleOverride ?? status.title)
            } else {
                Label(titleOverride ?? status.title, systemImage: status.symbol)
            }
        }
            .font(.caption.weight(.semibold)).foregroundStyle(foreground)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, SideSeatTheme.spaceSM)
            .padding(.vertical, SideSeatTheme.spaceXS)
            .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? .infinity : nil, alignment: .leading)
            .background(foreground.opacity(0.08), in: RoundedRectangle(cornerRadius: dynamicTypeSize.isAccessibilitySize ? 10 : 24))
            .accessibilityIdentifier(identifier)
    }
}

struct PlanNextStepSummary: View {
    let presentation: PlanPresentation
    var showsDetail = true

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(presentation.nextStep.title).font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("plan-next-step")
            if showsDetail {
                Text(presentation.detail).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PlanOpenActionLabel: View {
    let step: PlanNextStep
    var body: some View {
        HStack {
            Text(step.action).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Image(systemName: "arrow.right").accessibilityHidden(true)
        }
        .foregroundStyle(step.needsYou ? SideSeatTheme.ProductAction.foreground : SideSeatTheme.textPrimary)
        .padding(.horizontal, step.needsYou ? 12 : 0).frame(minHeight: 46)
        .background(step.needsYou ? SideSeatTheme.ProductAction.fill : Color.clear,
                    in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
    }
}

/// Shared card anatomy only; callers own navigation and all plan mutations.
struct PlanCardHeading: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let presentation: PlanPresentation
    var context: String? = nil
    var titleIdentifier: String? = nil
    var statusIdentifier = "plan-display-status"

    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceXS))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: SideSeatTheme.spaceSM))
            layout {
                PlanStatusBadge(status: presentation.status, needsYou: presentation.nextStep.needsYou,
                                identifier: statusIdentifier)
                if let context {
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 4) }
                    Text(context).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let titleIdentifier {
                titleText.accessibilityIdentifier(titleIdentifier)
            } else { titleText }
        }
    }

    private var titleText: some View {
        Text(title).font(.title3.weight(.semibold)).foregroundStyle(SideSeatTheme.textPrimary)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PlanCardSchedule: View {
    let start: Date
    let end: Date
    var timeZone: String = TimeZone.current.identifier
    var location: String? = nil
    var relative: String? = nil
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            if compact {
                Text(dateText + " · " + clockText).font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
                Text(timeZone).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
            } else { HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                Image(systemName: "calendar").font(.subheadline)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong).padding(.top, 2).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                    Text(dateText).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    Text(clockText).font(.title3.weight(.semibold).monospacedDigit())
                        .fixedSize(horizontal: false, vertical: true)
                    if let relative {
                        Text(relative).font(.caption.weight(.medium)).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    }
                    Text(timeZone).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                }.frame(maxWidth: .infinity, alignment: .leading)
            } }
            if let location = location?.trimmingCharacters(in: .whitespacesAndNewlines), !location.isEmpty {
                Label(location, systemImage: "mappin.and.ellipse").font(.subheadline)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong).fixedSize(horizontal: false, vertical: true)
            }
        }.foregroundStyle(SideSeatTheme.textPrimary)
    }

    private func formatter(_ template: String) -> DateFormatter {
        let format = DateFormatter()
        format.locale = AppLocalization.selectedLanguage.locale
        format.timeZone = TimeZone(identifier: timeZone) ?? .current
        format.setLocalizedDateFormatFromTemplate(template)
        return format
    }
    private var dateText: String {
        let format = formatter("yMMMdEEE")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = format.timeZone
        let first = format.string(from: start)
        return calendar.isDate(start, inSameDayAs: end) ? first : first + " – " + format.string(from: end)
    }
    private var clockText: String {
        let format = formatter("jmm")
        return WallClock.label(start, using: format) + " – " + WallClock.label(end, using: format)
    }
}

struct PlanCardProgress: View {
    let title: String
    var confirmed: Int? = nil
    var target: Int? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            Label(title, systemImage: "person.2")
                .font(.caption.weight(.medium)).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)
            if let confirmed, let target, target > 0 {
                ProgressView(value: Double(min(confirmed, target)), total: Double(target))
                    .tint(SideSeatTheme.utilityAction).accessibilityHidden(true)
            }
        }
    }
}

struct PlanCardActionFooter: View {
    let presentation: PlanPresentation

    private var step: PlanNextStep { presentation.nextStep == .viewCalendar ? .viewPlan : presentation.nextStep }
    var body: some View {
        HStack(alignment: .center, spacing: SideSeatTheme.spaceMD) {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                if presentation.nextStep.title != step.action {
                    Text(presentation.nextStep.title).font(.caption)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("plan-next-step")
                }
                Text(step.action).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "arrow.right").font(.subheadline.weight(.semibold)).accessibilityHidden(true)
        }
        .foregroundStyle(step.needsYou ? SideSeatTheme.ProductAction.foreground : SideSeatTheme.textPrimary)
        .padding(SideSeatTheme.spaceMD).frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .background(step.needsYou ? SideSeatTheme.ProductAction.fill : SideSeatTheme.bgGrouped,
                    in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius))
    }
}
