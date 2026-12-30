import SwiftUI

struct NativeFeedbackAuthor: Decodable, Hashable, Sendable {
    let id: String
    let username: String
    let nickname: String?
    let avatarUrl: String?

    var displayName: String {
        let nick = nickname?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return nick.isEmpty ? username : nick
    }
}

struct NativeFeedbackComment: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let body: String
    let isOfficial: Bool
    let createdAt: String
    let author: NativeFeedbackAuthor
}

struct NativeFeedbackPost: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let topic: String
    let title: String
    let message: String
    let createdAt: String
    let score: Int
    let commentCount: Int
    let up: Int?
    let down: Int?
    let myVote: String?
    let comments: [NativeFeedbackComment]?
    let author: NativeFeedbackAuthor

    var topicLabel: String {
        switch topic.lowercased() {
        case "bug": AppLocalization.string( "Bug")
        case "idea": AppLocalization.string( "Idea")
        default: AppLocalization.string( "Other")
        }
    }

    func applyingVote(_ value: String?) -> NativeFeedbackPost {
        var nextUp = up ?? 0
        var nextDown = down ?? 0
        if myVote == "UP" { nextUp = max(0, nextUp - 1) }
        if myVote == "DOWN" { nextDown = max(0, nextDown - 1) }
        if value == "UP" { nextUp += 1 }
        if value == "DOWN" { nextDown += 1 }
        return NativeFeedbackPost(
            id: id,
            topic: topic,
            title: title,
            message: message,
            createdAt: createdAt,
            score: nextUp - nextDown,
            commentCount: commentCount,
            up: nextUp,
            down: nextDown,
            myVote: value,
            comments: comments,
            author: author
        )
    }

    func appending(_ comment: NativeFeedbackComment) -> NativeFeedbackPost {
        var nextComments = comments ?? []
        guard !nextComments.contains(where: { $0.id == comment.id }) else { return self }
        // The API returns a window of recent replies and a separate total.
        let total = max(commentCount, nextComments.count) + 1
        nextComments.append(comment)
        return NativeFeedbackPost(
            id: id,
            topic: topic,
            title: title,
            message: message,
            createdAt: createdAt,
            score: score,
            commentCount: total,
            up: up,
            down: down,
            myVote: myVote,
            comments: Array(nextComments.suffix(50)),
            author: author
        )
    }
}

struct NativeFeedbackListPayload: Decodable, Sendable {
    let posts: [NativeFeedbackPost]
}

struct NativeFeedbackDetailPayload: Decodable, Sendable {
    let post: NativeFeedbackPost
}

struct NativeFeedbackCreatePayload: Decodable, Sendable {
    let id: String
}

struct NativeFeedbackCommentPayload: Decodable, Sendable {
    let comment: NativeFeedbackComment
}

struct NativeFeedbackCreateRequest: Encodable, Hashable, Sendable {
    let topic: String
    let title: String?
    let message: String
}

struct NativeFeedbackVoteRequest: Encodable, Sendable {
    let value: String?

    private enum CodingKeys: String, CodingKey { case value }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(value, forKey: .value)
    }
}

struct NativeFeedbackCommentRequest: Encodable, Hashable, Sendable {
    static let maximumLength = 1_200
    let body: String

    init(body: String) {
        self.body = body.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var exceedsLimit: Bool { body.unicodeScalars.count > Self.maximumLength }
    var isValid: Bool { (2...Self.maximumLength).contains(body.unicodeScalars.count) }
}

private struct FeedbackEditorID: Hashable {
    let sessionID: ObjectIdentifier
    let generation: UInt64
    let userID: String?
    let postID: String?

    @MainActor init(_ session: SessionStore, postID: String? = nil) {
        sessionID = ObjectIdentifier(session)
        generation = session.authorizationGeneration
        userID = session.currentUser?.id
        self.postID = postID
    }
}

/// Keep uncertain writes in memory only for this form or conversation. Swift
/// treats equivalent accents as equal, but a replay needs the original scalars.
@MainActor
private final class FeedbackAttempts<Request: Hashable> {
    struct Attempt {
        let request: Request
        let key: UUID
        let started: Date
    }

    let owner: FeedbackEditorID
    private var pending: [Request: Attempt] = [:]
    var hasPending: Bool { !pending.isEmpty }
    init(owner: FeedbackEditorID) { self.owner = owner }

    func attempt(for request: Request, key: UUID = UUID(), now: Date) -> Attempt? {
        guard let prior = pending[request] else { return Attempt(request: request, key: key, started: now) }
        return now.timeIntervalSince(prior.started) < 86_400 ? prior : nil
    }

    func failed(_ attempt: Attempt, error: Error) {
        if (error as? APIClientError)?.shouldPreserveIdempotencyKey != false {
            pending[attempt.request] = attempt
        }
    }

    func acknowledge(_ attempt: Attempt) { pending[attempt.request] = nil }
}

private var feedbackRetryExpired: String {
    AppLocalization.string("The retry window has expired. Check your feedback before sending again.")
}

@MainActor
@Observable
final class FeedbackStore {
    private(set) var posts: [NativeFeedbackPost] = []
    private(set) var detail: NativeFeedbackPost?
    private var activeLoad: UUID?
    @ObservationIgnored private var detailRevision: UInt64 = 0
    @ObservationIgnored private var commentAttempts: FeedbackAttempts<NativeFeedbackCommentRequest>?
    var isLoading: Bool { activeLoad != nil }
    private(set) var hasLoaded = false
    private(set) var isMutating = false

    #if DEBUG
    private(set) var heldComment: CheckedContinuation<Void, Never>?

    func deliverTestComment() {
        let reply = heldComment
        heldComment = nil
        reply?.resume()
    }
    #endif
    private(set) var issue: String?
    private(set) var detailRefreshIssue: String?

    func clearIssue() {
        issue = nil
    }

    func insertCreated(_ post: NativeFeedbackPost) {
        // Allow the post-submit refresh even if an older list is still in flight.
        activeLoad = nil
        hasLoaded = true
        issue = nil
        posts.removeAll { $0.id == post.id }
        posts.insert(post, at: 0)
    }

    func load(using session: SessionStore) async {
        guard !isLoading else { return }
        let request = UUID()
        activeLoad = request
        issue = nil
        defer {
            if activeLoad == request {
                activeLoad = nil
                hasLoaded = true
            }
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if posts.isEmpty {
                posts = [NativeFeedbackPost(
                    id: "ui-feedback-1",
                    topic: "idea",
                    title: "Dark mode for calendar",
                    message: "Would love a darker calendar view for late-night planning.",
                    createdAt: "2026-07-17T12:00:00.000Z",
                    score: 0,
                    commentCount: 1,
                    up: 0,
                    down: 0,
                    myVote: nil,
                    comments: nil,
                    author: NativeFeedbackAuthor(
                        id: "ui-test-user",
                        username: "test_001",
                        nickname: "Test User",
                        avatarUrl: nil
                    )
                )]
            }
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeFeedbackListPayload> = try await session.sendAuthorized("api/v1/feedback")
            guard activeLoad == request else { return }
            posts = response.data.posts
        } catch {
            guard activeLoad == request else { return }
            issue = error.localizedDescription
        }
    }

    func loadDetail(id: String, using session: SessionStore) async {
        let owner = FeedbackEditorID(session, postID: id)
        if commentAttempts?.owner != owner {
            commentAttempts = FeedbackAttempts(owner: owner)
            detail = nil
            isMutating = false
        }
        // Returning to the foreground can supersede an earlier, suspended read.
        let request = UUID()
        let revision = detailRevision
        activeLoad = request
        if detail?.id != id {
            detail = nil
            issue = nil
        }
        detailRefreshIssue = nil
        defer {
            if activeLoad == request {
                activeLoad = nil
                hasLoaded = true
            }
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            guard detail == nil else { return }
            detail = NativeFeedbackPost(
                id: id,
                topic: "idea",
                title: "Dark mode for calendar",
                message: "Would love a darker calendar view for late-night planning.",
                createdAt: "2026-07-17T12:00:00.000Z",
                score: 0,
                commentCount: 1,
                up: 0,
                down: 0,
                myVote: nil,
                comments: [
                    NativeFeedbackComment(
                        id: "ui-comment-1",
                        body: "Thanks for your feedback. We will review the calendar colors.",
                        isOfficial: true,
                        createdAt: "2026-07-17T12:05:00.000Z",
                        author: NativeFeedbackAuthor(
                            id: "ui-support",
                            username: "support",
                            nickname: "SideSeat",
                            avatarUrl: nil
                        )
                    )
                ],
                author: NativeFeedbackAuthor(
                    id: "ui-test-user",
                    username: "test_001",
                    nickname: "Test User",
                    avatarUrl: nil
                )
            )
            return
        }
        #endif
        do {
            let response: APIEnvelope<NativeFeedbackDetailPayload> = try await session.sendAuthorized(
                "api/v1/feedback/\(id)"
            )
            guard activeLoad == request, revision == detailRevision else { return }
            detail = response.data.post
        } catch {
            guard activeLoad == request else { return }
            handleDetailError(error, refreshRevision: revision)
        }
    }

    private func handleDetailError(_ error: Error, refreshRevision: UInt64? = nil) {
        let status = (error as? APIClientError)?.statusCode
        if error is SessionError || [401, 403, 404, 410].contains(status ?? 0) {
            // A private ticket which was removed or is no longer accessible
            // must disappear even if a replayed receipt arrived in the meantime.
            activeLoad = nil
            detail = nil
            detailRefreshIssue = nil
        }
        if let refreshRevision, detail != nil {
            if refreshRevision == detailRevision { detailRefreshIssue = error.localizedDescription }
        } else {
            issue = error.localizedDescription
        }
    }

    func vote(id: String, value: String?, using session: SessionStore) async {
        guard !isMutating else { return }
        isMutating = true
        issue = nil
        defer { isMutating = false }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if let post = detail {
                detail = post.applyingVote(value)
            }
            return
        }
        #endif
        do {
            let response: APIEnvelope<NativeFeedbackDetailPayload> = try await session.sendAuthorized(
                "api/v1/feedback/\(id)/vote",
                method: .post,
                body: NativeFeedbackVoteRequest(value: value),
                idempotencyKey: UUID().uuidString
            )
            guard detail?.id == id else { return }
            detailRevision &+= 1
            detail = response.data.post
        } catch {
            guard detail?.id == id else { return }
            handleDetailError(error)
        }
    }

    func comment(id: String, request: NativeFeedbackCommentRequest, requestID: UUID,
                 using session: SessionStore, now: Date = Date()) async -> Bool {
        guard request.isValid, !isMutating, detail?.id == id else { return false }
        guard let attempts = commentAttempts, attempts.owner == FeedbackEditorID(session, postID: id) else {
            handleDetailError(SessionError.authenticationRequired)
            return false
        }
        guard let attempt = attempts.attempt(for: request, key: requestID, now: now) else {
            issue = feedbackRetryExpired
            return false
        }
        isMutating = true
        issue = nil
        defer { if attempts === commentAttempts { isMutating = false } }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            if ProcessInfo.processInfo.arguments.contains("--ui-testing-hold-feedback-comment") {
                // Let the test finish typing the next draft before acknowledging.
                await withCheckedContinuation { heldComment = $0 }
            }
            guard attempts === commentAttempts, attempts.owner == FeedbackEditorID(session, postID: id) else { return false }
            if let post = detail {
                let user = session.currentUser
                detail = post.appending(
                    NativeFeedbackComment(
                        id: "ui-comment-\(attempt.key.uuidString)",
                        body: attempt.request.body,
                        isOfficial: false,
                        createdAt: Date().ISO8601Format(),
                        author: NativeFeedbackAuthor(
                            id: user?.id ?? "ui-test-user",
                            username: user?.username ?? "test_001",
                            nickname: user?.nickname,
                            avatarUrl: user?.avatarUrl
                        )
                    )
                )
            }
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeFeedbackCommentPayload> = try await session.sendAuthorized(
                "api/v1/feedback/\(id)/comments",
                method: .post,
                body: attempt.request,
                idempotencyKey: attempt.key.uuidString
            )
            guard attempts === commentAttempts, let post = detail, post.id == id else { return false }
            attempts.acknowledge(attempt)
            // A snapshot requested before this acknowledgement can lack it.
            detailRevision &+= 1
            detail = post.appending(response.data.comment)
            return true
        } catch {
            guard attempts === commentAttempts else { return false }
            attempts.failed(attempt, error: error)
            guard detail?.id == id else { return false }
            handleDetailError(error)
            return false
        }
    }
}

struct FeedbackRootView: View {
    @Environment(SessionStore.self) private var session
    @Environment(RouterPath.self) private var router
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var store = FeedbackStore()
    @State private var showCompose = false

    private var metadataLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 12))
    }

    private func feedbackMetric(_ count: Int, systemImage: String, accessibilityLabel: LocalizedStringKey) -> some View {
        HStack(spacing: 4) {
            Image(systemName: systemImage)
                .accessibilityHidden(true)
            Text(verbatim: String(count))
                .accessibilityLabel(Text(accessibilityLabel))
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: true, vertical: false)
    }

    var body: some View {
        Group {
            if (!store.hasLoaded || store.isLoading) && store.posts.isEmpty {
                SSLoadingState("Loading feedback")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let issue = store.issue, store.posts.isEmpty {
                ContentUnavailableView {
                    Label("Feedback unavailable", systemImage: "exclamationmark.bubble")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try again") { Task { await store.load(using: session) } }
                }
            } else if store.posts.isEmpty {
                SSEmptyState(
                    title: "No feedback yet",
                    systemImage: "bubble.left.and.bubble.right",
                    description: "Share a bug or idea to help improve SideSeat.",
                    actionTitle: AppLocalization.string( "Share feedback"),
                    actionAccessibilityID: "feedback-empty-compose"
                ) {
                    showCompose = true
                }
            } else {
                List(store.posts) { post in
                    Button {
                        router.navigate(to: .feedbackDetail(feedbackID: post.id))
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(post.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text(post.message)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(3)
                            metadataLayout {
                                Text(post.author.displayName)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? .infinity : nil, alignment: .leading)
                                HStack(spacing: 12) {
                                    Text(post.topicLabel)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                    feedbackMetric(post.commentCount, systemImage: "bubble.left", accessibilityLabel: "\(post.commentCount) comments")
                                }
                            }
                        }
                        .padding(.vertical, 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("feedback-row-\(post.id)")
                }
                .listStyle(.plain)
                .accessibilityIdentifier("feedback-list")
            }
        }
        .navigationTitle("Feedback")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    showCompose = true
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .accessibilityLabel("Share feedback")
                .accessibilityIdentifier("feedback-compose")
            }
        }
        .sheet(isPresented: $showCompose) {
            FeedbackComposeSheet { post in
                store.insertCreated(post)
                showCompose = false
                Task { await store.load(using: session) }
            }
            .id(FeedbackEditorID(session))
        }
        .refreshable { await store.load(using: session) }
        .onAppear {
            Task { await store.load(using: session) }
        }
        .ssActionPrompt(
            isPresented: Binding(
                get: { store.issue != nil && !store.posts.isEmpty },
                set: { if !$0 { store.clearIssue() } }
            ),
            title: AppLocalization.string("Feedback could not be refreshed"),
            message: store.issue,
            systemImage: "arrow.clockwise.circle.fill",
            tint: SideSeatTheme.danger,
            dismissOnTapOutside: true,
            onDismiss: { store.clearIssue() },
            accessibilityIdentifier: "feedback-refresh-prompt"
        ) {
            [
                SSActionPromptAction(
                    id: "feedback-refresh-ok",
                    title: AppLocalization.string("OK")
                ) {
                    store.clearIssue()
                }
            ]
        }
        .accessibilityIdentifier("feedback-root")
    }
}

struct FeedbackDetailView: View {
    @Environment(SessionStore.self) private var session
    let feedbackID: String

    var body: some View {
        FeedbackConversationView(feedbackID: feedbackID)
            .id(FeedbackEditorID(session, postID: feedbackID))
    }
}

private struct FeedbackConversationView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    let feedbackID: String
    @State private var store = FeedbackStore()
    @State private var commentDraft = ""
    @State private var draftID = UUID()
    @State private var sendingComment = false
    @FocusState private var commentFocused: Bool

    private var commentRequest: NativeFeedbackCommentRequest {
        NativeFeedbackCommentRequest(body: commentDraft)
    }

    private func sendComment() {
        let request = commentRequest
        guard !sendingComment, !store.isMutating, request.isValid else { return }
        let requestID = draftID
        sendingComment = true
        Task {
            defer { sendingComment = false }
            guard await store.comment(id: feedbackID, request: request, requestID: requestID, using: session),
                  requestID == draftID else { return }
            commentDraft = ""
            draftID = UUID()
            commentFocused = false
        }
    }

    private var commentComposer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Write a comment", text: Binding(
                get: { commentDraft },
                set: { value in
                    guard !value.utf8.elementsEqual(commentDraft.utf8) else { return }
                    // This revision protects newer edits from a delayed success.
                    // The store recovers uncertain writes by their original content.
                    draftID = UUID()
                    commentDraft = value
                }
            ), axis: .vertical)
            .lineLimit(1...3)
            .textFieldStyle(.roundedBorder)
            .frame(minHeight: 44)
            .focused($commentFocused)
            .accessibilityLabel("Add comment")
            .accessibilityIdentifier("feedback-comment-field")
            Button(action: sendComment) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 32))
                    .ssIconButtonHitTarget()
            }
            .ssConfirmationActionStyle()
            .disabled(!commentRequest.isValid || sendingComment || store.isMutating)
            .accessibilityLabel("Post comment")
            .accessibilityIdentifier("feedback-comment-submit")
            #if DEBUG
            if store.heldComment != nil {
                Button(action: store.deliverTestComment) {
                    Image(systemName: "checkmark.circle").ssIconButtonHitTarget()
                }
                .accessibilityIdentifier("feedback-deliver-test-comment")
                .onDisappear { store.deliverTestComment() }
            }
            #endif
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    var body: some View {
        ScrollViewReader { reader in
            if let post = store.detail {
                List {
                    if let issue = store.detailRefreshIssue {
                        Section {
                            Text(issue).foregroundStyle(.secondary)
                            Button("Try again") { Task { await store.loadDetail(id: feedbackID, using: session) } }
                                .accessibilityIdentifier("feedback-detail-refresh-retry")
                        }
                    }
                    Section {
                        HStack(spacing: 8) {
                            Text(post.author.displayName)
                                .font(.subheadline.weight(.semibold))
                            Text(post.topicLabel)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Text(post.title)
                            .font(.title3.weight(.semibold))
                        Text(post.message)
                            .font(.body)
                        Text("Only you and authorized SideSeat support staff can read this conversation.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }

                    Section("Comments") {
                        if let count = post.comments?.count, count < post.commentCount {
                            Text(verbatim: String(
                                format: AppLocalization.string("Showing the latest %lld of %lld comments."),
                                count, post.commentCount
                            ))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("feedback-comments-window")
                        }
                        if (post.comments ?? []).isEmpty {
                            Text("No comments yet")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        ForEach(post.comments ?? []) { comment in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(comment.author.displayName)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.primary)
                                    if comment.isOfficial {
                                        Text("Official")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(.primary)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 3)
                                            .background(SideSeatTheme.HubTint.feedback.opacity(0.14), in: Capsule())
                                    }
                                }
                                Text(comment.body)
                                    .font(.footnote)
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("feedback-comment-\(comment.id)")
                            .id(comment.id)
                        }
                    }
                }
                // Scope the list identifier to the list. On iOS 17 an identifier
                // on the reader also replaces the field and button identifiers.
                .accessibilityIdentifier("feedback-detail")
                .scrollDismissesKeyboard(.interactively)
                .refreshable { await store.loadDetail(id: feedbackID, using: session) }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        if commentRequest.exceedsLimit {
                            let limit = NativeFeedbackCommentRequest.maximumLength
                            let hint = String(format: AppLocalization.string("Use up to %lld characters."), limit)
                            SSFieldMessage(
                                text: "\(hint) (\(commentRequest.body.unicodeScalars.count)/\(limit))",
                                accessibilityID: "feedback-comment-length"
                            )
                            .padding(.horizontal, 16)
                            .padding(.top, 8)
                        }
                        commentComposer
                    }
                    .background(.bar)
                }
                .onChange(of: post.comments?.last?.id) { _, latest in
                    if let latest { reader.scrollTo(latest, anchor: .bottom) }
                }
            } else if let issue = store.issue {
                ContentUnavailableView {
                    Label("Feedback unavailable", systemImage: "exclamationmark.bubble")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try again") { Task { await store.loadDetail(id: feedbackID, using: session) } }
                        .accessibilityIdentifier("feedback-detail-retry")
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Feedback")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: feedbackID) { await store.loadDetail(id: feedbackID, using: session) }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { await store.loadDetail(id: feedbackID, using: session) }
        }
        .ssActionPrompt(
            isPresented: Binding(
                get: { store.issue != nil && store.detail != nil },
                set: { if !$0 { store.clearIssue() } }
            ),
            title: AppLocalization.string("Action failed"),
            message: store.issue,
            systemImage: "exclamationmark.triangle.fill",
            tint: SideSeatTheme.danger,
            dismissOnTapOutside: true,
            onDismiss: { store.clearIssue() },
            accessibilityIdentifier: "feedback-action-failed-prompt"
        ) {
            [
                SSActionPromptAction(
                    id: "feedback-action-failed-ok",
                    title: AppLocalization.string("OK")
                ) {
                    store.clearIssue()
                }
            ]
        }
    }
}

@MainActor
@Observable
final class FeedbackDraft {
    var topic = "idea"
    var title = ""
    var message = ""
    private(set) var isSubmitting = false
    private var submitted = false
    private(set) var issue: String?
    @ObservationIgnored private var attempts: FeedbackAttempts<NativeFeedbackCreateRequest>?

    private var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedMessage: String { message.trimmingCharacters(in: .whitespacesAndNewlines) }
    var hasChanges: Bool { topic != "idea" || !trimmedTitle.isEmpty || !trimmedMessage.isEmpty || attempts?.hasPending == true }
    // The feedback API counts Unicode code points in trimmed strings.
    var titleIsValid: Bool { trimmedTitle.isEmpty || (3...120).contains(trimmedTitle.unicodeScalars.count) }
    var messageLength: Int { trimmedMessage.unicodeScalars.count }
    var canSubmit: Bool { titleIsValid && (10...4000).contains(messageLength) && !isSubmitting && !submitted }

    func submit(using session: SessionStore, now: Date = Date()) async -> NativeFeedbackPost? {
        guard canSubmit, let user = session.currentUser else { return nil }
        let owner = FeedbackEditorID(session)
        if attempts == nil { attempts = FeedbackAttempts(owner: owner) }
        guard let attempts, attempts.owner == owner else {
            issue = SessionError.authenticationRequired.localizedDescription
            return nil
        }
        isSubmitting = true
        issue = nil
        defer { isSubmitting = false }

        let current = NativeFeedbackCreateRequest(
            topic: topic,
            title: trimmedTitle.isEmpty ? nil : trimmedTitle,
            message: trimmedMessage
        )
        guard let attempt = attempts.attempt(for: current, now: now) else {
            issue = feedbackRetryExpired
            return nil
        }
        let request = attempt.request
        let id: String
        do {
            id = try await create(request, key: attempt.key.uuidString, using: session)
            self.attempts = nil
            submitted = true
        } catch {
            attempts.failed(attempt, error: error)
            issue = error.localizedDescription
            return nil
        }
        let firstLine = request.message.prefix {
            $0 != "\n" && $0 != "\r" && $0 != "\r\n" && $0 != "\u{2028}" && $0 != "\u{2029}"
        }
        let fallbackTitle = String(firstLine.prefix(80)).trimmingCharacters(in: .whitespacesAndNewlines)
        return NativeFeedbackPost(
            id: id,
            topic: request.topic,
            title: request.title ?? (fallbackTitle.isEmpty ? "Feedback" : fallbackTitle),
            message: request.message,
            createdAt: Date().ISO8601Format(),
            score: 0,
            commentCount: 0,
            up: 0,
            down: 0,
            myVote: nil,
            comments: [],
            author: NativeFeedbackAuthor(
                id: user.id,
                username: user.username,
                nickname: user.nickname,
                avatarUrl: user.avatarUrl
            )
        )
    }

    private func create(_ request: NativeFeedbackCreateRequest, key: String, using session: SessionStore) async throws -> String {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return "ui-feedback-created-\(key)"
        }
        #endif
        let response: APIEnvelope<NativeFeedbackCreatePayload> = try await session.sendAuthorized(
            "api/v1/feedback",
            method: .post,
            body: request,
            idempotencyKey: key
        )
        return response.data.id
    }
}

private struct FeedbackComposeSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss

    let onSubmitted: (NativeFeedbackPost) -> Void

    @State private var draft = FeedbackDraft()
    @State private var showsDiscard = false
    @FocusState private var focusedField: Field?

    private enum Field: Hashable {
        case title
        case message
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label("Only you and authorized SideSeat support staff can read this conversation.", systemImage: "lock")
                    Text("Leave out passwords, verification codes, payment details and private links.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Topic") {
                    Picker("Topic", selection: $draft.topic) {
                        Text("Idea").tag("idea")
                        Text("Bug").tag("bug")
                        Text("Other").tag("other")
                    }
                    .accessibilityIdentifier("feedback-topic")
                }
                Section("Details") {
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                        TextField("Title (optional)", text: $draft.title)
                            .focused($focusedField, equals: .title)
                            .submitLabel(.next)
                            .onSubmit { focusedField = .message }
                            .accessibilityIdentifier("feedback-title")
                        if !draft.titleIsValid {
                            SSFieldMessage(
                                text: AppLocalization.string("Use 3–120 characters, or leave the title blank."),
                                accessibilityID: "feedback-title-guidance"
                            )
                        }
                    }
                    VStack(alignment: .leading, spacing: SideSeatTheme.spaceSM) {
                        TextField("Message", text: $draft.message, axis: .vertical)
                            .focused($focusedField, equals: .message)
                            .lineLimit(4...8)
                            .accessibilityIdentifier("feedback-message")
                        Text("Use 10–4,000 characters.")
                            .font(.footnote)
                            .foregroundStyle(draft.messageLength > 4000 ? SideSeatTheme.danger : SideSeatTheme.textSecondaryStrong)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("feedback-message-guidance")
                    }
                }
                if let issue = draft.issue {
                    Section {
                        Text(issue)
                            .font(.footnote)
                            .foregroundStyle(SideSeatTheme.danger)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .disabled(draft.isSubmitting)
            .navigationTitle("New feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") {
                        if draft.hasChanges { showsDiscard = true } else { dismiss() }
                    }.ssToolbarAction()
                        .disabled(draft.isSubmitting)
                        .accessibilityIdentifier("feedback-cancel")
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        focusedField = nil
                        Task { await submit() }
                    } label: {
                        if draft.isSubmitting { ProgressView() }
                        else { Text("Send") }
                    }
                    .disabled(!draft.canSubmit)
                    .ssConfirmationActionStyle()
                    .accessibilityLabel("Send feedback")
                    .accessibilityIdentifier("feedback-submit")
                }
            }
            .accessibilityIdentifier("feedback-compose-sheet")
            .ssActionPrompt(
                isPresented: $showsDiscard,
                title: AppLocalization.string("Discard changes?"),
                systemImage: "arrow.uturn.backward.circle.fill",
                tint: SideSeatTheme.danger,
                accessibilityIdentifier: "feedback-discard-prompt"
            ) {
                [
                    SSActionPromptAction(id: "feedback-keep-editing", title: AppLocalization.string("Keep editing"), role: .cancel) {},
                    SSActionPromptAction(id: "feedback-discard", title: AppLocalization.string("Discard changes"), role: .destructive) { dismiss() }
                ]
            }
        }
        .interactiveDismissDisabled(draft.hasChanges || draft.isSubmitting)
    }

    private func submit() async {
        guard let post = await draft.submit(using: session) else { return }
        onSubmitted(post)
        dismiss()
    }
}
