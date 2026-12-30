import Foundation
import Observation

@MainActor @Observable
final class TimePollStore {
    let token: String
    private(set) var poll: NativeTimePoll?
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
    private var nameEdited: Bool {
        displayName.trimmingCharacters(in: .whitespacesAndNewlines) != poll?.myDisplayName
    }
    var hasChanges: Bool {
        guard let poll else { return false }
        return restoredIntent || (!poll.didRespond && edited) || selected != Set(poll.mySlotIds) || nameEdited
    }
    var saved: Bool { !saving && poll?.didRespond == true && !hasChanges }
    var canMutate: Bool { !acting && !saving }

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
        let key = session.currentUser.map { "plan.availability-draft.v1.\($0.id).\(token)" }
        guard key != draftKey else { return }
        if draftKey != nil {
            // A different account must be able to load immediately. Retire
            // pending work before it can restore a retry or unlock new work.
            refreshID = UUID()
            saving = false; acting = false; submissionFailed = false; failure = nil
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
        storedDraft = draftDefaults?.data(forKey: draftKey)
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
        guard hydratedDraft, let draftKey, let draftDefaults else { return }
        // A previous detail screen can finish saving after a new screen has
        // already replaced the draft for the same account and plan.
        guard !ifUnchanged || storedDraft == draftDefaults.data(forKey: draftKey) else { return }
        if hasChanges || (saving && edited) {
            let draft = Draft(version: 1, displayName: displayName.trimmingCharacters(in: .whitespacesAndNewlines),
                              slotIds: selected.sorted(), nameEdited: nameEdited, awaitingReceipt: awaitingReceipt)
            guard let data = try? JSONEncoder().encode(draft) else { return }
            draftDefaults.set(data, forKey: draftKey)
            storedDraft = data
        } else {
            draftDefaults.removeObject(forKey: draftKey)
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

    @discardableResult
    func load(session: SessionStore) async -> Bool {
        bindDraft(session: session)
        guard !saving && !acting else { return false }
        let generation = session.authorizationGeneration
        let currentRevision = revision
        let request = UUID()
        refreshID = request
        do {
            let response: APIEnvelope<NativeTimePoll> = try await session.sendAuthorized("/api/v1/time-polls/\(token)")
            guard generation == session.authorizationGeneration,
                  request == refreshID, !saving, !acting else { return false }
            merge(response.data, preservingDraft: hasChanges || currentRevision != revision)
            if failure?.action != .availability || response.data.planningPhase != "COLLECTING" { failure = nil }
            return true
        } catch {
            if generation == session.authorizationGeneration, currentRevision == revision,
               request == refreshID, !saving, !acting { failure = (.refresh, error.localizedDescription) }
            return false
        }
    }

    func accept(_ value: NativeTimePoll) {
        applyingSnapshot = true
        defer { applyingSnapshot = false }
        poll = value
        selected = Set(value.mySlotIds)
        displayName = value.myDisplayName
        edited = false; restoredIntent = false; restoredDraft = false; awaitingReceipt = false
    }

    private func merge(_ value: NativeTimePoll, preservingDraft: Bool) {
        if preservingDraft {
            let keepName = nameEdited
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
