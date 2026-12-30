import PhotosUI
import SwiftUI

struct CalendarSmartAddView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionStore.self) private var session
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let categories: [NativeHomeCalendarCategory]
    let onSaved: @MainActor () async -> Void

    @State private var store = CalendarSmartAddStore()
    @State private var parseTask: Task<Void, Never>?
    @State private var finishingSave = false
    @State private var voiceInput = CalendarVoiceInput.forCurrentProcess()
    @State private var text = ""
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var showsPhotoPicker = false
    @State private var requestingAIConsent = false
    @State private var isReadingImage = false
    @State private var imageReadTask: Task<Void, Never>?
    @State private var imagePreviewData: Data?
    @State private var imageIssue: String?
    @State private var showsSourceImage = false
    @State private var voicePrefix = ""
    @State private var voiceStartTask: Task<Void, Never>?
    @State private var editingDraft: NativeCalendarNaturalDraft?
    @State private var selectedPresentationDetent = SSSheetPresentation.adaptiveInput
    @FocusState private var isInputFocused: Bool

    private static let exposesPresentationStateForUITesting =
        ProcessInfo.processInfo.arguments.contains("--ui-testing-expose-smart-detent")

    var body: some View {
        NavigationStack {
            ZStack {
                SideSeatTheme.bgGrouped.ignoresSafeArea()

                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: SideSeatTheme.spaceXL) {
                            if store.drafts.isEmpty {
                                inputPanel
                            } else {
                                previewContent
                            }

                            if let issue = store.issue {
                                issuePanel(issue).id("smart-schedule-issue")
                            }
                        }
                        .padding(.horizontal, SideSeatTheme.screenHorizontal)
                        .padding(.top, SideSeatTheme.spaceLG)
                        .padding(.bottom, SideSeatTheme.spaceXL)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .accessibilityIdentifier("smart-schedule-view")
                    .accessibilityValue(
                        Self.exposesPresentationStateForUITesting
                            ? (dynamicTypeSize.isAccessibilitySize || selectedPresentationDetent == .large
                                ? "large"
                                : "compact")
                            : ""
                    )
                    .disabled(finishingSave)
                    .onChange(of: store.issue) { _, issue in
                        if issue != nil { reader.scrollTo("smart-schedule-issue", anchor: .bottom) }
                    }
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .interactiveDismissDisabled(finishingSave)
            .onChange(of: session.authorizationGeneration) { _, _ in
                parseTask?.cancel()
                dismiss()
            }
            .alert("Use AI for this preview?", isPresented: $requestingAIConsent) {
                Button("Allow once") { startParsing(allowDashScope: true) }
                    .accessibilityIdentifier("smart-consent-once")
                Button("Use basic preview") { startParsing(allowDashScope: false) }
                    .accessibilityIdentifier("smart-consent-basic")
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("SideSeat can send the text shown here, including text from photos or speech, to Alibaba Cloud DashScope to identify events. Basic preview keeps processing on SideSeat. Images and audio stay on your device.")
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                smartFillHeader
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomActionBar
            }
            .overlay {
                if store.isSaving {
                    SSLoadingState(store.checkingReceipt ? "Checking saved events" : "Adding events")
                        .padding(18)
                        .background(.regularMaterial)
                        .clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous))
                }
            }
            .sheet(item: $editingDraft) { draft in
                CalendarSmartDraftEditorView(
                    draft: draft,
                    categories: categories,
                    onApply: { store.updateDraft($0) },
                    onRemove: { store.removeDraft(withID: draft.id) }
                )
            }
            .photosPicker(isPresented: $showsPhotoPicker, selection: $selectedPhoto, matching: .images)
            .sheet(isPresented: $showsSourceImage) {
                NavigationStack {
                    if let data = imagePreviewData, let image = UIImage(data: data) {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .padding()
                            .navigationTitle("Source image")
                            .navigationBarTitleDisplayMode(.inline)
                            .toolbar {
                                ToolbarItem(placement: .confirmationAction) {
                                    Button("Done", systemImage: "checkmark") { showsSourceImage = false }.ssToolbarAction()
                                }.ssStandaloneAction()
                            }
                    }
                }
            }
            .onChange(of: selectedPhoto) { _, item in
                guard let item else { return }
                readImage(item)
            }
            .onChange(of: voiceInput.transcript) { _, transcript in
                guard !isReadingImage, !showsPhotoPicker, !store.isParsing, store.drafts.isEmpty else { return }
                text = CalendarVoiceTranscript.merge(prefix: voicePrefix, transcript: transcript)
            }
            .onChange(of: isInputFocused) { _, isFocused in
                guard isFocused else { return }
                selectedPresentationDetent = .large
            }
            .onChange(of: store.drafts.isEmpty) { _, isEmpty in
                guard !isEmpty else { return }
                selectedPresentationDetent = .large
            }
            .onDisappear {
                parseTask?.cancel()
                parseTask = nil
                voiceStartTask?.cancel()
                voiceStartTask = nil
                voiceInput.stop()
                imageReadTask?.cancel()
                imageReadTask = nil
            }
        }
        .presentationDetents(
            [SSSheetPresentation.adaptiveInput, .large],
            selection: $selectedPresentationDetent
        )
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.scrolls)
    }

    private var smartFillHeader: some View {
        ZStack {
            HStack(spacing: 7) {
                Image(systemName: "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.utilityAction)

                Text("Smart fill")
                    .font(.headline)
                    .foregroundStyle(SideSeatTheme.textPrimary)
            }

            HStack {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .frame(width: 44, height: 44)
                        .background {
                            Circle()
                                .fill(SideSeatTheme.Interaction.neutralControlFill)
                                .frame(width: 34, height: 34)
                        }
                }
                .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
                .disabled(finishingSave)
                .accessibilityLabel("Cancel")
                .accessibilityIdentifier("smart-schedule-cancel")

                Spacer()
            }
        }
        .frame(height: 56)
        .padding(.horizontal, SideSeatTheme.spaceMD)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
    }

    private var inputPanel: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
                Text("Describe your schedule")
                    .font(.headline)
                    .foregroundStyle(SideSeatTheme.textPrimary)

                ZStack(alignment: .topLeading) {
                    if text.isEmpty {
                        Text("For example: Tomorrow at 3 PM, study at the library for two hours.")
                            .font(.callout)
                            .foregroundStyle(SideSeatTheme.textSecondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 8)
                            .allowsHitTesting(false)
                    }

                    TextEditor(text: $text)
                        .font(.body)
                        .scrollContentBackground(.hidden)
                        .frame(
                            minHeight: dynamicTypeSize.isAccessibilitySize ? 176 : 124,
                            maxHeight: dynamicTypeSize.isAccessibilitySize ? 240 : 168
                        )
                        .focused($isInputFocused)
                        .accessibilityIdentifier("smart-schedule-input")
                        .disabled(isReadingImage || store.isParsing)
                }

                if let data = imagePreviewData, let image = UIImage(data: data) {
                    Button { showsSourceImage = true } label: {
                        HStack(spacing: SideSeatTheme.spaceSM) {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 44, height: 44)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                                Text("Image text added")
                                    .font(.subheadline.weight(.medium))
                                Text("Review the dates and times, or tap to check the image.")
                                    .font(.caption)
                                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                            }
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.caption)
                                .accessibilityHidden(true)
                        }
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
                    .accessibilityIdentifier("smart-schedule-source-image")
                }
                if inputIsTooLong {
                    Text("Keep the input within 2,000 characters. Shorten the text or import a smaller part of the image.")
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.danger)
                        .accessibilityIdentifier("smart-schedule-input-limit")
                }
                if let imageIssue {
                    Text(imageIssue)
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.danger)
                        .accessibilityIdentifier("smart-schedule-image-error")
                }
            }
            .padding(SideSeatTheme.spaceLG)

            Divider()
                .padding(.leading, SideSeatTheme.spaceLG)

            Button {
                toggleVoiceInput()
            } label: {
                HStack(spacing: SideSeatTheme.spaceMD) {
                    Text(voiceButtonTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(voiceButtonTitleColor)

                    Spacer(minLength: SideSeatTheme.spaceSM)

                    Group {
                        if voiceInput.isStarting {
                            ProgressView()
                                .tint(voiceButtonIconColor)
                        } else {
                            Image(systemName: voiceInput.isRecording ? "stop.fill" : "mic.fill")
                                .font(.body.weight(.semibold))
                        }
                    }
                    .frame(width: 36, height: 36)
                    .foregroundStyle(voiceButtonIconColor)
                    .background(voiceButtonBackground, in: Circle())
                    .accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
                .padding(.horizontal, SideSeatTheme.spaceLG)
                .contentShape(Rectangle())
                .background(voiceRowBackground)
            }
            .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
            .accessibilityLabel(voiceInput.isActive ? "Stop dictation" : "Dictate event")
            .accessibilityValue(voiceButtonTitle)
            .accessibilityIdentifier("smart-schedule-voice")
            .disabled(isReadingImage || store.isParsing)

            Divider()
                .padding(.leading, SideSeatTheme.spaceLG)

            Button {
                voiceStartTask?.cancel()
                voiceStartTask = nil
                voiceInput.stop()
                isInputFocused = false
                selectedPhoto = nil
                showsPhotoPicker = true
            } label: {
                HStack(spacing: SideSeatTheme.spaceMD) {
                    Text(isReadingImage ? "Reading image" : "Add from image")
                        .font(.subheadline.weight(.semibold))
                    Spacer(minLength: SideSeatTheme.spaceSM)
                    Group {
                        if isReadingImage { ProgressView() }
                        else { Image(systemName: "photo").font(.body.weight(.semibold)) }
                    }
                    .frame(width: 36, height: 36)
                    .foregroundStyle(SideSeatTheme.utilityAction)
                    .background(SideSeatTheme.fillSubtle, in: Circle())
                    .accessibilityHidden(true)
                }
                .foregroundStyle(SideSeatTheme.textPrimary)
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
                .padding(.horizontal, SideSeatTheme.spaceLG)
                .contentShape(Rectangle())
            }
            .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
            .disabled(isReadingImage || store.isParsing)
            .accessibilityIdentifier("smart-schedule-image")

            Text("Read text from an event poster or schedule screenshot. The image stays on your device; only the reviewed text is sent when you preview events.")
                .font(.caption)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, SideSeatTheme.spaceLG)
                .padding(.bottom, SideSeatTheme.spaceMD)

            if let voiceIssue = voiceInput.issue {
                Divider()
                    .padding(.leading, SideSeatTheme.spaceLG)

                VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                    Label(voiceIssue, systemImage: "exclamationmark.triangle")
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.danger)
                    if voiceInput.needsSettings {
                        Button("Open Settings") {
                            guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                            UIApplication.shared.open(url)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(SideSeatTheme.spaceLG)
            }
        }
        .background(
            SideSeatTheme.surface,
            in: RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous)
        )
        .clipShape(RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous)
                .stroke(SideSeatTheme.separator.opacity(0.45), lineWidth: 0.5)
        }
    }

    @ViewBuilder
    private var previewContent: some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
            CalendarSmartResultSummary(
                eventCount: store.drafts.count,
                dateRange: previewDateRange
            )
        }
        .padding(SideSeatTheme.spaceLG)
        .background(
            SideSeatTheme.surface,
            in: RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous)
        )

        ForEach(previewDayGroups) { group in
            VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
                HStack {
                    Text(group.day.formatted(smartInputDateStyle.weekday(.wide).month(.wide).day()))
                        .font(.headline)
                        .foregroundStyle(SideSeatTheme.textPrimary)
                    Spacer()
                    Text(eventCountLabel(group.drafts.count))
                        .font(.subheadline)
                        .foregroundStyle(SideSeatTheme.textSecondary)
                        .monospacedDigit()
                }

                VStack(spacing: 0) {
                    ForEach(Array(group.drafts.enumerated()), id: \.element.id) { index, draft in
                        CalendarSmartDraftRow(
                            draft: draft,
                            categories: categories,
                            locked: store.previewLocked
                        ) {
                            guard !store.previewLocked else { return }
                            editingDraft = draft
                        }
                        .disabled(store.previewLocked)

                        if index < group.drafts.count - 1 {
                            Divider()
                                .padding(.leading, 82)
                        }
                    }
                }
                .padding(.horizontal, SideSeatTheme.spaceLG)
                .background(
                    SideSeatTheme.surface,
                    in: RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous)
                )
            }
        }
    }

    @ViewBuilder
    private var bottomActionBar: some View {
        if store.drafts.isEmpty {
            SSPrimaryButton(
                title: AppLocalization.string( "Preview events"),
                isLoading: store.isParsing,
                fill: .product,
                height: 48,
                accessibilityID: "smart-schedule-parse"
            ) {
                previewEvents()
            }
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.isParsing || isReadingImage || inputIsTooLong)
            .padding(.horizontal, SideSeatTheme.spaceLG)
            .padding(.vertical, 10)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
        } else {
            HStack(spacing: 12) {
                Button(action: startOver) {
                    Image(systemName: "arrow.counterclockwise")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .frame(width: 48, height: 48)
                        .background(SideSeatTheme.Interaction.neutralControlFill, in: Circle())
                }
                .disabled(finishingSave || store.previewLocked)
                .accessibilityLabel("Start over")
                .accessibilityIdentifier("smart-schedule-start-over")

                SSPrimaryButton(
                    title: store.checkingReceipt ? AppLocalization.string("Check saved events") : addEventsLabel,
                    isLoading: store.isSaving,
                    fill: .product,
                    height: 48,
                    accessibilityID: "smart-schedule-save"
                ) {
                    Task { await save() }
                }
                .disabled(finishingSave)
            }
            .padding(.horizontal, SideSeatTheme.spaceLG)
            .padding(.vertical, 10)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
        }
    }

    private func issuePanel(_ issue: String) -> some View {
        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
            Label(issue, systemImage: "exclamationmark.triangle")
                .font(.subheadline)
                .foregroundStyle(SideSeatTheme.danger)
                .accessibilityIdentifier("smart-schedule-issue")
            if let key = store.missingReceipt {
                Button("I checked my calendar. Add events", role: .destructive) {
                    Task { await save(confirming: key) }
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("smart-schedule-confirm-retry")
                Button("Cancel", role: .cancel) {
                    store.abandonMissingBatch(key)
                    dismiss()
                }
                .accessibilityIdentifier("smart-schedule-abandon")
            }
            if store.needsSignIn {
                Button("Sign in") {
                    dismiss()
                    Task { await session.logout() }
                }
                .accessibilityIdentifier("smart-schedule-sign-in")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(SideSeatTheme.spaceLG)
        .background(
            SideSeatTheme.danger.opacity(0.08),
            in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous)
        )
    }

    private var inputIsTooLong: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > CalendarImageInput.maximumTextLength
    }

    private func readImage(_ item: PhotosPickerItem) {
        imageReadTask?.cancel()
        imageIssue = nil
        isReadingImage = true
        selectedPresentationDetent = .large
        imageReadTask = Task { @MainActor in
            defer { isReadingImage = false }
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    throw CalendarImageInputError.unreadable
                }
                try Task.checkCancellation()
                let result = try await CalendarImageInput.recognize(in: data)
                try Task.checkCancellation()
                text = CalendarImageInput.appending(result.text, to: text)
                imagePreviewData = result.previewData
            } catch is CancellationError {
                // Closing the sheet must never insert a late OCR result.
            } catch {
                guard !Task.isCancelled else { return }
                imageIssue = (error as? CalendarImageInputError)?.localizedDescription
                    ?? AppLocalization.string("The selected image could not be read.")
            }
        }
    }

    private func previewEvents() {
        guard !isReadingImage, !inputIsTooLong else { return }
        voiceStartTask?.cancel()
        voiceInput.stop()
        isInputFocused = false
        requestingAIConsent = true
    }

    private func eventCountLabel(_ count: Int) -> String {
        if count == 1 { return AppLocalization.string("1 event") }
        return String.localizedStringWithFormat(
            AppLocalization.string( "%lld events"),
            count
        )
    }

    private var voiceButtonBackground: Color {
        if voiceInput.isRecording {
            return SideSeatTheme.danger
        }
        if voiceInput.isStarting {
            return SideSeatTheme.ProductAction.fill
        }
        return SideSeatTheme.fillSubtle
    }

    private var voiceButtonIconColor: Color {
        if voiceInput.isRecording {
            return .white
        }
        if voiceInput.isStarting {
            return SideSeatTheme.ProductAction.foreground
        }
        return SideSeatTheme.utilityAction
    }

    private var voiceButtonTitle: LocalizedStringKey {
        if voiceInput.isStarting {
            return "Preparing microphone"
        }
        if voiceInput.isRecording {
            return "Listening"
        }
        return "Voice input"
    }

    private var voiceButtonTitleColor: Color {
        voiceInput.isRecording ? SideSeatTheme.danger : SideSeatTheme.textPrimary
    }

    private var voiceRowBackground: Color {
        voiceInput.isRecording
            ? SideSeatTheme.danger.opacity(0.07)
            : .clear
    }

    private var previewDayGroups: [CalendarSmartDraftDay] {
        let calendar = Calendar.sideSeatBerlin
        let grouped = Dictionary(grouping: store.drafts) { draft in
            calendar.startOfDay(for: CalendarSmartDateParser.parse(draft.startAt) ?? .distantPast)
        }
        return grouped
            .map { CalendarSmartDraftDay(day: $0.key, drafts: $0.value.sorted(by: CalendarSmartDateParser.isEarlier)) }
            .sorted { $0.day < $1.day }
    }

    private var previewDateRange: String {
        let dates = store.drafts.compactMap { CalendarSmartDateParser.parse($0.startAt) }
        guard let first = dates.min(), let last = dates.max() else { return "" }
        if Calendar.sideSeatBerlin.isDate(first, inSameDayAs: last) {
            return first.formatted(smartInputDateStyle.year().month(.abbreviated).day())
        }
        return first.formatted(smartInputDateStyle.year().month(.abbreviated).day())
            + " – "
            + last.formatted(smartInputDateStyle.year().month(.abbreviated).day())
    }

    private var addEventsLabel: String {
        if store.drafts.count == 1 { return AppLocalization.string("Add 1 event") }
        return String.localizedStringWithFormat(
            AppLocalization.string( "Add %lld events"),
            store.drafts.count
        )
    }

    private func startOver() {
        guard !store.previewLocked, !finishingSave else { return }
        store = CalendarSmartAddStore()
        isInputFocused = false
        selectedPresentationDetent = SSSheetPresentation.adaptiveInput
    }

    private func toggleVoiceInput() {
        if voiceInput.isActive {
            voiceStartTask?.cancel()
            voiceStartTask = nil
            voiceInput.stop()
            return
        }

        voicePrefix = text
        isInputFocused = false
        voiceStartTask?.cancel()
        voiceStartTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled else { return }
            await voiceInput.start()
        }
    }

    private func startParsing(allowDashScope: Bool) {
        let language = Locale.current.language.languageCode?.identifier == "zh" ? "zh-CN" : "en"
        let login = session.authorizationGeneration
        parseTask = Task { [text] in
            guard !Task.isCancelled, login == session.authorizationGeneration else { return }
            await store.parse(text: text, locale: language, using: session, allowDashScope: allowDashScope)
        }
    }

    private func save(confirming key: String? = nil) async {
        guard !finishingSave else { return }
        finishingSave = true
        let login = session.authorizationGeneration
        guard await store.save(using: session, confirming: key) else {
            finishingSave = false
            return
        }
        guard login == session.authorizationGeneration else { return }
        await onSaved()
        if login == session.authorizationGeneration { dismiss() }
    }
}

private struct CalendarSmartDraftDay: Identifiable {
    let day: Date
    let drafts: [NativeCalendarNaturalDraft]

    var id: Date { day }
}

private struct CalendarSmartResultSummary: View {
    let eventCount: Int
    let dateRange: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill")
                .font(.title2)
                .foregroundStyle(SideSeatTheme.success)

            VStack(alignment: .leading, spacing: 3) {
                Text(eventCountLabel)
                    .font(.headline)
                    .foregroundStyle(SideSeatTheme.textPrimary)
                if !dateRange.isEmpty {
                    Text(dateRange)
                        .font(.subheadline)
                        .foregroundStyle(SideSeatTheme.textSecondary)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("smart-schedule-result-summary")
    }

    private var eventCountLabel: String {
        if eventCount == 1 { return AppLocalization.string("1 event ready") }
        return String.localizedStringWithFormat(
            AppLocalization.string( "%lld events ready"),
            eventCount
        )
    }
}

// A locked preview is still the user's record of what might have been saved.
// Keep its text legible while the edit action is disabled.
private struct CalendarPreviewRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(SideSeatTheme.fillTertiary,
                        in: RoundedRectangle(cornerRadius: SideSeatTheme.controlRadius, style: .continuous))
            .opacity(configuration.isPressed ? SideSeatTheme.Interaction.pressedOpacity : 1)
    }
}

private struct CalendarSmartDraftRow: View {
    let draft: NativeCalendarNaturalDraft
    let categories: [NativeHomeCalendarCategory]
    let locked: Bool
    let onEdit: () -> Void

    var body: some View {
        Button(action: onEdit) {
            HStack(alignment: .top, spacing: 10) {
                if let start = CalendarSmartDateParser.parse(draft.startAt),
                   let end = CalendarSmartDateParser.parse(draft.endAt)
                {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(start.formatted(smartInputDateStyle.hour().minute()))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                        Text(end.formatted(smartInputDateStyle.hour().minute()))
                            .font(.caption)
                            .foregroundStyle(SideSeatTheme.textSecondary)
                    }
                    .monospacedDigit()
                    .frame(minWidth: 52, alignment: .trailing)
                }

                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(selectedCategoryColor)
                    .frame(width: 3, height: 58)

                VStack(alignment: .leading, spacing: 6) {
                    if let warning = draft.validationIssue {
                        Text(warning)
                            .foregroundStyle(SideSeatTheme.danger)
                            .font(.subheadline)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text(draft.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .lineLimit(2)

                    if let time = draft.repeatedClockSummary {
                        Text(time)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(SideSeatTheme.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if let recurrence = draft.recurrenceSummary {
                        Label(recurrence, systemImage: "repeat")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(SideSeatTheme.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if let start = CalendarSmartDateParser.parse(draft.startAt),
                       let end = CalendarSmartDateParser.parse(draft.endAt),
                       !Calendar.sideSeatBerlin.isDate(start, inSameDayAs: end) {
                        Text(end.formatted(smartInputDateStyle.month(.abbreviated).day().weekday(.abbreviated).hour().minute()))
                            .font(.caption)
                            .foregroundStyle(SideSeatTheme.textSecondary)
                    }

                    if !draft.location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Label(draft.location, systemImage: "mappin.and.ellipse")
                            .font(.caption)
                            .foregroundStyle(SideSeatTheme.textSecondary)
                            .lineLimit(1)
                    }

                    HStack(spacing: 5) {
                        Circle()
                            .fill(selectedCategoryColor)
                            .frame(width: 7, height: 7)
                        Text(selectedCategoryName)
                            .lineLimit(1)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(SideSeatTheme.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: locked ? "lock" : "pencil")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(SideSeatTheme.textSecondary)
                    .frame(width: 32, height: 44)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(CalendarPreviewRowStyle())
        .accessibilityLabel(draft.previewLabel)
        .accessibilityValue(Text(accessibilityDetails))
        .accessibilityHint(Text(locked ? AppLocalization.string("Check saved events")
            : draft.validationIssue ?? AppLocalization.string("Edit event details")))
        .accessibilityIdentifier("smart-schedule-draft-\(draft.id.uuidString)")
    }

    private var accessibilityDetails: String {
        let date = smartInputDateStyle.year().month(.abbreviated).day().hour().minute()
        let times = [draft.startAt, draft.endAt].compactMap { CalendarSmartDateParser.parse($0)?.formatted(date) }
        return [times.joined(separator: " – "), draft.location, selectedCategoryName, draft.validationIssue ?? ""]
            .filter { !$0.isEmpty }.joined(separator: ", ")
    }

    private var selectedCategory: NativeHomeCalendarCategory? {
        categories.first { $0.id == draft.categoryId }
    }

    private var selectedCategoryColor: Color {
        selectedCategory.flatMap { Color(hex: $0.color) } ?? SideSeatTheme.textSecondary
    }

    private var selectedCategoryName: String {
        selectedCategory?.displayName ?? AppLocalization.string("No category")
    }
}

private struct CalendarSmartDraftEditorView: View {
    @Environment(\.dismiss) private var dismiss

    let draft: NativeCalendarNaturalDraft
    let categories: [NativeHomeCalendarCategory]
    let onApply: (NativeCalendarNaturalDraft) -> Void
    let onRemove: () -> Void

    @State private var title: String
    @State private var location: String
    @State private var note: String
    @State private var startAt: Date
    @State private var endAt: Date
    @State private var clock: WallClockRange
    @State private var repeatRule: NativeCalendarRepeatRule
    @State private var repeatUntil: Date
    @State private var repeatHasEnd: Bool
    @State private var categoryID: String?
    @State private var issue: String?
    @FocusState private var focusedField: CalendarEventFormField?

    init(
        draft: NativeCalendarNaturalDraft,
        categories: [NativeHomeCalendarCategory],
        onApply: @escaping (NativeCalendarNaturalDraft) -> Void,
        onRemove: @escaping () -> Void
    ) {
        self.draft = draft
        self.categories = categories
        self.onApply = onApply
        self.onRemove = onRemove

        let now = CalendarEventTiming.snappedUpToSelectionStep(Date())
        let start = CalendarSmartDateParser.parse(draft.startAt) ?? now
        let end = CalendarSmartDateParser.parse(draft.endAt)
            ?? start.addingTimeInterval(TimeInterval(CalendarSmartInputDefaults.shared.defaultMinutes * 60))
        let rule = NativeCalendarRepeatRule(rawValue: draft.repeatRule) ?? .none
        let repeatEnd = CalendarSmartDateParser.parse(draft.repeatUntil)
            ?? Calendar.sideSeatBerlin.date(byAdding: .month, value: 1, to: start)
            ?? start

        _title = State(initialValue: draft.title)
        _location = State(initialValue: draft.location)
        _note = State(initialValue: draft.note)
        _startAt = State(initialValue: start)
        _endAt = State(initialValue: end)
        _clock = State(initialValue: draft.confirmedClock
            ? WallClockRange(existingStart: start, existingEnd: end) : WallClockRange())
        _repeatRule = State(initialValue: rule)
        _repeatUntil = State(initialValue: repeatEnd)
        _repeatHasEnd = State(initialValue: !draft.repeatUntil.isEmpty)
        _categoryID = State(initialValue: draft.categoryId)
    }

    var body: some View {
        NavigationStack {
            Form {
                CalendarEventFormFields(
                    title: $title,
                    location: $location,
                    note: $note,
                    startAt: $startAt,
                    endAt: $endAt,
                    clock: $clock,
                    categoryID: $categoryID,
                    repeatRule: $repeatRule,
                    repeatUntil: $repeatUntil,
                    repeatHasEnd: $repeatHasEnd,
                    categories: categories,
                    preservesLegacyOffGridTimes: true,
                    focusedField: $focusedField,
                    companionIDs: .constant([])
                )

                if let issue {
                    Section {
                        Label(issue, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(SideSeatTheme.danger)
                    }
                }

                Section {
                    Button("Remove event", role: .destructive) {
                        onRemove()
                        dismiss()
                    }
                    .accessibilityIdentifier("smart-draft-remove")
                }
            }
            .background(
                CalendarEventKeyboardDismissBridge {
                    focusedField = nil
                }
            )
            .simultaneousGesture(
                DragGesture(minimumDistance: 4).onChanged { _ in
                    guard focusedField != nil else { return }
                    focusedField = nil
                }
            )
            .listSectionSpacing(16)
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Edit event details")
            .navigationBarTitleDisplayMode(.inline)
            .accessibilityIdentifier("smart-schedule-draft-editor")
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if focusedField != nil {
                    CalendarKeyboardDoneBar(accessibilityIdentifier: "smart-draft-keyboard-done") {
                        focusedField = nil
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") { applyChanges() }
                        .disabled(clock.needsChoice(startAt, endAt, in: Calendar.sideSeatBerlin.timeZone))
                        .ssConfirmationActionStyle()
                        .accessibilityIdentifier("smart-draft-apply")
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private func applyChanges() {
        guard !clock.needsChoice(startAt, endAt, in: Calendar.sideSeatBerlin.timeZone) else { return }
        focusedField = nil
        issue = nil

        let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if let validationIssue = CalendarEventFormValidation.issue(
            title: normalizedTitle,
            startAt: startAt,
            endAt: endAt,
            repeatRule: repeatRule,
            repeatUntil: repeatUntil,
            repeatHasEnd: repeatHasEnd
        ) {
            issue = validationIssue
            return
        }

        var updated = draft
        updated.title = normalizedTitle
        updated.location = location.trimmingCharacters(in: .whitespacesAndNewlines)
        updated.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        updated.startAt = CalendarEventTiming.editTimestamp(startAt, original: draft.startAt)
        updated.endAt = CalendarEventTiming.editTimestamp(endAt, original: draft.endAt)
        updated.confirmedClock = true
        updated.repeatRule = repeatRule.rawValue
        updated.repeatUntil = repeatRule == .none || !repeatHasEnd
            ? ""
            : CalendarEventTiming.editTimestamp(repeatUntil, original: draft.repeatUntil)
        updated.categoryId = categoryID
        if let message = updated.validationIssue {
            issue = message
            return
        }
        onApply(updated)
        dismiss()
    }
}

enum CalendarSmartDateParser {
    static func parse(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    static func isEarlier(_ lhs: NativeCalendarNaturalDraft, _ rhs: NativeCalendarNaturalDraft) -> Bool {
        (parse(lhs.startAt) ?? .distantPast) < (parse(rhs.startAt) ?? .distantPast)
    }
}

private var smartInputDateStyle: Date.FormatStyle {
    Date.FormatStyle(date: .omitted, time: .omitted, calendar: .sideSeatBerlin, timeZone: Calendar.sideSeatBerlin.timeZone)
}
