import Combine
import SwiftUI
import UIKit

struct TimePollSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var polls: [NativeTimePollList.Item] = []
    @State private var openToken: String?
    @State private var showsCreate = false
    @State private var showsOpen = false
    @State private var link = ""
    @State private var error: String?
    @State private var loading = true
    let initialToken: String?
    let initiallyCreating: Bool

    init(initialToken: String? = nil, initiallyCreating: Bool = false) { self.initialToken = initialToken; self.initiallyCreating = initiallyCreating }

    var body: some View {
        NavigationStack {
            if initiallyCreating {
                if let openToken {
                    TimePollDetailView(token: openToken)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                            }.ssStandaloneAction()
                        }
                } else {
                    TimePollCreateView { poll in openToken = poll.token }
                }
            } else {
                pollList
            }
        }.tint(SideSeatTheme.utilityAction)
    }

    private var pollList: some View {
        List {
            Section {
                Button { showsCreate = true } label: { Label("Create a plan", systemImage: "plus") }
                    .accessibilityIdentifier("time-poll-create")
                Button { showsOpen = true } label: { Label("Open a poll link", systemImage: "link") }
            }
            Section("Your plans") {
                if loading { ProgressView() }
                if polls.isEmpty && !loading { Text("Create a poll and invite people to mark their free time.").foregroundStyle(.secondary) }
                ForEach(polls) { poll in
                    Button { openToken = poll.token } label: {
                        VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                            Text(poll.title).font(.headline)
                            Text(poll.statusLabel).font(.subheadline).foregroundStyle(.secondary)
                        }.padding(.vertical, SideSeatTheme.spaceXS)
                    }
                    .accessibilityIdentifier("time-poll-recent-\(poll.token)")
                }
            }
            if let error { Section { Text(error).foregroundStyle(SideSeatTheme.danger) } }
        }
        .navigationTitle("Plan together")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction() }.ssStandaloneAction() }
        .navigationDestination(item: $openToken) { TimePollDetailView(token: $0) }
        .sheet(isPresented: $showsCreate, onDismiss: { Task { await load() } }) {
            NavigationStack {
                TimePollCreateView { poll in
                    openToken = poll.token
                    showsCreate = false
                }
            }.tint(SideSeatTheme.utilityAction)
        }
        .alert("Open a poll link", isPresented: $showsOpen) {
            TextField("Sideseat poll link", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Open") {
                if let token = TimePollLink.token(from: link) { openToken = token; error = nil }
                else { error = AppLocalization.string("Enter a Sideseat time poll link.") }
            }
            Button("Cancel", role: .cancel) {}
        }
        .refreshable { await load() }
        .task {
            openToken = initialToken
            await load()
        }
        .onChange(of: openToken) { _, token in if token == nil { Task { await load() } } }
    }

    private func load() async {
        do {
            let result: APIEnvelope<NativeTimePollList> = try await session.sendAuthorized("/api/v1/time-polls")
            polls = result.data.polls; error = nil
        } catch { self.error = error.localizedDescription }
        loading = false
    }
}

extension TimePollSelection {
    static func summary(days: Int, duration: TimeInterval, language: AppLanguage) -> String {
        let key: String.LocalizationValue = switch (days == 1, duration == 3600) {
        case (true, true): "%d day · %@ hour selected"
        case (true, false): "%d day · %@ hours selected"
        case (false, true): "%d days · %@ hour selected"
        case (false, false): "%d days · %@ hours selected"
        }
        let template = String(localized: key, bundle: AppLocalization.localizationBundle(for: language), locale: language.locale)
        let hours = (duration / 3600).formatted(.number.precision(.fractionLength(0...2)).locale(language.locale))
        return String(format: template, days, hours)
    }
}

struct TimePollCreateView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var title = ""
    @State private var location = ""
    @State private var dates: Set<DateComponents>
    @State private var startMinute = 9 * 60
    @State private var endMinute = 17 * 60
    @State private var chooseActivityTogether = false
    @State private var showsDateOptions = false
    @State private var creation: TimePollCreationStore?
    @State private var lastBoundary = Date()
    @State private var showsPending = false
    @State private var restored: TimePollCreationStore.Pending?
    @State private var confirmsAnother = false
    @State private var expiredConfirmation: TimePollCreationStore.ExpiredConfirmation?
    @FocusState private var titleFocused: Bool
    @FocusState private var locationFocused: Bool
    private let calendar: Calendar
    let onCreate: (NativeTimePoll) -> Void

    init(onCreate: @escaping (NativeTimePoll) -> Void) {
        self.onCreate = onCreate
        var calendar = Calendar.current; calendar.locale = AppLocalization.selectedLanguage.locale
        self.calendar = calendar
        let dates = Set((1...7).compactMap { calendar.date(byAdding: .day, value: $0, to: Date()) }
            .map { calendar.dateComponents([.calendar, .era, .year, .month, .day], from: $0) })
        _dates = State(initialValue: dates)
    }

    private var candidateDateKeys: [String] {
        let formatter = DateFormatter(); formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = calendar.timeZone; formatter.dateFormat = "yyyy-MM-dd"
        return dates.compactMap { calendar.date(from: $0) }.map { formatter.string(from: $0) }
    }
    private var candidateDateSummary: String {
        let values = dates.compactMap { Calendar.current.date(from: $0) }.sorted()
        guard let first = values.first, let last = values.last else { return AppLocalization.string("Choose at least one date.") }
        let formatter = DateIntervalFormatter(); formatter.locale = AppLocalization.selectedLanguage.locale
        formatter.dateTemplate = Calendar.current.component(.year, from: first) == Calendar.current.component(.year, from: Date())
            && Calendar.current.component(.year, from: last) == Calendar.current.component(.year, from: Date()) ? "MMMd" : "yMMMd"
        return formatter.string(from: first, to: last)
    }

    var body: some View {
        let pending = creation?.pending(session: session) ?? []
        let recovery = restored.flatMap { pending.contains($0) ? $0 : nil }
        let request = recovery?.request ?? CreateTimePollRequest.collection(title: title, location: location,
            timeZone: calendar.timeZone.identifier, dates: candidateDateKeys, startMinute: startMinute,
            endMinute: endMinute, chooseActivityTogether: chooseActivityTogether)
        let now = max(lastBoundary, Date())
        let step = creation?.step(for: request, at: now) ?? .fresh
        let retryDeadline = creation?.retryDeadline(for: request)
        let validation = validate(at: now, recovery: recovery)
        let creating = creation?.creating == true
        Form {
            if let recovery {
                Section {
                    pendingSummary(recovery.request)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("time-poll-create-restored")
                    Button("Back to my draft") { restored = nil }
                        .accessibilityIdentifier("time-poll-create-back-to-draft")
                }
            } else {
                if !pending.isEmpty { pendingPlans(pending) }
                informationFields
            }
            if let message = validation.message, step != .retry {
                Text(message).font(.caption).foregroundStyle(SideSeatTheme.danger)
            }
        }
        .scrollContentBackground(.hidden)
        .contentMargins(.top, SideSeatTheme.spaceLG, for: .scrollContent)
        .listSectionSpacing(SideSeatTheme.spaceXL)
        .scrollDismissesKeyboard(.interactively)
        .background(SideSeatTheme.bgGrouped)
        .textFieldStyle(.plain).dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityIdentifier("plan-create-information")
        .navigationTitle("Start a plan").navigationBarTitleDisplayMode(.inline)
        .disabled(creating)
        .toolbar { ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction().disabled(creating)
                .accessibilityIdentifier("time-poll-create-cancel")
        }.ssStandaloneAction() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !titleFocused && !locationFocused, let creation {
                VStack(spacing: 0) {
                    if let issue = step.message, !creating {
                        Text(issue).font(.footnote).foregroundStyle(SideSeatTheme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(SideSeatTheme.spaceSM)
                            .accessibilityIdentifier("time-poll-create-error")
                    }
                    SSFlowActionDock(title: step.buttonTitle, detail: "", isLoading: creating,
                                     isEnabled: creation.login == PlanLogin(session) && !creation.completed && expiredConfirmation == nil &&
                                        !request.title.isEmpty && (step == .retry || validation.message == nil),
                                     accessibilityID: "time-poll-create-confirm") {
                        if step.requiresConfirmation {
                            guard expiredConfirmation == nil else { return }
                            expiredConfirmation = creation.expiredConfirmation(for: request, session: session)
                            confirmsAnother = expiredConfirmation != nil
                        } else {
                            submit(request, shown: step, deadline: validation.deadline)
                        }
                    }
                }.background(SideSeatTheme.surface)
            }
        }
        .ssFlowSheet(isSaving: creating)
        .onAppear { if creation == nil { creation = TimePollCreationStore(session: session) } }
        .onChange(of: PlanLogin(session)) { _, _ in
            confirmsAnother = false; expiredConfirmation = nil; restored = nil; dismiss()
        }
        .onChange(of: request) { _, _ in
            confirmsAnother = false; expiredConfirmation = nil
        }
        .ssActionPrompt(
            isPresented: $confirmsAnother,
            title: AppLocalization.string("Create another plan?"),
            message: step.message,
            systemImage: "calendar.badge.plus",
            onDismiss: { expiredConfirmation = nil },
            accessibilityIdentifier: "time-poll-create-expired-prompt"
        ) {
            let shown = expiredConfirmation
            return [
                SSActionPromptAction(id: "time-poll-create-expired-cancel", title: AppLocalization.string("Cancel"), role: .cancel) {
                    if expiredConfirmation == shown { expiredConfirmation = nil }
                },
                SSActionPromptAction(id: "time-poll-create-expired-confirm", title: AppLocalization.string("I checked my plans. Create a new one.")) {
                    guard let shown, expiredConfirmation == shown else { return }
                    expiredConfirmation = nil
                    submit(request, shown: step, deadline: validation.deadline, confirmation: shown)
                },
            ]
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            if (now < validation.deadline && validation.deadline <= date) ||
                retryDeadline.map({ now < $0 && $0 <= date }) == true { lastBoundary = date }
        }
    }

    private func pendingPlans(_ pending: [TimePollCreationStore.Pending]) -> some View {
        Section {
            Button {
                titleFocused = false; locationFocused = false; showsPending.toggle()
            } label: {
                Label("Unconfirmed plans", systemImage: showsPending ? "chevron.up" : "chevron.down")
            }.accessibilityIdentifier("time-poll-create-pending")
            if showsPending {
                ForEach(Array(pending.enumerated()), id: \.element.request) { index, item in
                    Button {
                        titleFocused = false; locationFocused = false
                        restored = item
                        showsPending = false
                    } label: {
                        pendingSummary(item.request)
                    }.accessibilityIdentifier("time-poll-create-restore-\(index)")
                }
            }
        }
    }

    // Keep the original civil dates and zone, even when today's picker can no
    // longer represent the request. The editable draft stays untouched.
    private func pendingSummary(_ request: CreateTimePollRequest) -> some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
            Text(verbatim: request.title).font(.headline)
            if let location = request.location, !location.isEmpty { Text(verbatim: location) }
            Text(verbatim: request.dates.joined(separator: ", ")).font(.footnote)
            Text(verbatim: "\(clock(request.startMinute)) – \(clock(request.endMinute)) · \(request.timeZone)")
                .font(.footnote)
            if request.chooseActivityTogether == true { Text("Friends can suggest activities").font(.footnote) }
        }.fixedSize(horizontal: false, vertical: true)
    }

    private func submit(_ request: CreateTimePollRequest, shown: TimePollCreationStore.Step, deadline: Date,
                        confirmation: TimePollCreationStore.ExpiredConfirmation? = nil) {
        guard let creation else { return }
        Task {
            if let poll = await creation.submit(request, shown: shown, deadline: deadline, session: session, confirmation: confirmation),
               creation.login == PlanLogin(session) { onCreate(poll) }
        }
    }

    private func hourPicker(_ label: LocalizedStringKey, selection: Binding<Int>, minutes: ClosedRange<Int>, id: String) -> some View {
        Menu {
            ForEach(Array(stride(from: minutes.lowerBound, through: minutes.upperBound, by: 30)), id: \.self) { minute in
                Button { selection.wrappedValue = minute } label: {
                    if selection.wrappedValue == minute {
                        Label(clock(minute), systemImage: "checkmark")
                    } else {
                        Text(clock(minute))
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(clock(selection.wrappedValue)).monospacedDigit()
                Image(systemName: "chevron.down").font(.caption2)
            }
        }.buttonStyle(SSActionButtonStyle(size: .compact))
            .accessibilityLabel(label).accessibilityValue(clock(selection.wrappedValue)).accessibilityIdentifier(id)
    }

    @ViewBuilder private var informationFields: some View {
        Section {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                TextField("Activity name", text: $title, prompt: Text("Activity name").foregroundStyle(SideSeatTheme.placeholderText), axis: .vertical)
                    .font(SideSeatTheme.Text.title).foregroundStyle(SideSeatTheme.textPrimary).lineLimit(1...3)
                    // The text view reports its own line height to accessibility.
                    // Give it the actual user setting outside the compact schedule controls.
                    .dynamicTypeSize(typeSize)
                    .focused($titleFocused).submitLabel(.done).onSubmit { titleFocused = false }
                    .onChange(of: title) { _, value in
                        guard value.contains(where: \.isNewline) else { return }
                        title = value.split(whereSeparator: \.isNewline).joined(separator: " ")
                        titleFocused = false
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Activity name").accessibilityIdentifier("time-poll-title")
                Divider()
                HStack(spacing: SideSeatTheme.spaceSM) {
                    Image(systemName: "mappin.and.ellipse").font(.system(size: 18)).frame(width: 20).foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField("Location (optional)", text: $location, prompt: Text("Location (optional)").foregroundStyle(SideSeatTheme.placeholderText))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .focused($locationFocused).submitLabel(.done).onSubmit { locationFocused = false }
                        .accessibilityLabel("Location (optional)").accessibilityIdentifier("unified-plan-location")
                }.font(.subheadline).frame(minHeight: 44)
            }.padding(.vertical, SideSeatTheme.spaceXS)
                .accessibilityElement(children: .contain).accessibilityIdentifier("plan-create-identity")
        }.listRowBackground(SideSeatTheme.surface)

        Section {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                Button {
                    titleFocused = false; locationFocused = false; showsDateOptions.toggle()
                } label: {
                    HStack(spacing: SideSeatTheme.spaceSM) {
                        Image(systemName: "calendar").font(.system(size: 18)).frame(width: 20).foregroundStyle(.secondary)
                        PlanAdaptiveRow {
                            Text("Candidate dates").foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        } trailing: {
                            Text(candidateDateSummary).fontWeight(.medium).foregroundStyle(SideSeatTheme.textPrimary)
                        }
                        Image(systemName: showsDateOptions ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
                    }.frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(SSActionButtonStyle())
                    .accessibilityIdentifier("plan-date-options")
                    .accessibilityValue(AppLocalization.string(showsDateOptions ? "Expanded" : "Collapsed"))
                if showsDateOptions {
                    MultiDatePicker("Choose dates", selection: Binding(get: { dates }, set: {
                        dates = TimePollTimetable.normalizedDates($0, calendar: calendar)
                    }), in: calendar.startOfDay(for: Date())...)
                        .environment(\.calendar, calendar).environment(\.dynamicTypeSize, typeSize)
                        .accessibilityIdentifier("time-poll-dates")
                    Button("Clear dates") { dates.removeAll() }
                        .buttonStyle(SSActionButtonStyle(size: .compact))
                        .disabled(dates.isEmpty)
                        .accessibilityIdentifier("time-poll-dates-clear")
                        .frame(maxWidth: .infinity)
                }
                Divider()
                HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                    Image(systemName: "clock").font(.system(size: 18)).frame(width: 20, height: 44).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: typeSize.isAccessibilitySize ? SideSeatTheme.spaceMD : SideSeatTheme.spaceXS) {
                        PlanAdaptiveRow {
                            Text("Daily time range").foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        } trailing: {
                            HStack(spacing: 4) {
                                hourPicker("From", selection: $startMinute, minutes: 0...1410, id: "time-poll-from")
                                Text("–").foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                hourPicker("Until", selection: $endMinute, minutes: 30...1440, id: "time-poll-until")
                            }.fixedSize(horizontal: true, vertical: false)
                        }.frame(minHeight: 44)
                        Text(calendar.timeZone.identifier).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .accessibilityIdentifier("plan-create-timezone")
                    }
                }.font(.subheadline).accessibilityElement(children: .contain).accessibilityIdentifier("plan-create-hours")
                Divider()
                Button {
                    chooseActivityTogether.toggle(); titleFocused = false; locationFocused = false
                } label: {
                    HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                        Image(systemName: chooseActivityTogether ? "checkmark.square.fill" : "square")
                            .font(.system(size: 20)).frame(width: 20, height: 22)
                        Text("Friends can suggest activities").fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }.font(.subheadline).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(SideSeatTheme.utilityAction)
                    .accessibilityIdentifier("plan-start-together")
                    .accessibilityValue(AppLocalization.string(chooseActivityTogether ? "Selected" : "Not selected"))
                    .accessibilityAddTraits(chooseActivityTogether ? .isSelected : [])
            }.padding(.vertical, SideSeatTheme.spaceXS)
                .accessibilityElement(children: .contain).accessibilityIdentifier("plan-create-schedule")
        }.listRowBackground(SideSeatTheme.surface)
    }
    private func validate(at now: Date, recovery: TimePollCreationStore.Pending?) -> (message: String?, deadline: Date) {
        if let recovery {
            let ended = recovery.deadline <= now
            return (ended ? AppLocalization.string("Choose a future end time for at least one candidate date.") : nil,
                    recovery.deadline)
        }
        if title.count > 120 { return (AppLocalization.string("Keep the plan title within 120 characters."), .distantPast) }
        if location.count > 200 { return (AppLocalization.string("Keep the location within 200 characters."), .distantPast) }
        if dates.isEmpty { return (AppLocalization.string("Choose at least one date."), .distantPast) }
        if dates.count > 31 { return (AppLocalization.string("Choose up to 31 dates."), .distantPast) }
        if endMinute <= startMinute { return (AppLocalization.string("End time must be after start time."), .distantPast) }
        let missing = AppLocalization.string("The selected time does not exist in this time zone. Choose another time.")
        var deadline = Date.distantPast
        for components in dates {
            guard let day = calendar.date(from: components) else { return (missing, .distantPast) }
            for minute in [startMinute, endMinute] {
                switch TimePollLocalBoundary.resolve(day: day, minute: minute, calendar: calendar) {
                case .missing: return (missing, .distantPast)
                case .repeated: return (AppLocalization.string("This local time occurs twice. Choose another start or end time."), .distantPast)
                case .unique(let time): if minute == endMinute { deadline = max(deadline, time) }
                }
            }
        }
        if deadline <= now {
            return (AppLocalization.string("Choose a future end time for at least one candidate date."), deadline)
        }
        return (nil, deadline)
    }
}

struct TimePollEditorAccess: Equatable {
    let information: Bool
    let activity: Bool

    init(_ poll: NativeTimePoll?) {
        guard let poll, !poll.needsWebEditor, poll.planningPhase == "COLLECTING" else {
            information = false
            activity = false
            return
        }
        information = poll.isOwner && poll.activitySelection?.selectedIdeaId == nil
        activity = poll.activitySelection?.isOpen == true
    }
}

struct TimePollDetailView: View {
    @Environment(SessionStore.self) private var session
    @Environment(RouterPath.self) private var router: RouterPath?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var store: TimePollStore
    @State private var showsDelete = false
    @State private var showsCancelPlan = false
    @State private var cancellation: PollCancellationSnapshot?
    @State private var cancellationIssue: String?
    @State private var deleting = false
    @State private var showsInvitationSettings = false
    @State private var sendingInvitations = false
    @State private var showsPeople = false
    @State private var showsSharing = false
    @State private var restoredFinalDraft = false
    @State private var preparedInvitation = false
    @State private var editingInformation = false
    @State private var editingActivity = false
    @State private var activityDraftTitle = ""
    @State private var pickingFinalTime = false
    @State private var finalSelected = Set<Int>()
    private var finalRange: TimePollFinalRange? {
        guard let poll = store.poll else { return nil }
        if poll.hasFixedTime, let start = poll.chosenStart, let end = poll.chosenEnd { return .init(start: start, end: end) }
        return TimePollFinalRange.selected(finalSelected, slots: poll.finalTimeSlots)
    }
    @State private var extraInviteeIDs = Set<String>()
    @State private var originalInviteeIDs = Set<String>()
    @State private var reviewRoster = false
    @State private var invitationActivityID: String?
    @State private var invitationCapacity = PlanInvitationCapacity()
    @State private var choosingAgain = false
    @State private var now = Date()

    init(token: String) { _store = State(initialValue: TimePollStore(token: token)) }

    private var cancellationTarget: PollCancellationSnapshot? {
        PollCancellationSnapshot(store.poll, generation: session.authorizationGeneration, at: max(now, Date()))
    }

    var body: some View {
        VStack(spacing: SideSeatTheme.spaceMD) {
            if let cancellationIssue {
                HStack {
                    Text(cancellationIssue).font(.footnote).foregroundStyle(SideSeatTheme.danger)
                        .accessibilityIdentifier("time-poll-cancel-issue")
                    Button("Close", systemImage: "xmark") { self.cancellationIssue = nil }
                        .labelStyle(.iconOnly).buttonStyle(SSActionButtonStyle(size: .toolbar))
                }.padding(.horizontal, SideSeatTheme.spaceMD)
            }
            if let poll = store.poll {
                if poll.planningPhase(at: now) == "EXPIRED" {
                    ExpiredTimePollView(poll: poll, store: store) { dismiss() }
                } else if poll.planningPhase == "COLLECTING" || choosingAgain {
                collectionSurface(poll)
                if let failure = store.failure {
                    HStack {
                        Text(failure.message).font(.caption).foregroundStyle(SideSeatTheme.danger)
                        if failure.action != .edit, !poll.isOwner || (!pickingFinalTime && !poll.hasFixedTime) {
                            Button("Retry") {
                                switch failure.action {
                                case .deletion: showsDelete = true
                                case .availability: Task { await submitAvailability() }
                                case .refresh: Task { await store.load(session: session) }
                                case .edit: break
                                }
                            }.disabled(deleting || sendingInvitations || !store.canMutate)
                        }
                    }.padding(.horizontal, SideSeatTheme.spaceMD)
                }
                } else {
                    UnifiedPlanConfirmationView(poll: poll, store: store) {
                        choosingAgain = true
                        beginFinalSelection(poll)
                    }
                }
            } else if let error = store.error {
                ContentUnavailableView {
                    if store.isUnavailable {
                        Label("Plan unavailable", systemImage: "calendar.badge.exclamationmark")
                    } else {
                        Label("Couldn't load the poll", systemImage: "wifi.exclamationmark")
                    }
                } description: {
                    if store.isUnavailable {
                        Text("The plan may have been deleted, or you may no longer have access.")
                    } else {
                        Text(error)
                    }
                } actions: { Button("Retry") { Task { await store.load(session: session) } } }
                .accessibilityIdentifier(store.isUnavailable ? "plan-detail-unavailable" : "plan-detail-load-error")
            } else { loadingSurface }
        }
        .padding(.top, SideSeatTheme.spaceSM)
        .background(SideSeatTheme.bg)
        .navigationTitle(pickingFinalTime ? "Choose final time" : "Plan together").navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(pickingFinalTime || sendingInvitations)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let poll = store.poll, !editingInformation && !editingActivity, poll.planningPhase == "COLLECTING" || choosingAgain {
                collectionFooter(poll)
            }
        }
        .toolbar {
            if pickingFinalTime || sendingInvitations {
                ToolbarItem(placement: .topBarLeading) {
                    Button { cancelFinalSelection() } label: { Label("Back to plan", systemImage: "chevron.left").labelStyle(.iconOnly) }
                        .buttonStyle(SSActionButtonStyle(size: .toolbar))
                        .accessibilityIdentifier("time-poll-cancel-final")
                        .disabled(sendingInvitations || store.acting)
                }.ssStandaloneAction()
            }
            if let poll = store.poll, !editingInformation && !editingActivity {
                if poll.isOwner {
                if choosingAgain || cancellationTarget != nil || ["COLLECTING", "CANCELLED", "EXPIRED"].contains(poll.planningPhase) {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if (poll.planningPhase == "COLLECTING" || choosingAgain) && !poll.needsWebEditor {
                            Button("Edit invitation", systemImage: "person.badge.plus") {
                                prepareInvitation(poll); showsInvitationSettings = true
                            }.accessibilityIdentifier("unified-plan-edit-invitation")
                        }
                        if !pickingFinalTime, let shown = cancellationTarget {
                            Button("Cancel plan", role: .destructive) {
                                guard shown == cancellationTarget else {
                                    cancellationIssue = PollCancellationSnapshot.changedMessage
                                    return
                                }
                                cancellationIssue = nil
                                cancellation = shown
                                showsCancelPlan = true
                            }.accessibilityIdentifier("unified-plan-cancel")
                        }
                        if !pickingFinalTime && ["COLLECTING", "CANCELLED", "EXPIRED"].contains(poll.planningPhase) { Button("Delete poll", role: .destructive) { showsDelete = true } }
                    } label: { Image(systemName: "ellipsis") }
                    .buttonStyle(SSActionButtonStyle(size: .toolbar)).accessibilityIdentifier("time-poll-menu")
                    .disabled(sendingInvitations || !store.canMutate || cancellation != nil)
                }.ssStandaloneAction()
                }
                } else if poll.canReportOrganizer == true {
                    ToolbarItem(placement: .topBarTrailing) {
                        PlanSafetyMenu(token: poll.token) { dismiss() }
                    }.ssStandaloneAction()
                }
            }
        }
        .onChange(of: cancellationTarget) { _, current in
            if let cancellation, cancellation != current {
                self.cancellation = nil
                showsCancelPlan = false
                cancellationIssue = PollCancellationSnapshot.changedMessage
            }
        }
        .ssActionPrompt(
            isPresented: $showsCancelPlan,
            title: AppLocalization.string("Cancel this plan for everyone?"),
            message: AppLocalization.string("Everyone will see that this plan is cancelled. Its calendar entries will be removed."),
            systemImage: "calendar.badge.minus",
            tint: SideSeatTheme.danger,
            onDismiss: { cancellation = nil },
            accessibilityIdentifier: "time-poll-cancel-prompt"
        ) {
            let shown = cancellation
            return [
                SSActionPromptAction(id: "time-poll-cancel-keep", title: AppLocalization.string("Keep plan"), role: .cancel) {
                    if cancellation == shown { cancellation = nil }
                },
                SSActionPromptAction(id: "time-poll-cancel-confirm", title: AppLocalization.string("Cancel plan"), systemImage: "calendar.badge.minus", role: .destructive) {
                    guard let shown, cancellation == shown else { return }
                    cancellation = nil
                    Task { cancellationIssue = await store.cancelInvitation(from: shown, session: session) }
                },
            ]
        }
        .ssActionPrompt(
            isPresented: $showsDelete,
            title: AppLocalization.string("Delete this poll and all responses?"),
            message: AppLocalization.string("This deletes the plan and everyone's availability responses."),
            systemImage: "trash.fill",
            tint: SideSeatTheme.danger,
            accessibilityIdentifier: "time-poll-delete-prompt"
        ) {
            [
                SSActionPromptAction(id: "time-poll-delete-keep", title: AppLocalization.string("Keep plan"), role: .cancel) {},
                SSActionPromptAction(id: "time-poll-delete-confirm", title: AppLocalization.string("Delete poll"), systemImage: "trash.fill", role: .destructive) {
                    Task { await delete() }
                },
            ]
        }
        .sheet(isPresented: $showsInvitationSettings) {
            if let poll = store.poll {
                PlanInvitationSettingsView(poll: poll, store: store, extraInviteeIDs: $extraInviteeIDs,
                    capacity: $invitationCapacity).dynamicTypeSize(typeSize)
            }
        }
        .sheet(isPresented: $showsPeople) {
            if let poll = store.poll {
                PlanPeopleView(poll: poll).dynamicTypeSize(typeSize)
            }
        }
        .sheet(isPresented: $showsSharing) {
            if let poll = store.poll { PlanShareSheet(poll: poll, store: store).dynamicTypeSize(typeSize) }
        }
        .onChange(of: TimePollEditorAccess(store.poll)) { _, access in
            // A refresh can remove the editor and its Cancel button together.
            if !access.information { editingInformation = false }
            if !access.activity { editingActivity = false }
        }
        .onChange(of: finalSelected) { _, _ in persistFinalDraft() }
        .onChange(of: pickingFinalTime) { _, _ in persistFinalDraft() }
        .onChange(of: extraInviteeIDs) { _, _ in persistFinalDraft() }
        .onChange(of: invitationActivityID) { _, value in
            if value != nil, let poll = store.poll { prepareInvitation(poll) }
            persistFinalDraft()
        }
        .onChange(of: invitationCapacity) { _, _ in persistFinalDraft() }
        .onChange(of: store.poll?.token) { _, token in
            if token != nil {
                restoreFinalDraft()
            } else {
                showsSharing = false; showsPeople = false; showsDelete = false
                restoredFinalDraft = false
                resetInvitationEditor()
            }
        }
        .onChange(of: store.poll?.invitationVersion) { previous, _ in
            // Losing access is not a new invitation. Keep the saved draft for a
            // later read of this account and version.
            guard previous != nil, store.poll != nil else { return }
            resetInvitationEditor()
            if let userID = session.currentUser?.id {
                UserDefaults.standard.removeObject(forKey: TimePollFinalDraft.key(userID: userID, token: store.token))
            }
        }
        .task {
            await store.load(session: session)
            restoreFinalDraft()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                if scenePhase == .active && !sendingInvitations { await store.refreshIfDue(session: session) }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { if !sendingInvitations { await store.load(session: session) } } }
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatPlansNeedsRefresh)) { _ in
            Task {
                guard !sendingInvitations else { return }
                await store.load(session: session)
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            if let poll = store.poll,
               [poll.expirationDate, poll.chosenStart].compactMap({ $0 }).contains(where: { now < $0 && $0 <= date }) {
                now = date
            }
        }
    }

    private func editsTimetable(_ poll: NativeTimePoll) -> Bool {
        poll.planningPhase == "COLLECTING" && !poll.hasFixedTime && !choosingAgain && !pickingFinalTime
    }

    private var loadingSurface: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                    if let preview = router?.planPreview(for: store.token) {
                        Text(preview.title).font(.title2.bold())
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("time-poll-loading-title")
                        Group {
                            if let start = preview.chosenStart, let end = preview.chosenEnd {
                                PlanCardSchedule(start: start, end: end, timeZone: preview.timeZone)
                            } else {
                                Text(dateRange(preview.dates) + " · " + preview.timeZone)
                                    .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }.accessibilityIdentifier("time-poll-loading-dates")
                    } else {
                        RoundedRectangle(cornerRadius: 6)
                            .fill(SideSeatTheme.separator.opacity(0.5)).frame(width: 200, height: 28)
                            .accessibilityHidden(true)
                    }
                }
                VStack(spacing: 0) {
                    RoundedRectangle(cornerRadius: 4)
                        .fill(SideSeatTheme.separator.opacity(0.4)).frame(height: 24)
                        .padding(SideSeatTheme.spaceMD)
                    ForEach(0..<6) { _ in
                        Divider()
                        HStack(spacing: 0) {
                            ForEach(0..<4) { column in
                                if column > 0 { Divider() }
                                Color.clear.frame(maxWidth: .infinity)
                            }
                        }.frame(height: 44)
                    }
                }
                .background(SideSeatTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius))
                .accessibilityHidden(true)
            }.padding(.horizontal, SideSeatTheme.screenHorizontal)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Loading plan")
        .accessibilityIdentifier("time-poll-loading")
    }

    private func collectionSurface(_ poll: NativeTimePoll) -> some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: SideSeatTheme.spaceSM) {
                    collectionHeader(poll)
                    if poll.hasFixedTime, let start = poll.chosenStart, let end = poll.chosenEnd {
                        InvitationTimetableView(start: start, end: end, timeZone: poll.timeZone, isDraft: true)
                            .padding(.horizontal, SideSeatTheme.spaceMD)
                    } else {
                        PlanAdaptiveRow {
                            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                                Text(dateRange(poll.dates) + (poll.planningPhase == "COLLECTING" ? "" : "\n" + poll.timeZone))
                                    .accessibilityIdentifier("time-poll-date-range")
                                if poll.planningPhase == "COLLECTING" {
                                    let status = poll.presentation(at: now).status
                                    Label {
                                        Text((status == .findingTime ? AppLocalization.string("Collecting availability") : status.title) + " · " + poll.timeZone)
                                    } icon: {
                                        Circle().fill(SideSeatTheme.textSecondaryStrong.opacity(0.6))
                                            .frame(width: 5, height: 5).accessibilityHidden(true)
                                    }.accessibilityIdentifier("plan-display-status")
                                }
                            }.font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityElement(children: .contain).accessibilityIdentifier("plan-collection-metadata")
                        } trailing: {
                            PlanResponseSummary(poll: poll) { showsPeople = true }
                        }.padding(.horizontal, SideSeatTheme.screenHorizontal)
                        TimePollGrid(table: poll.timetable, selected: $store.selected, editable: editsTimetable(poll), pickingFinalTime: pickingFinalTime, finalSelected: $finalSelected,
                            chooseNoFreeTime: !poll.didRespond && store.selected.isEmpty ? { store.chooseNoFreeTime() } : nil) {}
                            .disabled(store.acting || sendingInvitations).allowsHitTesting(!store.acting && !sendingInvitations)
                            .id("plan-timetable")
                    }
                }
            }.scrollDismissesKeyboard(.interactively)
                .accessibilityIdentifier("time-poll-detail-scroll")
                .onChange(of: pickingFinalTime) { _, picking in
                    if picking { reader.scrollTo("plan-timetable", anchor: .top) }
                }
        }
    }

    private func collectionHeader(_ poll: NativeTimePoll) -> some View {
        let access = TimePollEditorAccess(poll)
        return VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            PlanInlineInformation(poll: poll, store: store,
                editable: access.information,
                showsSharing: !editingActivity, editing: $editingInformation)
                .disabled(!store.canMutate)
            if pickingFinalTime {
                Label("Choose the invitation time. Your availability stays unchanged.", systemImage: "calendar.badge.clock")
                    .font(.subheadline).foregroundStyle(SideSeatTheme.statusWarningText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("plan-final-time-context")
            }
            if let activity = poll.collaboration?.activityType, !activity.isEmpty, activity != poll.title {
                Label(activity, systemImage: "figure.socialdance").font(.subheadline)
            }
            if access.activity {
                PlanActivityIdeasView(poll: poll, store: store, draftTitle: $activityDraftTitle,
                    showsSuggestion: $editingActivity, selectedActivityID: $invitationActivityID,
                    selectingFinalTime: pickingFinalTime)
            }
            if poll.hasFixedTime {
                Text(dateRange(poll.dates) + " · " + poll.timeZone).font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("time-poll-date-range")
            }
        }.padding(.horizontal, SideSeatTheme.screenHorizontal).disabled(sendingInvitations)
    }

    private func collectionFooter(_ poll: NativeTimePoll) -> some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            if poll.needsWebEditor {
                Link(destination: poll.editorURL) {
                    Label(poll.isOwner ? "Review options and invite on the web" : "Choose preferences on the web",
                          systemImage: "safari")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }.accessibilityIdentifier("plan-web-options")
                Text("Sign in with the same SideSeat account to continue this collaborative plan.")
                    .font(.footnote).foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
            if pickingFinalTime && !poll.needsWebEditor {
                if !poll.hasFixedTime {
                    FinalTimeControls(slots: poll.finalTimeSlots, timeZone: poll.timeZone, selection: $finalSelected)
                }
                invitationAction(poll)
                if poll.activitySelection?.isOpen == true {
                    Button("Share for activity ideas") { showsSharing = true }
                        .buttonStyle(SSActionButtonStyle(size: .compact)).frame(maxWidth: .infinity)
                        .disabled(sendingInvitations || !store.canMutate)
                        .accessibilityIdentifier("plan-share-activity-ideas")
                }
            } else {
                if editsTimetable(poll) {
                    saveStatus(poll)
                    let layout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(spacing: SideSeatTheme.spaceSM))
                        : AnyLayout(HStackLayout(spacing: SideSeatTheme.spaceSM))
                    layout {
                        if !store.saved {
                            PlanActionButton(title: AppLocalization.string(poll.didRespond ? "Save changes" : poll.isOwner ? "Submit and share" : "Submit my availability"), symbol: "checkmark", kind: .commit,
                                             isLoading: store.saving, accessibilityID: "time-poll-submit") {
                                Task { await submitAvailability() }
                            }.disabled(!store.hasChanges || store.saving || store.acting)
                        }
                        if poll.isOwner && !poll.needsWebEditor {
                            PlanActionButton(title: AppLocalization.string("Choose final time"), symbol: "calendar.badge.clock", kind: .edit,
                                accessibilityID: "unified-plan-invite-window") { beginFinalSelection(poll) }
                                .disabled(!store.canMutate || poll.slots.isEmpty)
                        }
                    }
                }
                if poll.isOwner && poll.hasFixedTime && !poll.needsWebEditor {
                    invitationAction(poll)
                }
                if !poll.isOwner {
                    Text("Wait for the organizer's invitation")
                        .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .accessibilityIdentifier("plan-participant-next-step")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(SideSeatTheme.spaceMD).background(SideSeatTheme.surface)
        .overlay(alignment: .top) { Divider() }
    }

    private func invitationIDs(_ poll: NativeTimePoll) -> Set<String> {
        if !preparedInvitation { return poll.invitationParticipantIDs(adding: []) }
        return extraInviteeIDs.intersection(Set(poll.invitationCandidates.filter { !$0.isMe }.map(\.id)))
    }

    private func invitationFriendCount(_ poll: NativeTimePoll) -> Int {
        let ownIDs = Set((poll.participants + poll.invitationCandidates).filter(\.isMe).map(\.id))
        return invitationIDs(poll).subtracting(ownIDs).count
    }

    private func invitationAction(_ poll: NativeTimePoll) -> some View {
        let friends = invitationFriendCount(poll)
        let capacity = preparedInvitation ? invitationCapacity : poll.invitationCapacity(friends: friends)
        let canSend = capacity.canSend(friends: friends)
        let needsActivity = poll.activitySelection?.isOpen == true
        let hasActivity = (poll.activitySelection?.ideas ?? []).contains { $0.id == invitationActivityID }
        return VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
            if let warning = capacity.warningKey(friends: friends) {
                Text(AppLocalization.string(warning)).font(.caption).foregroundStyle(SideSeatTheme.statusWarningText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("unified-plan-invitation-limit-warning")
            }
            if reviewRoster || !canSend {
                Button("Review invitation list") {
                    prepareInvitation(poll); reviewRoster = false; showsInvitationSettings = true
                }.accessibilityIdentifier("unified-plan-review-changes")
            }
            Text(friends == 0 && capacity.isOpen ? AppLocalization.string("Friends can confirm through the invitation link.")
                 : String(format: AppLocalization.string("Send invitations to %d people"), friends))
                .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("unified-plan-invitation-summary")
            if preparedInvitation && (poll.invitationVersion ?? 0) > 0 {
                let changed = originalInviteeIDs.symmetricDifference(invitationIDs(poll))
                ForEach(poll.invitationCandidates.filter { changed.contains($0.id) }) { person in
                    Text((extraInviteeIDs.contains(person.id) ? AppLocalization.string("Added to invitation") : AppLocalization.string("Not invited this time")) + " · " + person.displayName)
                        .font(.footnote).fixedSize(horizontal: false, vertical: true)
                }
            }
            if needsActivity && !hasActivity {
                Text("Choose an activity above before sending invitations.")
                    .font(.caption).foregroundStyle(SideSeatTheme.statusWarningText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("unified-plan-activity-required")
            }
            PlanActionButton(title: AppLocalization.string(friends == 0 ? "Create invitation link" : "Send invitations"),
                symbol: "paperplane.fill", kind: .commit, isLoading: sendingInvitations || store.acting,
                accessibilityID: "unified-plan-send-invitations") {
                Task { await sendInvitations() }
            }.disabled(finalRange == nil || sendingInvitations || reviewRoster || !store.canMutate ||
                !canSend || (needsActivity && !hasActivity))
        }
    }

    private func prepareInvitation(_ poll: NativeTimePoll) {
        guard !preparedInvitation else { return }
        preparedInvitation = true
        originalInviteeIDs = poll.selectedInviteeIDs
        extraInviteeIDs = poll.invitationParticipantIDs(adding: []).subtracting(poll.invitationCandidates.filter(\.isMe).map(\.id))
        invitationActivityID = invitationActivityID ?? poll.activitySelection?.selectedIdeaId
        invitationCapacity = poll.invitationCapacity(friends: invitationFriendCount(poll))
        if finalSelected.isEmpty, let start = poll.chosenStart, let end = poll.chosenEnd {
            finalSelected = Set(poll.finalTimeSlots.filter { $0.start >= start && $0.end <= end }.map(\.id))
        }
    }

    private func beginFinalSelection(_ poll: NativeTimePoll) {
        prepareInvitation(poll)
        pickingFinalTime = true
    }

    private func sendInvitations() async {
        guard let poll = store.poll, poll.isOwner, let range = finalRange, !sendingInvitations, store.canMutate else { return }
        prepareInvitation(poll)
        guard !reviewRoster, invitationCapacity.canSend(friends: invitationFriendCount(poll)) else { return }
        let generation = session.authorizationGeneration
        sendingInvitations = true
        defer { sendingInvitations = false }
        // Explicitly refresh before deriving recipients; a failed GET must never send an old roster.
        guard await store.load(session: session), generation == session.authorizationGeneration,
              let fresh = store.poll, fresh.isOwner, fresh.invitationVersion == poll.invitationVersion,
              ["COLLECTING", "INVITING"].contains(fresh.planningPhase) else { return }
        if fresh.selectedInviteeIDs != originalInviteeIDs || invitationIDs(fresh) != extraInviteeIDs {
            // A new RSVP can change the roster without bumping the invitation version.
            originalInviteeIDs = fresh.selectedInviteeIDs
            extraInviteeIDs = fresh.selectedInviteeIDs
            reviewRoster = true
            return
        }
        guard invitationCapacity.canSend(friends: invitationFriendCount(fresh)) else { return }
        if fresh.activitySelection?.isOpen == true {
            guard let activityID = invitationActivityID,
                  fresh.activitySelection?.ideas?.contains(where: { $0.id == activityID }) == true else { return }
            await store.mutate("activities/choose", body: ChoosePlanActivityRequest(ideaId: activityID), session: session)
            guard store.error == nil, generation == session.authorizationGeneration else { return }
        }
        guard let current = store.poll, generation == session.authorizationGeneration, current.isOwner,
              current.invitationVersion == poll.invitationVersion,
              invitationCapacity.canSend(friends: invitationFriendCount(current)) else { return }
        await store.mutate("invitations", body: SendPollInvitationsRequest(
            start: ISO8601DateFormatter().string(from: range.start), end: ISO8601DateFormatter().string(from: range.end),
            attendeeIds: invitationIDs(current).sorted(), version: current.invitationVersion ?? 0,
            linkParticipantCount: invitationCapacity.linkParticipantCount, linkJoinOpen: invitationCapacity.isOpen,
            previousAttendeeIds: originalInviteeIDs.sorted()), session: session)
        if store.error == nil && store.poll?.planningPhase == "INVITING" {
            choosingAgain = false; pickingFinalTime = false
        }
    }

    private func submitAvailability() async {
        let shareAfterSubmission = store.poll?.isOwner == true && store.poll?.didRespond == false
        await store.submit(session: session)
        if shareAfterSubmission && store.saved && !store.submissionFailed { showsSharing = true }
    }

    private func resetInvitationEditor() {
        choosingAgain = false; pickingFinalTime = false; finalSelected = []; preparedInvitation = false
        extraInviteeIDs = []; invitationActivityID = nil; invitationCapacity = .init()
        originalInviteeIDs = []; reviewRoster = false; showsInvitationSettings = false
    }

    private func restoreFinalDraft() {
        guard !restoredFinalDraft, let poll = store.poll, let userID = session.currentUser?.id else { return }
        restoredFinalDraft = true
        guard poll.isOwner, ["COLLECTING", "INVITING"].contains(poll.planningPhase),
              var draft = TimePollFinalDraft.load(userID: userID, token: store.token),
              draft.invitationVersion == (poll.invitationVersion ?? 0) else { return }
        finalSelected = draft.selected.intersection(Set(poll.finalTimeSlots.map(\.id)))
        extraInviteeIDs = (draft.extraInviteeIDs ?? []).intersection(Set(poll.invitationCandidates.map(\.id)))
        invitationActivityID = draft.activityID
        invitationCapacity = draft.invitationCapacity(expectedCount: poll.expectedCount)
        // Old drafts only stored additional contacts and once automatically
        // merged all respondents. Do not recover that broader roster.
        preparedInvitation = draft.extraInviteeIDs != nil && draft.originalInviteeIDs == poll.selectedInviteeIDs
        originalInviteeIDs = poll.selectedInviteeIDs
        if !preparedInvitation {
            extraInviteeIDs = []
            invitationCapacity = .init()
            reviewRoster = draft.originalInviteeIDs != nil
        }
        if draft.choosingFinal || draft.next == .review {
            choosingAgain = poll.planningPhase == "INVITING"
            beginFinalSelection(poll)
        }
        draft.next = nil; draft.save(userID: userID, token: store.token)
    }

    private func persistFinalDraft() {
        guard restoredFinalDraft, preparedInvitation, let poll = store.poll, poll.isOwner,
              ["COLLECTING", "INVITING"].contains(poll.planningPhase), let userID = session.currentUser?.id else { return }
        TimePollFinalDraft(selected: finalSelected, choosingFinal: pickingFinalTime,
            invitationVersion: poll.invitationVersion ?? 0, extraInviteeIDs: extraInviteeIDs,
            originalInviteeIDs: originalInviteeIDs, activityID: invitationActivityID,
            linkParticipantCount: invitationCapacity.linkParticipantCount,
            closedLinkLimit: invitationCapacity.isOpen ? nil : invitationCapacity.limit)
            .save(userID: userID, token: store.token)
    }

    private func cancelFinalSelection() {
        pickingFinalTime = false
        if choosingAgain { choosingAgain = false }
    }

    private func saveStatus(_ poll: NativeTimePoll) -> some View {
        let failed = store.submissionFailed && !store.saving
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: SideSeatTheme.spaceSM))
        return layout {
            HStack(spacing: SideSeatTheme.spaceSM) {
                if store.saving { ProgressView().controlSize(.small) }
                else { Image(systemName: failed ? "exclamationmark.circle" : store.saved ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(failed ? SideSeatTheme.danger : store.saved ? SideSeatTheme.statusSuccessText : SideSeatTheme.textSecondaryStrong) }
                Text(store.saving ? "Submitting…" : failed ? "Couldn't submit" : store.saved ? (poll.mySlotIds.isEmpty ? "No free time" : "Availability submitted") : store.restoredDraft ? "Draft restored · not submitted" : "Not submitted")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(store.saved ? SideSeatTheme.statusSuccessText : SideSeatTheme.textPrimary)
                    .accessibilityIdentifier(store.saved ? "time-poll-saved" : "time-poll-save-state")
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            Text(failed ? AppLocalization.string("Your choices are kept. Please retry.") : selectionSummary(poll))
                .font(.caption).foregroundStyle(.secondary)
                .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : nil, alignment: .leading)
                .accessibilityIdentifier("time-poll-selection-summary")
        }.dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func selectionSummary(_ poll: NativeTimePoll) -> String {
        let slots = poll.slots.filter { store.selected.contains($0.id) }
        return TimePollSelection.summary(days: Set(slots.map(\.date)).count,
                                         duration: slots.reduce(0.0) { $0 + $1.end.timeIntervalSince($1.start) },
                                         language: AppLocalization.selectedLanguage)
    }

    private func dateRange(_ dates: [String]) -> String {
        let input = DateFormatter(); input.locale = Locale(identifier: "en_US_POSIX"); input.dateFormat = "yyyy-MM-dd"
        let output = DateFormatter(); output.locale = AppLocalization.selectedLanguage.locale; output.setLocalizedDateFormatFromTemplate("MMMd")
        let labels = dates.compactMap { input.date(from: $0).map { output.string(from: $0) } }
        guard let first = labels.first, let last = labels.last else { return "" }
        return labels.count == 1 ? first : "\(first) – \(last)"
    }

    private func delete() async {
        struct Result: Decodable, Sendable { let deleted: Bool }
        guard !deleting, store.poll != nil else { return }
        deleting = true
        defer { deleting = false }
        let epoch = session.authorizationGeneration
        do {
            let _: APIEnvelope<Result> = try await session.sendAuthorized("/api/v1/time-polls/\(store.token)", method: .delete)
            if epoch == session.authorizationGeneration { dismiss() }
        } catch {
            if epoch == session.authorizationGeneration { store.showDeletionError(error) }
        }
    }
}

private struct TimePollGrid: View {
    let table: TimePollTimetable
    @Binding var selected: Set<Int>
    let editable: Bool
    let pickingFinalTime: Bool
    @Binding var finalSelected: Set<Int>
    var chooseNoFreeTime: (() -> Void)? = nil
    let onSave: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var dragStart: (Int, Int)?
    @State private var original = Set<Int>()
    @State private var preview: Set<Int>?
    @State private var selecting = true
    private var selection: Set<Int> { pickingFinalTime ? finalSelected : selected }
    private var cellHeight: CGFloat { typeSize.isAccessibilitySize ? 64 : 44 }
    private var labelWidth: CGFloat { typeSize.isAccessibilitySize ? 120 : 60 }
    private var headerHeight: CGFloat { typeSize.isAccessibilitySize ? (pickingFinalTime ? 72 : 128) : 48 }
    private var viewportHeight: CGFloat { typeSize.isAccessibilitySize ? 320 : 352 }
    private var gridSlots: [NativeTimePoll.Slot] { pickingFinalTime ? table.finalTimeSlots : table.slots }

    var body: some View {
        let cells = TimePollSelection.cells(gridSlots)
        let rows = table.dates.map { date in cells.filter { $0.date == date } }.max(by: { $0.count < $1.count })?.map(\.row) ?? []
        let lookup = Dictionary(uniqueKeysWithValues: cells.map { ("\($0.date)|\($0.row)", $0) })
        VStack(spacing: SideSeatTheme.spaceSM) {
            if pickingFinalTime {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: SideSeatTheme.spaceMD) { finalLegendLabels }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 4) { finalLegendLabels }
                }.font(.caption).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, SideSeatTheme.spaceMD)
                    .accessibilityIdentifier("time-poll-final-legend")
            }
            GeometryReader { geometry in
                if pickingFinalTime {
                    finalTimetable(cells: cells, rows: rows, lookup: lookup, width: geometry.size.width)
                } else {
                    timetable(cells: cells, rows: rows, lookup: lookup, width: geometry.size.width)
                }
            }
            .frame(height: headerHeight + (pickingFinalTime ? viewportHeight : cellHeight * CGFloat(rows.count)))
            .accessibilityElement(children: .contain).accessibilityIdentifier("time-poll-grid")
            if editable, let chooseNoFreeTime {
                HStack {
                    Spacer(minLength: 0)
                    Button("No free time", action: chooseNoFreeTime)
                        .font(.caption).frame(minHeight: 44).accessibilityIdentifier("time-poll-none")
                }.padding(.horizontal, SideSeatTheme.spaceMD)
            }
        }
        .onChange(of: editable) { _, _ in clearPreview() }
        .onChange(of: pickingFinalTime) { _, _ in clearPreview() }
        .onDisappear { clearPreview() }
    }

    private var finalLegendLabels: some View {
        Group {
            Label("My availability", systemImage: "checkmark.circle.fill").foregroundStyle(SideSeatTheme.Availability.selectedFill)
            Label("Final time", systemImage: "checkmark.square.fill").foregroundStyle(SideSeatTheme.statusWarningText)
            Label("Availability not collected", systemImage: "minus").foregroundStyle(SideSeatTheme.textSecondaryStrong)
        }.fixedSize(horizontal: false, vertical: true)
    }

    private func finalTimetable(cells: [NativeTimePoll.Cell], rows: [String], lookup: [String: NativeTimePoll.Cell], width: CGFloat) -> some View {
        let cellWidth = typeSize.isAccessibilitySize ? max(280, width) : max(96, width / CGFloat(max(1, min(4, table.dates.count))))
        return VStack(spacing: 4) {
            HStack {
                Text("Tap or hold and drag to select or deselect.").font(.caption2).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(height: 44).padding(.horizontal, SideSeatTheme.spaceSM)
            ScrollView(.horizontal) {
                VStack(spacing: 0) {
                    HStack(spacing: 0) { ForEach(table.dates, id: \.self) { dayButton($0, cells: cells, width: cellWidth) } }
                    ScrollViewReader { reader in
                        ScrollView(.vertical) {
                            cellGrid(cells: cells, rows: rows, lookup: lookup, cellWidth: cellWidth)
                        }.frame(width: cellWidth * CGFloat(table.dates.count), height: viewportHeight - 48)
                            .accessibilityIdentifier("time-poll-final-scroll")
                            .task(id: pickingFinalTime) {
                                await Task.yield()
                                let initial = cells.first { !$0.slotIds.isDisjoint(with: selection) }
                                    ?? cells.first { $0.label == String(format: "%02d:%02d", table.startMinute / 60, table.startMinute % 60) }
                                if let row = initial?.row { reader.scrollTo(row, anchor: .top) }
                            }
                    }
                }
            }
        }
    }

    private func timetable(cells: [NativeTimePoll.Cell], rows: [String], lookup: [String: NativeTimePoll.Cell], width: CGFloat) -> some View {
        let cellWidth = typeSize.isAccessibilitySize ? max(280, width - labelWidth) : max(88, (width - labelWidth) / CGFloat(max(1, min(4, table.dates.count))))
        return HStack(alignment: .top, spacing: 0) {
            VStack(spacing: 0) {
                Text("Time").font(.caption).frame(width: labelWidth, height: headerHeight)
                ForEach(rows, id: \.self) { row in
                    Text(table.slots.first { $0.row == row }?.label ?? "")
                        .font(.caption2.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                        .frame(width: labelWidth, height: cellHeight)
                }
            }
            ScrollView(.horizontal) {
                VStack(spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(table.dates, id: \.self) { date in
                            if editable { dayButton(date, cells: cells, width: cellWidth) }
                            else { Text(timePollDateLabel(date)).font(.caption.weight(.semibold)).lineLimit(2).minimumScaleFactor(0.75).frame(width: cellWidth, height: headerHeight) }
                        }
                    }
                    cellGrid(cells: cells, rows: rows, lookup: lookup, cellWidth: cellWidth)
                }
            }.frame(width: max(0, width - labelWidth), height: headerHeight + cellHeight * CGFloat(rows.count))
        }
    }

    private func cellGrid(cells: [NativeTimePoll.Cell], rows: [String], lookup: [String: NativeTimePoll.Cell], cellWidth: CGFloat) -> some View {
        let participantSelections = table.responses
        let clock = timePollClockFormatter(table.timeZone)
        return VStack(spacing: 0) {
            ForEach(rows, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(table.dates, id: \.self) { date in
                        if let cell = lookup["\(date)|\(row)"] {
                            cellView(cell, participantSelections: participantSelections, width: cellWidth, clock: clock)
                        } else { Color.clear.frame(width: cellWidth, height: cellHeight) }
                    }
                }.id(row)
            }
        }
        .overlay(alignment: .topLeading) {
            if editable || pickingFinalTime {
                TimePollTouchSurface(onTap: { point in
                    if let p = position(point, rows: rows, cellWidth: cellWidth), let cell = lookup["\(table.dates[p.0])|\(rows[p.1])"] { apply(TimePollSelection.toggle(cell, original: selection)) }
                }, onRange: { state, point in
                    updateRange(state, point: point, cells: cells, rows: rows, cellWidth: cellWidth, lookup: lookup)
                }).accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder
    private func cellView(_ cell: NativeTimePoll.Cell, participantSelections: [Set<Int>], width: CGFloat, clock: DateFormatter) -> some View {
        let known = cell.slotIds.allSatisfy { $0 >= 0 }
        let count = cell.availableCount(in: participantSelections)
        let draft = preview ?? selection
        let active = cell.slotIds.isSubset(of: draft), partial = !active && !cell.slotIds.isDisjoint(with: draft)
        let mine = cell.slotIds.isSubset(of: selected)
        let partlyMine = !mine && !cell.slotIds.isDisjoint(with: selected)
        let final = pickingFinalTime && (active || partial)
        let content = ZStack {
            Rectangle().fill(known ? SideSeatTheme.success.opacity(count == 0 ? 0.06 : 0.14 + 0.42 * Double(count) / Double(max(1, participantSelections.count))) : SideSeatTheme.fillTertiary.opacity(0.4))
            if final { Rectangle().fill(SideSeatTheme.statusWarningText.opacity(active ? 0.23 : 0.1)) }
            Rectangle().strokeBorder(final ? SideSeatTheme.statusWarningText : editable && active ? SideSeatTheme.Availability.selectedFill : editable && partial ? SideSeatTheme.Availability.onPartial : SideSeatTheme.separator,
                lineWidth: final || editable && (active || partial) ? 2 : 0.5)
            VStack(spacing: 1) {
                if pickingFinalTime { Text(cell.label).font(.caption2.monospacedDigit()).foregroundStyle(SideSeatTheme.textSecondaryStrong) }
                HStack(spacing: 5) {
                    if editable && (active || partial) || pickingFinalTime && (mine || partlyMine) {
                        Image(systemName: pickingFinalTime ? (mine ? "checkmark.circle.fill" : "minus.circle.fill") : active ? "checkmark.circle.fill" : "minus.circle.fill")
                            .foregroundStyle(!editable || active ? SideSeatTheme.Availability.selectedFill : SideSeatTheme.Availability.onPartial)
                    }
                    Text(known ? "\(count)" : "—").monospacedDigit().foregroundStyle(SideSeatTheme.textPrimary)
                    if final { Image(systemName: active ? "checkmark.square.fill" : "minus.square.fill").foregroundStyle(SideSeatTheme.statusWarningText) }
                }.font(.caption.weight(.semibold))
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }.frame(width: width, height: cellHeight)
            .accessibilityElement()
            .accessibilityLabel("\(cell.date), \(cell.label)–\(clock.string(from: cell.end)), " + (known ? "\(count)" : AppLocalization.string("Availability not collected")))
            .accessibilityValue(AppLocalization.string(pickingFinalTime ? (active ? "Final time selected" : partial ? "Some times selected" : "Select final time") : editable ? (active ? "Available" : partial ? "Some times selected" : "Unavailable") : ""))
            .accessibilityIdentifier("time-poll-cell-\(cell.id)")
            .accessibilityAddTraits(editable || pickingFinalTime ? .isButton : [])
            .accessibilityAddTraits(active && (editable || pickingFinalTime) ? .isSelected : [])
        if editable || pickingFinalTime {
            content.accessibilityAction { apply(TimePollSelection.toggle(cell, original: selection)) }
        } else { content }
    }

    private func dayButton(_ date: String, cells: [NativeTimePoll.Cell], width: CGFloat) -> some View {
        let ids = Set(cells.filter { $0.date == date }.flatMap(\.slotIds))
        let all = !ids.isEmpty && ids.isSubset(of: selection), partial = !all && !ids.isDisjoint(with: selection)
        let color = pickingFinalTime ? SideSeatTheme.statusWarningText : SideSeatTheme.Availability.selectedFill
        return Button { apply(all ? selection.subtracting(ids) : selection.union(ids)) } label: {
            HStack(spacing: 4) {
                Text(timePollDateLabel(date)).multilineTextAlignment(.center).lineLimit(2).minimumScaleFactor(0.75)
                if editable || pickingFinalTime { Image(systemName: all ? "checkmark.circle.fill" : partial ? "minus.circle" : "circle") }
            }.font(.caption.weight(.semibold)).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(width: width - 6, height: headerHeight - 4)
                .foregroundStyle(all ? (pickingFinalTime ? SideSeatTheme.textPrimary : SideSeatTheme.Availability.onSelected) : partial ? color : SideSeatTheme.textPrimary)
                .background(all ? color.opacity(pickingFinalTime ? 0.2 : 1) : partial ? color.opacity(0.08) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(all || partial ? color : SideSeatTheme.separator, lineWidth: 0.5) }
                .frame(width: width, height: headerHeight).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!editable && !pickingFinalTime || ids.isEmpty || dragStart != nil)
            .accessibilityLabel(timePollDateLabel(date).replacingOccurrences(of: "\n", with: ", "))
            .accessibilityValue(editable || pickingFinalTime ? AppLocalization.string(all ? "All times selected" : partial ? "Some times selected" : "No times selected") : "")
            .accessibilityHint(editable || pickingFinalTime ? AppLocalization.string(all ? "Deselect all times for this day" : "Select all times for this day") : "")
            .accessibilityAddTraits(all ? .isSelected : []).accessibilityIdentifier("time-poll-day-\(date)")
    }

    private func apply(_ value: Set<Int>) {
        guard value != selection else { return }
        if pickingFinalTime { finalSelected = value } else { selected = value; onSave() }
    }

    private func updateRange(_ state: UIGestureRecognizer.State, point: CGPoint, cells: [NativeTimePoll.Cell], rows: [String], cellWidth: CGFloat, lookup: [String: NativeTimePoll.Cell]) {
        switch state {
        case .began:
            guard let p = position(point, rows: rows, cellWidth: cellWidth), let cell = lookup["\(table.dates[p.0])|\(rows[p.1])"] else { return }
            dragStart = p; original = selection; selecting = !cell.slotIds.isSubset(of: original)
            preview = TimePollSelection.toggle(cell, original: original)
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .changed:
            guard let from = dragStart, let to = position(point, rows: rows, cellWidth: cellWidth, clamped: true) else { return }
            if pickingFinalTime {
                guard let first = lookup["\(table.dates[from.0])|\(rows[from.1])"], let last = lookup["\(table.dates[to.0])|\(rows[to.1])"] else { return }
                preview = TimePollSelection.interval(cells: cells, from: first, to: last, original: original, selecting: selecting)
            } else {
                preview = TimePollSelection.rectangle(cells: cells, dates: table.dates, rows: rows, from: from, to: to, original: original, selecting: selecting)
            }
        case .ended:
            if let preview { apply(preview) }; clearPreview()
        case .cancelled, .failed: clearPreview()
        default: break
        }
    }

    private func clearPreview() { preview = nil; dragStart = nil }
    private func position(_ point: CGPoint, rows: [String], cellWidth: CGFloat, clamped: Bool = false) -> (Int, Int)? {
        guard !table.dates.isEmpty, !rows.isEmpty else { return nil }
        let column = Int(floor(point.x / cellWidth)), row = Int(floor(point.y / cellHeight))
        if clamped { return (min(max(0, column), table.dates.count - 1), min(max(0, row), rows.count - 1)) }
        guard column >= 0, row >= 0, column < table.dates.count, row < rows.count else { return nil }
        return (column, row)
    }
}

/// Native recognizers let either enclosing scroll view win an ordinary swipe.
/// Once the hold recognizes, it owns that touch until release or cancellation.
private struct TimePollTouchSurface: UIViewRepresentable {
    let onTap: (CGPoint) -> Void
    var onRange: ((UIGestureRecognizer.State, CGPoint) -> Void)? = nil

    func makeUIView(context: Context) -> TimePollTouchView { TimePollTouchView() }
    func updateUIView(_ view: TimePollTouchView, context: Context) {
        view.onTap = onTap; view.onRange = onRange
    }
}

private final class TimePollTouchView: UIView {
    var onTap: ((CGPoint) -> Void)?
    var onRange: ((UIGestureRecognizer.State, CGPoint) -> Void)? { didSet { if hold.isEnabled != (onRange != nil) { hold.isEnabled = onRange != nil } } }
    private let hold = UILongPressGestureRecognizer()

    init() {
        super.init(frame: .zero)
        backgroundColor = .clear
        isAccessibilityElement = false
        hold.addTarget(self, action: #selector(handleHold))
        hold.minimumPressDuration = 0.4
        hold.allowableMovement = 10
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap))
        tap.require(toFail: hold)
        addGestureRecognizer(hold); addGestureRecognizer(tap)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    @objc private func handleTap(_ gesture: UITapGestureRecognizer) { onTap?(gesture.location(in: self)) }
    @objc private func handleHold(_ gesture: UILongPressGestureRecognizer) { onRange?(gesture.state, gesture.location(in: self)) }

}

struct TimePollMessageContent: View {
    @Environment(DeepLinkRouter.self) private var deepLinkRouter
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            Text(text)
            if let token = TimePollLink.firstToken(in: text) {
                Button { deepLinkRouter.handleAppRoute(.timePoll(token: token)) } label: { Label("Open time poll", systemImage: "calendar.badge.clock") }
                    .buttonStyle(SSPressButtonStyle())
                    .accessibilityIdentifier("time-poll-message-link")
            }
        }
    }
}

private func clock(_ minute: Int) -> String { String(format: "%02d:%02d", minute / 60, minute % 60) }
func timePollClockFormatter(_ timeZone: String) -> DateFormatter {
    let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_GB"); formatter.timeZone = TimeZone(identifier: timeZone); formatter.dateFormat = "HH:mm"
    return formatter
}
func timePollDateLabel(_ key: String) -> String {
    let parser = DateFormatter(); parser.locale = Locale(identifier: "en_US_POSIX"); parser.dateFormat = "yyyy-MM-dd"
    guard let date = parser.date(from: key) else { return key }
    let output = DateFormatter(); output.locale = AppLocalization.selectedLanguage.locale; output.dateFormat = "EEE\nMMM d"; return output.string(from: date)
}

/// An optional starting stage, sharing the plan identity and keeping attendance explicit.
struct PlanActivityIdeasView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dynamicTypeSize) private var typeSize
    let poll: NativeTimePoll
    @Bindable var store: TimePollStore
    @State private var expanded = false
    @Binding var draftTitle: String
    @Binding var showsSuggestion: Bool
    @Binding var selectedActivityID: String?
    let selectingFinalTime: Bool
    @FocusState private var suggestionFocused: Bool
    private var activity: NativePlanActivity { poll.activitySelection! }
    private var ideas: [NativePlanActivity.Idea] { activity.ideas ?? [] }
    private var completions: [String] {
        let query = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
        return [AppLocalization.string("Exhibition"), AppLocalization.string("Hotpot"), AppLocalization.string("Badminton")].filter {
            let value = $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
            return value.hasPrefix(query) && value != query
        }
    }


    var body: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            HStack(alignment: .firstTextBaseline, spacing: SideSeatTheme.spaceSM) {
                Button { expanded.toggle() } label: {
                    HStack(spacing: SideSeatTheme.spaceXS) {
                        Text(typeSize.isAccessibilitySize ? AppLocalization.string("Activity undecided") : String(format: AppLocalization.string("Activity undecided · %d ideas"), ideas.count))
                            .fixedSize(horizontal: false, vertical: true)
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption).accessibilityHidden(true)
                    }.font(.subheadline.weight(.medium))
                }.buttonStyle(SSActionButtonStyle(size: .compact)).accessibilityIdentifier("plan-activity-open-ideas")
                    .accessibilityValue(String(format: AppLocalization.string("Activity undecided · %d ideas"), ideas.count) + ", " + (expanded ? "Expanded" : "Collapsed"))
                Spacer(minLength: 0)
                if showsSuggestion {
                    Button("Confirm suggestion", action: addSuggestion)
                        .buttonStyle(SSActionButtonStyle(prominent: true, size: .compact))
                        .fixedSize(horizontal: false, vertical: true)
                        .disabled(!store.canMutate || draftTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draftTitle.count > 120)
                        .accessibilityIdentifier("plan-activity-add")
                } else {
                    Button { expanded = true; showsSuggestion = true; suggestionFocused = true } label: {
                        Label("Suggest an activity", systemImage: "plus")
                            .font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    }.buttonStyle(SSActionButtonStyle(size: .compact))
                        .disabled(!store.canMutate).accessibilityIdentifier("plan-activity-suggest")
                }
            }
            if showsSuggestion { suggestionForm }
            if expanded {
                if ideas.isEmpty && !showsSuggestion {
                    Text("No ideas yet. Suggest something you'd enjoy doing together.")
                        .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .fixedSize(horizontal: false, vertical: true)
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: SideSeatTheme.spaceSM, alignment: .top), count: typeSize.isAccessibilitySize ? 1 : 2), alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                    ForEach(ideas) { idea in ideaCard(idea) }
                }.accessibilityIdentifier("plan-activity-board")
                Text("Interest is not attendance. The organizer chooses the activity here before sending invitations.")
                    .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("plan-activity-consent-note")
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("plan-activity-ideas")
        .onAppear {
            if poll.hasFixedTime || poll.isOwner && selectingFinalTime { expanded = true }
            if !draftTitle.isEmpty { expanded = true; showsSuggestion = true }
        }
        .onChange(of: selectingFinalTime) { _, choosing in
            if poll.isOwner && choosing { expanded = true }
        }
        .onDisappear { showsSuggestion = false }
    }

    private var suggestionForm: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
            if typeSize.isAccessibilitySize && !completions.isEmpty { completionRow }
            HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                TextField("For example: an exhibition, dinner or badminton", text: $draftTitle, axis: .vertical)
                    .lineLimit(1...3).focused($suggestionFocused)
                    .submitLabel(.done).onSubmit { suggestionFocused = false }
                    .onKeyPress(.tab, phases: .down) { press in
                        guard press.modifiers.isEmpty, let first = completions.first else { return .ignored }
                        draftTitle = first
                        return .handled
                    }
                    .padding(SideSeatTheme.spaceMD)
                    .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SideSeatTheme.textSecondaryStrong.opacity(0.25)))
                    .accessibilityLabel("Activity idea").accessibilityIdentifier("plan-activity-title")
                Button { showsSuggestion = false; suggestionFocused = false; draftTitle = "" } label: {
                    Image(systemName: "xmark").font(.subheadline).frame(width: 44, height: 44)
                }.buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon)).accessibilityLabel("Cancel").accessibilityIdentifier("plan-activity-cancel")
            }
            if !typeSize.isAccessibilitySize && !completions.isEmpty { completionRow }
        }.disabled(store.acting)
    }

    private var completionRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: SideSeatTheme.spaceSM) {
                Text("Quick fill").font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                ForEach(completions, id: \.self) { value in
                    Button { draftTitle = value; suggestionFocused = true } label: {
                        Label(value, systemImage: "arrow.up.left")
                            .font(.caption.weight(.medium)).padding(.horizontal, SideSeatTheme.spaceMD).frame(minHeight: 44)
                            .background(SideSeatTheme.surface, in: Capsule())
                    }.buttonStyle(.plain)
                        .accessibilityLabel(String(format: AppLocalization.string("Fill with %@"), value))
                        .accessibilityIdentifier("plan-activity-complete-\(value)")
                }
            }
        }.accessibilityIdentifier("plan-activity-completions")
    }

    private func addSuggestion() {
        suggestionFocused = false
        Task {
            await store.mutate("activities", body: SuggestPlanActivityRequest(title: draftTitle.trimmingCharacters(in: .whitespacesAndNewlines), location: ""), session: session)
            if store.error == nil { draftTitle = ""; showsSuggestion = false; expanded = true }
        }
    }

    private func ideaCard(_ idea: NativePlanActivity.Idea) -> some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
            if poll.isOwner {
                Button { selectedActivityID = idea.id } label: {
                    HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                        Text(idea.title).font(.subheadline.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: selectedActivityID == idea.id ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(selectedActivityID == idea.id ? SideSeatTheme.utilityAction : SideSeatTheme.textSecondaryStrong)
                    }.frame(minHeight: 44, alignment: .top).contentShape(Rectangle())
                }.buttonStyle(SSPressButtonStyle()).disabled(!store.canMutate)
                    .accessibilityLabel(idea.title + ", " + String(format: AppLocalization.string("%@ suggested this"), idea.authorName))
                    .accessibilityHint("Choose this activity")
                    .accessibilityValue(selectedActivityID == idea.id ? "Selected" : "Not selected")
                    .accessibilityIdentifier("unified-plan-activity-\(idea.id)")
            } else {
                Text(idea.title).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel(idea.title + ", " + String(format: AppLocalization.string("%@ suggested this"), idea.authorName))
            }
            if let location = idea.location, !location.isEmpty {
                Label(location, systemImage: "mappin.and.ellipse").font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                Task { await store.mutate("activities/interest", method: .put, body: PlanActivityInterestRequest(ideaId: idea.id, interested: !idea.isInterested), session: session) }
            } label: {
                Label(String(format: AppLocalization.string("%d interested"), idea.interestedBy.count), systemImage: idea.isInterested ? "heart.fill" : "heart")
                    .font(.caption.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .center).contentShape(Rectangle())
                    .foregroundStyle(idea.isInterested ? SideSeatTheme.utilityAction : SideSeatTheme.textSecondaryStrong)
            }.buttonStyle(SSActionButtonStyle(size: .compact)).disabled(!store.canMutate)
                .accessibilityLabel(AppLocalization.string(idea.isInterested ? "Interest marked" : "I'm interested"))
                .accessibilityIdentifier("plan-activity-interest-\(idea.id)")
                .accessibilityValue(String(format: AppLocalization.string("%d interested"), idea.interestedBy.count))
        }
        .padding(.horizontal, SideSeatTheme.spaceMD).padding(.top, SideSeatTheme.spaceMD).padding(.bottom, SideSeatTheme.spaceSM)
        .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(poll.isOwner && selectedActivityID == idea.id
            ? SideSeatTheme.utilityAction : SideSeatTheme.textSecondaryStrong.opacity(0.18)))
        .accessibilityElement(children: .contain).accessibilityIdentifier("plan-activity-idea-\(idea.id)")
    }
}
