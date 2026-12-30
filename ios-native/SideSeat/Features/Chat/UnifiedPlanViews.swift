import SwiftUI

struct ExpiredTimePollView: View {
    let poll: NativeTimePoll
    let store: TimePollStore
    let backToPlans: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
                PlanDetailHeading(poll: poll, store: store, statusIdentifier: "unified-plan-phase")
                    .padding(.horizontal, SideSeatTheme.spaceXS)
                if let start = poll.chosenStart, let end = poll.chosenEnd {
                    Text(unifiedPlanTimeLabel(start: start, end: end, timeZone: poll.timeZone))
                }
                Text("This plan expired before it was confirmed. No calendar entries were added.")
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                Text("Create a new plan to arrange another time.")
                    .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                Button("Back to plans", action: backToPlans)
                    .buttonStyle(.bordered).tint(SideSeatTheme.utilityAction)
                    .frame(minHeight: 44).accessibilityIdentifier("unified-plan-expired-back")
            }.padding(.horizontal, SideSeatTheme.spaceLG).padding(.bottom, SideSeatTheme.spaceLG)
                .frame(maxWidth: .infinity, alignment: .leading)
        }.accessibilityIdentifier("unified-plan-expired")
    }
}

func unifiedPlanTimeLabel(start: Date, end: Date, timeZone: String) -> String {
    let formatter = DateFormatter()
    formatter.locale = AppLocalization.selectedLanguage.locale
    formatter.timeZone = TimeZone(identifier: timeZone)
    formatter.dateStyle = .medium; formatter.timeStyle = .short
    return WallClock.label(start, using: formatter) + " – " + WallClock.label(end, using: formatter)
}

/// Optional invitation settings; selecting the final time sends from the timetable itself.
struct PlanInvitationSettingsView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    let poll: NativeTimePoll
    @Bindable var store: TimePollStore
    @Binding var extraInviteeIDs: Set<String>
    @Binding var capacity: PlanInvitationCapacity
    @State private var showsContacts = false
    private var currentPoll: NativeTimePoll { store.poll ?? poll }

    private var extras: [NativeTimePoll.Participant] {
        currentPoll.invitationCandidates.filter { !$0.isMe }
    }
    private var selectedFriends: Int {
        extraInviteeIDs.intersection(extras.map(\.id)).count
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(extras) { person in
                        Button {
                            if extraInviteeIDs.contains(person.id) { extraInviteeIDs.remove(person.id) }
                            else { extraInviteeIDs.insert(person.id) }
                        } label: {
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(person.displayName).foregroundStyle(SideSeatTheme.textPrimary)
                                    if !currentPoll.hasFixedTime {
                                        Text(LocalizedStringKey(person.availabilityStatus))
                                            .font(.footnote).foregroundStyle(.secondary)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    if (currentPoll.invitationVersion ?? 0) > 0 && (person.selected == true) != extraInviteeIDs.contains(person.id) {
                                        Text(extraInviteeIDs.contains(person.id) ? "Added to invitation" : "Not invited this time")
                                            .font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer(minLength: SideSeatTheme.spaceSM)
                                Image(systemName: extraInviteeIDs.contains(person.id) ? "checkmark.circle.fill" : "circle")
                            }.frame(minHeight: 44)
                        }.disabled(!store.canMutate || (selectedFriends >= 19 && !extraInviteeIDs.contains(person.id)))
                            .accessibilityIdentifier("unified-plan-extra-person-\(person.id)")
                            .accessibilityValue(extraInviteeIDs.contains(person.id) ? "Selected" : "Not selected")
                    }
                    if currentPoll.planningPhase == "COLLECTING" {
                        Button("Send plan cards to App friends", systemImage: "person.badge.plus") { showsContacts = true }
                            .disabled(!store.canMutate)
                            .accessibilityIdentifier("unified-plan-add-contacts")
                    }
                } header: { Text("Review invitation list") }
                footer: { Text("Only selected people will be invited. You are included automatically.") }
                Section {
                    if let warning = capacity.warningKey(friends: selectedFriends) {
                        Text(AppLocalization.string(warning)).font(.footnote).foregroundStyle(SideSeatTheme.statusWarningText)
                            .accessibilityIdentifier("unified-plan-link-limit-warning")
                    }
                    if capacity.isOpen {
                        Stepper(value: $capacity.limit, in: 2...20) {
                            Text(String(format: AppLocalization.string("Plan for %d people, including you"), capacity.limit))
                        }.accessibilityIdentifier("unified-plan-link-count")
                        Text("Friends can open this invitation link and confirm the selected time directly. They don't need to fill in availability first.")
                            .font(.footnote).foregroundStyle(.secondary)
                        if selectedFriends > 0 {
                            Button("Only invite selected people") { capacity.isOpen = false }
                                .accessibilityIdentifier("unified-plan-link-off")
                        }
                    } else {
                        Text("Only invited people can participate. Anyone with the link can still view the plan.").font(.footnote)
                        Button("Invite more friends by link") { capacity.isOpen = true }
                            .accessibilityIdentifier("unified-plan-link-on")
                    }
                } header: { Text("Invitation link") }
            }
            .navigationTitle("Edit invitation").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                        .accessibilityIdentifier("unified-plan-invitation-editor-done")
                }.ssStandaloneAction()
            }
            .sheet(isPresented: $showsContacts) {
                PlanContactInviteSheet(poll: currentPoll) {
                    await store.load(session: session)
                }
            }
        }.tint(SideSeatTheme.utilityAction)
            .accessibilityIdentifier("unified-plan-invitation-editor")
    }
}

struct UnifiedPlanConfirmationView: View {
    @Environment(SessionStore.self) private var session
    @Environment(DeepLinkRouter.self) private var deepLinkRouter
    @Environment(\.dismiss) private var dismiss
    let poll: NativeTimePoll
    @Bindable var store: TimePollStore
    let chooseAnotherTime: () -> Void
    @State private var showsPublish = false
    @State private var publication: PollReplySnapshot?
    @State private var departure: PollReplySnapshot?
    @State private var replyIssue: String?
    @State private var replying = false
    private var replySnapshot: PollReplySnapshot { PollReplySnapshot(poll, generation: session.authorizationGeneration) }
    private var mine: NativeTimePoll.Invitation? { poll.allInvitations.first(where: \.isMe) }
    private var accepted: Int { poll.allInvitations.filter { $0.selected && $0.status == "ACCEPTED" }.count }
    private var presentation: PlanPresentation { poll.presentation(at: Date()) }
    private var canReply: Bool { poll.canReplyToInvitation(at: Date()) }

    var body: some View {
        ScrollViewReader { reader in
        ScrollView {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                    PlanDetailHeading(poll: poll, store: store, statusIdentifier: "unified-plan-phase")
                        .padding(.horizontal, SideSeatTheme.spaceSM)
                        .id("plan-detail-start")
                    if let start = poll.chosenStart, let end = poll.chosenEnd {
                        InvitationTimetableView(start: start, end: end, timeZone: poll.timeZone)
                    }
                }
                VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                    Divider()
                    Text("Invitation replies")
                        .font(.headline).fixedSize(horizontal: false, vertical: true)
                    Text(poll.hasUnlimitedLink
                         ? String(format: AppLocalization.string("%d people confirmed"), accepted)
                         : String(format: AppLocalization.string("%d of %d confirmed"), accepted, poll.targetCount))
                        .font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("unified-plan-confirmation-count")
                    if !poll.hasUnlimitedLink {
                        ProgressView(value: Double(min(accepted, poll.targetCount)), total: Double(max(1, poll.targetCount)))
                            .tint(SideSeatTheme.utilityAction).accessibilityHidden(true)
                    }
                    PlanPeopleView(poll: poll, isInline: true)
                    if poll.acceptsLinkReplies, !poll.hasUnlimitedLink, poll.planningPhase == "INVITING", poll.remainingCount > 0 {
                        Text(String(format: AppLocalization.string("%d places still open"), poll.remainingCount))
                            .font(.subheadline).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    }
                    Label(calendarExplanation, systemImage: poll.planningPhase == "CONFIRMED" && included ? "calendar.badge.checkmark" : "info.circle")
                        .font(.footnote).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("unified-plan-calendar-status")
                }
                if poll.isOwner && poll.planningPhase == "CONFIRMED" &&
                    poll.allInvitations.contains(where: { !$0.isMe && $0.selected && $0.status == "ACCEPTED" }) {
                    WeeklyPlanButton(token: poll.token)
                }
                if poll.isOwner && poll.needsLinkReview == true {
                    Text("Check link access. For now, only the current invitees can participate.").font(.footnote)
                }
                if !poll.isOwner && mine == nil && !poll.acceptsLinkReplies {
                    Text("You are not included in this invitation. Your availability is saved.")
                        .font(.footnote).foregroundStyle(SideSeatTheme.textSecondaryStrong).accessibilityIdentifier("unified-plan-not-included")
                }
                if poll.isOwner && poll.planningPhase == "INVITING" {
                    if poll.allInvitations.contains(where: { $0.selected && $0.status == "DECLINED" }) {
                        Text("Someone declined. You can still send the final plan to the people who accepted.")
                            .font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("plan-declined-guidance")
                    }
                    Button(action: chooseAnotherTime) { Label("Adjust invitation", systemImage: "calendar.badge.clock") }.frame(minHeight: 44)
                        .accessibilityIdentifier("unified-plan-choose-again")
                    Text("Choosing another time asks everyone to confirm again.")
                        .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                }
            }.padding(.horizontal, SideSeatTheme.spaceMD).padding(.bottom, SideSeatTheme.spaceMD)
        }
        .accessibilityIdentifier("unified-plan-confirmation-scroll")
        .background(SideSeatTheme.bgGrouped)
        .task(id: poll.invitationVersion) {
            reader.scrollTo("plan-detail-start", anchor: .top)
        }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                if let error = replyIssue ?? store.error { Text(error).font(.footnote).foregroundStyle(SideSeatTheme.danger) }
                if canReply {
                    Text(presentation.nextStep == .waitForReplies && presentation.viewerHasConfirmed
                        ? AppLocalization.string("Waiting for the organizer to send")
                        : presentation.nextStep.title).font(.caption)
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong).accessibilityIdentifier("plan-next-step")
                    if mine?.status != "ACCEPTED" {
                        PlanActionButton(title: AppLocalization.string("Confirm participation"), symbol: "checkmark.circle", kind: .commit, isLoading: store.acting,
                                         accessibilityID: "unified-plan-accept") { reply("ACCEPTED", from: replySnapshot) }
                    } else {
                        Text(presentation.detail).font(.subheadline).accessibilityIdentifier("unified-plan-accepted-status")
                        if poll.planningPhase == "CONFIRMED" {
                            PlanActionButton(title: AppLocalization.string("View in Calendar"), symbol: "calendar", kind: .navigate,
                                             accessibilityID: "plan-view-calendar") { deepLinkRouter.handleAppPath("/home") }
                        }
                    }
                    PlanActionButton(title: AppLocalization.string("I can't attend"), symbol: "xmark.circle", kind: .decline,
                                     accessibilityID: "unified-plan-decline") {
                        if mine?.status == "ACCEPTED" && poll.acceptsLinkReplies { departure = replySnapshot }
                        else { reply("DECLINED", from: replySnapshot) }
                    }
                        .disabled(mine?.status == "DECLINED")
                } else if poll.planningPhase == "INVITING" && poll.isOwner {
                    Text("Send whenever you are ready. Pending replies and declines do not hold up this plan.")
                        .font(.caption).foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    PlanActionButton(title: AppLocalization.string("Send final plan"), symbol: "paperplane.fill", kind: .commit,
                                     isLoading: store.acting, accessibilityID: "unified-plan-publish") {
                        publication = replySnapshot
                        showsPublish = true
                    }
                } else if poll.planningPhase == "CONFIRMED" && included {
                    PlanActionButton(title: AppLocalization.string("View in Calendar"), symbol: "calendar", kind: .navigate,
                                    accessibilityID: "plan-view-calendar") { deepLinkRouter.handleAppPath("/home") }
                } else {
                    PlanActionButton(title: AppLocalization.string("Back to plans"), symbol: "list.bullet", kind: .navigate,
                                    accessibilityID: "plan-done-back") { dismiss() }
                }
            }.padding(SideSeatTheme.spaceMD).background(SideSeatTheme.surface)
                .overlay(alignment: .top) { Divider() }.disabled(store.acting || replying)
        }
        .confirmationDialog("Release your place?", isPresented: Binding(
            get: { departure != nil }, set: { if !$0 { departure = nil } }),
            titleVisibility: .visible, presenting: departure) { shown in
            Button("I can't attend", role: .destructive) {
                reply("DECLINED", from: shown)
            }.accessibilityIdentifier("unified-plan-release-place")
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("You can only rejoin before the start if a place is available.")
        }
        .onChange(of: replySnapshot) { _, current in
            if let departure, departure != current {
                self.departure = nil
                replyIssue = PollReplySnapshot.changedMessage
            }
            if let publication, publication != current {
                self.publication = nil
                showsPublish = false
                replyIssue = PollReplySnapshot.changedMessage
            }
        }
        .ssActionPrompt(
            isPresented: $showsPublish,
            title: AppLocalization.string("Send final plan?"),
            message: String(format: AppLocalization.string("Send to %d accepted people, including you. Pending and declined people will not be notified."), accepted),
            systemImage: "paperplane.fill",
            onDismiss: { publication = nil },
            accessibilityIdentifier: "unified-plan-publish-prompt"
        ) {
            let shown = publication
            return [
                SSActionPromptAction(id: "unified-plan-publish-cancel", title: AppLocalization.string("Cancel"), role: .cancel) {
                    if publication == shown { publication = nil }
                },
                SSActionPromptAction(id: "unified-plan-publish-confirm", title: AppLocalization.string("Send final plan"), systemImage: "paperplane.fill") {
                    guard let shown, publication == shown, !replying, store.canMutate else { return }
                    publication = nil
                    replyIssue = nil
                    replying = true
                    Task {
                        defer { replying = false }
                        replyIssue = await store.publishInvitation(from: shown, session: session)
                    }
                },
            ]
        }
    }
    private var included: Bool { poll.isOwner || (mine?.selected == true && mine?.status == "ACCEPTED") }
    private var calendarExplanation: String {
        if poll.acceptsLinkReplies, !poll.hasUnlimitedLink, !poll.isOwner, mine?.selected != true, poll.remainingCount == 0,
           ["INVITING", "CONFIRMED"].contains(poll.planningPhase), (poll.chosenStart ?? .distantPast) > Date() {
            return AppLocalization.string("This plan is full. Contact the organizer.")
        }
        return AppLocalization.string(poll.planningPhase == "CANCELLED" ? "This plan is cancelled. Its calendar entries have been removed."
            : poll.planningPhase == "CONFIRMED" ? (included ? "Synced to Sideseat calendars" : "Only accepted participants have this plan in their calendars.")
            : "The organizer can send at any time. Only accepted participants are notified and added to calendars.")
    }
    private func reply(_ status: String, from shown: PollReplySnapshot) {
        guard !replying, store.canMutate else { return }
        departure = nil
        replying = true
        replyIssue = nil
        Task {
            defer { replying = false }
            replyIssue = await store.respondToInvitation(status, from: shown, session: session)
        }
    }
}


struct InvitationTimetableView: View {
    let start: Date
    let end: Date
    let timeZone: String
    var isDraft = false
    @ScaledMetric(relativeTo: .caption) private var rowHeight: CGFloat = 44
    @ScaledMetric(relativeTo: .caption2) private var labelWidth: CGFloat = 64

    var body: some View {
        let rows = TimePollInvitationRow.rows(start: start, end: end, timeZone: timeZone)
        let dates = rows.map(\.date).reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
            ForEach(dates, id: \.self) { date in
                let dayRows = rows.filter { $0.date == date }
                let dayStart = max(start, dayRows.first?.start ?? start)
                let dayEnd = min(end, dayRows.last?.end ?? end)
                let dateHeader = VStack(alignment: .leading, spacing: 4) {
                    Text(timePollDateLabel(date).replacingOccurrences(of: "\n", with: " ")).font(.subheadline.weight(.semibold))
                    Text(timePollClockFormatter(timeZone).string(from: dayStart) + " – " + (dayEnd == dayRows.last?.end && dayEnd > dayStart && timePollClockFormatter(timeZone).string(from: dayEnd) == "00:00" ? "24:00" : timePollClockFormatter(timeZone).string(from: dayEnd)))
                        .font(.caption.monospacedDigit()).accessibilityHint(timeZone)
                }
                let legend = HStack(spacing: 6) {
                    RoundedRectangle(cornerRadius: 2).fill(SideSeatTheme.success.opacity(0.26))
                        .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(SideSeatTheme.utilityAction, lineWidth: 1) }
                        .frame(width: 14, height: 10).accessibilityHidden(true)
                    Text(LocalizedStringKey(isDraft ? "Time already set" : "Invited time"))
                        .font(.caption2).foregroundStyle(SideSeatTheme.textSecondary)
                }.fixedSize().accessibilityElement(children: .combine)
                    .accessibilityIdentifier("plan-invitation-legend")
                VStack(spacing: 0) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .top, spacing: SideSeatTheme.spaceSM) {
                            dateHeader.fixedSize(horizontal: true, vertical: false)
                            Spacer(minLength: SideSeatTheme.spaceSM)
                            legend
                        }
                        VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                            dateHeader
                            legend.frame(maxWidth: .infinity, alignment: .trailing)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(SideSeatTheme.spaceSM)
                        .id(date)
                    VStack(spacing: 0) {
                        ForEach(dayRows) { row in
                            HStack(spacing: 0) {
                                Text(row.label).font(.caption2.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                                    .frame(width: labelWidth, height: rowHeight)
                                Rectangle().fill(SideSeatTheme.success.opacity(0.04)).frame(height: rowHeight)
                            }
                            .overlay(alignment: .bottom) { Divider() }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(timePollDateLabel(row.date).replacingOccurrences(of: "\n", with: ", ") + ", " + row.label)
                            .accessibilityValue(AppLocalization.string(row.highlighted ? (isDraft ? "Time already set" : "Invited time") : "Outside the invited time"))
                            .accessibilityAddTraits(row.highlighted ? .isSelected : [])
                            .accessibilityIdentifier("plan-invitation-cell-\(rows.firstIndex(where: { $0.id == row.id }) ?? 0)")
                        }
                    }
                    .overlay(alignment: .topLeading) {
                        if let first = dayRows.firstIndex(where: \.highlighted),
                           let last = dayRows.lastIndex(where: \.highlighted) {
                            let offset = CGFloat(first) + CGFloat(dayRows[first].from)
                            let length = CGFloat(last - first) + CGFloat(dayRows[last].through - dayRows[first].from)
                            HStack(spacing: 0) {
                                Color.clear.frame(width: labelWidth)
                                Rectangle().fill(SideSeatTheme.success.opacity(0.26))
                                    .overlay { Rectangle().strokeBorder(SideSeatTheme.utilityAction, lineWidth: 2) }
                                    .accessibilityHidden(true)
                            }
                            .frame(height: rowHeight * length)
                            .offset(y: rowHeight * offset)
                            .allowsHitTesting(false)
                        }
                    }
                }.background(SideSeatTheme.surface).clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius))
                    .overlay { RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius).strokeBorder(SideSeatTheme.separator, lineWidth: 0.5) }
            }
        }.id("invitation-timetable-focus")
    }
}
