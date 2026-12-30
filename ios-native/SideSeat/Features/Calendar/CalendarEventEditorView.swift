import SwiftUI
import UIKit

struct CalendarEventEditorContext: Identifiable {
    let id = UUID()
    let proposedStart: Date
    let event: NativeHomeStudyEntry?
    let categories: [NativeHomeCalendarCategory]
    let companions: [NativeHomeCompanionOption]

    let seed: NativeCalendarEventRequest?

    init(
        proposedStart: Date, event: NativeHomeStudyEntry?, schedule: NativeHomeSchedule?,
        seed: NativeCalendarEventRequest? = nil
    ) {
        self.seed = seed
        self.proposedStart = proposedStart
        self.event = event
        self.categories = schedule?.initialCalendarCategories ?? []
        self.companions = schedule?.companionOptions ?? []
    }
}

enum NativeCalendarRepeatRule: String, CaseIterable, Codable, Identifiable, Sendable {
    case none = "NONE"
    case daily = "DAILY"
    case weekly = "WEEKLY"
    case biweekly = "BIWEEKLY"
    case monthly = "MONTHLY"
    case yearly = "YEARLY"

    var id: String { rawValue }

    var label: LocalizedStringKey {
        switch self {
        case .none: "Does not repeat"
        case .daily: "Every day"
        case .weekly: "Every week"
        case .biweekly: "Every two weeks"
        case .monthly: "Every month"
        case .yearly: "Every year"
        }
    }

    var localizedLabel: String {
        switch self {
        case .none: AppLocalization.string("Does not repeat")
        case .daily: AppLocalization.string("Every day")
        case .weekly: AppLocalization.string("Every week")
        case .biweekly: AppLocalization.string("Every two weeks")
        case .monthly: AppLocalization.string("Every month")
        case .yearly: AppLocalization.string("Every year")
        }
    }
}

struct CalendarUpdateResult: Decodable, Sendable {
    let id: String
}

struct CalendarDeleteResult: Decodable, Sendable {
    let deleted: Int
}

private struct CalendarDetachReview: Identifiable {
    let id: String
    let message: String
    let request: NativeCalendarEventRequest
    let scope: String
}

private enum CalendarEventConfirmation {
    case update
    case delete
}

enum CalendarEventTiming {
    static let defaultDuration: TimeInterval = 60 * 60
    static let selectionStepMinutes = 5
    static let minimumSelectableDuration = TimeInterval(selectionStepMinutes * 60)

    // ISO8601Format() drops fractional seconds. Preserve the exact timestamp
    // of an untouched exception so a rename cannot look like a move.
    static func editTimestamp(_ date: Date, original: String?) -> String {
        if let original, Date.sideSeatEventISO8601(original) == date { return original }
        let seconds = date.timeIntervalSinceReferenceDate
        if seconds != seconds.rounded() {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return formatter.string(from: date)
        }
        return date.ISO8601Format()
    }

    static func selectedTime(_ newValue: Date, replacing oldValue: Date, snapToGrid: Bool) -> Date {
        // Selecting another occurrence changes the offset alone. Snapping
        // here would drop imported milliseconds and move the other endpoint.
        if !snapToGrid || WallClock.sameReading(oldValue, newValue, in: Calendar.sideSeatBerlin.timeZone) {
            return newValue
        }
        return snappedToNearestSelectionStep(newValue)
    }

    static func isAlignedToSelectionStep(
        _ date: Date,
        calendar: Calendar = .sideSeatBerlin
    ) -> Bool {
        let minuteStart = startOfMinute(containing: date)
        return abs(date.timeIntervalSince(minuteStart)) < 1
            && calendar.component(.minute, from: minuteStart) % selectionStepMinutes == 0
    }

    /// New plans should start on the next selectable minute without carrying seconds forward.
    static func snappedUpToSelectionStep(
        _ date: Date,
        calendar: Calendar = .sideSeatBerlin
    ) -> Date {
        let minuteStart = startOfMinute(containing: date)
        let minute = calendar.component(.minute, from: minuteStart)
        let remainder = minute % selectionStepMinutes
        let carriesPartialMinute = date.timeIntervalSince(minuteStart) >= 1
        guard remainder != 0 || carriesPartialMinute else { return minuteStart }
        let minutesToAdd = remainder == 0
            ? selectionStepMinutes
            : selectionStepMinutes - remainder
        return minuteStart.addingTimeInterval(
            TimeInterval(minutesToAdd * 60)
        )
    }

    /// Combines the day selected in calendar chrome with the current clock time.
    /// A toolbar/floating create action therefore never inherits the week viewport's
    /// midnight anchor, while taps on explicit timeline slots can still pass their
    /// exact date directly to the editor.
    static func defaultStart(
        on selectedDay: Date,
        now: Date = Date(),
        calendar: Calendar = .sideSeatBerlin
    ) -> Date {
        let dayStart = calendar.startOfDay(for: selectedDay)
        let clock = calendar.dateComponents([.hour, .minute, .second], from: now)
        let combined = calendar.date(
            bySettingHour: clock.hour ?? 0,
            minute: clock.minute ?? 0,
            second: clock.second ?? 0,
            of: dayStart,
            matchingPolicy: .nextTimePreservingSmallerComponents,
            repeatedTimePolicy: .first,
            direction: .forward
        ) ?? dayStart
        return snappedUpToSelectionStep(combined, calendar: calendar)
    }

    static func snappedToNearestSelectionStep(
        _ date: Date,
        calendar: Calendar = .sideSeatBerlin
    ) -> Date {
        let minuteStart = startOfMinute(containing: date)
        let minute = calendar.component(.minute, from: minuteStart)
        let remainder = minute % selectionStepMinutes
        guard remainder != 0 else { return minuteStart }
        let adjustment = remainder * 2 < selectionStepMinutes
            ? -remainder
            : selectionStepMinutes - remainder
        return minuteStart.addingTimeInterval(TimeInterval(adjustment * 60))
    }

    static func firstSelectableEnd(
        after start: Date,
        calendar: Calendar = .sideSeatBerlin
    ) -> Date {
        let earliestEnd = start.addingTimeInterval(minimumSelectableDuration)
        let snappedEnd = snappedUpToSelectionStep(earliestEnd, calendar: calendar)
        guard snappedEnd < earliestEnd else { return snappedEnd }
        return snappedEnd.addingTimeInterval(minimumSelectableDuration)
    }

    static func endPreservingDuration(
        oldStart: Date,
        newStart: Date,
        end: Date
    ) -> Date {
        // Changing only the occurrence must not silently move a separate
        // endpoint. If the range is now reversed, the form asks for a fix.
        let zone = Calendar.sideSeatBerlin.timeZone
        if WallClock.sameReading(oldStart, newStart, in: zone) {
            return end
        }
        let currentDuration = end.timeIntervalSince(oldStart)
        return newStart.addingTimeInterval(
            currentDuration > 0 ? currentDuration : defaultDuration
        )
    }

    private static func startOfMinute(containing date: Date) -> Date {
        let interval = date.timeIntervalSinceReferenceDate
        return Date(timeIntervalSinceReferenceDate: floor(interval / 60) * 60)
    }
}

enum CalendarEventFormField: Hashable {
    case title
    case location
    case notes
}

enum CalendarEventFormValidation {
    static func issue(
        title: String,
        startAt: Date,
        endAt: Date,
        repeatRule: NativeCalendarRepeatRule,
        repeatUntil: Date,
        repeatHasEnd: Bool
    ) -> String? {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return AppLocalization.string("Title is required.")
        }
        guard endAt > startAt else {
            return AppLocalization.string("End must be after start.")
        }
        if repeatRule != .none, repeatHasEnd, repeatUntil < startAt {
            return AppLocalization.string("Repeat end must be after the first event.")
        }
        return nil
    }
}

struct CalendarEventFormFields: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @Binding var title: String
    @Binding var location: String
    @Binding var note: String
    @Binding var startAt: Date
    @Binding var endAt: Date
    @Binding var clock: WallClockRange
    @Binding var categoryID: String?
    @Binding var repeatRule: NativeCalendarRepeatRule
    @Binding var repeatUntil: Date
    @Binding var repeatHasEnd: Bool

    let categories: [NativeHomeCalendarCategory]
    let preservesLegacyOffGridTimes: Bool
    let focusedField: FocusState<CalendarEventFormField?>.Binding
    var companions: [NativeHomeCompanionOption] = []
    var previousCompanions: [NativeHomeEventParticipant] = []
    @Binding var companionIDs: Set<String>

    var body: some View {
        Group {
            Section {
                TextField("Title", text: $title)
                    .textInputAutocapitalization(.sentences)
                    .focused(focusedField, equals: .title)
                    .font(.title3.weight(.semibold))
                    .submitLabel(.done)
                    .onSubmit { focusedField.wrappedValue = nil }
                    .accessibilityIdentifier("event-title")
                    .calendarEventPrimaryRow()
            }

            Section {
                Label(Calendar.sideSeatBerlin.timeZone.identifier, systemImage: "globe")
                    .font(.footnote)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                    .accessibilityIdentifier("event-time-zone")
                WallClockField(instant: startAtBinding, choice: $clock.start,
                               zone: Calendar.sideSeatBerlin.timeZone, identifier: "event-start") { digits in
                    eventTimePicker(start: true, digits: digits)
                }
                .calendarEventPrimaryRow()
                WallClockField(instant: endAtBinding, choice: $clock.end,
                               zone: Calendar.sideSeatBerlin.timeZone, identifier: "event-end") { digits in
                    eventTimePicker(start: false, digits: digits)
                }
                .calendarEventPrimaryRow()
                if endAt <= startAt && !clock.needsChoice(startAt, endAt, in: Calendar.sideSeatBerlin.timeZone) {
                    Text("End must be after start.").foregroundStyle(SideSeatTheme.danger)
                }
                Picker("Repeat", selection: $repeatRule) {
                    ForEach(NativeCalendarRepeatRule.allCases) { rule in
                        Text(rule.label).tag(rule)
                    }
                }
                .accessibilityIdentifier("event-repeat")
                .calendarEventPrimaryRow()
                if repeatRule != .none {
                    Picker("End repeat", selection: $repeatHasEnd) {
                        Text("Never").tag(false)
                        Text("On date").tag(true)
                    }
                    .accessibilityIdentifier("event-repeat-end-mode")
                    .calendarEventPrimaryRow()
                    if repeatHasEnd {
                        adaptiveDatePickerRow(label: "Repeat until") {
                            DatePicker(
                                "Repeat until",
                                selection: $repeatUntil,
                                in: startAt...,
                                displayedComponents: .date
                            )
                            .environment(\.calendar, Calendar.sideSeatBerlin)
                            .environment(\.timeZone, Calendar.sideSeatBerlin.timeZone)
                            .accessibilityIdentifier("event-repeat-until")
                        }
                        .calendarEventPrimaryRow()
                    }
                }
            }

            Section {
                TextField("Location", text: $location)
                    .focused(focusedField, equals: .location)
                    .submitLabel(.next)
                    .onSubmit { focusedField.wrappedValue = .notes }
                    .accessibilityIdentifier("event-location")
                    .calendarEventPrimaryRow()
                calendarCategoryPicker
                if !companions.isEmpty || !companionIDs.isEmpty {
                    NavigationLink {
                        CalendarEventCompanionPicker(
                            companions: companions, previous: previousCompanions, selectedIDs: $companionIDs
                        )
                    } label: {
                        if dynamicTypeSize.isAccessibilitySize {
                            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                                Text("Companions")
                                Text(companionSummary(companionIDs))
                                    .foregroundStyle(SideSeatTheme.textSecondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        } else {
                            HStack {
                                Text("Companions")
                                Spacer()
                                Text(companionSummary(companionIDs))
                                    .foregroundStyle(SideSeatTheme.textSecondary)
                            }
                        }
                    }
                    .calendarEventPrimaryRow()
                    .accessibilityLabel("Companions")
                    .accessibilityValue(companionSummary(companionIDs))
                    .accessibilityIdentifier("event-companions")
                }
            }

            Section {
                TextField("Notes (optional)", text: $note, axis: .vertical)
                    .lineLimit(2...5)
                    .focused(focusedField, equals: .notes)
                    .accessibilityIdentifier("event-notes")
            }
        }
    }

    private func companionSummary(_ ids: Set<String>) -> String {
        guard !ids.isEmpty else { return AppLocalization.string("Add companions") }
        let count = String(format: AppLocalization.string("%lld selected"), Int64(ids.count))
        guard ids.count == 1, let contact = companions.first(where: { ids.contains($0.id) }),
              let handle = contact.handle, contact.hasNamesake(in: companions) else { return count }
        return count + " · " + handle
    }

    private var calendarCategoryPicker: some View {
        Menu {
            Button {
                categoryID = nil
            } label: {
                if categoryID == nil {
                    Label("None", systemImage: "checkmark")
                } else {
                    Text("None")
                }
            }
            .accessibilityIdentifier("event-calendar-option-none")
            .accessibilityAddTraits(categoryID == nil ? .isSelected : [])

            ForEach(categories) { category in
                Button {
                    categoryID = category.id
                } label: {
                    Label {
                        Text(category.displayName)
                    } icon: {
                        calendarCategoryMenuIcon(
                            colorHex: category.color,
                            isSelected: categoryID == category.id
                        )
                    }
                }
                .accessibilityIdentifier("event-calendar-option-\(category.id)")
                .accessibilityAddTraits(categoryID == category.id ? .isSelected : [])
            }
        } label: {
            HStack(spacing: SideSeatTheme.spaceMD) {
                Text("Calendar")
                    .foregroundStyle(SideSeatTheme.textPrimary)
                Spacer(minLength: SideSeatTheme.spaceMD)
                HStack(spacing: SideSeatTheme.spaceSM) {
                    if let selectedCalendarCategory {
                        CalendarCategoryColorIndicator(
                            colorHex: selectedCalendarCategory.color,
                            diameter: 12
                        )
                    }
                    Text(selectedCalendarCategoryName)
                        .lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.textSecondary)
                }
                .foregroundStyle(SideSeatTheme.textPrimary)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
        .accessibilityLabel("Calendar")
        .accessibilityValue(selectedCalendarCategoryName)
        .accessibilityIdentifier("event-calendar-picker")
    }

    private var selectedCalendarCategory: NativeHomeCalendarCategory? {
        categories.first { $0.id == categoryID }
    }

    private var selectedCalendarCategoryName: String {
        selectedCalendarCategory?.displayName ?? AppLocalization.string("None")
    }

    private func calendarCategoryMenuIcon(
        colorHex: String,
        isSelected: Bool
    ) -> Image {
        let systemName = isSelected ? "checkmark.circle.fill" : "circle.fill"
        let fallback = SideSeatTheme.textSecondary
        let tint = UIColor(Color(hex: colorHex) ?? fallback)
        let configuration = UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold)
        guard let symbol = UIImage(systemName: systemName, withConfiguration: configuration) else {
            return Image(systemName: systemName)
        }
        return Image(uiImage: symbol.withTintColor(tint, renderingMode: .alwaysOriginal))
    }

    @ViewBuilder
    private func eventTimePicker(start: Bool, digits: Binding<Date>) -> some View {
        let label: LocalizedStringKey = start ? "Starts" : "Ends"
        let identifier = start ? "event-start" : "event-end"
        let usesStep = start
            ? (!preservesLegacyOffGridTimes || CalendarEventTiming.isAlignedToSelectionStep(startAt))
            : usesFiveMinuteEndPicker
        if usesStep {
            fiveMinuteTimePickerRow(
                label: label, selection: digits,
                accessibilityLabel: AppLocalization.string(start ? "Starts" : "Ends"),
                identifier: identifier
            )
        } else {
            adaptiveDatePickerRow(label: label) {
                DatePicker(label, selection: digits)
                    .accessibilityIdentifier(identifier)
            }
        }
    }

    @ViewBuilder
    private func adaptiveDatePickerRow<Picker: View>(
        label: LocalizedStringKey,
        @ViewBuilder picker: () -> Picker
    ) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                Text(label)
                    .foregroundStyle(SideSeatTheme.textPrimary)
                    .accessibilityHidden(true)
                picker()
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .frame(maxWidth: .infinity)
            }
        } else {
            picker().datePickerStyle(.compact)
        }
    }

    @ViewBuilder
    private func fiveMinuteTimePickerRow(
        label: LocalizedStringKey,
        selection: Binding<Date>,
        accessibilityLabel: String,
        identifier: String
    ) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                Text(label)
                    .foregroundStyle(SideSeatTheme.textPrimary)
                    .accessibilityHidden(true)
                CalendarMinuteStepDatePicker(
                    selection: selection,
                    style: .compact,
                    locale: eventPresentationLocale,
                    accessibilityLabel: accessibilityLabel,
                    accessibilityIdentifier: identifier
                )
                .frame(maxWidth: .infinity, minHeight: 44)
            }
        } else {
            HStack(spacing: SideSeatTheme.spaceMD) {
                Text(label)
                    .foregroundStyle(SideSeatTheme.textPrimary)
                    .accessibilityHidden(true)
                Spacer(minLength: SideSeatTheme.spaceMD)
                CalendarMinuteStepDatePicker(
                    selection: selection,
                    style: .compact,
                    locale: eventPresentationLocale,
                    accessibilityLabel: accessibilityLabel,
                    accessibilityIdentifier: identifier
                )
                .frame(width: 220, height: 44)
            }
        }
    }

    private var startAtBinding: Binding<Date> {
        Binding(
            get: { startAt },
            set: { newStart in
                let alignedStart = CalendarEventTiming.selectedTime(
                    newStart,
                    replacing: startAt,
                    snapToGrid: !preservesLegacyOffGridTimes || CalendarEventTiming.isAlignedToSelectionStep(startAt)
                )
                guard startAt != alignedStart else { return }
                let nextEnd = CalendarEventTiming.endPreservingDuration(
                    oldStart: startAt,
                    newStart: alignedStart,
                    end: endAt
                )
                startAt = alignedStart
                endAt = nextEnd
                if repeatUntil < alignedStart {
                    repeatUntil = Calendar.sideSeatBerlin.date(
                        byAdding: .month,
                        value: 1,
                        to: alignedStart
                    ) ?? alignedStart
                }
            }
        )
    }

    private var endAtBinding: Binding<Date> {
        Binding(
            get: { endAt },
            set: { newEnd in
                // Wall-clock order can reverse during a fold. Check the real
                // instants at save, without silently clamping the user's choice.
                endAt = CalendarEventTiming.selectedTime(
                    newEnd, replacing: endAt, snapToGrid: usesFiveMinuteEndPicker
                )
            }
        )
    }

    private var usesFiveMinuteEndPicker: Bool {
        !preservesLegacyOffGridTimes
            || (
                CalendarEventTiming.isAlignedToSelectionStep(endAt)
                    && endAt >= CalendarEventTiming.firstSelectableEnd(after: startAt)
            )
    }

    private var eventPresentationLocale: Locale {
        let language = AppLocalization.selectedLanguage
        guard let languageIdentifier = language.localizationIdentifier else {
            return .autoupdatingCurrent
        }
        guard let region = Locale.autoupdatingCurrent.region?.identifier else {
            return language.locale
        }
        return Locale(identifier: "\(languageIdentifier)_\(region)")
    }
}

struct CalendarCompanionChoices {
    static let maximum = 8

    struct Row: Identifiable {
        let id: String
        let name: String
        let handle: String?
        let namesake: Bool
        let available: Bool

        var label: String {
            if namesake, let handle { return "\(name) \(handle)" }
            return name
        }

        var caption: String? {
            guard available else { return AppLocalization.string("No longer in contacts. Tap to remove.") }
            if namesake && handle == nil { return AppLocalization.string("Reconnect to verify this contact.") }
            return handle
        }

        func canToggle(in selected: Set<String>) -> Bool {
            selected.contains(id) || (available && (!namesake || handle != nil)
                && selected.count < CalendarCompanionChoices.maximum)
        }

        func toggle(in selected: inout Set<String>) {
            guard canToggle(in: selected) else { return }
            if selected.remove(id) == nil { selected.insert(id) }
        }
    }

    let rows: [Row]

    init(options: [NativeHomeCompanionOption], previous: [NativeHomeEventParticipant], selected: Set<String>) {
        var seen = Set<String>()
        let unique = options.filter { seen.insert($0.id).inserted }
        let names = Dictionary(grouping: unique) { $0.name.lowercased() }
        let active = unique.map {
            Row(id: $0.id, name: $0.name, handle: $0.handle,
                namesake: (names[$0.name.lowercased()]?.count ?? 0) > 1, available: true)
        }
        let unavailable = selected.subtracting(seen).sorted().map { id in
            Row(id: id, name: previous.first { $0.userId == id }?.name ?? AppLocalization.string("Unavailable contact"),
                handle: nil, namesake: false, available: false)
        }
        rows = unavailable + active
    }
}

private struct CalendarEventCompanionPicker: View {
    @Environment(\.dismiss) private var dismiss
    let companions: [NativeHomeCompanionOption]
    let previous: [NativeHomeEventParticipant]
    @Binding var selectedIDs: Set<String>

    var body: some View {
        let choices = CalendarCompanionChoices(options: companions, previous: previous, selected: selectedIDs)
        List(choices.rows) { row in
            let isSelected = selectedIDs.contains(row.id)
            Button {
                row.toggle(in: &selectedIDs)
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.name).foregroundStyle(SideSeatTheme.textPrimary)
                        if let caption = row.caption {
                            Text(caption)
                                .font(.subheadline)
                                .foregroundStyle(row.available ? SideSeatTheme.textSecondaryStrong : SideSeatTheme.danger)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer()
                    Image(systemName: row.available ? (isSelected ? "checkmark.circle.fill" : "circle") : "minus.circle")
                        .foregroundStyle(row.available
                            ? (isSelected ? SideSeatTheme.utilityAction : SideSeatTheme.textSecondary) : SideSeatTheme.danger)
                        .font(.title3)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!row.canToggle(in: selectedIDs))
            .accessibilityLabel(row.label)
            .accessibilityValue(row.namesake && row.handle != nil ? "" : row.caption ?? "")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityIdentifier(row.available ? "event-companion-\(row.id)" : "event-unavailable-companion-\(row.id)")
        }
        .accessibilityIdentifier("event-companion-picker")
        .safeAreaInset(edge: .top) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Only you can see these companions. No invitation or notification will be sent.")
                    .accessibilityIdentifier("event-companion-privacy")
                if selectedIDs.count >= CalendarCompanionChoices.maximum {
                    Text("Choose up to 8 companions. Remove one to select someone else.")
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("event-companion-limit")
                }
            }
            .font(.footnote)
            .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .background(SideSeatTheme.bgGrouped)
        }
        .navigationTitle("Companions")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                    .accessibilityIdentifier("event-companions-done")
            }.ssStandaloneAction()
        }
    }
}

struct CalendarEventEditorView: View {
    // Keep enough calendar context visible when creating, while leaving the primary fields above the fold.

    @Environment(\.dismiss) private var dismiss
    @Environment(SessionStore.self) private var session

    private let context: CalendarEventEditorContext
    private let smartScheduleEnabled: Bool
    private let onSaved: @MainActor () async -> Void

    @State private var title: String
    @State private var location: String
    @State private var note: String
    @State private var startAt: Date
    @State private var endAt: Date
    @State private var clock: WallClockRange
    @State private var categoryId: String?
    @State private var repeatRule: NativeCalendarRepeatRule
    @State private var repeatUntil: Date
    @State private var repeatHasEnd: Bool
    @State private var companionIDs: Set<String>
    @State private var refreshedCompanions: [NativeHomeCompanionOption]?
    @State private var submission = CalendarEventSubmission()
    @State private var isSaving = false
    @State private var issue: String?
    @State private var hasAttemptedSave = false
    @State private var confirmation: CalendarEventConfirmation?
    @State private var showConfirmation = false
    @State private var pendingSaveRequest: NativeCalendarEventRequest?
    @State private var detachReview: CalendarDetachReview?
    @State private var showsSmartFill = false
    @State private var smartFillDidSave = false
    @FocusState private var focusedTextField: CalendarEventFormField?

    init(
        context: CalendarEventEditorContext,
        smartScheduleEnabled: Bool = false,
        onSaved: @escaping @MainActor () async -> Void
    ) {
        self.context = context
        self.smartScheduleEnabled = smartScheduleEnabled
        self.onSaved = onSaved

        let calendar = Calendar.sideSeatBerlin
        let eventStart = context.event.flatMap { Date.sideSeatEventISO8601($0.startISO) }
        let eventEnd = context.event.flatMap { Date.sideSeatEventISO8601($0.endISO) }
        // Keep the tapped slot, while a toolbar-created event moves forward to the next
        // selectable five-minute boundary instead of starting in the past.
        let proposed = CalendarEventTiming.snappedUpToSelectionStep(
            context.proposedStart,
            calendar: calendar
        )
        let seed = context.seed
        var start = seed.flatMap { Date.sideSeatEventISO8601($0.startAt) } ?? eventStart ?? proposed
        var end = seed.flatMap { Date.sideSeatEventISO8601($0.endAt) } ?? eventEnd
            ?? calendar.date(byAdding: .hour, value: 1, to: start) ?? start
        #if DEBUG
        if context.event == nil, seed == nil, let fold = WallClock.testingFold {
            start = fold
            end = fold.addingTimeInterval(7200)
        }
        #endif
        let rule = NativeCalendarRepeatRule(rawValue: seed?.repeatRule ?? context.event?.repeatRule ?? "NONE") ?? .none
        let repeatEnd = (seed?.repeatUntil ?? context.event?.repeatUntilISO)
            .flatMap(Date.sideSeatEventISO8601)
            ?? calendar.date(byAdding: .month, value: 1, to: start)
            ?? start

        _title = State(initialValue: seed?.title ?? context.event?.title ?? "")
        _location = State(initialValue: seed?.location ?? context.event?.location ?? "")
        _note = State(initialValue: seed?.note ?? context.event?.note ?? "")
        _startAt = State(initialValue: start)
        _endAt = State(initialValue: end)
        _clock = State(initialValue: WallClockRange(existingStart: eventStart, existingEnd: eventEnd))
        _categoryId = State(initialValue: seed?.categoryId ?? context.event?.categoryId)
        _repeatRule = State(initialValue: rule)
        _repeatUntil = State(initialValue: repeatEnd)
        _repeatHasEnd = State(initialValue: seed.map { !$0.repeatUntil.isEmpty } ?? (context.event?.repeatUntilISO != nil))
        _companionIDs = State(
            initialValue: Set(seed?.withUserIds ?? context.event?.eventParticipants.compactMap(\.userId) ?? [])
        )
    }

    var body: some View {
        NavigationStack {
            Form {
                if context.event == nil, smartScheduleEnabled {
                    Section {
                        Button {
                            focusedTextField = nil
                            showsSmartFill = true
                        } label: {
                            HStack(spacing: SideSeatTheme.spaceMD) {
                                Image(systemName: "sparkles")
                                    .foregroundStyle(SideSeatTheme.HubTint.plans)
                                Text("Smart fill")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(SideSeatTheme.textPrimary)
                                SSPlusBadge()
                                    .accessibilityLabel("Plus feature")
                                    .accessibilityIdentifier("event-smart-fill-plus-badge")

                                Spacer(minLength: SideSeatTheme.spaceSM)

                                Image(systemName: "chevron.right")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .contentShape(Rectangle())
                            .frame(minHeight: 44)
                        }
                        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
                        .listRowInsets(EdgeInsets(top: 0, leading: SideSeatTheme.spaceLG,
                            bottom: 0, trailing: SideSeatTheme.spaceLG))
                        .accessibilityIdentifier("event-smart-fill")
                        .listRowBackground(SideSeatTheme.surface)
                    }
                }

                CalendarEventFormFields(
                    title: $title,
                    location: $location,
                    note: $note,
                    startAt: $startAt,
                    endAt: $endAt,
                    clock: $clock,
                    categoryID: $categoryId,
                    repeatRule: $repeatRule,
                    repeatUntil: $repeatUntil,
                    repeatHasEnd: $repeatHasEnd,
                    categories: context.categories,
                    preservesLegacyOffGridTimes: context.event != nil,
                    focusedField: $focusedTextField,
                    companions: refreshedCompanions ?? context.companions,
                    previousCompanions: (context.event?.eventParticipants ?? []) + context.companions.map {
                        NativeHomeEventParticipant(userId: $0.id, name: $0.name)
                    },
                    companionIDs: $companionIDs
                )
                .listRowBackground(SideSeatTheme.surface)

                if context.event != nil {
                    Section {
                        Button("Delete event", role: .destructive) {
                            focusedTextField = nil
                            confirmation = .delete
                            showConfirmation = true
                        }
                        .disabled(isSaving)
                        .listRowBackground(SideSeatTheme.surface)
                    }
                }
            }
            .listSectionSpacing(16)
            .contentMargins(.top, 16, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .background(SideSeatTheme.bgGrouped)
            .background(
                CalendarEventKeyboardDismissBridge {
                    focusedTextField = nil
                }
            )
            .simultaneousGesture(
                DragGesture(minimumDistance: 4).onChanged { _ in
                    guard focusedTextField != nil else { return }
                    focusedTextField = nil
                }
            )
            .scrollDismissesKeyboard(.immediately)
            .disabled(isSaving || submission.pending != nil || confirmation != nil)
            .accessibilityIdentifier("event-editor-form")
            .onChange(of: companionIDs) { _, _ in issue = nil }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if focusedTextField != nil {
                    CalendarKeyboardDoneBar(accessibilityIdentifier: "event-keyboard-done") {
                        focusedTextField = nil
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    if let pendingPeople {
                        Text(pendingPeople)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, SideSeatTheme.spaceLG)
                            .padding(.top, SideSeatTheme.spaceSM)
                            .accessibilityIdentifier("event-pending-people")
                    }
                    if let displayedIssue {
                        Text(displayedIssue)
                            .font(.footnote)
                            .foregroundStyle(submission.pending == nil ? SideSeatTheme.danger : SideSeatTheme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, SideSeatTheme.spaceLG)
                            .padding(.vertical, SideSeatTheme.spaceSM)
                            .background(SideSeatTheme.bgGrouped)
                            .accessibilityIdentifier("event-editor-issue")
                    }
                    if let key = submission.missingReceipt, !isSaving {
                        Button(role: submission.pending?.method == .delete ? .destructive : nil) {
                            Task { await submit(confirming: key) }
                        } label: {
                            Text(AppLocalization.string(submission.pending?.method == .delete
                                ? "I checked my calendar. Delete event"
                                : "I checked my calendar. Save changes"))
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("event-confirm-retry")
                    }
                }
            }
            .toolbarBackground(SideSeatTheme.bgGrouped, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationTitle(context.event == nil ? "Add event" : "Edit event")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(isSaving)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                        .disabled(isSaving)
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    if submission.pending != nil {
                        Button("Check status") {
                            Task { await submit() }
                        }
                        .accessibilityIdentifier("event-check-receipt")
                        .disabled(isSaving)
                        .ssConfirmationActionStyle()
                    } else {
                        Button("Save", systemImage: "checkmark") {
                            commitTextInputAndPrepareSave()
                        }.ssToolbarAction()
                        .accessibilityIdentifier("event-save")
                        .disabled(isSaving || confirmation != nil || clock.needsChoice(startAt, endAt, in: Calendar.sideSeatBerlin.timeZone))
                        .ssConfirmationActionStyle()
                    }
                }.ssStandaloneAction()
            }
            .ssActionPrompt(
                isPresented: $showConfirmation,
                title: eventConfirmationTitle,
                systemImage: confirmation == .update ? "arrow.triangle.2.circlepath" : "trash.fill",
                tint: confirmation == .update ? SideSeatTheme.utilityAction : SideSeatTheme.danger,
                onDismiss: clearEventConfirmation,
                accessibilityIdentifier: "event-action-prompt",
                actions: { eventConfirmationActions }
            )
            .sheet(item: $detachReview) { review in
                ScrollView {
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceLG) {
                        Text(verbatim: review.message)
                        Button("Keep as separate events") {
                            detachReview = nil
                            Task { await save(review.request, scope: review.scope, revision: review.id) }
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("event-confirm-detach")
                        Button("Cancel", role: .cancel) { detachReview = nil }
                            .buttonStyle(.bordered)
                    }
                    .padding(SideSeatTheme.spaceLG)
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showsSmartFill, onDismiss: finishSmartFillIfNeeded) {
                CalendarSmartAddView(categories: context.categories) {
                    smartFillDidSave = true
                    await onSaved()
                }
            }
        }
        .onAppear { submission.bind(using: session) }
        .onChange(of: session.authorizationGeneration) { _, _ in dismiss() }
        .presentationDetents([.large])
        .presentationBackground(SideSeatTheme.bgGrouped)
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.scrolls)
    }

    private var currentInputIssue: String? {
        if companionIDs.count > CalendarCompanionChoices.maximum {
            return AppLocalization.string("Choose up to 8 companions. Remove one to select someone else.")
        }
        if clock.needsChoice(startAt, endAt, in: Calendar.sideSeatBerlin.timeZone) {
            return AppLocalization.string("Check the time and UTC offset before saving.")
        }
        return CalendarEventFormValidation.issue(
            title: title,
            startAt: startAt,
            endAt: endAt,
            repeatRule: repeatRule,
            repeatUntil: repeatUntil,
            repeatHasEnd: repeatHasEnd
        )
    }

    // Keep the intended changes legible even when the form is disabled.
    private var pendingPeople: String? {
        guard let command = submission.pending, command.method != .delete else { return nil }
        let original = context.event?.eventParticipants ?? []
        guard !companionIDs.isEmpty || !original.isEmpty else { return nil }
        let choices = CalendarCompanionChoices(
            options: refreshedCompanions ?? context.companions,
            previous: original, selected: companionIDs
        )
        let selected = choices.rows.filter { companionIDs.contains($0.id) }.map(\.label)
        let names = selected + original.filter { $0.userId == nil }.map(\.name)
        let summary = names.isEmpty ? AppLocalization.string("None") : names.joined(separator: ", ")
        return AppLocalization.string("Companions") + " · " + summary
    }

    private var displayedIssue: String? {
        if submission.pending != nil, !isSaving {
            return submission.missingReceipt == nil
                ? AppLocalization.string("This change may already be saved. Check its status without submitting again.")
                : AppLocalization.string("No receipt was found. Check your calendar before repeating this change.")
        }
        return (hasAttemptedSave ? currentInputIssue : nil) ?? issue
    }

    private var eventConfirmationTitle: String {
        AppLocalization.string(
            confirmation == .update
                ? "Apply changes to recurring event?"
                : "Delete this event?"
        )
    }

    private var eventConfirmationActions: [SSActionPromptAction] {
        var actions: [SSActionPromptAction]
        let deletesRecurringEvent = context.event.map {
            $0.repeatRule != NativeCalendarRepeatRule.none.rawValue
        } ?? false

        if confirmation == .update {
            actions = [
                SSActionPromptAction(
                    id: "event-update-this",
                    title: AppLocalization.string("Only this event"),
                    systemImage: "calendar"
                ) {
                    commitPendingSave(scope: "this")
                },
                SSActionPromptAction(
                    id: "event-update-future",
                    title: AppLocalization.string("This and future events"),
                    systemImage: "calendar.badge.plus"
                ) {
                    commitPendingSave(scope: "future")
                },
                SSActionPromptAction(
                    id: "event-update-all",
                    title: AppLocalization.string("All events"),
                    systemImage: "calendar.circle"
                ) {
                    commitPendingSave(scope: "all")
                },
            ]
        } else {
            actions = [
                SSActionPromptAction(
                    id: "event-delete-this",
                    title: AppLocalization.string(
                        deletesRecurringEvent ? "Delete this event" : "Delete event"
                    ),
                    systemImage: "trash",
                    role: .destructive
                ) {
                    beginEventDelete(scope: "this")
                },
            ]
            if deletesRecurringEvent {
                actions.append(
                    SSActionPromptAction(
                        id: "event-delete-future",
                        title: AppLocalization.string("Delete this and future events"),
                        systemImage: "calendar.badge.minus",
                        role: .destructive
                    ) {
                        beginEventDelete(scope: "future")
                    }
                )
                actions.append(
                    SSActionPromptAction(
                        id: "event-delete-all",
                        title: AppLocalization.string("Delete all events"),
                        systemImage: "trash.slash",
                        role: .destructive
                    ) {
                        beginEventDelete(scope: "all")
                    }
                )
            }
        }

        actions.append(
            SSActionPromptAction(
                id: "event-action-cancel",
                title: AppLocalization.string("Cancel"),
                systemImage: "xmark",
                role: .cancel,
                perform: clearEventConfirmation
            )
        )
        return actions
    }

    @MainActor
    private func clearEventConfirmation() {
        pendingSaveRequest = nil
        confirmation = nil
    }

    @MainActor
    private func beginEventDelete(scope: String) {
        confirmation = nil
        Task { await delete(scope: scope) }
    }

    @MainActor
    private func finishSmartFillIfNeeded() {
        guard smartFillDidSave else { return }
        smartFillDidSave = false
        dismiss()
    }

    @MainActor
    private func commitTextInputAndPrepareSave() {
        focusedTextField = nil
        Task { @MainActor in
            await Task.yield()
            prepareSave()
        }
    }

    @MainActor
    private func prepareSave() {
        guard !isSaving, submission.pending == nil, confirmation == nil, submission.isCurrent(session) else { return }
        issue = nil
        let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        hasAttemptedSave = true
        guard currentInputIssue == nil else {
            if normalizedTitle.isEmpty { focusedTextField = .title }
            return
        }

        let request = NativeCalendarEventRequest(
            title: normalizedTitle,
            location: location.trimmingCharacters(in: .whitespacesAndNewlines),
            note: note.trimmingCharacters(in: .whitespacesAndNewlines),
            startAt: CalendarEventTiming.editTimestamp(startAt, original: context.event?.startISO),
            endAt: CalendarEventTiming.editTimestamp(endAt, original: context.event?.endISO),
            withUserIds: companionIDs.sorted(),
            repeatRule: repeatRule.rawValue,
            repeatUntil: repeatRule == .none || !repeatHasEnd
                ? ""
                : CalendarEventTiming.editTimestamp(repeatUntil, original: context.event?.repeatUntilISO),
            categoryId: categoryId
        )

        if let event = context.event, event.repeatRule != "NONE" {
            pendingSaveRequest = request
            confirmation = .update
            showConfirmation = true
        } else {
            Task { await save(request, scope: "this") }
        }
    }

    @MainActor
    private func commitPendingSave(scope: String) {
        guard let request = pendingSaveRequest else { return }
        pendingSaveRequest = nil
        confirmation = nil
        Task { await save(request, scope: scope) }
    }

    @MainActor
    private func save(_ body: NativeCalendarEventRequest, scope: String, revision: String? = nil) async {
        await submit(CalendarEventCommand(event: context.event, body: body, scope: scope, detachRevision: revision))
    }

    @MainActor
    private func delete(scope: String) async {
        guard let event = context.event else { return }
        await submit(CalendarEventCommand(event: event, body: nil, scope: scope))
    }

    @MainActor
    private func submit(_ command: CalendarEventCommand? = nil, confirming: UUID? = nil) async {
        guard !isSaving, submission.isCurrent(session) else { return }
        let current = command ?? submission.pending
        isSaving = true
        issue = nil
        defer { isSaving = false }
        do {
            let saved = try await submission.submit(command, using: session, confirming: confirming)
            guard submission.isCurrent(session) else { return }
            if saved {
                await onSaved()
                if submission.isCurrent(session) { dismiss() }
            } else if submission.pending == nil {
                issue = AppLocalization.string("Check your calendar before trying again.")
            }
        } catch APIClientError.server(let status, let payload)
            where status == 409 && payload.code == "STATE_CONFLICT" {
            guard submission.isCurrent(session) else { return }
            if let current, let body = current.body, current.detachRevision == nil, let field = payload.field,
               field.range(of: "^exceptions\\.[a-f0-9]{64}$", options: .regularExpression) != nil {
                detachReview = CalendarDetachReview(
                    id: String(field.dropFirst("exceptions.".count)),
                    message: payload.message, request: body, scope: current.scope
                )
            } else {
                issue = payload.message
                if payload.field == "editRevision" { await onSaved() }
            }
        } catch APIClientError.server(let status, let payload)
            where status == 422 && payload.field == "withUserIds" {
            guard submission.isCurrent(session) else { return }
            // Keep the user's selections so only they decide which annotation to remove.
            if let latest = await submission.refreshedContacts(using: session) {
                refreshedCompanions = latest
            }
            issue = AppLocalization.string("A selected contact is no longer available. Review your companions before saving.")
        } catch {
            if submission.isCurrent(session) { issue = error.localizedDescription }
        }
    }
}

struct CalendarKeyboardDoneBar: View {
    let accessibilityIdentifier: String
    let onDone: () -> Void

    var body: some View {
        HStack {
            Spacer(minLength: 0)
            Button("Done", systemImage: "checkmark", action: onDone)
                .ssToolbarAction()
                .accessibilityIdentifier(accessibilityIdentifier)
        }
        .padding(.horizontal, SideSeatTheme.spaceLG)
        .padding(.vertical, SideSeatTheme.spaceXS)
        .background(SideSeatTheme.bgGrouped)
    }
}

struct CalendarEventKeyboardDismissBridge: UIViewRepresentable {
    let onTapOutsideTextInput: @MainActor () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(action: onTapOutsideTextInput)
    }

    func makeUIView(context: Context) -> WindowObservingView {
        let view = WindowObservingView()
        view.isUserInteractionEnabled = false
        view.onWindowChange = { [weak coordinator = context.coordinator] window in
            coordinator?.install(in: window)
        }
        return view
    }

    func updateUIView(_ view: WindowObservingView, context: Context) {
        context.coordinator.action = onTapOutsideTextInput
        context.coordinator.install(in: view.window)
    }

    static func dismantleUIView(_ view: WindowObservingView, coordinator: Coordinator) {
        view.onWindowChange = nil
        coordinator.uninstall()
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var action: @MainActor () -> Void
        private weak var installedWindow: UIWindow?
        private lazy var recognizer: UITapGestureRecognizer = {
            let recognizer = UITapGestureRecognizer(target: self, action: #selector(handleTap))
            recognizer.cancelsTouchesInView = false
            recognizer.delegate = self
            return recognizer
        }()

        init(action: @escaping @MainActor () -> Void) {
            self.action = action
        }

        func install(in window: UIWindow?) {
            guard installedWindow !== window else { return }
            uninstall()
            guard let window else { return }
            window.addGestureRecognizer(recognizer)
            installedWindow = window
        }

        func uninstall() {
            installedWindow?.removeGestureRecognizer(recognizer)
            installedWindow = nil
        }

        @objc private func handleTap() {
            action()
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldReceive touch: UITouch
        ) -> Bool {
            var view = touch.view
            while let current = view {
                if current is UITextField || current is UITextView {
                    return false
                }
                view = current.superview
            }
            return true
        }
    }

    final class WindowObservingView: UIView {
        var onWindowChange: ((UIWindow?) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            onWindowChange?(window)
        }
    }
}

private struct CalendarCategoryColorIndicator: View {
    let colorHex: String
    var diameter: CGFloat = 12

    private var color: Color {
        Color(hex: colorHex) ?? SideSeatTheme.textSecondary
    }

    var body: some View {
        ZStack {
            Circle()
                .fill(color)
            Circle()
                .stroke(Color.primary.opacity(0.18), lineWidth: 0.5)
        }
        .frame(width: diameter, height: diameter)
        .accessibilityHidden(true)
    }
}

private struct CalendarEventPrimaryRowModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .frame(minHeight: 44)
            .listRowInsets(
                EdgeInsets(
                    top: 3,
                    leading: SideSeatTheme.spaceLG,
                    bottom: 3,
                    trailing: SideSeatTheme.spaceLG
                )
            )
    }
}

private extension View {
    func calendarEventPrimaryRow() -> some View {
        modifier(CalendarEventPrimaryRowModifier())
    }
}

struct CalendarMinuteStepDatePicker: UIViewRepresentable {
    @Binding var selection: Date

    let style: UIDatePickerStyle
    let locale: Locale
    let accessibilityLabel: String
    let accessibilityIdentifier: String

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UIDatePicker {
        let picker = UIDatePicker()
        picker.datePickerMode = .dateAndTime
        picker.preferredDatePickerStyle = style
        picker.addTarget(
            context.coordinator,
            action: #selector(Coordinator.valueChanged(_:)),
            for: .valueChanged
        )
        configure(picker)
        return picker
    }

    func updateUIView(_ picker: UIDatePicker, context: Context) {
        context.coordinator.parent = self
        configure(picker)
    }

    private func configure(_ picker: UIDatePicker) {
        picker.calendar = WallClock.pickerCalendar
        picker.timeZone = WallClock.utc
        picker.locale = locale
        picker.minuteInterval = CalendarEventTiming.selectionStepMinutes
        picker.roundsToMinuteInterval = true
        picker.accessibilityLabel = accessibilityLabel
        picker.accessibilityIdentifier = accessibilityIdentifier
        if abs(picker.date.timeIntervalSince(selection)) >= 1 {
            picker.setDate(selection, animated: false)
        }
    }

    @MainActor
    final class Coordinator: NSObject {
        var parent: CalendarMinuteStepDatePicker

        init(parent: CalendarMinuteStepDatePicker) {
            self.parent = parent
        }

        @objc func valueChanged(_ picker: UIDatePicker) {
            parent.selection = CalendarEventTiming.snappedToNearestSelectionStep(picker.date, calendar: WallClock.pickerCalendar)
        }
    }
}

private extension Date {
    static func sideSeatEventISO8601(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
