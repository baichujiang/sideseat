import Foundation
import SwiftUI

extension PlusDeliveryUpdate {
    var unlocksWeeklyPlans: Bool { membership?.isPlus == true }
}

struct WeeklyPlanDraft: Decodable, Identifiable, Sendable {
    enum Status: String, Decodable, Sendable { case preview = "PREVIEW", active = "ACTIVE", paused = "PAUSED", stopped = "STOPPED" }
    let sourceId: String?
    let sourceToken: String
    let title: String
    let location: String?
    let timeZone: String
    let dates: [String]
    let startMinute: Int
    let endMinute: Int
    let occurrenceDate: String
    let status: Status
    let isPlus: Bool
    let draftReady: Bool
    var skippedLocalDate: String? = nil
    // Older servers omit the revision. Those snapshots can be viewed only.
    var revision: String? = nil
    var weekId: String? = nil

    var allowsChanges: Bool { revision?.isEmpty == false }

    func matchesDecision(_ shown: WeeklyPlanDraft) -> Bool {
        allowsChanges && id == shown.id && occurrenceDate == shown.occurrenceDate &&
            weekId == shown.weekId && revision == shown.revision
    }

    func isReady(for reminder: WeeklyPlanReminder) -> Bool {
        sourceId == reminder.sourceID && weekId == reminder.weekID && status == .active && isPlus && draftReady
    }

    func canSkip(on date: String) -> Bool {
        draftReady && isPlus && status == .active && date == occurrenceDate
    }

    static func needsRefresh(after error: Error) -> Bool {
        guard let status = (error as? APIClientError)?.statusCode else { return false }
        return [401, 403, 404, 409].contains(status)
    }
    var id: String { sourceId ?? sourceToken }

    var timeLabel: String {
        String(format: "%02d:%02d – %02d:%02d", startMinute / 60, startMinute % 60, endMinute / 60, endMinute % 60)
    }

    var skippedBoundaryRepeats: Bool {
        guard let skippedLocalDate, let zone = TimeZone(identifier: timeZone) else { return false }
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = zone
        parser.dateFormat = "yyyy-MM-dd"
        guard let day = parser.date(from: skippedLocalDate) else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return [startMinute, endMinute].contains {
            TimePollLocalBoundary.resolve(day: day, minute: $0, calendar: calendar) == .repeated
        }
    }

    var dateSummary: String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: timeZone)
        formatter.dateFormat = "yyyy-MM-dd"
        let days = dates.compactMap { formatter.date(from: $0) }
        formatter.locale = AppLocalization.selectedLanguage.locale
        formatter.setLocalizedDateFormatFromTemplate("MMM d E")
        return days.map { formatter.string(from: $0) }.joined(separator: " · ")
    }

    var statusLabel: String {
        if status == .paused { return AppLocalization.string("Paused") }
        if status == .active && !isPlus { return AppLocalization.string("Plus expired · Weekly drafts paused") }
        if draftReady { return AppLocalization.string("Weekly draft ready") }
        if !isPlus { return AppLocalization.string("SideSeat Plus") }
        return AppLocalization.string("Next weekly plan")
    }
}

struct WeeklyPlanOpening: Identifiable, Sendable {
    let id: WeeklyPlanReminder
    let sourceToken: String

    // The week or membership can change between the list and the detail GET.
    func accepts(_ draft: WeeklyPlanDraft) -> Bool {
        draft.sourceToken == sourceToken && draft.isReady(for: id)
    }
}

struct WeeklyPlanList: Decodable, Sendable {
    let plans: [WeeklyPlanDraft]

    /// Only the authenticated list may supply the token used by WeeklyPlanSheet.
    func readyDraft(for reminder: WeeklyPlanReminder?) -> WeeklyPlanOpening? {
        guard let reminder, let plan = plans.first(where: { $0.isReady(for: reminder) }) else { return nil }
        return WeeklyPlanOpening(id: reminder, sourceToken: plan.sourceToken)
    }
}

// A manual selection and a reminder share one sheet on the Plans screen.
// A second presentation must wait until the first is dismissed.
struct WeeklyPlanPresentation: Identifiable {
    let sourceToken: String
    let opening: WeeklyPlanOpening?
    var id: String { sourceToken }

    init(manualToken: String) {
        sourceToken = manualToken
        opening = nil
    }

    init(reminder: WeeklyPlanOpening) {
        sourceToken = reminder.sourceToken
        opening = reminder
    }

    func coalesces(_ reminder: WeeklyPlanReminder?) -> Bool {
        guard let reminder else { return false }
        return opening?.id == reminder
    }
}

struct WeeklyPlanRow: View {
    let draft: WeeklyPlanDraft?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: SideSeatTheme.spaceMD) {
                Image(systemName: "calendar.badge.clock").font(.title3)
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                    if let draft {
                        Text(draft.title).font(.headline)
                        Text(draft.statusLabel + " · " + draft.occurrenceDate)
                            .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    } else {
                        Text("Plan again next week").font(.headline)
                        Text("Preview a private draft").font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
            }
            .padding(SideSeatTheme.spaceMD)
            .background(SideSeatTheme.fillTertiary, in: RoundedRectangle(cornerRadius: 14))
            .foregroundStyle(SideSeatTheme.utilityAction)
        }.buttonStyle(SSPressButtonStyle())
        .accessibilityIdentifier(draft == nil ? "weekly-plan-preview" : "weekly-plan-open")
    }
}

struct WeeklyPlanButton: View {
    @Environment(RouterPath.self) private var router: RouterPath?
    @Environment(DeepLinkRouter.self) private var links
    let token: String
    @State private var presenting = false
    @State private var createdToken: String?

    var body: some View {
        WeeklyPlanRow(draft: nil) { presenting = true }
        .sheet(isPresented: $presenting, onDismiss: {
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            if let createdToken {
                self.createdToken = nil
                if let router { router.openPlan(token: createdToken) }
                else { links.handleAppRoute(.timePoll(token: createdToken)) }
            }
        }) {
            NavigationStack {
                WeeklyPlanSheet(token: token, dismiss: { presenting = false }) { newToken in
                    createdToken = newToken
                    presenting = false
                }
            }.tint(SideSeatTheme.utilityAction)
        }
    }
}

struct WeeklyPlanSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var membership = MembershipStore()
    @State private var draft: WeeklyPlanDraft?
    @State private var showingPlus = false
    @State private var showingManualPlan = false
    @State private var manualPlanToken: String?
    @State private var busy = false
    @State private var reloadAfterDelivery = false
    @State private var waitingForPlan = false
    @State private var issue: String?
    @State private var stopDraft: WeeklyPlanDraft?
    @State private var skipDraft: WeeklyPlanDraft?
    @State private var expiredReminder = false
    let token: String
    var opening: WeeklyPlanOpening? = nil
    // Keep dismissal with the presenting sheet. Reading the navigation dismiss
    // action here can repeatedly invalidate the root when pushing Plus on iOS 17.
    let dismiss: () -> Void
    let onCreate: (String) -> Void

    private struct Result: Decodable, Sendable {
        let plan: WeeklyPlanDraft
        let createdPollToken: String?
    }
    private struct Change: Encodable, Sendable {
        let action: String
        let occurrenceDate: String
        let expectedRevision: String
    }
    private var path: String { "api/v1/time-polls/\(token)/weekly-plan" }

    var body: some View {
        Form {
            if expiredReminder {
                Section {
                    Text("This reminder has expired. Select a weekly plan from the list to see its current status.")
                        .accessibilityIdentifier("weekly-plan-reminder-expired")
                    Button("Close") { dismiss() }
                }
            }
            if let draft {
                Section {
                    Text(draft.title).font(.title3.bold())
                    if let place = draft.location, !place.isEmpty { Label(place, systemImage: "mappin") }
                    Label(draft.dateSummary, systemImage: "calendar")
                    Label(draft.timeLabel, systemImage: "clock")
                    Text(draft.timeZone).font(.caption).foregroundStyle(.secondary)
                    if let skipped = draft.skippedLocalDate {
                        let message = draft.skippedBoundaryRepeats
                            ? AppLocalization.string("The local time occurs twice on %@. This week was skipped. Next date: %@.")
                            : AppLocalization.string("Clock change on %@. This local time does not exist. Next date: %@.")
                        Text(String(format: message, skipped, draft.occurrenceDate))
                            .font(.footnote).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("weekly-plan-skipped-local-date")
                    }
                } header: { Text(draft.statusLabel) }
                footer: {
                    Text("Each week starts with a new link. Nobody is invited and no replies are copied.")
                }
                if !waitingForPlan { actions(draft) }
            }
            if busy { ProgressView() }
            if let issue {
                Section {
                    Text(issue).foregroundStyle(SideSeatTheme.danger)
                    Button(waitingForPlan ? AppLocalization.string("Reload draft") : AppLocalization.string("Refresh")) {
                        Task { await load() }
                    }
                }
            }
        }
        .disabled(busy)
        .interactiveDismissDisabled(busy)
        .navigationTitle("Weekly plans")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingManualPlan, onDismiss: {
            if let manualPlanToken {
                self.manualPlanToken = nil
                onCreate(manualPlanToken)
            }
        }) {
            NavigationStack {
                TimePollCreateView { poll in
                    manualPlanToken = poll.token
                    showingManualPlan = false
                }
            }.tint(SideSeatTheme.utilityAction)
        }
        .navigationDestination(isPresented: $showingPlus) {
            MembershipView(store: membership, fromWeeklyPreview: true)
                .onChange(of: membership.membership?.isPlus) { _, isPlus in
                    if isPlus == true { showingPlus = false }
                }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Close", systemImage: "xmark") { dismiss() }.disabled(busy)
            }
        }
        .task { await load() }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatSubscriptionUpdated)) { notification in
            guard let event = membership.receiveDelivery(notification, epoch: session.authorizationGeneration) else { return }
            if event.membership == nil {
                issue = AppLocalization.string("Purchase verification is incomplete. Check your connection and restore purchases.")
                return
            }
            // An acknowledged but expired transaction can still leave this
            // account free. Keep the result and restore controls visible.
            if showingPlus && !event.unlocksWeeklyPlans { return }
            // Stale free actions must disappear even if the plan refresh fails offline.
            waitingForPlan = true
            if showingPlus { showingPlus = false }
            else if busy { reloadAfterDelivery = true }
            else { Task { await load() } }
        }
        .onChange(of: busy) { _, working in
            if !working && reloadAfterDelivery {
                reloadAfterDelivery = false
                Task { await load() }
            }
        }
        .onChange(of: showingPlus) { _, showing in
            if !showing {
                if membership.membership?.isPlus == true { waitingForPlan = true }
                if busy { reloadAfterDelivery = true }
                else { Task { await load() } }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && !showingPlus { Task { await load() } }
        }
        .confirmationDialog("Stop preparing future drafts?", isPresented: Binding(
            get: { stopDraft != nil }, set: { if !$0 { stopDraft = nil } }),
            titleVisibility: .visible, presenting: stopDraft) { shown in
            Button("Stop weekly drafts", role: .destructive) { change("STOP", from: shown) }
        } message: { _ in Text("Shared plans and your subscription stay unchanged.") }
        .confirmationDialog("Skip this week?", isPresented: Binding(
            get: { skipDraft != nil }, set: { if !$0 { skipDraft = nil } }),
            titleVisibility: .visible, presenting: skipDraft) { shown in
            Button("Skip this week", role: .destructive) {
                guard draft?.canSkip(on: shown.occurrenceDate) == true else { return }
                change("SKIP", from: shown)
            }
        } message: { shown in Text(shown.occurrenceDate) }
    }

    @ViewBuilder private func actions(_ plan: WeeklyPlanDraft) -> some View {
        Section {
            if !plan.allowsChanges {
                Text("This weekly plan is read-only. Reload before editing.")
                Button("Reload draft") { Task { await load() } }
            } else if !plan.isPlus {
                Button("Explore Plus membership") { showingPlus = true }.accessibilityIdentifier("weekly-plan-offer")
            } else if plan.status == .preview || plan.status == .stopped {
                Button("Prepare a draft every week") { change("ENABLE", from: plan) }.accessibilityIdentifier("weekly-plan-enable")
            } else if plan.status == .paused {
                Button("Resume weekly drafts") { change("RESUME", from: plan) }.accessibilityIdentifier("weekly-plan-resume")
            } else if plan.draftReady {
                Button("Create plan from draft") { change("CONFIRM", from: plan) }.accessibilityIdentifier("weekly-plan-create")
                Button("Skip this week") { skipDraft = plan }.accessibilityIdentifier("weekly-plan-skip")
            } else {
                Text("Your next draft will be ready a week in advance.")
            }
            if !plan.allowsChanges || !plan.isPlus || plan.skippedLocalDate != nil {
                Button("Start a plan manually for free") { showingManualPlan = true }
                    .accessibilityIdentifier("weekly-plan-manual")
            }
        }
        if plan.allowsChanges && (plan.status == .active || plan.status == .paused) {
            Section {
                if plan.status == .active {
                    Button("Pause weekly drafts") { change("PAUSE", from: plan) }.accessibilityIdentifier("weekly-plan-pause")
                }
                Button("Stop weekly drafts", role: .destructive) { stopDraft = plan }.accessibilityIdentifier("weekly-plan-stop")
            } footer: { Text("Shared plans and your subscription stay unchanged.") }
        }
    }

    private func load() async {
        guard !busy, !expiredReminder else { return }
        busy = true
        if opening != nil { waitingForPlan = true }
        defer { busy = false }
        let epoch = session.authorizationGeneration
        do {
            let result: APIEnvelope<WeeklyPlanDraft> = try await session.sendAuthorized(path)
            guard epoch == session.authorizationGeneration, !Task.isCancelled else { return }
            if let opening, !opening.accepts(result.data) {
                expireReminder()
                return
            }
            if let stopDraft, !result.data.matchesDecision(stopDraft) { self.stopDraft = nil }
            if let skipDraft, !result.data.matchesDecision(skipDraft) || !result.data.canSkip(on: skipDraft.occurrenceDate) {
                self.skipDraft = nil
            }
            draft = result.data
            if !reloadAfterDelivery { waitingForPlan = false }
            issue = nil
        } catch {
            guard epoch == session.authorizationGeneration, !Task.isCancelled else { return }
            if opening != nil && WeeklyPlanDraft.needsRefresh(after: error) {
                expireReminder()
                return
            }
            if WeeklyPlanDraft.needsRefresh(after: error) { draft = nil; skipDraft = nil; stopDraft = nil }
            issue = error.localizedDescription
        }
    }

    private func expireReminder() {
        expiredReminder = true
        draft = nil
        issue = nil
        skipDraft = nil
        stopDraft = nil
    }

    private func change(_ action: String, from shown: WeeklyPlanDraft) {
        guard let draft, draft.matchesDecision(shown), let revision = shown.revision, !busy, !waitingForPlan else { return }
        let epoch = session.authorizationGeneration
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                guard epoch == session.authorizationGeneration else { return }
                let response: APIEnvelope<Result> = try await session.sendAuthorized(
                    path, method: .post, body: Change(action: action, occurrenceDate: shown.occurrenceDate,
                        expectedRevision: revision))
                guard epoch == session.authorizationGeneration else { return }
                if let token = response.data.createdPollToken { onCreate(token) }
                else if action == "STOP" || opening != nil { dismiss() }
                else { self.draft = response.data.plan }
            } catch {
                guard epoch == session.authorizationGeneration else { return }
                if WeeklyPlanDraft.needsRefresh(after: error) {
                    self.draft = nil; skipDraft = nil; stopDraft = nil
                    busy = false
                    await load()
                    if self.draft != nil { issue = AppLocalization.string("The weekly plan changed. Check its details before continuing.") }
                } else {
                    issue = error.localizedDescription
                }
            }
        }
    }
}
