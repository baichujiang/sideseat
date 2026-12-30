import Observation
import SwiftUI
import UIKit

private struct CalendarCategoryEditorDestination: Identifiable, Hashable {
    let id = UUID()
    let category: NativeCalendarCategory?
}

private enum CalendarConnectionNoticeStyle {
    case confirmation
    case failure
    case neutral
}

struct CalendarCategoryListView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionStore.self) private var session
    @State private var store = CalendarCategoryStore()
    @State private var editor: CalendarCategoryEditorDestination?

    private let onChanged: @MainActor () async -> Void

    init(onChanged: @escaping @MainActor () async -> Void) {
        self.onChanged = onChanged
    }

    var body: some View {
        NavigationStack {
            List {
                if let issue = store.issue, store.categories.isEmpty {
                    ContentUnavailableView {
                        Label("Could not load calendars", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text(issue)
                    } actions: {
                        Button("Try again") { Task { await store.load(using: session) } }
                    }
                    .ssListPageStateRow()
                } else if (!store.hasLoaded || store.isLoading), store.categories.isEmpty {
                    SSLoadingState("Loading calendars")
                        .frame(maxWidth: .infinity)
                        .ssListPageStateRow()
                } else {
                    categorySection("My calendars", categories: store.categories)
                }

                if let issue = store.issue, !store.categories.isEmpty {
                    Section {
                        Label(issue, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(SideSeatTheme.danger)
                    }
                }
            }
            .navigationTitle("Calendar categories")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        editor = CalendarCategoryEditorDestination(category: nil)
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("New calendar")
                    .accessibilityIdentifier("calendar-add")
                }
            }
            .refreshable { await store.load(using: session) }
            .task {
                if store.categories.isEmpty {
                    await store.load(using: session)
                }
            }
            .navigationDestination(item: $editor) { destination in
                CalendarCategoryEditorView(
                    category: destination.category,
                    store: store,
                    onSaved: onChanged
                )
            }
            .accessibilityIdentifier("calendar-list")
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func categorySection(_ title: LocalizedStringKey, categories: [NativeCalendarCategory])
        -> some View
    {
        if !categories.isEmpty {
            Section(title) {
                ForEach(categories) { category in
                    Button {
                        editor = CalendarCategoryEditorDestination(category: category)
                    } label: {
                        CalendarCategoryRow(category: category)
                    }
                    .buttonStyle(SSPressButtonStyle())
                    .accessibilityIdentifier("calendar-row-\(category.id)")
                }
            }
        }
    }

}

struct CalendarConnectionView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(SessionStore.self) private var session

    @State private var connectionStore = CalendarConnectionStore()
    @State private var connectionTask: Task<Void, Never>?
    @State private var presentation = UUID()
    #if DEBUG
    @State private var testClipboard: URL?
    #endif
    @State private var transferStore = CalendarTransferStore()
    @State private var pendingRevocation: NativeCalendarSubscriptionConnection?
    @State private var isShowingImporter = false
    @State private var fileLogin: CalendarTransferStore.Recovery?
    @State private var importConfirmation: CalendarTransferStore.MissingImport?
    @State private var fileTask: Task<Void, Never>?
    @State private var isShowingExportYearSheet = false
    @State private var isShowingExporter = false
    @State private var selectedExportYear = CalendarExportYearOptions.currentYear()
    @State private var pendingExportYear: Int?
    @State private var exportDocument: CalendarICSFileDocument?
    @State private var exportFilename = "sideseat-schedule"
    @State private var connectionNotice: String?
    @State private var connectionNoticeStyle = CalendarConnectionNoticeStyle.neutral

    private let onChanged: @MainActor () async -> Void

    init(onChanged: @escaping @MainActor () async -> Void) {
        self.onChanged = onChanged
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: SideSeatTheme.spaceXL) {
                    appleCalendarCard

                    if connectionStore.isLoading, connectionStore.connections.isEmpty {
                        loadingConnectionsCard
                    } else if !connectionStore.connections.isEmpty {
                        activeConnectionsSection
                    }

                    calendarFilesSection

                    if let issue = connectionStore.listIssue {
                        Label(issue, systemImage: "exclamationmark.triangle.fill")
                            .accessibilityIdentifier("calendar-connection-issue")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(SideSeatTheme.danger)
                            .padding(.horizontal, SideSeatTheme.spaceXS)
                    }

                    securityNote
                }
                .padding(.horizontal, SideSeatTheme.screenHorizontal)
                .padding(.top, SideSeatTheme.spaceMD)
                .padding(.bottom, SideSeatTheme.spaceXXL)
            }
            .accessibilityIdentifier("calendar-connections")
            .background(SideSeatTheme.bgGrouped)
            .navigationTitle("Calendar connections")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
            }
            .task { await connectionStore.load(using: session) }
            .refreshable { await connectionStore.load(using: session) }
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, !connectionStore.isMutating, connectionStore.isCurrent(session) else { return }
                Task { await connectionStore.load(using: session) }
            }
            .onDisappear {
                fileTask?.cancel()
                cancelConnectionAction()
            }
            .onChange(of: session.authorizationGeneration) { _, _ in
                cancelConnectionAction()
                connectionStore.invalidate()
                pendingRevocation = nil
                connectionNotice = nil
                dismiss()
                fileTask?.cancel()
                fileLogin = nil
                importConfirmation = nil
                pendingExportYear = nil
                exportDocument = nil
                isShowingImporter = false
                isShowingExportYearSheet = false
                isShowingExporter = false
                transferStore.clearMessage()
            }
            .fileImporter(
                isPresented: $isShowingImporter,
                allowedContentTypes: [.sideSeatICalendar],
                allowsMultipleSelection: false
            ) { result in
                importSelection(result)
            }
            .sheet(
                isPresented: $isShowingExportYearSheet,
                onDismiss: beginPendingExport
            ) {
                CalendarExportYearSheet(
                    selectedYear: $selectedExportYear
                ) { year in
                    pendingExportYear = year
                    isShowingExportYearSheet = false
                }
            }
            .fileExporter(
                isPresented: $isShowingExporter,
                document: exportDocument,
                contentType: .sideSeatICalendar,
                defaultFilename: exportFilename
            ) { result in
                defer { exportDocument = nil }
                guard fileLogin === session.calendarImportRecovery else { return }
                if case .success = result {
                    transferStore.reportExportSaved()
                } else if case .failure(let error) = result {
                    transferStore.reportFileError(error)
                }
            }
            .ssActionPrompt(
                isPresented: transferMessageBinding,
                title: AppLocalization.string("Calendar transfer"),
                message: transferStore.message,
                systemImage: "arrow.up.arrow.down.circle.fill",
                dismissOnTapOutside: true,
                onDismiss: { transferStore.clearMessage() },
                accessibilityIdentifier: "calendar-transfer-prompt"
            ) {
                transferActions
            }
            .ssActionPrompt(
                isPresented: revocationBinding,
                title: AppLocalization.string("Revoke calendar connection?"),
                message: revocationNotice,
                systemImage: "link",
                dismissOnTapOutside: true,
                onDismiss: { pendingRevocation = nil },
                accessibilityIdentifier: "calendar-connection-revoke-prompt"
            ) {
                [
                    SSActionPromptAction(
                        id: "calendar-connection-revoke-cancel",
                        title: AppLocalization.string("Cancel"),
                        role: .cancel
                    ) { pendingRevocation = nil },
                    SSActionPromptAction(
                        id: "calendar-connection-revoke-confirm",
                        title: AppLocalization.string("Revoke"),
                        role: .destructive
                    ) { [connection = pendingRevocation, ticket = presentation] in
                        guard let connection, presentation == ticket else { return }
                        pendingRevocation = nil
                        revokeConnection(connection)
                    },
                ]
            }
            .ssActionPrompt(
                isPresented: noticeBinding,
                title: AppLocalization.string("Calendar connection"),
                message: connectionNotice,
                systemImage: connectionNoticeSystemImage,
                tint: connectionNoticeTint,
                dismissOnTapOutside: true,
                onDismiss: { connectionNotice = nil },
                accessibilityIdentifier: "calendar-connection-notice"
            ) {
                [
                    SSActionPromptAction(
                        id: "calendar-connection-notice-ok",
                        title: AppLocalization.string("OK"),
                        role: .cancel
                    ) { connectionNotice = nil }
                ]
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private var transferActions: [SSActionPromptAction] {
        guard let missing = transferStore.missingImport else {
            return [SSActionPromptAction(id: "calendar-transfer-ok", title: AppLocalization.string("OK"), role: .cancel) {}]
        }
        return [
            SSActionPromptAction(id: "calendar-import-cancel", title: AppLocalization.string("Cancel"), role: .cancel) {},
            SSActionPromptAction(id: "calendar-import-again", title: AppLocalization.string("Choose file to import again"),
                                 role: .destructive) {
                guard missing.login === session.calendarImportRecovery else { return }
                fileLogin = missing.login
                importConfirmation = missing
                isShowingImporter = true
            },
        ]
    }

    private var transferMessageBinding: Binding<Bool> {
        Binding(
            get: { transferStore.message != nil },
            set: { if !$0 { transferStore.clearMessage() } }
        )
    }

    private var revocationNotice: String {
        let warning = AppLocalization.string("Apple Calendar will stop receiving updates from this private link.")
        guard let connection = pendingRevocation else { return warning }
        return connection.displayLabel(in: connectionStore.connections) + "\n"
            + creationDate(connection) + "\n\n" + warning
    }

    private func creationDate(_ connection: NativeCalendarSubscriptionConnection) -> String {
        guard let date = Date.sideSeatChatISO8601(connection.createdAt) else { return connection.createdAt }
        return String(format: AppLocalization.string("Created %@"), date.formatted(date: .abbreviated, time: .standard))
    }

    private var revocationBinding: Binding<Bool> {
        Binding(
            get: { pendingRevocation != nil },
            set: { if !$0 { pendingRevocation = nil } }
        )
    }

    private var noticeBinding: Binding<Bool> {
        Binding(
            get: { connectionNotice != nil },
            set: { if !$0 { connectionNotice = nil } }
        )
    }

    private var connectionTint: Color {
        SideSeatTheme.HubTint.privacySchedule
    }

    private var appleCalendarCard: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
            appleCalendarHeader

            Text("View SideSeat events in Apple Calendar. Apple refreshes updates periodically.")
                .font(.subheadline)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)

            if connectionStore.atLimit {
                Text("You have 5 active links. Revoke one before adding another.")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .accessibilityIdentifier("calendar-connection-limit")
            }
            SSPrimaryButton(
                title: AppLocalization.string(
                    connectionStore.hasPendingCreation ? "Check status"
                        : connectionStore.connections.isEmpty ? "Add to Apple Calendar" : "Add another Apple Calendar"
                ),
                isLoading: connectionStore.isMutating && connectionStore.hasPendingCreation,
                fill: .product,
                accessibilityID: "calendar-connection-add-apple"
            ) {
                startConnection()
            }
            .disabled(connectionStore.isMutating || (connectionStore.atLimit && !connectionStore.hasPendingCreation))

            if let key = connectionStore.missingCreationKey {
                Button("I checked my connections. Create link") { startConnection(confirming: key) }
                    .buttonStyle(.bordered)
                    .disabled(connectionStore.isMutating || connectionStore.atLimit)
                    .accessibilityIdentifier("calendar-connection-confirm-create")
            }

            if let url = connectionStore.latestSubscriptionURL {
                Divider()
                if connectionStore.connections.count > 1, let latest = connectionStore.copyableConnection {
                    Text(latest.displayLabel(in: connectionStore.connections) + " · " + creationDate(latest))
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                }
                Button {
                    copyConnection(url)
                } label: {
                    Label("Copy private subscription link", systemImage: "doc.on.doc")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(SSPressButtonStyle())
                .disabled(connectionStore.isMutating || connectionStore.isLoading)
                .accessibilityIdentifier("calendar-connection-copy-link")
            }
        }
        .padding(SideSeatTheme.spaceLG)
        .calendarConnectionCard()
    }

    private var appleCalendarHeader: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceSM))
            : AnyLayout(HStackLayout(spacing: SideSeatTheme.spaceMD))
        return layout {
            if !dynamicTypeSize.isAccessibilitySize { appleCalendarIcon }
            Text("Apple Calendar")
                .font(.headline)
                .foregroundStyle(SideSeatTheme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("calendar-connection-title")
            if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: SideSeatTheme.spaceSM) }
            readOnlyBadge
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var appleCalendarIcon: some View {
        ZStack {
            RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous)
                .fill(connectionTint.opacity(0.14))
            Image(systemName: "apple.logo")
                .font(.title3.weight(.semibold))
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(connectionTint)
        }
        .frame(width: 48, height: 48)
        .accessibilityHidden(true)
    }

    private var readOnlyBadge: some View {
        Text("Read-only")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(SideSeatTheme.textPrimary)
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(connectionTint.opacity(0.18), in: Capsule())
            .fixedSize(horizontal: false, vertical: true)
    }

    private var loadingConnectionsCard: some View {
        HStack(spacing: SideSeatTheme.spaceMD) {
            ProgressView()
            Text("Loading connections")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            Spacer()
        }
        .padding(SideSeatTheme.spaceLG)
        .frame(minHeight: 64)
        .calendarConnectionCard()
    }

    private var activeConnectionsSection: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            calendarConnectionSectionHeader(
                "Active connections",
                trailing: "\(connectionStore.connections.count)"
            )

            VStack(spacing: 0) {
                ForEach(Array(connectionStore.connections.enumerated()), id: \.element.id) { index, connection in
                    connectionRow(connection)
                    if index < connectionStore.connections.count - 1 {
                        Divider()
                            .padding(.leading, 64)
                    }
                }
            }
            .calendarConnectionCard()
        }
    }

    private var calendarFilesSection: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            calendarConnectionSectionHeader("Calendar files")
            if let operation = transferStore.operation {
                ProgressView(operation == .importing
                    ? AppLocalization.string("Importing calendar…")
                    : AppLocalization.string("Preparing calendar file…"))
                    .accessibilityIdentifier("calendar-transfer-progress")
            }

            VStack(spacing: 0) {
                calendarFileAction(
                    title: "Import iCalendar",
                    systemImage: "square.and.arrow.down",
                    accessibilityIdentifier: "calendar-import"
                ) {
                    fileLogin = session.calendarImportRecovery
                    importConfirmation = nil
                    isShowingImporter = true
                }

                Divider()
                    .padding(.leading, 64)

                calendarFileAction(
                    title: "Export iCalendar",
                    systemImage: "square.and.arrow.up",
                    accessibilityIdentifier: "calendar-export"
                ) {
                    fileLogin = session.calendarImportRecovery
                    isShowingExportYearSheet = true
                }
            }
            .calendarConnectionCard()
        }
    }

    private var securityNote: some View {
        HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
            Image(systemName: "lock.shield.fill")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(connectionTint)
                .accessibilityHidden(true)
            Text("Subscription links are private and can be revoked anytime.")
                .font(.footnote)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, SideSeatTheme.spaceXS)
        .accessibilityElement(children: .combine)
    }

    private func calendarConnectionSectionHeader(
        _ title: LocalizedStringKey,
        trailing: String? = nil
    ) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(SideSeatTheme.textPrimary)
            Spacer()
            if let trailing {
                Text(trailing)
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
        }
        .padding(.horizontal, SideSeatTheme.spaceXS)
    }

    private func calendarFileAction(
        title: LocalizedStringKey,
        systemImage: String,
        accessibilityIdentifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: SideSeatTheme.spaceMD) {
                if !dynamicTypeSize.isAccessibilitySize {
                    ZStack {
                        Circle()
                            .fill(connectionTint.opacity(0.12))
                        Image(systemName: systemImage)
                            .font(.subheadline.weight(.semibold))
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .foregroundStyle(connectionTint)
                    }
                    .frame(width: 40, height: 40)
                    .accessibilityHidden(true)
                }

                Text(title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutPriority(1)

                Spacer(minLength: SideSeatTheme.spaceSM)

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, SideSeatTheme.spaceMD)
            .padding(.vertical, 12)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
        .disabled(transferStore.isWorking)
        .accessibilityIdentifier(accessibilityIdentifier)
    }

    private func connectionRow(_ connection: NativeCalendarSubscriptionConnection) -> some View {
        let check = connectionStore.needsRevocationCheck(connection.id)
        let label = connection.displayLabel(in: connectionStore.connections)
        return HStack(spacing: SideSeatTheme.spaceMD) {
            ZStack {
                Circle()
                    .fill(connectionTint.opacity(0.12))
                Image(systemName: "link")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(connectionTint)
            }
            .frame(width: 40, height: 40)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(label)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.textPrimary)
                Text(creationDate(connection))
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
                Text(check ? AppLocalization.string("Revocation is unconfirmed. Check the status of this connection.")
                           : connectionStatus(connection))
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .layoutPriority(1)
            Spacer(minLength: 8)
            Button(role: check ? nil : .destructive) {
                if check {
                    revokeConnection(connection)
                } else {
                    pendingRevocation = connection
                }
            } label: {
                Image(systemName: check ? "arrow.clockwise" : "trash")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(check ? connectionTint : SideSeatTheme.danger)
                    .frame(width: 36, height: 36)
                    .background((check ? connectionTint : SideSeatTheme.danger).opacity(0.09), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
            .disabled(connectionStore.isMutating)
            .accessibilityLabel(AppLocalization.string(check ? "Check status" : "Revoke"))
            .accessibilityValue(label + ", " + creationDate(connection))
            .accessibilityIdentifier("calendar-connection-revoke-\(connection.id)")
        }
        .padding(.horizontal, SideSeatTheme.spaceMD)
        .padding(.vertical, 10)
        .frame(minHeight: 64)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-connection-\(connection.id)")
    }

    private func connectionStatus(_ connection: NativeCalendarSubscriptionConnection) -> String {
        if let accessed = connection.lastAccessedAt.flatMap(Date.sideSeatChatISO8601) {
            return String(
                format: AppLocalization.string("Last refreshed %@"),
                accessed.formatted(date: .abbreviated, time: .shortened)
            )
        }
        return AppLocalization.string("Waiting for first refresh")
    }

    private var connectionNoticeSystemImage: String {
        switch connectionNoticeStyle {
        case .confirmation:
            "calendar.badge.checkmark"
        case .failure:
            "exclamationmark.triangle.fill"
        case .neutral:
            "doc.on.doc.fill"
        }
    }

    private var connectionNoticeTint: Color {
        switch connectionNoticeStyle {
        case .confirmation, .neutral:
            connectionTint
        case .failure:
            SideSeatTheme.danger
        }
    }

    private func cancelConnectionAction() {
        presentation = UUID()
        connectionTask?.cancel()
        connectionTask = nil
        #if DEBUG
        testClipboard = nil
        #endif
    }

    private func copyConnection(_ url: URL) {
        guard !connectionStore.isLoading, !connectionStore.isMutating,
              connectionStore.canUse(url, using: session) else { return }
        #if DEBUG
        if CalendarConnectionStore.liveLocalTest || ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            testClipboard = url
        } else {
            UIPasteboard.general.url = url
        }
        #else
        UIPasteboard.general.url = url
        #endif
        showConnectionNotice(AppLocalization.string("Private calendar link copied."), style: .neutral)
    }

    private func revokeConnection(_ connection: NativeCalendarSubscriptionConnection) {
        guard connectionTask == nil, !connectionStore.isMutating else { return }
        let ticket = presentation
        let key = connectionStore.revocationConfirmation(connection.id)
        connectionTask = Task { @MainActor in
            defer { if presentation == ticket { connectionTask = nil } }
            guard !Task.isCancelled, presentation == ticket, connectionStore.isCurrent(session) else { return }
            let revoked = await connectionStore.revoke(connection, using: session, confirming: key)
            guard !Task.isCancelled, presentation == ticket, connectionStore.isCurrent(session) else { return }
            if !revoked, let message = connectionStore.issue {
                showConnectionNotice(message, style: .failure)
            }
        }
    }

    private func startConnection(confirming key: String? = nil) {
        guard connectionTask == nil, !connectionStore.isMutating else { return }
        let ticket = presentation
        let login = session.calendarImportRecovery
        connectionTask = Task { @MainActor in
            defer { if presentation == ticket { connectionTask = nil } }
            guard !Task.isCancelled, presentation == ticket, login === session.calendarImportRecovery else { return }
            let url = await connectionStore.create(using: session, confirming: key)
            guard !Task.isCancelled, presentation == ticket, connectionStore.isCurrent(session) else { return }
            if let url {
                openConnection(url, ticket: ticket)
            } else if let message = connectionStore.issue {
                showConnectionNotice(message, style: .failure)
            }
        }
    }

    private func openConnection(_ url: URL, ticket: UUID) {
        guard connectionStore.canUse(url, using: session),
              let webcalURL = CalendarSubscriptionLink.appleCalendarURL(from: url) else { return }
        #if DEBUG
        if CalendarConnectionStore.liveLocalTest || ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            showConnectionNotice(
                AppLocalization.string("Continue in Apple Calendar and confirm the subscription."), style: .confirmation
            )
            return
        }
        #endif
        openURL(webcalURL) { accepted in
            Task { @MainActor in
                guard presentation == ticket, connectionStore.canUse(url, using: session) else { return }
                if accepted {
                    showConnectionNotice(
                        AppLocalization.string("Continue in Apple Calendar and confirm the subscription."), style: .confirmation
                    )
                } else {
                    showConnectionNotice(
                        AppLocalization.string("Apple Calendar could not open. Copy the private link to add it manually."),
                        style: .failure
                    )
                }
            }
        }
    }

    private func showConnectionNotice(
        _ message: String,
        style: CalendarConnectionNoticeStyle
    ) {
        connectionNoticeStyle = style
        connectionNotice = message
    }

    private func importSelection(_ result: Result<[URL], Error>) {
        guard let login = fileLogin, login === session.calendarImportRecovery else { return }
        let confirmation = importConfirmation
        importConfirmation = nil
        switch result {
        case .failure(let error):
            transferStore.reportFileError(error)
        case .success(let urls):
            guard let url = urls.first else { return }
            fileTask = Task {
                let imported = await transferStore.importICS(using: session, login: login, confirming: confirmation) {
                    try await Task.detached(priority: .userInitiated) {
                        let hasAccess = url.startAccessingSecurityScopedResource()
                        defer { if hasAccess { url.stopAccessingSecurityScopedResource() } }
                        return try CalendarTransferFileReader.readICS(from: url)
                    }.value
                }
                if imported, login === session.calendarImportRecovery { await onChanged() }
            }
        }
    }

    @MainActor
    private func beginPendingExport() {
        guard let year = pendingExportYear, let login = fileLogin else { return }
        pendingExportYear = nil
        fileTask = Task { await prepareExport(year: year, login: login) }
    }

    @MainActor
    private func prepareExport(year: Int, login: CalendarTransferStore.Recovery) async {
        guard login === session.calendarImportRecovery,
              let exported = await transferStore.prepareExport(year: year, using: session),
              login === session.calendarImportRecovery else {
            return
        }
        exportDocument = CalendarICSFileDocument(ics: exported.ics)
        exportFilename = (exported.filename as NSString).deletingPathExtension
        isShowingExporter = true
    }
}

private struct CalendarExportYearSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @Binding var selectedYear: Int
    let onExport: (Int) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: SideSeatTheme.spaceXL) {
                    exportYearSelection
                        .padding(.horizontal, SideSeatTheme.spaceMD)
                        .padding(.vertical, 10)
                        .frame(minHeight: 64)
                        .calendarConnectionCard()

                    VStack(spacing: SideSeatTheme.spaceSM) {
                        Text("The file includes titles, times, locations and notes. Store it privately. Exported copies cannot be revoked.")
                            .font(.footnote)
                            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("calendar-export-privacy")
                        SSPrimaryButton(
                            title: AppLocalization.string("Export iCalendar"),
                            fill: .product,
                            accessibilityID: "calendar-export-confirm"
                        ) {
                            onExport(selectedYear)
                        }

                        Button {
                            dismiss()
                        } label: {
                            Text("Cancel")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(SideSeatTheme.textPrimary)
                                .frame(maxWidth: .infinity, minHeight: 52)
                                .background(
                                    SideSeatTheme.fillTertiary,
                                    in: RoundedRectangle(
                                        cornerRadius: SideSeatTheme.controlRadius,
                                        style: .continuous
                                    )
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(SSPressButtonStyle())
                        .accessibilityIdentifier("calendar-export-cancel")
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, SideSeatTheme.screenHorizontal)
                .padding(.top, SideSeatTheme.spaceLG)
                .padding(.bottom, SideSeatTheme.spaceLG)
            }
            .scrollIndicators(.hidden)
            .background(SideSeatTheme.bgGrouped.ignoresSafeArea())
            .navigationTitle("Export iCalendar")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents(presentationDetents)
        .presentationDragIndicator(.visible)
        .presentationBackground(SideSeatTheme.bgGrouped)
        .presentationContentInteraction(.scrolls)
        .accessibilityIdentifier("calendar-export-year-sheet")
    }

    private var presentationDetents: Set<PresentationDetent> {
        dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(300)]
    }

    private var exportYearSelection: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: SideSeatTheme.spaceMD) {
                exportYearHeader
                Spacer(minLength: SideSeatTheme.spaceSM)
                exportYearStepper
            }

            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                exportYearHeader
                exportYearStepper
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private var exportYearHeader: some View {
        HStack(spacing: SideSeatTheme.spaceMD) {
            ZStack {
                Circle()
                    .fill(SideSeatTheme.HubTint.privacySchedule.opacity(0.12))
                Image(systemName: "calendar")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.HubTint.privacySchedule)
            }
            .frame(width: 40, height: 40)
            .accessibilityHidden(true)

            Text("Year")
                .font(.body.weight(.semibold))
                .foregroundStyle(SideSeatTheme.textPrimary)
        }
    }

    private var exportYearStepper: some View {
        HStack(spacing: 2) {
            exportYearButton(
                systemImage: "minus",
                accessibilityLabel: "Previous year",
                accessibilityIdentifier: "calendar-export-year-decrement",
                isDisabled: selectedYear == CalendarExportYearOptions.supportedYears.lowerBound
            ) {
                selectedYear -= 1
            }

            Text(String(selectedYear))
                .font(.body.weight(.semibold).monospacedDigit())
                .foregroundStyle(SideSeatTheme.textPrimary)
                .frame(minWidth: 58, minHeight: 44)
                .accessibilityLabel("Year")
                .accessibilityValue(String(selectedYear))
                .accessibilityIdentifier("calendar-export-year-picker")

            exportYearButton(
                systemImage: "plus",
                accessibilityLabel: "Next year",
                accessibilityIdentifier: "calendar-export-year-increment",
                isDisabled: selectedYear == CalendarExportYearOptions.supportedYears.upperBound
            ) {
                selectedYear += 1
            }
        }
        .padding(.horizontal, 2)
        .background(SideSeatTheme.fillTertiary, in: Capsule(style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private func exportYearButton(
        systemImage: String,
        accessibilityLabel: LocalizedStringKey,
        accessibilityIdentifier: String,
        isDisabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.subheadline.weight(.semibold))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
        .foregroundStyle(isDisabled ? SideSeatTheme.textSecondary : SideSeatTheme.utilityAction)
        .disabled(isDisabled)
        .buttonRepeatBehavior(.enabled)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

private enum CalendarTransferFileReader {
    nonisolated static func readICS(from url: URL) throws -> String {
        let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values.isRegularFile == true else {
            throw CocoaError(.fileReadUnsupportedScheme)
        }
        if let fileSize = values.fileSize,
            fileSize > CalendarTransferStore.maximumImportBytes
        {
            throw CalendarTransferFileError.tooLarge
        }
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        guard data.count <= CalendarTransferStore.maximumImportBytes else {
            throw CalendarTransferFileError.tooLarge
        }
        guard let ics = String(data: data, encoding: .utf8) else {
            throw CalendarTransferFileError.invalidEncoding
        }
        return ics
    }
}

private enum CalendarTransferFileError: LocalizedError {
    case tooLarge
    case invalidEncoding

    var errorDescription: String? {
        switch self {
        case .tooLarge:
            AppLocalization.string( "The iCalendar file is larger than 512 KB.")
        case .invalidEncoding:
            AppLocalization.string( "The iCalendar file is not valid UTF-8 text.")
        }
    }
}

private struct CalendarCategoryRow: View {
    let category: NativeCalendarCategory

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color(hex: category.color) ?? .secondary)
                .frame(width: 14, height: 14)
                .overlay {
                    Circle()
                        .strokeBorder(SideSeatTheme.separator.opacity(0.55), lineWidth: 0.75)
                }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(category.displayName)
                    .foregroundStyle(.primary)
                if category.icsSubscriptionUrl != nil {
                    Label("Subscribed", systemImage: "link")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
        .padding(.vertical, 2)
    }
}

/// Saving the category finishes before Home refreshes. Keep this editor
/// locked through both awaits and dismissal, even after the store unlocks.
@MainActor
@Observable
final class CalendarCategorySubmission {
    private(set) var isSubmitting = false
    private var login: CalendarCategoryStore.Recovery?

    func bind(using session: SessionStore) {
        if login == nil { login = session.calendarCategoryRecovery }
    }

    func submit(
        using session: SessionStore, mutation: @MainActor () async -> Bool,
        refresh: @MainActor () async -> Void
    ) async -> Bool {
        guard !isSubmitting, !Task.isCancelled, login === session.calendarCategoryRecovery else { return false }
        isSubmitting = true
        guard await mutation() else {
            isSubmitting = false
            return false
        }
        guard login === session.calendarCategoryRecovery, !Task.isCancelled else { return false }
        await refresh()
        return login === session.calendarCategoryRecovery && !Task.isCancelled
    }
}

private struct CalendarCategoryEditorView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionStore.self) private var session

    let category: NativeCalendarCategory?
    let store: CalendarCategoryStore
    let onSaved: @MainActor () async -> Void

    @State private var name: String
    @State private var color: String
    @State private var subscriptionURL: String
    @State private var showDeleteConfirmation = false
    @State private var submission = CalendarCategorySubmission()

    private var isBusy: Bool { submission.isSubmitting || store.isMutating }

    init(
        category: NativeCalendarCategory?,
        store: CalendarCategoryStore,
        onSaved: @escaping @MainActor () async -> Void
    ) {
        self.category = category
        self.store = store
        self.onSaved = onSaved
        _name = State(initialValue: category?.displayName ?? "")
        _color = State(initialValue: category?.color ?? CalendarCategoryPalette.colors[7])
        _subscriptionURL = State(initialValue: category?.icsSubscriptionUrl ?? "")
    }

    var body: some View {
        Form {
            Section {
                TextField("Calendar name", text: $name)
                    .accessibilityIdentifier("calendar-name")
            }

            Section("Color") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 14) {
                    ForEach(palette, id: \.self) { value in
                        Button {
                            color = value
                        } label: {
                            ZStack {
                                Circle()
                                    .fill(Color(hex: value) ?? .secondary)
                                    .frame(width: 34, height: 34)
                                    .overlay {
                                        Circle()
                                            .strokeBorder(
                                                SideSeatTheme.separator.opacity(0.55),
                                                lineWidth: 0.75
                                            )
                                    }
                                if color.caseInsensitiveCompare(value) == .orderedSame {
                                    Image(systemName: "checkmark")
                                        .font(.caption.bold())
                                        .foregroundStyle(.white)
                                        .shadow(color: .black.opacity(0.55), radius: 1)
                                }
                            }
                            .ssIconButtonHitTarget()
                        }
                        .buttonStyle(SSPressButtonStyle())
                        .accessibilityLabel(value)
                        .accessibilityIdentifier("calendar-color-swatch-\(swatchID(value))")
                        .accessibilityAddTraits(
                            color.caseInsensitiveCompare(value) == .orderedSame ? .isSelected : []
                        )
                    }
                }
                .padding(.vertical, 6)

                ColorPicker(
                    "Custom color",
                    selection: customColorBinding,
                    supportsOpacity: false
                )
                .frame(minHeight: 44)
                .accessibilityIdentifier("calendar-color-custom")
            }

            if category?.isPreset != true {
                Section("Subscription") {
                    TextField("https:// or webcal://", text: $subscriptionURL)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("calendar-subscription-url")
                }
            }

            if let issue = store.issue {
                Section {
                    Label(issue, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(SideSeatTheme.danger)
                        .accessibilityIdentifier("calendar-editor-issue")
                }
            }

            if category != nil {
                Section {
                    Button("Delete calendar", role: .destructive) {
                        showDeleteConfirmation = true
                    }
                    .accessibilityIdentifier("calendar-delete")
                    .disabled(store.isMutating)
                }
            }
        }
        .disabled(isBusy)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if isBusy {
                HStack(spacing: SideSeatTheme.spaceSM) {
                    ProgressView().accessibilityHidden(true)
                    Text("Updating calendar…")
                        .font(.subheadline.weight(.medium))
                        .accessibilityIdentifier("calendar-editor-progress")
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(.regularMaterial)
            }
        }
        .navigationTitle(category == nil ? "New calendar" : "Edit calendar")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(isBusy)
        .interactiveDismissDisabled(isBusy)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save", systemImage: "checkmark") { Task { await save() } }.ssToolbarAction()
                    .accessibilityIdentifier("calendar-save")
                    .disabled(isBusy || trimmedName.isEmpty)
                    .ssConfirmationActionStyle()
            }.ssStandaloneAction()
        }
        .ssActionPrompt(
            isPresented: $showDeleteConfirmation,
            title: AppLocalization.string("Delete this calendar?"),
            message: AppLocalization.string(
                "Events in this calendar will remain and become uncategorized."
            ),
            systemImage: "trash.fill",
            tint: SideSeatTheme.danger,
            onDismiss: { showDeleteConfirmation = false },
            accessibilityIdentifier: "calendar-delete-prompt"
        ) {
            [
                SSActionPromptAction(
                    id: "calendar-delete-cancel",
                    title: AppLocalization.string("Cancel"),
                    role: .cancel
                ) {
                    showDeleteConfirmation = false
                },
                SSActionPromptAction(
                    id: "calendar-delete-confirm",
                    title: AppLocalization.string("Delete calendar"),
                    systemImage: "trash",
                    role: .destructive
                ) {
                    Task { await save(deleting: true) }
                },
            ]
        }
        .onAppear {
            submission.bind(using: session)
            store.clearIssue()
        }
        .onChange(of: session.authorizationGeneration) { _, _ in dismiss() }
    }

    private var palette: [String] {
        CalendarCategoryPalette.colors.contains { $0.caseInsensitiveCompare(color) == .orderedSame }
            ? CalendarCategoryPalette.colors
            : [color] + CalendarCategoryPalette.colors
    }

    private var customColorBinding: Binding<Color> {
        Binding(
            get: {
                Color(hex: color)
                    ?? Color(hex: CalendarCategoryPalette.colors[7])
                    ?? SideSeatTheme.accent
            },
            set: { selected in
                guard let hex = CalendarCategoryColorCodec.hex(from: selected) else { return }
                color = hex
            }
        )
    }

    private func swatchID(_ value: String) -> String {
        value.trimmingCharacters(in: CharacterSet(charactersIn: "#")).lowercased()
    }

    private var trimmedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var normalizedSubscription: String? {
        let value = subscriptionURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }

    private var nameForSave: String {
        guard let category, category.isPreset, trimmedName == category.displayName else {
            return trimmedName
        }
        return category.name
    }

    private func save(deleting: Bool = false) async {
        let saved = await submission.submit(using: session, mutation: {
            if let category {
                if deleting { return await store.delete(category, using: session) }
                return await store.update(
                    category, name: nameForSave, color: color,
                    subscriptionURL: normalizedSubscription, using: session
                )
            }
            guard !deleting else { return false }
            return await store.create(
                name: trimmedName, color: color, subscriptionURL: normalizedSubscription, using: session
            )
        }, refresh: onSaved)
        if saved { dismiss() }
    }
}

enum CalendarCategoryColorCodec {
    static func hex(from color: Color) -> String? {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        guard UIColor(color).getRed(&red, green: &green, blue: &blue, alpha: &alpha) else {
            return nil
        }

        func component(_ value: CGFloat) -> Int {
            Int((min(max(value, 0), 1) * 255).rounded())
        }

        return String(
            format: "#%02X%02X%02X",
            component(red),
            component(green),
            component(blue)
        )
    }
}

private struct CalendarConnectionCardModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(
                SideSeatTheme.surface,
                in: RoundedRectangle(
                    cornerRadius: SideSeatTheme.cardRadius,
                    style: .continuous
                )
            )
            .overlay {
                RoundedRectangle(
                    cornerRadius: SideSeatTheme.cardRadius,
                    style: .continuous
                )
                .strokeBorder(SideSeatTheme.separator.opacity(0.22), lineWidth: 0.5)
            }
            .clipShape(
                RoundedRectangle(
                    cornerRadius: SideSeatTheme.cardRadius,
                    style: .continuous
                )
            )
    }
}

private extension View {
    func calendarConnectionCard() -> some View {
        modifier(CalendarConnectionCardModifier())
    }
}
