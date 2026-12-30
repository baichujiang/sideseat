import Foundation
import Observation

/// A login may have several unresolved requests across creation sheets. Editing A,
/// sending B, then returning to A must still recover A's original receipt.
@MainActor @Observable
final class TimePollCreationStore {
    enum Step: Equatable {
        case fresh, retry, unavailable, missing, expired, failed(String)

        var requiresConfirmation: Bool { self == .expired || self == .unavailable || self == .missing }

        var message: String? {
            switch self {
            case .fresh: nil
            case .retry: AppLocalization.string("We couldn't confirm creation. Retry to check the same plan.")
            case .unavailable: AppLocalization.string("This plan is no longer available. You can create a new plan.")
            case .missing: AppLocalization.string("No receipt was found. Check your plans before creating another one.")
            case .expired: AppLocalization.string("Check your plans before creating another one. This retry has expired.")
            case .failed(let issue): issue
            }
        }
        var buttonTitle: String {
            switch self {
            case .retry: AppLocalization.string("Retry")
            case .unavailable, .missing, .expired: AppLocalization.string("Create a plan")
            default: AppLocalization.string("Next: fill my availability")
            }
        }
    }

    fileprivate struct Attempt {
        let key: String
        let expires: Date
        let deadline: Date
        var step: Step
    }

    struct Pending: Equatable {
        let request: CreateTimePollRequest
        let deadline: Date
    }

    struct ExpiredConfirmation: Equatable {
        fileprivate let login: PlanLogin
        fileprivate let request: CreateTimePollRequest
        fileprivate let previousKey: String
        fileprivate let step: Step
    }

    // Owned by SessionStore. Never retain the session, a callback or the sheet.
    @MainActor @Observable final class Recovery {
        fileprivate var attempts: [CreateTimePollRequest: Attempt] = [:]
        fileprivate var sending = Set<CreateTimePollRequest>()
    }

    private let recovery: Recovery
    private(set) var creating = false
    private(set) var completed = false
    let login: PlanLogin

    init(session: SessionStore) {
        login = PlanLogin(session)
        recovery = session.pollCreationRecovery
    }

    func pending(session: SessionStore) -> [Pending] {
        guard login == PlanLogin(session), recovery === session.pollCreationRecovery else { return [] }
        return recovery.attempts.filter { $0.value.step == .retry || $0.value.step.requiresConfirmation }
            .sorted { a, b in
                a.value.expires == b.value.expires ? a.value.key < b.value.key : a.value.expires > b.value.expires
            }
            .map { Pending(request: $0.key, deadline: $0.value.deadline) }
    }

    func retryDeadline(for request: CreateTimePollRequest) -> Date? {
        guard let attempt = recovery.attempts[request], attempt.step == .retry || attempt.step == .missing else { return nil }
        return attempt.expires
    }

    func step(for request: CreateTimePollRequest, at now: Date = Date()) -> Step {
        if let end = retryDeadline(for: request), now >= end { return .expired }
        return recovery.attempts[request]?.step ?? .fresh
    }

    func expiredConfirmation(for request: CreateTimePollRequest, session: SessionStore,
                             at now: Date = Date()) -> ExpiredConfirmation? {
        let step = step(for: request, at: now)
        guard login == PlanLogin(session), recovery === session.pollCreationRecovery, step.requiresConfirmation,
              let prior = recovery.attempts[request], prior.deadline > now else { return nil }
        return ExpiredConfirmation(login: login, request: request, previousKey: prior.key, step: step)
    }

    func submit(_ request: CreateTimePollRequest, shown: Step, deadline: Date, session: SessionStore,
                confirmation: ExpiredConfirmation? = nil, at now: Date = Date()) async -> NativeTimePoll? {
        guard !creating, !completed, login == PlanLogin(session), login.userID != nil, !Task.isCancelled,
              recovery === session.pollCreationRecovery, !recovery.sending.contains(request),
              !request.title.isEmpty, shown == step(for: request, at: now),
              deadline > now || shown == .retry else { return nil }
        if shown.requiresConfirmation {
            guard let confirmation, confirmation == expiredConfirmation(for: request, session: session, at: now) else { return nil }
        } else if confirmation != nil { return nil }
        // A retry can recover a plan that has since started. After the server's
        // 24-hour receipt lifetime require an explicit new creation instead.
        var attempt: Attempt
        // A missing receipt may still be in flight. If the owner explicitly
        // confirms a write during that window, it must race on the same key.
        if (shown == .retry || shown == .missing), let prior = recovery.attempts[request] {
            attempt = prior
        } else {
            attempt = Attempt(key: UUID().uuidString, expires: now.addingTimeInterval(24 * 3600), deadline: deadline, step: .fresh)
        }
        creating = true
        recovery.sending.insert(request)
        defer { creating = false; recovery.sending.remove(request) }
        do {
            let result = try await session.submitTimePoll(request, key: attempt.key, replayOnly: shown == .retry)
            guard login == PlanLogin(session), recovery === session.pollCreationRecovery else { return nil }
            try Task.checkCancellation()
            guard result.isOwner, !result.token.isEmpty else { throw APIClientError.invalidResponse }
            completed = true
            recovery.attempts[request] = nil
            return result
        } catch {
            guard login == PlanLogin(session), recovery === session.pollCreationRecovery else { return nil }
            let failure = error as? APIClientError
            if let receipt = error as? APIClient.PollReceiptError {
                attempt.step = receipt == .missing ? .missing : .unavailable
            } else if shown == .retry || failure == nil || failure?.shouldPreserveIdempotencyKey == true ||
                        [401, 403, 404, 429].contains(failure?.statusCode ?? 0) {
                attempt.step = .retry
            } else {
                attempt.step = .failed(error.localizedDescription)
            }
            recovery.attempts[request] = attempt
            return nil
        }
    }
}

/// Freeze what the organizer reviewed. Replies and unrelated deliveries can
/// refresh without changing this plan or invalidating the selected recipients.
struct PlanContactSnapshot: Equatable, Sendable {
    let token: String
    let version: Int?
    let shareRevision: String?
    let phase: String
    let title: String
    let location: String?
    let start: Date?
    let end: Date?

    init?(_ poll: NativeTimePoll?, at now: Date = Date()) {
        guard let poll, poll.isOwner, poll.chosenStart.map({ $0 > now }) ?? true else { return nil }
        let phase = poll.planningPhase(at: now)
        guard ["COLLECTING", "INVITING", "CONFIRMED"].contains(phase) else { return nil }
        token = poll.token
        version = poll.invitationVersion
        shareRevision = poll.shareRevision
        self.phase = phase
        title = poll.title
        location = poll.location
        start = poll.chosenStart
        end = poll.chosenEnd
    }
}

extension SharePlanContactsRequest {
    init?(recipients: [NativeContactRow], version: Int, expectedShareRevision: String? = nil) {
        let ids = recipients.map(\.connectionId)
        guard (1...19).contains(ids.count), Set(ids).count == ids.count,
              Set(recipients.map(\.peer.id)).count == ids.count else { return nil }
        self.init(connectionIds: ids.sorted(), version: version, expectedShareRevision: expectedShareRevision)
    }
}

@MainActor @Observable
final class TimePollStore {
    let token: String
    private(set) var poll: NativeTimePoll?
    private(set) var isUnavailable = false
    var selected = Set<Int>() { didSet { if selected != oldValue { draftDidChange() } } }
    var displayName = "" { didSet { if displayName != oldValue { draftDidChange() } } }
    private(set) var saving = false
    private(set) var submissionFailed = false
    // The failed availability status belongs to the draft. The banner may
    // instead be reporting a later edit, refresh, or deletion.
    enum FailureAction { case availability, refresh, edit, deletion }
    private(set) var failure: (action: FailureAction, message: String)?
    var error: String? { failure?.message }
    private(set) var acting = false
    private(set) var restoredDraft = false
    private let draftDefaults: UserDefaults?
    private var draftKey: String?
    private var hydratedDraft = false
    @ObservationIgnored private var storedDraft: Data?
    private var awaitingReceipt = false
    private var applyingSnapshot = false
    private struct Draft: Codable, Equatable {
        let version: Int
        let displayName: String
        let slotIds: [Int]
        let nameEdited: Bool?
        let awaitingReceipt: Bool?
    }
    private var restoredIntent = false
    private var edited = false
    private var revision = 0
    private var refreshID = UUID()
    @ObservationIgnored private var lastPlanRead: ContinuousClock.Instant?
    private struct ContactAttempt {
        let login: PlanLogin
        let plan: PlanContactSnapshot
        let request: SharePlanContactsRequest
        let peers: Set<String>
        let key: String
        let operation = UUID()
    }
    @ObservationIgnored private var contactAttempt: ContactAttempt?
    private var nameEdited: Bool {
        displayName.trimmingCharacters(in: .whitespacesAndNewlines) != poll?.myDisplayName
    }
    var hasChanges: Bool {
        guard let poll else { return false }
        return restoredIntent || (!poll.didRespond && edited) || selected != Set(poll.mySlotIds) || nameEdited
    }
    var saved: Bool { !saving && poll?.didRespond == true && !hasChanges }
    var canMutate: Bool { !isUnavailable && !acting && !saving }

    private func draftDidChange() {
        guard !applyingSnapshot else { return }
        // Even a return to the previous selection is new intent if the
        // previous submission may have changed what the server holds.
        if awaitingReceipt { restoredIntent = true; awaitingReceipt = false }
        revision += 1; edited = true
        persistDraft()
        submissionFailed = false
        if failure?.action == .availability { failure = nil }
    }

    func showDeletionError(_ error: Error) { failure = (.deletion, error.localizedDescription) }
    func chooseNoFreeTime() {
        if selected.isEmpty { draftDidChange() } else { selected = [] }
    }

    private func bindDraft(session: SessionStore) {
        if let attempt = contactAttempt, attempt.login != PlanLogin(session) {
            if refreshID == attempt.operation {
                refreshID = UUID()
                acting = false
            }
            contactAttempt = nil
        }
        let key = session.currentUser.map { "plan.availability-draft.v1.\($0.id).\(token)" }
        guard key != draftKey else { return }
        if draftKey != nil {
            // A different account must be able to load immediately. Retire
            // pending work before it can restore a retry or unlock new work.
            refreshID = UUID()
            saving = false; acting = false; submissionFailed = false; failure = nil; isUnavailable = false
            applyingSnapshot = true
            poll = nil; selected = []; displayName = ""; edited = false; restoredIntent = false
            applyingSnapshot = false
        }
        draftKey = key; hydratedDraft = false; restoredDraft = false
        storedDraft = nil; awaitingReceipt = false
        restoreDraft()
    }

    private func restoreDraft() {
        guard !hydratedDraft, let poll, let draftKey else { return }
        hydratedDraft = true
        if let draftDefaults { storedDraft = draftDefaults.data(forKey: draftKey) }
        guard let data = storedDraft,
              let draft = try? JSONDecoder().decode(Draft.self, from: data), draft.version == 1 else { return }
        let validIds = Set(poll.slots.map(\.id))
        applyingSnapshot = true
        selected = Set(draft.slotIds).intersection(validIds)
        displayName = draft.nameEdited == true ? draft.displayName : poll.myDisplayName
        awaitingReceipt = draft.awaitingReceipt == true && selected.count == draft.slotIds.count
        applyingSnapshot = false
        edited = true; restoredIntent = true; revision += 1; restoredDraft = true
    }

    private func persistDraft(ifUnchanged: Bool = false) {
        guard hydratedDraft, let draftKey else { return }
        // A previous detail screen can finish saving after a new screen has
        // already replaced the draft for the same account and plan.
        if ifUnchanged, let draftDefaults, storedDraft != draftDefaults.data(forKey: draftKey) { return }
        if hasChanges || (saving && edited) {
            let draft = Draft(version: 1, displayName: displayName.trimmingCharacters(in: .whitespacesAndNewlines),
                              slotIds: selected.sorted(), nameEdited: nameEdited, awaitingReceipt: awaitingReceipt)
            guard let data = try? JSONEncoder().encode(draft) else { return }
            draftDefaults?.set(data, forKey: draftKey)
            storedDraft = data
        } else {
            draftDefaults?.removeObject(forKey: draftKey)
            storedDraft = nil
        }
    }

    init(token: String, poll: NativeTimePoll? = nil, draftDefaults: UserDefaults? = .standard) {
        self.token = token; self.draftDefaults = draftDefaults
        if let poll { accept(poll) }
    }

    func setAvailabilityDraft(_ selection: Set<Int>, session: SessionStore) {
        bindDraft(session: session)
        selected = selection
    }

    // The detail, share and recipient sheets may be visible simultaneously.
    // Coalesce only background reads. A retry or a conflict must load immediately.
    func refreshIfDue(session: SessionStore) async {
        guard !Task.isCancelled, lastPlanRead.map({ $0.duration(to: .now) >= .seconds(8) }) ?? true else { return }
        await load(session: session)
    }

    @discardableResult
    func load(session: SessionStore) async -> Bool {
        bindDraft(session: session)
        guard !saving && !acting && !Task.isCancelled else { return false }
        lastPlanRead = .now
        let login = PlanLogin(session)
        let currentRevision = revision
        let request = UUID()
        refreshID = request
        #if DEBUG
        if let fixture = UITestingPlanRecipients.poll(for: token) {
            merge(fixture, preservingDraft: hasChanges)
            return true
        }
        #endif
        do {
            let response: APIEnvelope<NativeTimePoll> = try await session.sendAuthorized("/api/v1/time-polls/\(token)")
            guard !Task.isCancelled, login == PlanLogin(session), request == refreshID, !saving, !acting else { return false }
            merge(response.data, preservingDraft: hasChanges || currentRevision != revision)
            if failure?.action != .availability || response.data.planningPhase != "COLLECTING" { failure = nil }
            return true
        } catch {
            guard !Task.isCancelled, login == PlanLogin(session), request == refreshID, !saving, !acting else { return false }
            if let status = (error as? APIClientError)?.statusCode, status == 403 || status == 404 {
                // Only a current detail read can revoke access. A contact POST
                // may instead mean that one recipient is no longer available.
                if hasChanges { persistDraft(ifUnchanged: true) }
                hydratedDraft = false
                restoredDraft = false
                contactAttempt = nil
                isUnavailable = true
                poll = nil
                failure = (.refresh, error.localizedDescription)
            } else if currentRevision == revision {
                failure = (.refresh, error.localizedDescription)
            }
            return false
        }
    }

    func accept(_ value: NativeTimePoll) {
        applyingSnapshot = true
        defer { applyingSnapshot = false }
        isUnavailable = false
        poll = value
        selected = Set(value.mySlotIds)
        displayName = value.myDisplayName
        edited = false; restoredIntent = false; restoredDraft = false; awaitingReceipt = false
    }

    private func merge(_ value: NativeTimePoll, preservingDraft: Bool) {
        if preservingDraft {
            let keepName = nameEdited
            isUnavailable = false
            poll = value
            if !keepName {
                applyingSnapshot = true
                displayName = value.myDisplayName
                applyingSnapshot = false
            }
        } else {
            accept(value)
        }
        restoreDraft()
        // A lost response is confirmed only by a matching, actually submitted
        // selection. Empty slots alone can also mean no response yet.
        if awaitingReceipt, value.didRespond, selected == Set(value.mySlotIds), !nameEdited {
            accept(value)
            submissionFailed = false
            if failure?.action == .availability { failure = nil }
            persistDraft(ifUnchanged: true)
        }
    }

    enum ContactShareError: LocalizedError {
        case changed
        var errorDescription: String? {
            AppLocalization.string("This plan changed. Reopen it before inviting contacts.")
        }
    }

    /// Keep a retry bound to the exact original selection and invitation,
    /// including when the picker is dismissed and opened again.
    func shareContacts(_ recipients: [NativeContactRow], from shown: NativeTimePoll,
                       login: PlanLogin, session: SessionStore) async throws {
        guard login == PlanLogin(session), let userID = login.userID, !Task.isCancelled else {
            throw CancellationError()
        }
        bindDraft(session: session)
        let peers = Set(recipients.map(\.peer.id))
        guard canMutate, let current = poll, token == shown.token,
              let plan = PlanContactSnapshot(current), plan == PlanContactSnapshot(shown),
              !peers.contains(userID), peers.isDisjoint(with: current.sharedWithUserIds ?? []),
              peers.isDisjoint(with: shown.sharedWithUserIds ?? []),
              let request = SharePlanContactsRequest(recipients: recipients, version: plan.version ?? 0,
                                                     expectedShareRevision: plan.shareRevision)
        else { throw ContactShareError.changed }

        let key = contactAttempt.flatMap { prior in
            prior.login == login && prior.plan == plan && prior.peers == peers &&
                prior.request.connectionIds == request.connectionIds ? prior.key : nil
        } ?? UUID().uuidString
        let attempt = ContactAttempt(login: login, plan: plan, request: request, peers: peers, key: key)
        contactAttempt = attempt
        refreshID = attempt.operation
        acting = true
        defer { if refreshID == attempt.operation { acting = false } }
        let result = try await postContacts(request, key: key, session: session)
        guard login == PlanLogin(session), refreshID == attempt.operation else { throw CancellationError() }
        // Replays project today's plan. A newer invitation is trustworthy only
        // when this organizer can still see the entire requested recipient set.
        guard let latest = poll, latest.token == token, latest.isOwner,
              result.token == token, result.isOwner,
              (result.invitationVersion ?? 0) >= max(request.version, latest.invitationVersion ?? 0),
              result.updatedAt >= latest.updatedAt,
              peers.isSubset(of: result.sharedWithUserIds ?? []) else { throw ContactShareError.changed }

        merge(result, preservingDraft: hasChanges)
        contactAttempt = nil
        if failure?.action == .refresh { failure = nil }
        // The detail screen rechecks on this notification. The receipt already
        // excludes delivered contacts if that follow-up read has no network.
        NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
        NotificationCenter.default.post(name: .sideSeatInboxNeedsRefresh, object: nil)
    }

    private func postContacts(_ request: SharePlanContactsRequest, key: String,
                              session: SessionStore) async throws -> NativeTimePoll {
        #if DEBUG
        if UITestingPlanRecipients.poll(for: token) != nil {
            try UITestingPlanRecipients.share(request, token: token)
            guard let updated = UITestingPlanRecipients.poll(for: token) else { throw APIClientError.invalidResponse }
            return updated
        }
        #endif
        let result: APIEnvelope<SharePlanContactsResult> = try await session.sendAuthorized(
            "/api/v1/time-polls/\(token)/contacts", method: .post, body: request, idempotencyKey: key
        )
        return result.data.poll
    }

    func mutate<Body: Encodable & Sendable>(_ action: String, method: HTTPMethod = .post, body: Body, session: SessionStore) async {
        bindDraft(session: session)
        guard canMutate else { return }
        let operation = UUID()
        revision += 1; refreshID = operation
        acting = true; defer { if refreshID == operation { acting = false } }
        let generation = session.authorizationGeneration
        let userID = session.currentUser?.id
        do {
            let result: APIEnvelope<NativeTimePoll> = try await session.sendAuthorized("/api/v1/time-polls/\(token)/\(action)", method: method, body: body)
            guard operation == refreshID, generation == session.authorizationGeneration, userID == session.currentUser?.id else { return }
            merge(result.data, preservingDraft: hasChanges)
            failure = nil
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
            NotificationCenter.default.post(name: .sideSeatCalendarNeedsRefresh, object: nil)
        } catch {
            if operation == refreshID, generation == session.authorizationGeneration, userID == session.currentUser?.id {
                failure = (.edit, error.localizedDescription)
            }
        }
    }

    func retry(session: SessionStore) async {
        bindDraft(session: session)
        switch failure?.action {
        case .availability: await submit(session: session)
        case .refresh, nil: await load(session: session)
        case .edit, .deletion: return // Retry through the editor or confirmation prompt.
        }
    }

    /// Only this explicit action publishes availability. Later edits remain a separate draft.
    func submit(session: SessionStore) async {
        bindDraft(session: session)
        guard !saving, !acting, hasChanges, poll?.planningPhase == "COLLECTING" else { return }
        let name = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { failure = (.edit, AppLocalization.string("Enter your name.")); return }
        let request = SaveTimePollRequest(displayName: name, slotIds: selected.sorted(),
                                          preserveDisplayName: nameEdited ? nil : true)
        let operation = UUID()
        refreshID = operation
        let submittedRevision = revision
        let generation = session.authorizationGeneration
        let userID = session.currentUser?.id
        saving = true; submissionFailed = false; failure = nil
        awaitingReceipt = true
        persistDraft(ifUnchanged: true)
        defer { if refreshID == operation { saving = false } }
        do {
            let result: APIEnvelope<NativeTimePoll> = try await session.sendAuthorized(
                "/api/v1/time-polls/\(token)/response", method: .put, body: request
            )
            guard operation == refreshID, generation == session.authorizationGeneration, userID == session.currentUser?.id else { return }
            if submittedRevision == revision ||
                (selected.sorted() == request.slotIds && displayName.trimmingCharacters(in: .whitespacesAndNewlines) == request.displayName) {
                accept(result.data)
            } else {
                merge(result.data, preservingDraft: true)
            }
            persistDraft(ifUnchanged: true)
            NotificationCenter.default.post(name: .sideSeatPlansNeedsRefresh, object: nil)
        } catch {
            if operation == refreshID, generation == session.authorizationGeneration, userID == session.currentUser?.id {
                failure = (.availability, error.localizedDescription); submissionFailed = true
            }
        }
    }
}
