import PhotosUI
import SwiftUI

struct MeRootView: View {
    @Environment(SessionStore.self) private var session
    @Environment(RouterPath.self) private var router
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var store = CurrentProfileStore()
    @State private var membershipStore = MembershipStore()
    @State private var showsMembership = false
    @State private var editingAppearance: NativeCurrentProfile?
    @Environment(\.scenePhase) private var scenePhase
    @State private var editingProfile: NativeCurrentProfile?
    @State private var editingPrivacy: NativeCurrentProfile?
    @State private var editingLanguages: NativeCurrentProfile?
    @State private var verifyingProfile: NativeCurrentProfile?
    @State private var isChoosingAvatar = false
    @State private var hasCompletedInitialProfileLoad = false
    @State private var schoolChangeResult: NativeProfileSchoolChangeSummary?

    var body: some View {
        Group {
            if let profile = store.profile {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        MeHeroCard(
                            profile: profile,
                            isPlus: membershipStore.membership?.isPlus == true,
                            isPreparingAvatar: store.isSaving,
                            onChangeAvatar: {
                                store.clearAvatarIssue()
                                isChoosingAvatar = true
                            },
                            onEditProfile: { editingProfile = profile }
                        )

                        SSManagementSection(title: AppLocalization.string("Personalization"), accessibilityID: "me-section-personalization") {
                            SSManagementRow(title: AppLocalization.string("Themes, icons & profile style"),
                                systemImage: "paintpalette", showDivider: false,
                                accessibilityID: "me-personalization") { editingAppearance = profile }
                        }

                        SSManagementSection(title: AppLocalization.string("Membership"), accessibilityID: "me-section-membership") {
                            SSManagementRow(
                                title: AppLocalization.string("Status and benefits"),
                                value: membershipStore.membership.map {
                                    $0.isPlus ? $0.displayName : AppLocalization.string("Free tier")
                                },
                                systemImage: "sparkles",
                                showDivider: false,
                                accessibilityID: "me-membership"
                            ) { showsMembership = true }
                        }

                        if let schoolChangeResult {
                            SchoolChangeResultBanner(
                                summary: schoolChangeResult,
                                onViewArchive: {
                                    self.schoolChangeResult = nil
                                    router.navigate(to: .archivedCourses)
                                },
                                onDismiss: { self.schoolChangeResult = nil }
                            )
                            .transition(.move(edge: .top).combined(with: .opacity))
                        }

                        SSManagementSection(
                            title: AppLocalization.string("Campus"),
                            accessibilityID: "me-section-campus"
                        ) {
                            SSManagementRow(
                                title: AppLocalization.string("Verification"),
                                value: StudentIdentityDisplay.label(
                                    school: profile.school,
                                    verifiedStudent: profile.verifiedStudent,
                                    status: profile.studentVerificationStatus
                                ),
                                systemImage: StudentIdentityDisplay.systemImage(
                                    verifiedStudent: profile.verifiedStudent,
                                    status: profile.studentVerificationStatus
                                ),
                                accessibilityID: "me-verification"
                            ) {
                                verifyingProfile = profile
                            }

                            SSManagementRow(
                                title: AppLocalization.string("Courses"),
                                systemImage: "book.closed",
                                accessibilityID: "me-courses"
                            ) {
                                router.navigate(to: .courses)
                            }

                            SSManagementRow(
                                title: AppLocalization.string("Conversation languages"),
                                value: languageSummary(profile.languages),
                                systemImage: "character.bubble",
                                showDivider: false,
                                accessibilityID: "me-languages"
                            ) {
                                editingLanguages = profile
                            }
                        }

                        SSManagementSection(
                            title: AppLocalization.string("Privacy & Safety"),
                            accessibilityID: "me-section-privacy-safety"
                        ) {
                            SSManagementRow(
                                title: AppLocalization.string("Privacy"),
                                systemImage: "hand.raised",
                                showDivider: false,
                                accessibilityID: "profile-privacy-settings"
                            ) {
                                editingPrivacy = profile
                            }
                        }

                        if ActionToPlanV2Store.shared.isWeeklyIntentEnabled {
                            SSManagementSection(title: AppLocalization.string("History"), accessibilityID: "me-section-history") {
                                SSManagementRow(title: AppLocalization.string("Intention history"),
                                    systemImage: "clock.arrow.circlepath", showDivider: false,
                                    accessibilityID: "me-intention-history") {
                                    router.navigate(to: .intentionHistory)
                                }
                            }
                        }

                        SSManagementSection(
                            title: AppLocalization.string("Settings"),
                            accessibilityID: "me-section-settings"
                        ) {
                            SSManagementRow(
                                title: AppLocalization.string("Settings"),
                                systemImage: "gearshape",
                                showDivider: false,
                                accessibilityID: "me-settings"
                            ) {
                                router.navigate(to: .settings)
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
                    .padding(.bottom, SideSeatTheme.rootScrollBottomClearance)
                }
                .background(SideSeatTheme.bgGrouped.ignoresSafeArea())
                .refreshable {
                    await loadProfile()
                }
                .accessibilityIdentifier("me-profile")
            } else if !hasCompletedInitialProfileLoad || store.isLoading {
                SSLoadingState("Loading profile")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView {
                    Label("Profile unavailable", systemImage: "person.crop.circle.badge.exclamationmark")
                } description: {
                    Text(store.issue ?? AppLocalization.string( "Your profile could not be loaded."))
                } actions: {
                    Button("Try again") { Task { await store.load(using: session) } }
                }
            }
        }
        .ssRootNavigationTitle("Me")
        .sheet(item: $editingAppearance) { profile in
            ProfileAppearanceSheet(profile: profile, membershipStore: membershipStore) { request in
                await store.save(request, using: session)
            }
            .dynamicTypeSize(dynamicTypeSize)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await membershipStore.load(using: session) } }
        }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatSubscriptionUpdated)) { notification in
            membershipStore.receiveDelivery(notification, epoch: session.authorizationGeneration)
        }
        .sheet(isPresented: $showsMembership) {
            NavigationStack {
                MembershipView(store: membershipStore)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done", systemImage: "checkmark") { showsMembership = false }.ssToolbarAction()
                        }.ssStandaloneAction()
                    }
            }
        }
        .sheet(isPresented: $isChoosingAvatar, onDismiss: {
            guard store.avatarUnconfirmed else { return }
            Task { await store.reconcileDismissedAvatar(using: session) }
        }) {
            if let profile = store.profile {
                SystemAvatarPickerSheet(profile: profile, store: store, login: PlanLogin(session))
                    .dynamicTypeSize(dynamicTypeSize)
            }
        }
        .sheet(item: $editingProfile) { profile in
            ProfileEditSheet(profile: profile) { request in
                let saved = await store.save(request, using: session)
                if saved {
                    schoolChangeResult = store.lastSchoolChange
                }
                return saved
            }
        }
        .sheet(item: $editingPrivacy) { profile in
            ProfilePrivacySheet(profile: profile) { request in
                await store.save(request, using: session)
            }
        }
        .sheet(item: $editingLanguages) { profile in
            CoordinationLanguageSelectionSheet(
                profile: profile,
                accessibilityID: "me-coordination-languages"
            ) { languages in
                await store.saveLanguages(languages, using: session)
            }
        }
        .sheet(item: $verifyingProfile) { profile in
            StudentVerificationSheet(profile: profile) { email in
                let result = await store.requestStudentVerification(email: email, using: session)
                if result != nil {
                    await store.load(using: session)
                }
                return result
            } onManualReview: { proof, email in
                let result = await store.submitStudentProof(proof, email: email, using: session)
                if result != nil {
                    await store.load(using: session)
                }
                return result
            } onRefresh: {
                await store.load(using: session)
            }
        }
        .task(id: PlanLogin(session)) {
            await loadProfile()
        }
    }

    private func loadProfile() async {
        #if DEBUG
        store.allowsLocalProfileTest = true
        #endif
        await store.load(using: session)
        hasCompletedInitialProfileLoad = true
        await membershipStore.load(using: session)
    }

    private func languageSummary(_ languages: [NativeCoordinationLanguage]?) -> String {
        guard let languages, !languages.isEmpty else {
            return AppLocalization.string("None")
        }
        let names = languages.prefix(2).map { CoordinationLanguageOption.name(for: $0.tag) }
        let suffix = languages.count > 2 ? " +\(languages.count - 2)" : ""
        return names.joined(separator: ", ") + suffix
    }

}

private struct SchoolChangeResultBanner: View {
    let summary: NativeProfileSchoolChangeSummary
    let onViewArchive: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: SideSeatTheme.spaceMD) {
            Image(systemName: "checkmark.circle.fill")
                .font(.title3)
                .foregroundStyle(SideSeatTheme.success)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: SideSeatTheme.spaceXS) {
                Text("School updated")
                    .font(.subheadline.weight(.semibold))
                Text(resultText)
                    .font(.footnote)
                    .foregroundStyle(.secondary)

                if summary.archivedCourseCount > 0 {
                    Button("View archived courses", action: onViewArchive)
                        .font(.footnote.weight(.semibold))
                        .buttonStyle(SSActionButtonStyle(horizontalPadding: 0))
                        .foregroundStyle(SideSeatTheme.textPrimary)
                        .padding(.top, 2)
                        .accessibilityIdentifier("me-school-change-view-archive")
                }
            }

            Spacer(minLength: 0)

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .ssIconButtonHitTarget()
            }
            .buttonStyle(SSActionButtonStyle(horizontalPadding: 0, size: .icon))
            .accessibilityLabel("Dismiss")
            .accessibilityIdentifier("me-school-change-dismiss")
        }
        .padding(SideSeatTheme.spaceMD)
        .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(SideSeatTheme.success.opacity(0.24), lineWidth: 1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("me-school-change-result")
    }

    private var resultText: String {
        switch summary.archivedCourseCount {
        case 0:
            return AppLocalization.string( "No courses needed archiving.")
        case 1:
            return AppLocalization.string( "1 course archived")
        default:
            return String(
                format: AppLocalization.string( "%d courses archived"),
                summary.archivedCourseCount
            )
        }
    }
}


/// A selection remains local until the user explicitly saves the visible preview.
struct ProfileAvatarSelection {
    let originalPreset: String?
    private(set) var presetID: String?
    private(set) var preview: NativeProfileAvatarDraft?
    private(set) var requestID: UUID?
    private(set) var unreadable = false
    private var restoringOriginal = false

    init(originalPreset: String?) {
        self.originalPreset = originalPreset
        presetID = originalPreset
    }

    var canSave: Bool {
        preview != nil || (presetID != nil && (presetID != originalPreset || restoringOriginal))
    }

    mutating func cancel() {
        self = Self(originalPreset: originalPreset)
    }

    mutating func choosePreset(_ id: String, afterUnconfirmedChange: Bool = false) {
        cancel()
        presetID = id
        // The apparent original may already have been replaced on the server.
        restoringOriginal = afterUnconfirmedChange && id == originalPreset
    }

    mutating func beginPhoto() {
        cancel()
        // A second selection of the same Photos asset is still a new request.
        requestID = UUID()
    }

    mutating func finishPhoto(_ draft: NativeProfileAvatarDraft?, for id: UUID) {
        guard id == requestID else { return }
        requestID = nil
        unreadable = draft == nil
        preview = draft
        if draft != nil { presetID = nil }
    }

    @MainActor
    func save(upload: (NativeProfileAvatarDraft) async -> Bool, preset: (String) async -> Bool) async -> Bool {
        guard canSave else { return false }
        if let preview { return await upload(preview) }
        guard let presetID else { return false }
        return await preset(presetID)
    }
}

private struct SystemAvatarPickerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(SessionStore.self) private var session
    let profile: NativeCurrentProfile
    let store: CurrentProfileStore
    @State private var login: PlanLogin
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var draft: ProfileAvatarSelection
    @State private var isSaving = false

    init(profile: NativeCurrentProfile, store: CurrentProfileStore, login: PlanLogin) {
        self.profile = profile
        self.store = store
        _login = State(initialValue: login)
        _draft = State(initialValue: ProfileAvatarSelection(originalPreset: NativeSystemAvatar.presetID(for: profile.avatarUrl)))
    }

    private var selection: String? { draft.presetID }
    private var needsRefresh: Bool { store.avatarIssue == .refreshRequired }
    private var visibleIssue: String? {
        draft.unreadable ? AppLocalization.string("That photo could not be read.") : store.avatarIssue?.message
    }

    private var previewName: String {
        NativeSystemAvatar.all.first { $0.id == selection }?.localizedName
            ?? AppLocalization.string("Your current avatar")
    }

    private func submit() {
        guard !isSaving, login == PlanLogin(session), needsRefresh || draft.canSave else { return }
        let attempt = draft
        let refreshOnly = needsRefresh
        isSaving = true
        Task {
            defer { isSaving = false }
            guard login == PlanLogin(session) else { return }
            if refreshOnly {
                await store.retryAvatarRefresh(using: session)
            } else if await attempt.save(
                upload: { await store.uploadAvatar($0, using: session) },
                preset: { await store.saveSystemAvatar($0, using: session) }
            ) {
                dismiss()
                return
            }
            if refreshOnly || store.avatarIssue == .changed || store.avatarIssue == .missingReceipt || needsRefresh {
                selectedPhoto = nil
                draft = ProfileAvatarSelection(originalPreset: NativeSystemAvatar.presetID(for: store.profile?.avatarUrl))
            }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { reader in
                ScrollView {
                    VStack(spacing: SideSeatTheme.spaceXL) {
                        if let issue = visibleIssue {
                            Text(issue)
                                .font(.footnote)
                                .foregroundStyle(SideSeatTheme.statusDangerText)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityIdentifier("system-avatar-error")
                                .id("system-avatar-error")
                        }
                        if !needsRefresh { choices }
                    }
                    .padding(20)
                }
                .onChange(of: visibleIssue) { _, issue in
                    if issue != nil { reader.scrollTo("system-avatar-error", anchor: .top) }
                }
            }
            .navigationTitle("Choose an avatar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") {
                        draft.cancel()
                        selectedPhoto = nil
                        dismiss()
                    }.ssToolbarAction().disabled(isSaving)
                        .accessibilityIdentifier("system-avatar-cancel")
                }.ssStandaloneAction()
            }
            .safeAreaInset(edge: .bottom) {
                SSFlowActionDock(
                    title: needsRefresh ? AppLocalization.string("Try again") :
                        AppLocalization.string(dynamicTypeSize.isAccessibilitySize ? "Save" : "Save avatar"),
                    detail: "",
                    isLoading: isSaving || draft.requestID != nil,
                    isEnabled: (needsRefresh || draft.canSave) && !isSaving,
                    accessibilityID: needsRefresh ? "system-avatar-refresh" : "system-avatar-save",
                    action: submit
                )
            }
            .interactiveDismissDisabled(isSaving)
            .onChange(of: PlanLogin(session)) { _, current in
                if current != login { dismiss() }
            }
            .onChange(of: selectedPhoto) { _, item in
                if item != nil {
                    store.clearAvatarIssue()
                    draft.beginPhoto()
                }
            }
            .task(id: draft.requestID) { [request = draft.requestID, item = selectedPhoto] in
                guard let request, let item else { return }
                let data = try? await item.loadTransferable(type: Data.self)
                guard !Task.isCancelled, draft.requestID == request, selectedPhoto == item, login == PlanLogin(session) else { return }
                draft.finishPhoto(data.flatMap { ProfileAvatarPreprocessor.makeDraft(from: $0) }, for: request)
                selectedPhoto = nil
            }
            .ssFlowSheet()
        }
    }

    @ViewBuilder
    private var choices: some View {
        VStack(spacing: SideSeatTheme.spaceSM) {
            if let pendingPhoto = draft.preview, let image = UIImage(data: pendingPhoto.data) {
                Image(uiImage: image)
                    .resizable().scaledToFill().frame(width: 88, height: 88)
                    .clipShape(Circle()).accessibilityIdentifier("pending-avatar-preview")
            } else {
                ProfileAvatar(url: selection ?? store.profile?.avatarUrl, name: store.profile?.displayName ?? profile.displayName, size: 88)
            }
            Text(draft.preview == nil ? previewName : AppLocalization.string("Photo preview"))
                .font(.headline)
                .accessibilityIdentifier("system-avatar-preview-name")
            Text("Your avatar appears in chats, plans and your profile.")
                .font(.subheadline)
                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)

        PhotosPicker(selection: $selectedPhoto, matching: .images) {
            Label("Choose a photo", systemImage: "photo.on.rectangle")
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(SideSeatTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        }
        .disabled(isSaving)
        .accessibilityIdentifier("profile-choose-photo")

        VStack(alignment: .leading, spacing: SideSeatTheme.spaceMD) {
            Text("System avatars").font(.headline)
            LazyVGrid(
                columns: [GridItem(dynamicTypeSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 72), spacing: 12)],
                alignment: .center, spacing: 16
            ) {
                ForEach(NativeSystemAvatar.all) { avatar in
                    Button {
                        selectedPhoto = nil
                        store.clearAvatarIssue()
                        draft.choosePreset(avatar.id, afterUnconfirmedChange: store.avatarUnconfirmed)
                    } label: {
                        VStack(spacing: 8) {
                            Image(avatar.assetName)
                                .resizable().scaledToFit()
                                .frame(width: 64, height: 64)
                                .clipShape(Circle())
                                .padding(4)
                                .overlay {
                                    if selection == avatar.id {
                                        Circle().strokeBorder(SideSeatTheme.utilityAction, lineWidth: 2)
                                    }
                                }
                                .overlay(alignment: .bottomTrailing) {
                                    if selection == avatar.id {
                                        Image(systemName: "checkmark.circle.fill")
                                            .symbolRenderingMode(.palette)
                                            .foregroundStyle(SideSeatTheme.ProductAction.foreground, SideSeatTheme.ProductAction.fill)
                                            .font(.system(size: 21, weight: .semibold))
                                    }
                                }
                            Text(avatar.localizedName)
                                .font(.caption)
                                .foregroundStyle(SideSeatTheme.textPrimary)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(SSPressButtonStyle())
                    .disabled(isSaving)
                    .accessibilityLabel(avatar.localizedName)
                    .accessibilityAddTraits(selection == avatar.id ? .isSelected : [])
                    .accessibilityIdentifier("system-avatar-\(avatar.id)")
                }
            }
        }
    }
}

private struct MeHeroCard: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let profile: NativeCurrentProfile
    let isPlus: Bool
    let isPreparingAvatar: Bool
    let onChangeAvatar: () -> Void
    let onEditProfile: () -> Void

    private var appearance: NativeProfileAppearance { (profile.appearance ?? .standard).effective(isPlus: isPlus) }

    @ViewBuilder
    var body: some View {
        if appearance.theme == "classic", appearance.style == "classic" {
            cardContent
                .background(SideSeatTheme.surface,
                    in: RoundedRectangle(cornerRadius: SideSeatTheme.cardRadius, style: .continuous))
        } else {
            cardContent
                .modifier(ProfileAppearanceSurface(appearance: appearance))
        }
    }

    private var cardContent: some View {
        VStack(alignment: .leading, spacing: 0) {
            profileLayout {
                ZStack(alignment: .bottomTrailing) {
                    ProfileAvatar(url: profile.avatarUrl, name: profile.displayName, size: 64)

                    Button(action: onChangeAvatar) {
                        Image(systemName: "camera.fill")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(SideSeatTheme.textPrimary)
                            .frame(width: 26, height: 26)
                            .background(Circle().fill(SideSeatTheme.fillTertiary))
                    }
                    .buttonStyle(.plain)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .disabled(isPreparingAvatar)
                    .accessibilityLabel(AppLocalization.string("Change avatar"))
                    .accessibilityIdentifier("profile-change-photo")
                    .offset(x: 2, y: 2)
                }

                Button(action: onEditProfile) {
                    HStack(spacing: dynamicTypeSize.isAccessibilitySize ? 4 : 14) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(profile.displayName)
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(SideSeatTheme.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("me-display-name-visual")
                            Text(profile.schoolSummary.displayLine)
                                .font(.caption)
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("me-campus-summary")
                            Text("@\(profile.username)")
                                .font(.caption.monospaced())
                                .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("me-username-visual")
                            nameLayout {
                                if isPlus && appearance.showMembershipBadge { SSPlusBadge() }
                                ProfileDecorationIcon(appearance: appearance)
                                if profile.verifiedStudent {
                                    VerifiedSchoolMark(school: profile.school, compact: false)
                                }
                            }
                        }
                        .layoutPriority(1)

                        if !dynamicTypeSize.isAccessibilitySize {
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .buttonStyle(SSPressButtonStyle())
                .accessibilityLabel(AppLocalization.string( "Edit profile"))
                .accessibilityValue("\(profile.displayName), @\(profile.username)" + (isPlus && appearance.showMembershipBadge ? ", " + AppLocalization.string("Plus member") : ""))
                .accessibilityIdentifier("me-hero-edit")
            }
            .padding(20)

            if isPreparingAvatar {
                Divider().opacity(0.5)
                SSLoadingState("Updating photo", style: .inline, expands: false)
                    .padding(14)
            }


        }
    }

    private var profileLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceMD))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 14))
    }

    private var nameLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SideSeatTheme.spaceXS))
            : AnyLayout(HStackLayout(spacing: 6))
    }
}

private struct NativeSocialWindow: Codable, Hashable, Sendable {
    let weekday: Int
    var startMinutes: Int
    var endMinutes: Int
}

private struct NativeSocialPreference: Decodable, Sendable {
    let topics: [String]
    let meetingPreference: String
    let weeklyWindows: [NativeSocialWindow]
    let timeZone: String
    let activeUntil: String
    let isActive: Bool
}

private struct NativeSocialPreferencesPayload: Decodable, Sendable {
    let preference: NativeSocialPreference?
    let languages: [String]
}

private struct NativeSocialPreferencesRequest: Encodable, Sendable {
    let topics: [String]
    let meetingPreference: String
    let weeklyWindows: [NativeSocialWindow]
    let timeZone: String
}

private struct SocialPreferencesView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss

    @State private var topics = Set<String>()
    @State private var meetingPreference = "BOTH"
    @State private var windows: [Int: NativeSocialWindow] = [:]
    @State private var languages: [String] = []
    @State private var isLoading = true
    @State private var isSaving = false
    @State private var issue: String?

    private let topicOptions = ["COFFEE", "STUDY", "SPORTS", "EXPLORE", "FOOD", "EVENTS"]
    private let timeOptions = Array(stride(from: 8 * 60, through: 22 * 60, by: 30))

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("These private preferences improve action recommendations. They never expose your calendar.")
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                }

                Section("This week I'd like to") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 108), spacing: 10)], spacing: 10) {
                        ForEach(topicOptions, id: \.self) { topic in
                            Button {
                                if topics.contains(topic) { topics.remove(topic) } else { topics.insert(topic) }
                            } label: {
                                Label(topicLabel(topic), systemImage: topicIcon(topic))
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(
                                        topics.contains(topic) ? SideSeatTheme.ControlSelection.fill : SideSeatTheme.fillTertiary,
                                        in: Capsule()
                                    )
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(topics.contains(topic) ? SideSeatTheme.utilityAction : SideSeatTheme.textPrimary)
                            .accessibilityAddTraits(topics.contains(topic) ? .isSelected : [])
                            .accessibilityIdentifier("social-topic-\(topic.lowercased())")
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Meeting preference") {
                    Picker("Meeting preference", selection: $meetingPreference) {
                        Text("1 to 1").tag("ONE_TO_ONE")
                        Text("Small group").tag("SMALL_GROUP")
                        Text("Either").tag("BOTH")
                    }
                    .pickerStyle(.segmented)
                }

                Section {
                    ForEach(1...7, id: \.self) { weekday in
                        VStack(alignment: .leading, spacing: 8) {
                            Toggle(dayName(weekday), isOn: windowEnabledBinding(weekday))
                            if windows[weekday] != nil {
                                HStack {
                                    timePicker("From", weekday: weekday, keyPath: \.startMinutes)
                                    Spacer()
                                    timePicker("To", weekday: weekday, keyPath: \.endMinutes)
                                }
                            }
                        }
                    }
                } header: {
                    Text("Times I usually want to meet")
                } footer: {
                    Text("Availability means times you are willing to meet, not every free moment in your calendar.")
                }

                if !languages.isEmpty {
                    Section("Languages used for matching") {
                        Text(languages.joined(separator: " · "))
                    }
                }
                if let issue { Section { Text(issue).foregroundStyle(SideSeatTheme.danger) } }
            }
            .navigationTitle("Social preferences")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction() }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", systemImage: "checkmark") { Task { await save() } }.ssToolbarAction()
                        .disabled(isSaving || topics.isEmpty || invalidWindowExists)
                        .accessibilityIdentifier("social-preferences-save")
                }.ssStandaloneAction()
            }
            .overlay { if isLoading { SSLoadingState("Loading preferences") } }
            .task { await load() }
            .accessibilityIdentifier("social-preferences-sheet")
        }
    }

    private var invalidWindowExists: Bool { windows.values.contains { $0.endMinutes <= $0.startMinutes } }

    private func windowEnabledBinding(_ weekday: Int) -> Binding<Bool> {
        Binding(
            get: { windows[weekday] != nil },
            set: { enabled in
                if enabled {
                    windows[weekday] = NativeSocialWindow(weekday: weekday, startMinutes: 18 * 60, endMinutes: 21 * 60)
                } else { windows.removeValue(forKey: weekday) }
            }
        )
    }

    private func timePicker(
        _ label: LocalizedStringKey,
        weekday: Int,
        keyPath: WritableKeyPath<NativeSocialWindow, Int>
    ) -> some View {
        Picker(label, selection: Binding(
            get: { windows[weekday]?[keyPath: keyPath] ?? 0 },
            set: { value in windows[weekday]?[keyPath: keyPath] = value }
        )) {
            ForEach(timeOptions, id: \.self) { minutes in Text(timeLabel(minutes)).tag(minutes) }
        }
        .pickerStyle(.menu)
    }

    private func load() async {
        defer { isLoading = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") { languages = ["de", "en"]; return }
        #endif
        do {
            let response: APIEnvelope<NativeSocialPreferencesPayload> = try await session.sendAuthorized("api/v1/me/social-preferences")
            languages = response.data.languages
            if let preference = response.data.preference {
                topics = Set(preference.topics)
                meetingPreference = preference.meetingPreference
                windows = Dictionary(uniqueKeysWithValues: preference.weeklyWindows.map { ($0.weekday, $0) })
            }
        } catch { issue = error.localizedDescription }
    }

    private func save() async {
        isSaving = true
        issue = nil
        defer { isSaving = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") { dismiss(); return }
        #endif
        do {
            let body = NativeSocialPreferencesRequest(
                topics: topics.sorted(),
                meetingPreference: meetingPreference,
                weeklyWindows: windows.values.sorted { $0.weekday < $1.weekday },
                timeZone: TimeZone.current.identifier
            )
            let _: APIEnvelope<NativeSocialPreferencesPayload> = try await session.sendAuthorized(
                "api/v1/me/social-preferences", method: .patch, body: body
            )
            dismiss()
        } catch { issue = error.localizedDescription }
    }

    private func topicLabel(_ topic: String) -> String {
        switch topic {
        case "COFFEE": AppLocalization.string("Coffee")
        case "STUDY": AppLocalization.string("Study")
        case "SPORTS": AppLocalization.string("Sports")
        case "EXPLORE": AppLocalization.string("Explore")
        case "FOOD": AppLocalization.string("Food")
        default: AppLocalization.string("Events")
        }
    }

    private func topicIcon(_ topic: String) -> String {
        switch topic {
        case "COFFEE": "cup.and.saucer.fill"
        case "STUDY": "book.fill"
        case "SPORTS": "figure.run"
        case "EXPLORE": "map.fill"
        case "FOOD": "fork.knife"
        default: "ticket.fill"
        }
    }

    private func dayName(_ weekday: Int) -> String {
        let symbols = Calendar.current.weekdaySymbols
        return symbols[(weekday - 1) % symbols.count]
    }

    private func timeLabel(_ minutes: Int) -> String {
        String(format: "%02d:%02d", minutes / 60, minutes % 60)
    }
}
