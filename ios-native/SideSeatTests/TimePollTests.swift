import Foundation
import Testing
@testable import SideSeat

@Suite("Native time polls")
struct TimePollTests {
    @Test("The availability footer counts days and elapsed hours independently")
    func selectionDurationLabels() {
        #expect(TimePollSelection.summary(days: 0, duration: 0, language: .english) == "0 days · 0 hours selected")
        #expect(TimePollSelection.summary(days: 1, duration: 1800, language: .german) == "1 Tag · 0,5 Stunden ausgewählt")
        #expect(TimePollSelection.summary(days: 1, duration: 2700, language: .english) == "1 day · 0.75 hours selected")
        #expect(TimePollSelection.summary(days: 1, duration: 3600, language: .english) == "1 day · 1 hour selected")
        #expect(TimePollSelection.summary(days: 2, duration: 3600, language: .german) == "2 Tage · 1 Stunde ausgewählt")
        #expect(TimePollSelection.summary(days: 2, duration: 3600, language: .simplifiedChinese) == "已选 2 天 · 1 小时")
    }

    @Test("The invitation roster distinguishes no response, no available time and available slots")
    func invitationAvailability() {
        func person(_ response: Bool?, slots: [Int] = []) -> NativeTimePoll.Participant {
            .init(id: "guest", displayName: "Alex", slotIds: slots, isMe: false, isGuest: true, didRespond: response)
        }
        #expect(person(false).availabilityStatus == "Has not filled availability yet")
        #expect(person(true).availabilityStatus == "No free time")
        #expect(!person(true).hasAvailableSlots)
        #expect(person(true, slots: [0]).availabilityStatus == "Availability submitted")
        #expect(person(nil, slots: [0]).hasAvailableSlots)
        #expect(person(nil).availabilityStatus == "Has not filled availability yet")
    }

    @Test("Same-name recipients stay identifiable across searches and only remaining connections are sent")
    func contactInviteSelection() throws {
        func contact(_ key: String) -> NativeContactRow {
            NativeContactRow(connectionId: "connection-\(key)",
                peer: NativeChatAuthor(id: "peer-\(key)", username: "alex_\(key)", nickname: "Alex", avatarUrl: nil),
                remark: nil, courseName: nil, updatedAt: "2030-10-16T08:00:00Z")
        }
        let first = contact("a"), second = contact("b"), previous = contact("c")
        let all = [first, second, previous]
        let sent: Set<String> = [previous.peer.id]
        var selection = PlanContactSelection()
        let names = PlanContactSelection.results(in: all, query: "Alex").map { PlanContactSelection.label(for: $0) }
        #expect(names == ["Alex · @alex_a", "Alex · @alex_b", "Alex · @alex_c"])
        let firstSearch = PlanContactSelection.results(in: all, query: "  @ALEX_A ")
        #expect(firstSearch == [first])
        selection.toggle(try #require(firstSearch.first), excluding: sent)
        let secondSearch = PlanContactSelection.results(in: all, query: "alex_b")
        #expect(secondSearch == [second])
        selection.toggle(try #require(secondSearch.first), excluding: sent)
        selection.toggle(previous, excluding: sent)
        #expect(PlanContactSelection.results(in: all, query: "no matches").isEmpty)
        #expect(selection.recipients(in: all, excluding: sent) == [first, second])
        selection.remove(first)
        #expect(selection.recipients(in: all, excluding: sent) == [second])
        let request = try #require(selection.request(in: all, excluding: sent, version: 3))
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
        #expect(encoded?["connectionIds"] as? [String] == ["connection-b"])
        #expect(encoded?["version"] as? Int == 3)
        #expect(selection.request(in: [first], excluding: sent, version: 3) == nil)
        #expect(selection.request(in: all, excluding: [second.peer.id], version: 3) == nil)
        selection.toggle(second, excluding: sent)
        #expect(selection.request(in: all, excluding: sent, version: 3) == nil)
    }

    private func inviteContact(_ key: String, connection: String? = nil) -> NativeContactRow {
        NativeContactRow(connectionId: connection ?? "connection-\(key)",
            peer: NativeChatAuthor(id: "peer-\(key)", username: "alex_\(key)", nickname: "Alex", avatarUrl: nil),
            remark: nil, courseName: nil, updatedAt: "2030-10-16T08:00:00Z")
    }

    @Test("A delivered or missing recipient frees the nineteenth slot, but a replaced peer is never selected")
    func contactInviteReconciliation() throws {
        let all = (1...21).map { inviteContact(String($0)) }
        var selection = PlanContactSelection()
        for row in all { selection.toggle(row, excluding: []) }
        #expect(selection.recipients(in: all, excluding: []).count == 19)
        let delivered: Set<String> = [all[0].peer.id]
        selection.toggle(all[19], excluding: delivered)
        let batch = try #require(selection.request(in: all, excluding: delivered, version: 1))
        #expect(Set(batch.connectionIds) == Set(all[1...19].map(\.connectionId)))
        let replacement = inviteContact("another", connection: all[1].connectionId)
        #expect(!selection.contains(replacement))
        selection.reconcile(in: [replacement] + all.dropFirst(2), excluding: delivered)
        selection.toggle(all[20], excluding: delivered)
        let current = try #require(selection.request(in: Array(all.reversed()), excluding: delivered, version: 2))
        #expect(Set(current.connectionIds) == Set(all[2...20].map(\.connectionId)))
    }

    @Test("A loading or failed directory and a partial recipient refresh cannot submit the visible subset")
    func contactInviteBatchRequiresReview() {
        let a = inviteContact("a"), b = inviteContact("b")
        var selection = PlanContactSelection()
        selection.toggle(a, excluding: [])
        selection.toggle(b, excluding: [])
        #expect(selection.completeBatch(in: [b, a], excluding: [], directoryReady: true) == [b, a])
        #expect(selection.completeBatch(in: [a, b], excluding: [], directoryReady: false) == nil)
        #expect(selection.completeBatch(in: [a], excluding: [], directoryReady: true) == nil)
        #expect(selection.completeBatch(in: [a, a], excluding: [], directoryReady: true) == nil)
        #expect(selection.request(in: [a, b], excluding: [b.peer.id], version: 1) == nil)
        let replacement = inviteContact("c", connection: b.connectionId)
        #expect(selection.request(in: [a, replacement], excluding: [], version: 1) == nil)
        let unrelated = selection.reconcile(in: [b, a], excluding: ["peer-z"])
        #expect(!unrelated)
        let invalidated = selection.reconcile(in: [a, replacement], excluding: [])
        #expect(invalidated)
    }

    @Test("A recipient picker closes for the start or an expired collection but survives unrelated replies")
    func contactInviteEligibility() throws {
        let confirmed = try replyPoll(owner: true, phase: "CONFIRMED")
        let start = try #require(confirmed.chosenStart)
        #expect(PlanContactSnapshot(confirmed, at: start.addingTimeInterval(-1)) != nil)
        #expect(PlanContactSnapshot(confirmed, at: start) == nil)
        let collecting = try collectingPoll()
        let expiry = try #require(collecting.expirationDate)
        #expect(PlanContactSnapshot(collecting, at: expiry) == nil)
        var otherDelivery = confirmed
        otherDelivery.sharedWithUserIds = ["peer-z"]
        #expect(PlanContactSnapshot(confirmed) == PlanContactSnapshot(otherDelivery))
    }

    @MainActor
    private func contactSession(_ transport: PollContactTransport) -> SessionStore {
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        return session
    }

    @MainActor
    private func share(_ recipients: [NativeContactRow], from poll: NativeTimePoll, store: TimePollStore,
                       session: SessionStore, login: PlanLogin? = nil) async -> Bool {
        do {
            try await store.shareContacts(recipients, from: poll, login: login ?? PlanLogin(session), session: session)
            return true
        } catch { return false }
    }

    @Test("Refreshing a plan while a contact picker is open requires fresh review before another write")
    @MainActor
    func contactInviteChangedPlan() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let poll = try replyPoll(owner: true)
        let store = TimePollStore(token: poll.token, poll: poll, draftDefaults: nil)
        let target = inviteContact("a")
        #expect(await share([target], from: poll, store: store, session: session) == false)
        let published = try replyPoll(owner: true, phase: "CONFIRMED")
        let moved = try replyPoll(owner: true, chosenStart: "2099-10-16T07:15:00Z")
        for updated in [published, moved, try replyPoll(owner: true, version: 8),
                        try replyPoll(owner: true, phase: "CANCELLED"), try replyPoll()] {
            store.accept(updated)
            #expect(PlanContactSnapshot(updated) != PlanContactSnapshot(poll))
            #expect(await share([target], from: poll, store: store, session: session) == false)
        }
        #expect(await api.keys.count == 1)
        store.accept(published)
        #expect(await share([target], from: published, store: store, session: session) == false)
        let keys = await api.keys
        #expect(keys.count == 2 && Set(keys).count == 2)
    }

    @Test("A current 403 or 404 closes sharing even if the draft changed during the read, and retry restores the draft")
    @MainActor
    func contactInviteAccessLoss() async throws {
        let name = "poll-share-access-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        for status in [403, 404] {
            let api = PollContactTransport()
            let session = contactSession(api)
            let initial = try collectingPoll()
            let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: status == 403 ? defaults : nil)
            store.setAvailabilityDraft([1], session: session)
            await api.refuse(status, hold: true)
            let read = Task { await store.load(session: session) }
            try await api.waitForHold()
            store.selected = [1, 2]
            store.displayName = "Unsaved name"
            await api.release()
            #expect(await read.value == false)
            #expect(store.poll == nil && store.isUnavailable && !store.canMutate)
            #expect(store.failure?.action == .refresh)
            #expect(await share([inviteContact("a")], from: initial, store: store, session: session) == false)
            #expect(await api.keys.isEmpty)
            await api.respond(collectingPollData())
            await store.retry(session: session)
            #expect(store.poll?.token == initial.token && !store.isUnavailable && store.canMutate)
            #expect(store.restoredDraft && store.hasChanges && store.selected == [1, 2])
            #expect(store.displayName == "Unsaved name" && store.error == nil)
            #expect(await api.keys.isEmpty)
        }
    }

    @Test("Stacked sharing surfaces coalesce periodic reads without throttling a conflict check or retry")
    @MainActor
    func contactInviteStackedRefresh() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let initial = try collectingPoll()
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        await api.respond(collectingPollData(), hold: true)
        let first = Task { await store.refreshIfDue(session: session) }
        try await api.waitForHold()
        await api.refuse(404)
        await store.refreshIfDue(session: session)
        await api.release()
        await first.value
        await store.refreshIfDue(session: session)
        #expect(store.poll?.token == initial.token && !store.isUnavailable && store.error == nil)
        #expect(await store.load(session: session) == false)
        #expect(store.isUnavailable && store.poll == nil)
        await api.respond(collectingPollData())
        await store.retry(session: session)
        #expect(!store.isUnavailable && store.poll?.token == initial.token)
    }

    @Test("Network and temporary detail failures retain the visible plan and its unsaved choices")
    @MainActor
    func contactInviteTransientRead() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let initial = try collectingPoll()
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        store.setAvailabilityDraft([3], session: session)
        for status: Int? in [nil, 503, 429] {
            if let status { await api.refuse(status) }
            #expect(await store.load(session: session) == false)
            #expect(store.poll?.token == initial.token && !store.isUnavailable && store.canMutate)
            #expect(store.hasChanges && store.selected == [3])
        }
        await api.respond(collectingPollData())
        #expect(await store.load(session: session))
        #expect(store.error == nil && store.selected == [3])
    }

    @Test("Old detail reads cannot revoke a newer plan or login, or resurrect an unavailable plan")
    @MainActor
    func contactInviteStaleAccessRead() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let initial = try collectingPoll()
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        for newLogin in [false, true] {
            await api.refuse(403, hold: true)
            let old = Task { await store.load(session: session) }
            try await api.waitForHold()
            if newLogin {
                session.installUITestingSession()
            } else {
                await api.respond(collectingPollData())
                #expect(await store.load(session: session))
            }
            await api.release()
            #expect(await old.value == false)
            #expect(store.poll?.token == initial.token && !store.isUnavailable && store.error == nil)
        }
        await api.respond(collectingPollData(), hold: true)
        let old = Task { await store.load(session: session) }
        try await api.waitForHold()
        await api.refuse(404)
        #expect(await store.load(session: session) == false)
        await api.release()
        #expect(await old.value == false)
        #expect(store.isUnavailable && store.poll == nil)
    }

    @Test("Contact sharing echoes the reviewed server revision and omits it entirely for older servers")
    @MainActor
    func contactInviteWireRevision() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let legacy = try collectingPoll()
        let store = TimePollStore(token: legacy.token, poll: legacy, draftDefaults: nil)
        let target = inviteContact("a")
        #expect(await share([target], from: legacy, store: store, session: session) == false)
        let revision = String(repeating: "ab", count: 32)
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["shareRevision"] = revision
        await api.respond(try JSONSerialization.data(withJSONObject: object))
        #expect(await store.load(session: session))
        let reviewed = try #require(store.poll)
        #expect(reviewed.shareRevision == revision)
        #expect(await share([target], from: reviewed, store: store, session: session) == false)
        var changed = reviewed
        changed.shareRevision = String(repeating: "cd", count: 32)
        store.accept(changed)
        #expect(await share([target], from: reviewed, store: store, session: session) == false)
        #expect(await share([target], from: changed, store: store, session: session) == false)
        let bodies = await api.postedBodies
        try #require(bodies.count == 3)
        let requests = try bodies.map { try JSONSerialization.jsonObject(with: $0) as! [String: Any] }
        #expect(!requests[0].keys.contains("expectedShareRevision"))
        #expect(requests[1]["expectedShareRevision"] as? String == revision)
        #expect(requests[2]["expectedShareRevision"] as? String == changed.shareRevision)
        let keys = await api.keys
        #expect(Set(keys).count == 3)
    }

    @Test("Contact retries retain a key only for the same login, version and sorted connection IDs")
    @MainActor
    func contactInviteRetryKeys() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let poll = try collectingPoll()
        let store = TimePollStore(token: poll.token, poll: poll, draftDefaults: nil)
        let a = inviteContact("a"), b = inviteContact("b")
        for recipients in [[a, b], [b, a], [b]] {
            let delivered = await share(recipients, from: poll, store: store, session: session)
            #expect(!delivered)
        }
        let revised = try replyPoll(owner: true, version: 2)
        store.accept(revised)
        #expect(await share([b], from: poll, store: store, session: session) == false)
        #expect(await share([b], from: revised, store: store, session: session) == false)
        let keys = await api.keys
        try #require(keys.count == 4)
        #expect(keys[0] == keys[1] && Set(keys).count == 3)
        #expect(await api.targets == [["connection-a", "connection-b"], ["connection-a", "connection-b"],
                                      ["connection-b"], ["connection-b"]])
        #expect(await api.versions == [0, 0, 0, 2])
    }

    @Test("A share receipt immediately excludes delivered contacts, preserves unsaved time and outlives an earlier GET")
    @MainActor
    func contactInviteReceipt() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let poll = try collectingPoll()
        let store = TimePollStore(token: poll.token, poll: poll, draftDefaults: nil)
        store.setAvailabilityDraft([1], session: session)
        await api.respond(collectingPollData(), hold: true)
        let older = Task { await store.load(session: session) }
        try await api.waitForHold()
        let target = inviteContact("a")
        await api.respond(try contactReceipt([target.peer.id]))
        let sent = await share([target], from: poll, store: store, session: session)
        await api.release()
        #expect(sent)
        #expect(await older.value == false)
        #expect(store.poll?.sharedWithUserIds == [target.peer.id])
        #expect(store.selected == [1] && store.hasChanges)
        #expect(await store.load(session: session) == false)
        #expect(store.poll?.sharedWithUserIds == [target.peer.id])
        #expect(await share([target], from: poll, store: store, session: session) == false)
        #expect(await api.keys.count == 1)
    }

    @Test("Only the current organizer's matching receipt can confirm a contact batch, including a newer replay")
    @MainActor
    func contactInviteReceiptScope() async throws {
        let api = PollContactTransport()
        let session = contactSession(api)
        let poll = try replyPoll(owner: true, version: 2)
        let store = TimePollStore(token: poll.token, poll: poll, draftDefaults: nil)
        let target = inviteContact("b")
        for invalid in [try contactReceipt(["peer-a"], version: 2), try contactReceipt(["peer-b"], version: 1),
                        try contactReceipt(["peer-b"], version: 2, owner: false),
                        try contactReceipt(["peer-b"], version: 2, token: "other")] {
            await api.respond(invalid)
            #expect(await share([target], from: poll, store: store, session: session) == false)
            #expect(store.poll?.sharedWithUserIds == nil)
        }
        await api.respond(try contactReceipt(["peer-a", "peer-b"], version: 3))
        #expect(await share([target], from: poll, store: store, session: session))
        #expect(store.poll?.invitationVersion == 3)
        #expect(store.poll?.sharedWithUserIds == ["peer-a", "peer-b"])
    }

    @Test("An old login cannot finish a contact share in a new login or clear its busy state")
    @MainActor
    func contactInviteLateLogin() async throws {
        let first = PollContactTransport(), second = PollContactTransport()
        let session = contactSession(first), another = contactSession(second)
        let poll = try collectingPoll()
        let store = TimePollStore(token: poll.token, poll: poll, draftDefaults: nil)
        let a = inviteContact("a"), b = inviteContact("b")
        let login = PlanLogin(session)
        await first.respond(try contactReceipt(["peer-a"]), hold: true)
        let earlier = Task { await share([a], from: poll, store: store, session: session) }
        try await first.waitForHold()
        #expect(await share([a], from: poll, store: store, session: another, login: login) == false)
        await second.respond(try contactReceipt(["peer-b"]), hold: true)
        let newer = Task { await share([b], from: poll, store: store, session: another) }
        try await second.waitForHold()
        await first.release()
        #expect(await earlier.value == false)
        #expect(store.acting && store.poll?.sharedWithUserIds == nil)
        await second.release()
        #expect(await newer.value)
        #expect(!store.acting && store.poll?.sharedWithUserIds == ["peer-b"])
        #expect(await second.keys.count == 1)
    }

    @Test("Pending invitees reserve link places; declining frees a place without counting shared or declined rows")
    func invitationCapacityAndReplyEligibility() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2030-10-16T06:00:00Z"))
        func poll(phase: String, mine: String? = nil, selected: Bool = false,
                  reserved: Bool = true, owner: Bool = false, mode: String = "FIXED", open: Bool? = nil) throws -> NativeTimePoll {
            var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
            object["phase"] = phase; object["planningMode"] = mode; object["expectedCount"] = 2; object["isOwner"] = owner
            object["linkJoinOpen"] = open
            object["chosenStart"] = "2030-10-16T07:00:00Z"; object["chosenEnd"] = "2030-10-16T08:00:00Z"
            var invitations: [[String: Any]] = [["id": "owner", "displayName": "Owner", "status": "ACCEPTED", "selected": true, "isMe": owner]]
            if reserved { invitations.append(["id": "peer", "displayName": "Peer", "status": "INVITED", "selected": true, "isMe": false]) }
            if let mine { invitations.append(["id": "viewer", "displayName": "Viewer", "status": mine, "selected": selected, "isMe": true]) }
            object["invitations"] = invitations
            let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
            return try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
        }
        for phase in ["INVITING", "CONFIRMED"] {
            let fixedClosed = try poll(phase: phase, reserved: false, open: false)
            #expect(!fixedClosed.canReplyToInvitation(at: now))
            #expect(fixedClosed.presentation(at: now).nextStep == .notIncluded)
            let surveyedOpen = try poll(phase: phase, reserved: false, mode: "COLLECT", open: true)
            #expect(surveyedOpen.canReplyToInvitation(at: now))
            #expect(surveyedOpen.presentation(at: now).nextStep == .confirm)
            let full = try poll(phase: phase)
            #expect(full.occupiedCount == 2 && full.remainingCount == 0)
            #expect(full.allInvitations.filter { $0.selected && $0.status == "ACCEPTED" }.count == 1)
            #expect(!full.canReplyToInvitation(at: now))
            #expect(full.presentation(at: now).nextStep == .notIncluded)
            for status: String? in [nil, "SHARED", "DECLINED"] {
                let free = try poll(phase: phase, mine: status, reserved: false)
                #expect(free.occupiedCount == 1 && free.remainingCount == 1)
                #expect(free.canReplyToInvitation(at: now))
                #expect(free.presentation(at: now).nextStep == .confirm)
                let refilled = try poll(phase: phase, mine: status)
                #expect(!refilled.canReplyToInvitation(at: now))
                #expect(refilled.presentation(at: now).detail == AppLocalization.string("This plan is full. Contact the organizer."))
            }
            for status in ["INVITED", "ACCEPTED"] {
                let invited = try poll(phase: phase, mine: status, selected: true, reserved: false)
                #expect(invited.remainingCount == 0 && invited.canReplyToInvitation(at: now))
            }
            #expect(try !poll(phase: phase, owner: true).canReplyToInvitation(at: now))
            #expect(try !poll(phase: phase, mine: "SHARED", reserved: false, mode: "COLLECT").canReplyToInvitation(at: now))
        }
        for phase in ["CANCELLED", "EXPIRED", "COLLECTING"] {
            #expect(try !poll(phase: phase, mine: "INVITED", selected: true, reserved: false).canReplyToInvitation(at: now))
        }
        #expect(try !poll(phase: "CONFIRMED", reserved: false).canReplyToInvitation(at: now.addingTimeInterval(3600)))
    }

    @Test("Invitation replies preserve the displayed version and distinguish absent, none and timestamp revisions")
    func invitationReplyRequest() throws {
        for revision: String? in [nil, "none", "2029-01-02T03:04:05.678Z"] {
            let poll = try replyPoll(revision: revision)
            let shown = PollReplySnapshot(poll, generation: 1)
            for value in ["ACCEPTED", "DECLINED"] {
                let data = try JSONEncoder().encode(shown.request(value))
                let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                #expect(body["version"] as? Int == 7)
                #expect(body["status"] as? String == value)
                #expect(body["expectedReplyRevision"] as? String == revision)
                #expect(body.keys.contains("expectedReplyRevision") == (revision != nil))
            }
        }
    }

    @Test("An old release or publish confirmation cannot follow a refreshed reply, phase or invitation")
    @MainActor
    func staleInvitationConfirmation() async throws {
        let transport = PollReplyConflictTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let initial = try replyPoll()
        let shown = PollReplySnapshot(initial, generation: session.authorizationGeneration)
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        for updated in [try replyPoll(revision: "2030-10-12T12:30:00.001Z"),
                        try replyPoll(phase: "CONFIRMED"), try replyPoll(version: 8)] {
            store.accept(updated)
            let issue = await store.respondToInvitation("DECLINED", from: shown, session: session)
            #expect(issue == PollReplySnapshot.changedMessage)
        }
        let publishing = PollReplySnapshot(try replyPoll(owner: true), generation: session.authorizationGeneration)
        for updated in [try replyPoll(owner: true, phase: "CONFIRMED"), try replyPoll(owner: true, version: 8)] {
            store.accept(updated)
            let issue = await store.publishInvitation(from: publishing, session: session)
            #expect(issue == PollReplySnapshot.changedMessage)
        }
        #expect(await transport.methods.isEmpty)
    }

    @Test("A conflicting invitation reply reloads once without retrying against the other device's revision")
    @MainActor
    func invitationReplyConflict() async throws {
        let transport = PollReplyConflictTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let initial = try replyPoll(status: "INVITED", revision: "none")
        let shown = PollReplySnapshot(initial, generation: session.authorizationGeneration)
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        let issue = await store.respondToInvitation("ACCEPTED", from: shown, session: session)
        #expect(issue != nil)
        #expect(store.poll?.myReplyRevision == "2030-10-12T12:30:00.001Z")
        #expect(store.poll?.allInvitations.first?.status == "DECLINED")
        let retry = await store.respondToInvitation("ACCEPTED", from: shown, session: session)
        #expect(retry == PollReplySnapshot.changedMessage)
        #expect(await transport.methods == ["PUT", "GET"])
        let sent = await transport.sent
        let body = try JSONSerialization.jsonObject(with: sent) as! [String: Any]
        #expect(body["version"] as? Int == 7)
        #expect(body["expectedReplyRevision"] as? String == "none")
    }

    @Test("Cancellation includes the displayed phase only before the start and publishing stays version-only")
    func cancellationEligibility() throws {
        for phase in ["INVITING", "CONFIRMED"] {
            let poll = try replyPoll(owner: true, phase: phase)
            let start = try #require(poll.chosenStart)
            let shown = try #require(PollCancellationSnapshot(poll, generation: 1, at: start.addingTimeInterval(-1)))
            let data = try JSONEncoder().encode(shown.request)
            let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
            #expect(body["version"] as? Int == 7)
            #expect(body["expectedPhase"] as? String == phase)
            #expect(PollCancellationSnapshot(poll, generation: 1, at: start) == nil)
            #expect(PollCancellationSnapshot(poll, generation: 1, at: start.addingTimeInterval(3600)) == nil)
        }
        for poll in [try replyPoll(), try replyPoll(owner: true, version: nil), try replyPoll(owner: true, version: 0),
                     try replyPoll(owner: true, phase: "COLLECTING"), try replyPoll(owner: true, phase: "CANCELLED"),
                     try replyPoll(owner: true, phase: "EXPIRED")] {
            #expect(PollCancellationSnapshot(poll, generation: 1) == nil)
        }
        let data = try JSONEncoder().encode(CancelPollPlanRequest(version: 7))
        let publish = try JSONSerialization.jsonObject(with: data) as! [String: Int]
        #expect(publish == ["version": 7])
    }

    @Test("An open cancellation cannot follow a new invitation, plan, account or same-version publication")
    @MainActor
    func staleCancellationConfirmation() async throws {
        let transport = PollReplyConflictTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let initial = try replyPoll(owner: true)
        let generation = session.authorizationGeneration
        let shown = try #require(PollCancellationSnapshot(initial, generation: generation))
        let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
        for updated in [try replyPoll(owner: true, phase: "CONFIRMED"), try replyPoll(owner: true, version: 8),
                        try replyPoll(owner: true, token: "another"), try replyPoll(), try replyPoll(owner: true, phase: "CANCELLED")] {
            store.accept(updated)
            let issue = await store.cancelInvitation(from: shown, session: session)
            #expect(issue == PollCancellationSnapshot.changedMessage)
        }
        store.accept(initial)
        let otherLogin = try #require(PollCancellationSnapshot(initial, generation: generation + 1))
        let issue = await store.cancelInvitation(from: otherLogin, session: session)
        #expect(issue == PollCancellationSnapshot.changedMessage)
        #expect(await transport.methods.isEmpty)
    }

    @Test("Cancellation conflict and lost receipt refresh read-only and cannot retry an availability write")
    @MainActor
    func cancellationConflict() async throws {
        for phase in ["CONFIRMED", "CANCELLED"] {
            let transport = PollReplyConflictTransport(ownerRefreshPhase: phase)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                       credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let initial = try replyPoll(owner: true)
            let shown = try #require(PollCancellationSnapshot(initial, generation: session.authorizationGeneration))
            let store = TimePollStore(token: initial.token, poll: initial, draftDefaults: nil)
            store.selected = [1]
            let issue = await store.cancelInvitation(from: shown, session: session)
            #expect((issue == nil) == (phase == "CANCELLED"))
            #expect(store.poll?.planningPhase == phase)
            #expect(store.failure == nil)
            #expect(await transport.methods == ["POST", "GET"])
            #expect(await transport.writePath == "/api/v1/time-polls/poll/cancel")
            let sent = await transport.sent
            let body = try JSONSerialization.jsonObject(with: sent) as! [String: Any]
            #expect(body["version"] as? Int == 7)
            #expect(body["expectedPhase"] as? String == "INVITING")
            await store.retry(session: session)
            #expect(await transport.methods == ["POST", "GET", "GET"])
        }
    }

    @Test("An unlimited link stays open after more than 20 people join")
    func unlimitedInvitationRemainsOpen() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2030-10-16T06:00:00Z"))
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["phase"] = "INVITING"; object["planningMode"] = "FIXED"; object["expectedCount"] = NSNull()
        object["isOwner"] = false
        object["chosenStart"] = "2030-10-16T07:00:00Z"; object["chosenEnd"] = "2030-10-16T08:00:00Z"
        object["invitations"] = (0..<25).map { ["id": "person-\($0)", "displayName": "Guest", "status": "ACCEPTED", "selected": true, "isMe": false] as [String: Any] }
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let poll = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(poll.hasUnlimitedLink && poll.occupiedCount == 25)
        #expect(poll.canReplyToInvitation(at: now))
        #expect(poll.presentation(at: now).nextStep == .confirm)
    }

    @Test("Picker and default components share one day identity and can be removed")
    func candidateDateIdentity() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "zh-Hans"); calendar.timeZone = TimeZone(identifier: "Europe/Berlin")!
        calendar.firstWeekday = 1; calendar.minimumDaysInFirstWeek = 5
        let date = try #require(calendar.date(from: DateComponents(year: 2026, month: 10, day: 24)))
        let oldDefault = calendar.dateComponents([.era, .year, .month, .day], from: date)
        let picker = calendar.dateComponents([.calendar, .era, .year, .month, .day], from: date)
        #expect(Set([oldDefault, picker]).count == 2, "The two representations caused the reported duplicate-key crash")
        let normalized = TimePollTimetable.normalizedDates([oldDefault, picker], calendar: calendar)
        #expect(normalized == [picker])
        #expect(normalized.subtracting([picker]).isEmpty, "The first tap must really remove a default date")
    }

    @Test("Duplicate candidate day keys build one unique timeline including DST")
    func duplicateCandidateDays() {
        let dates = ["2026-10-25", "2026-10-24", "2026-10-25"]
        let slots = TimePollTimetable.slots(dates: dates, timeZone: "Europe/Berlin", startMinute: 540, endMinute: 1020)
        #expect(slots.count == 64 && Set(slots.map(\.start)).count == slots.count)
        let table = TimePollTimetable(dates: dates, timeZone: "Europe/Berlin", startMinute: 540, slots: slots)
        #expect(table.dates == ["2026-10-24", "2026-10-25"])
        #expect(table.finalTimeSlots.count == 196)
        #expect(Set(table.finalTimeSlots.map(\.start)).count == 196)
        #expect(Set(table.finalTimeSlots.map(\.id)).count == 196)
    }

    @Test("Creation and server tables preserve the same availability IDs")
    func creationTimetable() {
        let dates = ["2026-10-24", "2026-10-25"]
        let slots = TimePollTimetable.slots(dates: dates, timeZone: "Europe/Berlin", startMinute: 540, endMinute: 1020)
        #expect(slots.count == 64)
        #expect(slots.map(\.id) == Array(0..<64))
        #expect(slots[0].label == "09:00" && slots[32].label == "09:00")
        let table = TimePollTimetable(dates: dates, timeZone: "Europe/Berlin", startMinute: 540, slots: slots)
        #expect(table.finalTimeSlots.count == 196, "DST fall-back day keeps all elapsed quarters")
        #expect(table.finalTimeSlots.filter { $0.id >= 0 }.map(\.id) == Array(0..<64))
        #expect(table.finalTimeSlots.first { $0.id == 32 }?.start == slots[32].start)
    }

    @Test("Final draft is private to the account and plan and consumes its navigation intent")
    func finalDraftPersistence() throws {
        let name = "plan-draft-test-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        TimePollFinalDraft(selected: [-95, -96, 0, 1], choosingFinal: true, invitationVersion: 0, next: .review)
            .save(userID: "owner", token: "plan", defaults: defaults)
        var draft = try #require(TimePollFinalDraft.load(userID: "owner", token: "plan", defaults: defaults))
        #expect(draft.selected == [-95, -96, 0, 1] && draft.choosingFinal && draft.next == .review)
        #expect(TimePollFinalDraft.load(userID: "peer", token: "plan", defaults: defaults) == nil)
        #expect(TimePollFinalDraft.load(userID: "owner", token: "other", defaults: defaults) == nil)
        draft.next = nil; draft.save(userID: "owner", token: "plan", defaults: defaults)
        #expect(TimePollFinalDraft.load(userID: "owner", token: "plan", defaults: defaults)?.next == nil)
        #expect(TimePollFinalDraft.load(userID: "owner", token: "plan", defaults: defaults)?.selected == draft.selected)
    }

    @Test("Every submitted identity joins automatically, including empty availability and same-name guests")
    func automaticInvitationParticipants() throws {
        let responses: [[String: Any]] = [
            ["id": "owner", "displayName": "Owner", "slotIds": [], "isMe": true, "didRespond": true],
            ["id": "app", "displayName": "App friend", "slotIds": [0, 1], "isMe": false, "didRespond": true],
            ["id": "guest-one", "displayName": "Same name", "slotIds": [], "isMe": false, "isGuest": true, "didRespond": true],
            ["id": "guest-two", "displayName": "Same name", "slotIds": [2, 3], "isMe": false, "isGuest": true],
        ]
        let shared: [String: Any] = ["id": "shared", "displayName": "Not filled", "slotIds": [], "isMe": false, "didRespond": false]
        let poll = try invitationPoll(responses: responses, candidates: responses + [shared])
        #expect(poll.invitationParticipantIDs(adding: []) == ["owner", "app", "guest-one", "guest-two"])
        #expect(!poll.invitationParticipantIDs(adding: []).contains("shared"))
    }

    @Test("Roster edits and reopening a link cannot increase an invitation limit")
    func invitationLimitChangesAreExplicit() throws {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        func capacity(version: Int, open: Bool, friends: Int) throws -> PlanInvitationCapacity {
            object["phase"] = version == 0 ? "COLLECTING" : "INVITING"
            object["invitationVersion"] = version
            object["linkJoinOpen"] = open
            object["expectedCount"] = 4
            let poll = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
            return poll.invitationCapacity(friends: friends)
        }
        let first = try capacity(version: 0, open: false, friends: 0)
        #expect(first.linkParticipantCount == 4 && first.canSend(friends: 0))
        var previous = try capacity(version: 2, open: true, friends: 4)
        #expect(previous.linkParticipantCount == 4 && previous.canSend(friends: 3))
        #expect(!previous.canSend(friends: 4))
        previous.isOpen = false
        #expect(previous.linkParticipantCount == nil && previous.canSend(friends: 4))
        #expect(!previous.canSend(friends: 0))
        for version in [0, 2] {
            var closed = try capacity(version: version, open: false, friends: 4)
            #expect(closed.linkParticipantCount == nil && !closed.canSend(friends: 0))
            closed.isOpen = true
            #expect(closed.linkParticipantCount == 4 && !closed.canSend(friends: 4))
            closed.limit = 5
            #expect(closed.linkParticipantCount == 5 && closed.canSend(friends: 4))
            closed.isOpen = false
            closed.isOpen = true
            #expect(closed.linkParticipantCount == 5)
        }
        let full = PlanInvitationCapacity(isOpen: true, limit: 20)
        #expect(full.canSend(friends: 19) && !full.canSend(friends: 20))
        #expect(!PlanInvitationCapacity(isOpen: false).canSend(friends: 20))
    }

    @Test("Closing and restoring an invitation draft remembers the last limit without reopening the link")
    func invitationDraftLimit() throws {
        var draft = TimePollFinalDraft(selected: [0, 1], choosingFinal: true, invitationVersion: 1)
        var legacy = draft.invitationCapacity(expectedCount: 3)
        #expect(legacy.linkParticipantCount == nil)
        legacy.isOpen = true
        #expect(legacy.linkParticipantCount == 3 && !legacy.canSend(friends: 3))
        draft.closedLinkLimit = 2
        let restored = try JSONDecoder().decode(TimePollFinalDraft.self, from: JSONEncoder().encode(draft))
        var capacity = restored.invitationCapacity(expectedCount: 3)
        #expect(capacity.linkParticipantCount == nil && !capacity.canSend(friends: 0))
        capacity.isOpen = true
        #expect(capacity.linkParticipantCount == 2 && !capacity.canSend(friends: 2))
    }

    @Test("Moving an invitation keeps explicitly excluded respondents out even when the response IDs differ")
    func rescheduledRoster() throws {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        let people: [[String: Any]] = [
            ["id": "one", "displayName": "Peer", "slotIds": [], "isMe": false, "selected": true],
            ["id": "two", "displayName": "Peer", "slotIds": [0], "isMe": false, "selected": false],
        ]
        object["participants"] = people
        object["invitees"] = people
        object["phase"] = "INVITING"
        object["invitationVersion"] = 2
        object["invitations"] = [["id": "delivery-one", "displayName": "Peer", "status": "ACCEPTED", "selected": true, "isMe": false]]
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let poll = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(poll.selectedInviteeIDs == ["one"])
        #expect(poll.invitationParticipantIDs(adding: []) == ["one"])
        #expect(poll.invitationParticipantIDs(adding: ["two"]) == ["one", "two"])
    }

    @Test("Skip actions are bound to a single ready date and conflicts invalidate the old controls")
    func weeklySkipDate() {
        let plan = WeeklyPlanDraft(sourceId: nil, sourceToken: "sample", title: "Study", location: nil,
            timeZone: "Europe/Berlin", dates: ["2027-04-04"], startMinute: 135, endMinute: 210, occurrenceDate: "2027-04-04",
            status: .active, isPlus: true, draftReady: true, skippedLocalDate: "2027-03-28")
        #expect(!plan.canSkip(on: "2027-03-28"))
        #expect(plan.canSkip(on: "2027-04-04"))
        #expect(WeeklyPlanDraft.needsRefresh(after: APIClientError.decoding(status: 409, requestId: nil)))
        #expect(!WeeklyPlanDraft.needsRefresh(after: APIClientError.transport("offline")))
    }

    @Test("Weekly actions require the displayed decision even after a same-day pause and restart")
    func weeklyDecisionSnapshot() {
        var plan = WeeklyPlanDraft(sourceId: "first", sourceToken: "sample", title: "Study", location: nil,
            timeZone: "Europe/Berlin", dates: ["2027-04-04"], startMinute: 135, endMinute: 210, occurrenceDate: "2027-04-04",
            status: .active, isPlus: true, draftReady: true)
        #expect(!plan.allowsChanges)
        #expect(!plan.matchesDecision(plan))
        plan.revision = String(repeating: "a", count: 64)
        let shown = plan
        #expect(plan.matchesDecision(shown))
        plan.revision = String(repeating: "b", count: 64)
        #expect(!plan.matchesDecision(shown))
        plan.revision = nil
        #expect(!plan.matchesDecision(shown))
    }

    @Test("Explicit extras intersect current candidates and never duplicate submitted identities")
    func explicitInvitationExtras() throws {
        let response: [String: Any] = ["id": "responded", "displayName": "Friend", "slotIds": [], "isMe": false]
        let shared: [String: Any] = ["id": "shared", "displayName": "Friend", "slotIds": [], "isMe": false, "didRespond": false]
        let poll = try invitationPoll(responses: [response], candidates: [response, shared])
        let extras = Set(["shared", "shared", "responded", "unknown-or-removed"])
        #expect(poll.invitationParticipantIDs(adding: extras) == ["responded", "shared"])
        let noResponses = try invitationPoll(responses: [], candidates: [shared])
        #expect(noResponses.invitationParticipantIDs(adding: []).isEmpty)
        #expect(noResponses.invitationParticipantIDs(adding: ["shared"]) == ["shared"])
    }

    @Test("A refreshed response joins without an old roster snapshot and removed extras stop joining")
    func refreshedInvitationParticipants() throws {
        let initial: [String: Any] = ["id": "initial", "displayName": "Initial", "slotIds": [0], "isMe": false]
        let newResponse: [String: Any] = ["id": "new-response", "displayName": "New", "slotIds": [], "isMe": false]
        let removed: [String: Any] = ["id": "removed", "displayName": "Removed", "slotIds": [], "isMe": false, "didRespond": false]
        let old = try invitationPoll(responses: [initial], candidates: [initial, removed])
        let refreshed = try invitationPoll(responses: [initial, newResponse], candidates: [initial])
        let extras: Set<String> = ["removed"]
        #expect(old.invitationParticipantIDs(adding: extras) == ["initial", "removed"])
        #expect(refreshed.invitationParticipantIDs(adding: extras) == ["initial", "new-response"])
    }

    @Test("Legacy final drafts retain their range while optional invitation edits round-trip per account")
    func invitationDraftCompatibility() throws {
        let suite = "invitation-draft-test-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let key = TimePollFinalDraft.key(userID: "owner", token: "plan")
        defaults.set(Data(#"{"selected":[0,1,2,3],"choosingFinal":true,"invitationVersion":0,"next":"review"}"#.utf8), forKey: key)
        var draft = try #require(TimePollFinalDraft.load(userID: "owner", token: "plan", defaults: defaults))
        #expect(draft.selected == [0, 1, 2, 3] && draft.choosingFinal && draft.next == .review)
        #expect(draft.extraInviteeIDs == nil && draft.activityID == nil && draft.linkParticipantCount == nil)
        // Old navigation data remains decodable; the current screen owns whether any action runs.
        draft.next = nil; draft.extraInviteeIDs = ["extra"]; draft.activityID = "idea"; draft.linkParticipantCount = 5
        draft.save(userID: "owner", token: "plan", defaults: defaults)
        let restored = try #require(TimePollFinalDraft.load(userID: "owner", token: "plan", defaults: defaults))
        #expect(restored.selected == draft.selected && restored.extraInviteeIDs == ["extra"])
        #expect(restored.activityID == "idea" && restored.linkParticipantCount == 5 && restored.next == nil)
        #expect(TimePollFinalDraft.load(userID: "other", token: "plan", defaults: defaults) == nil)
    }

    @Test("Paint and erase a rectangle without toggling revisited cells")
    func rectangles() {
        let slots = (0..<8).map { id in NativeTimePoll.Slot(id: id, date: id < 4 ? "2026-10-16" : "2026-10-17", row: String(id % 4), label: String(id % 4), start: Date(timeIntervalSince1970: Double(id * 900)), end: Date(timeIntervalSince1970: Double((id + 1) * 900))) }
        let cells = TimePollSelection.cells(slots)
        let dates = ["2026-10-16", "2026-10-17"], rows = ["0", "2"]
        #expect(cells.count == 4)
        let painted = TimePollSelection.rectangle(cells: cells, dates: dates, rows: rows, from: (0, 0), to: (1, 0), original: [3], selecting: true)
        #expect(painted == [0, 1, 3, 4, 5])
        let erased = TimePollSelection.rectangle(cells: cells, dates: dates, rows: rows, from: (1, 0), to: (0, 0), original: painted, selecting: false)
        #expect(erased == [3])
    }

    @Test("Partial legacy cells fill explicitly and heatmap counts only whole-cell attendees")
    func legacyHalfHours() {
        let slots = (0..<5).map { id in NativeTimePoll.Slot(id: id, date: "2026-10-16", row: String(id), label: String(id), start: Date(timeIntervalSince1970: Double(id * 900)), end: Date(timeIntervalSince1970: Double((id + 1) * 900))) }
        let cells = TimePollSelection.cells(slots)
        #expect(cells.count == 3)
        #expect(cells.flatMap { $0.slots.map(\.id) } == [0, 1, 2, 3, 4])
        #expect(cells[2].slotIds == [4])
        #expect(TimePollSelection.toggle(cells[0], original: [0, 3]) == [0, 1, 3])
        #expect(TimePollSelection.toggle(cells[0], original: [0, 1, 3]) == [3])
        #expect(cells[0].availableCount(in: [[0], [1], [0, 1]]) == 1)
        #expect(cells[0].availableCount(in: [[0], [1]]) == 0)
    }

    @Test("Invitation timetable focuses the actual time without depending on candidate slots")
    func invitationTimetable() {
        let start = ISO8601DateFormatter().date(from: "2030-10-20T20:00:00Z")!
        let rows = TimePollInvitationRow.rows(start: start, end: start.addingTimeInterval(3600), timeZone: "Europe/Berlin")
        #expect(rows.map(\.label) == ["21:30", "22:00", "22:30", "23:00"])
        #expect(rows.map(\.highlighted) == [false, true, true, false])
        #expect(rows.filter(\.highlighted).allSatisfy { $0.from == 0 && $0.through == 1 })
    }

    @Test("Invitation timetable keeps legacy quarter-hour edges exact")
    func invitationTimetablePartial() {
        let start = ISO8601DateFormatter().date(from: "2030-10-20T07:15:00Z")!
        let rows = TimePollInvitationRow.rows(start: start, end: start.addingTimeInterval(3600), timeZone: "Europe/Berlin")
        let selected = rows.filter(\.highlighted)
        #expect(selected.count == 3)
        #expect(selected.first?.label == "09:00")
        #expect(selected.first?.from == 0.5 && selected.first?.through == 1)
        #expect(selected.last?.label == "10:00")
        #expect(selected.last?.from == 0 && selected.last?.through == 0.5)
    }

    @Test("Invitation timetable separates midnight and repeated DST times")
    func invitationTimetableDates() {
        let formatter = ISO8601DateFormatter()
        let start = formatter.date(from: "2030-10-20T21:45:00Z")!
        let cross = TimePollInvitationRow.rows(start: start, end: start.addingTimeInterval(1800), timeZone: "Europe/Berlin")
        #expect(Set(cross.filter(\.highlighted).map(\.date)) == ["2030-10-20", "2030-10-21"])
        let fall = formatter.date(from: "2026-10-25T00:30:00Z")!
        let repeated = TimePollInvitationRow.rows(start: fall, end: fall.addingTimeInterval(7200), timeZone: "Europe/Berlin")
        #expect(repeated.filter(\.highlighted).count == 4)
        #expect(repeated.contains { $0.label == "02:30 +01:00" })
    }

    @Test("Final cells toggle without replacing earlier choices and gaps remain editable")
    func finalTimeToggles() throws {
        let poll = try collectingPoll(), cells = TimePollSelection.cells(poll.finalTimeSlots)
        let first = cells.first { $0.id == 0 }!, second = cells.first { $0.id == 2 }!, third = cells.first { $0.id == 4 }!
        let one = TimePollSelection.toggle(first, original: [])
        #expect(TimePollFinalRange.selected(one, slots: poll.finalTimeSlots)?.duration == 1800)
        let gap = TimePollSelection.toggle(third, original: one)
        #expect(gap.isSuperset(of: one))
        #expect(TimePollFinalRange.selected(gap, slots: poll.finalTimeSlots) == nil)
        let filled = TimePollSelection.toggle(second, original: gap)
        #expect(TimePollFinalRange.selected(filled, slots: poll.finalTimeSlots)?.duration == 5400)
        #expect(TimePollSelection.toggle(third, original: filled) == one.union(second.slotIds))
        #expect(poll.mySlotIds.isEmpty)
    }

    @Test("Final context retains old response IDs and marks uncollected hours separately")
    func finalTimeContext() throws {
        let poll = try collectingPoll(), expanded = poll.finalTimeSlots
        #expect(expanded.count == 96)
        for slot in poll.slots { #expect(expanded.first { $0.start == slot.start }?.id == slot.id) }
        #expect(expanded.filter { $0.id < 0 }.count == 84)
        #expect(Set(expanded.map(\.id)).count == expanded.count)
        #expect(TimePollFinalRange.selected([], slots: expanded) == nil)
    }

    @Test("Cross-midnight painting follows elapsed time in both directions and can erase")
    func finalTimeAcrossDays() throws {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["dates"] = ["2030-10-16", "2030-10-17"]
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let poll = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
        let slots = poll.finalTimeSlots, cells = TimePollSelection.cells(slots)
        let from = cells.first { $0.date == "2030-10-16" && $0.label == "22:00" }!
        let to = cells.first { $0.date == "2030-10-17" && $0.label == "01:30" }!
        let ids = TimePollSelection.interval(cells: cells, from: from, to: to, original: [], selecting: true)
        let range = try #require(TimePollFinalRange.selected(ids, slots: slots))
        #expect(ids.count == 16 && range.duration == 4 * 3600)
        #expect(TimePollSelection.interval(cells: cells, from: to, to: from, original: [], selecting: true) == ids)
        #expect(TimePollSelection.interval(cells: cells, from: to, to: from, original: ids, selecting: false).isEmpty)
        #expect(TimePollFinalRange.validated(start: range.start, end: range.end, slots: poll.slots) == nil)
    }

    @Test("Collections require unambiguous endpoints while invitations may span the repeated hour")
    func collectionBoundaries() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let fall = try #require(calendar.date(from: DateComponents(year: 2027, month: 10, day: 31)))
        let spring = try #require(calendar.date(from: DateComponents(year: 2027, month: 3, day: 28)))
        #expect(TimePollLocalBoundary.resolve(day: fall, minute: 135, calendar: calendar) == .repeated)
        #expect(TimePollLocalBoundary.resolve(day: spring, minute: 135, calendar: calendar) == .missing)
        #expect(TimePollLocalBoundary.resolve(day: fall, minute: 180, calendar: calendar) == .unique(fall.addingTimeInterval(4 * 3600)))
        #expect(TimePollLocalBoundary.resolve(day: fall, minute: 1440, calendar: calendar) == .unique(fall.addingTimeInterval(25 * 3600)))
        #expect(TimePollLocalBoundary.resolve(day: spring, minute: 1440, calendar: calendar) == .unique(spring.addingTimeInterval(23 * 3600)))
        var draft = WeeklyPlanDraft(sourceId: nil, sourceToken: "fixture", title: "", location: nil,
            timeZone: "Europe/Berlin", dates: ["2027-11-07"], startMinute: 60, endMinute: 135,
            occurrenceDate: "2027-11-07", status: .active, isPlus: true, draftReady: true,
            skippedLocalDate: "2027-10-31")
        #expect(draft.skippedBoundaryRepeats)
        draft.skippedLocalDate = "2027-03-28"
        #expect(!draft.skippedBoundaryRepeats)
    }

    @Test("Whole-day generation preserves real DST boundaries without merging repeated hours")
    func finalTimeDaylightSaving() throws {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        object["dates"] = ["2026-10-24", "2026-10-25"]
        let fall = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object)).finalTimeSlots
        #expect(fall.count == 196)
        #expect(fall.filter { $0.date == "2026-10-25" && $0.label.hasPrefix("02:00") }.count == 2)
        #expect(TimePollFinalRange.selected(Set(fall.map(\.id)), slots: fall)?.duration == 176400.0)
        object["dates"] = ["2026-03-29"]
        let spring = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object)).finalTimeSlots
        #expect(spring.count == 92)
        #expect(TimePollFinalRange.selected(Set(spring.map(\.id)), slots: spring)?.duration == 82800.0)
    }

    @Test("Invite links use the Sideseat domain and route into the native feature")
    func links() {
        let token = String(repeating: "a", count: 32)
        #expect(TimePollLink.token(from: "https://www.sideseat.de/time-polls/\(token)") == token)
        #expect(TimePollLink.token(from: "https://www.when2meet.com/?12345-AbC") == nil)
        #expect(TimePollLink.token(from: "https://sideseat.de.attacker.test/time-polls/\(token)") == nil)
        #expect(DeepLinkRouter.route(for: URL(string: "sideseat://time-polls/\(token)")!) == .timePoll(token: token))
        #expect(MVPRoutePolicy.tab(for: .timePoll(token: token)) == .plans)
    }

    @Test("Heatmap counts submitted responses while drafts remain separate")
    func submittedTimetableCounts() throws {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["participants"] = [
            ["id": "me", "displayName": "Ming", "slotIds": [0, 1], "isMe": true],
            ["id": "friend", "displayName": "Lin", "slotIds": [0, 1, 2, 3], "isMe": false],
        ]
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let poll = try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(poll.submittedTimetableSelections == [[0, 1], [0, 1, 2, 3]])
        #expect(try collectingPoll().submittedTimetableSelections.isEmpty)
    }

    @Test("An organizer loses both inline editors after another device selects the activity")
    func inlineEditorAccessFollowsRefresh() throws {
        var poll = try collectingPoll()
        poll.activitySelection = .init(topic: "Lunch", isOpen: true, selectedIdeaId: nil,
                                       ideaCount: 1, hasParticipated: true)
        let initial = TimePollEditorAccess(poll)
        #expect(initial.information && initial.activity)
        poll.activitySelection = .init(topic: "Lunch", isOpen: false, selectedIdeaId: "selected",
                                       ideaCount: 1, hasParticipated: true)
        let chosen = TimePollEditorAccess(poll)
        #expect(!chosen.information && !chosen.activity)
        poll.activitySelection = nil
        poll.collaboration = .init(finalized: false, activityType: "Workshop")
        #expect(!TimePollEditorAccess(poll).information)
    }

    @Test("Retrying a failed detail edit never publishes an unrelated availability draft")
    @MainActor
    func detailFailureOwnsRetry() async throws {
        let transport = PollSaveTransport(firstStatus: 503)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [1]
        let submission = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted()
        await transport.finishFirst()
        await submission.value
        #expect(store.failure?.action == .availability)
        let patch = UpdateTimePollDetailsRequest(title: "Coffee", location: nil)
        await store.mutate("details", method: .patch, body: patch, session: session)
        #expect(store.failure?.action == .edit && store.submissionFailed)
        await store.retry(session: session)
        #expect(await transport.writes == [[1]])
        #expect(await transport.detailWrites == 1)
        #expect(store.hasChanges && store.canMutate && store.error != nil)
        await store.mutate("details", method: .patch, body: patch, session: session)
        #expect(await transport.detailWrites == 2)
        #expect(await transport.writes == [[1]])
        #expect(store.selected == [1] && store.hasChanges && store.error == nil)
    }

    @Test("A failed read retries only the read and a failed deletion must be confirmed again")
    @MainActor
    func refreshAndDeletionRetryDoNotPublish() async throws {
        let transport = PollSaveTransport(firstStatus: 503, readStatus: 503)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [2]
        let submission = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted()
        await transport.finishFirst()
        await submission.value
        store.showDeletionError(URLError(.timedOut))
        #expect(store.failure?.action == .deletion)
        await store.retry(session: session)
        #expect(await transport.pollReads == 0)
        await store.load(session: session)
        #expect(store.failure?.action == .refresh)
        await store.retry(session: session)
        #expect(await transport.pollReads == 2)
        #expect(await transport.writes == [[2]])
        #expect(store.hasChanges && store.selected == [2])
    }

    @Test("An organizer sends only edited details, including an explicit location removal")
    func partialDetailsPatch() throws {
        func payload(_ draft: PlanDetailsDraft) throws -> [String: String] {
            let request = try #require(draft.request)
            return try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(request))
        }
        var title = PlanDetailsDraft(title: "Coffee", location: "Library")
        title.title = "  Study "
        title.refresh(title: "Coffee", location: "Café")
        #expect(title.location == "Café")
        #expect(try payload(title) == ["title": "Study"])
        title.refresh(title: "Study", location: "Café")
        #expect(title.request == nil)

        var place = PlanDetailsDraft(title: "Coffee", location: "Library")
        place.location = "  "
        place.refresh(title: "New name", location: "Library")
        #expect(place.title == "New name")
        #expect(try payload(place) == ["location": ""])
        place.title = "Dinner"
        #expect(try payload(place) == ["title": "Dinner", "location": ""])
    }

    @Test("A refresh or reopen confirms a committed availability after a lost reply without resending")
    @MainActor
    func reconcileLostAvailabilityReceipt() async throws {
        for reopen in [false, true] {
            let suite = "lost-availability-" + UUID().uuidString
            let defaults = try #require(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let transport = PollSaveTransport(loseFirstReceipt: true)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                       credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", draftDefaults: defaults)
            await store.load(session: session)
            if reopen { store.chooseNoFreeTime() } else { store.selected = [0, 1] }
            let submit = Task { await store.submit(session: session) }
            await transport.waitUntilFirstStarted()
            await transport.finishFirst()
            await submit.value
            #expect(store.submissionFailed && store.error != nil)
            let current = reopen ? TimePollStore(token: "poll", draftDefaults: defaults) : store
            await current.load(session: session)
            #expect(current.saved && !current.submissionFailed && current.error == nil)
            #expect(!current.restoredDraft && !current.hasChanges)
            await current.retry(session: session)
            let after = TimePollStore(token: "poll", draftDefaults: defaults)
            await after.load(session: session)
            #expect(after.saved && !after.restoredDraft)
            #expect(await transport.writes.count == 1)
        }
    }

    @Test("A previous detail screen's late success cannot erase a newly reopened screen's draft")
    @MainActor
    func newerDraftSurvivesOlderViewReceipt() async throws {
        let suite = "two-plan-screens-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let first = TimePollStore(token: "poll", draftDefaults: defaults)
        await first.load(session: session)
        first.selected = [0]
        let submit = Task { await first.submit(session: session) }
        await transport.waitUntilFirstStarted()
        let second = TimePollStore(token: "poll", draftDefaults: defaults)
        await second.load(session: session)
        second.selected = [2, 3]
        await transport.finishFirst()
        await submit.value
        let after = TimePollStore(token: "poll", draftDefaults: defaults)
        await after.load(session: session)
        #expect(after.poll?.mySlotIds == [0] && after.selected == [2, 3])
        #expect(after.restoredDraft && after.hasChanges)
        #expect(await transport.writes == [[0]])
    }

    @Test("Changing back to the old selection during a lost save remains a private draft")
    @MainActor
    func revertedSelectionSurvivesLostReceipt() async throws {
        let transport = PollSaveTransport(initialSlots: [0], loseFirstReceipt: true)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", draftDefaults: nil)
        await store.load(session: session)
        store.selected = [1]
        let submit = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted()
        store.selected = [0]
        await transport.finishFirst()
        await submit.value
        await store.load(session: session)
        #expect(store.selected == [0] && store.poll?.mySlotIds == [1])
        #expect(store.hasChanges && !store.saved)
        await store.retry(session: session)
        #expect(await transport.writes == [[1], [0]])
        #expect(store.saved && store.error == nil)
    }

    @Test("A time-only draft keeps a participant rename from another device on refresh and restore")
    @MainActor
    func availabilityPreservesRemoteName() async throws {
        let suite = "rename-plan-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let transport = PollSaveTransport(initialSlots: [0])
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", draftDefaults: defaults)
        await store.load(session: session)
        store.selected = [1]
        await transport.rename("Alex")
        await store.load(session: session)
        #expect(store.selected == [1] && store.displayName == "Alex")
        await transport.rename("Robin")
        let reopened = TimePollStore(token: "poll", draftDefaults: defaults)
        await reopened.load(session: session)
        #expect(reopened.selected == [1] && reopened.displayName == "Robin")
        let submit = Task { await reopened.submit(session: session) }
        await transport.waitUntilFirstStarted()
        await transport.rename("Robin on the web")
        await transport.finishFirst()
        await submit.value
        #expect(reopened.saved && reopened.poll?.myDisplayName == "Robin on the web")
        reopened.displayName = "Edited here"
        await reopened.submit(session: session)
        #expect(reopened.saved && reopened.poll?.myDisplayName == "Edited here")
    }

    @Test("Selections stay local until one explicit submission")
    @MainActor
    func manualSubmission() async throws {
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        for id in 0..<10 { store.selected.insert(id) }
        try await Task.sleep(for: .seconds(2))
        #expect(await transport.writes.isEmpty)
        #expect(store.hasChanges && !store.saved && !store.saving)
        let submit = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted()
        await store.submit(session: session)
        #expect(await transport.writes == [Array(0..<10)])
        await transport.finishFirst(); await submit.value
        #expect(store.saved && !store.hasChanges)
        await store.submit(session: session)
        #expect(await transport.writes.count == 1)
    }

    @Test("Failed submission keeps newer edits and only explicit retry publishes them")
    @MainActor
    func manualRetry() async throws {
        let transport = PollSaveTransport(firstStatus: 503)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [0]
        let submit = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted(); store.selected = [1, 2]
        await transport.finishFirst(); await submit.value
        try await Task.sleep(for: .seconds(1))
        #expect(store.selected == [1, 2] && store.hasChanges && store.error != nil)
        #expect(await transport.writes == [[0]])
        await store.retry(session: session)
        #expect(store.saved && store.error == nil)
        #expect(await transport.writes == [[0], [1, 2]])
    }

    @Test("Editing during submission never publishes or discards the newer draft")
    @MainActor
    func manualSubmissionSnapshot() async throws {
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [0]
        let submit = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted(); store.selected = [1, 2]
        await transport.finishFirst(); await submit.value
        #expect(store.selected == [1, 2] && store.poll?.mySlotIds == [0] && !store.saved)
        try await Task.sleep(for: .seconds(1))
        #expect(await transport.writes == [[0]])
        await store.submit(session: session)
        #expect(store.saved && store.poll?.mySlotIds == [1, 2])
    }

    @Test("Acknowledgement from a previous account never changes the current view")
    @MainActor
    func manualSubmissionAccountScope() async throws {
        for status in [200, 401] {
            let transport = PollSaveTransport(firstStatus: status)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
            store.selected = [0]
            let submit = Task { await store.submit(session: session) }
            await transport.waitUntilFirstStarted()
            await session.login(identifier: "other", password: "test")
            await transport.finishFirst(); await submit.value
            #expect(!store.saved && !store.saving && store.poll?.didRespond == false)
            #expect(await transport.writes == [[0]])
            #expect(await transport.refreshCount == 0)
        }
    }

    @Test("A delayed invitation failure cannot block the next account or overwrite its state")
    @MainActor
    func staleInvitationAfterAccountChange() async throws {
        let first = PollInvitationTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: first),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        let request = SendPollInvitationsRequest(start: "2030-10-16T07:00:00Z", end: "2030-10-16T08:00:00Z",
                                                 attendeeIds: ["friend"], version: 0)
        let pending = Task { await store.mutate("invitations", body: request, session: session) }
        await first.waitUntilFirstStarted()
        let second = PollSaveTransport()
        let next = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: second),
                                credentialStore: EphemeralCredentialStore(), device: .current)
        await next.login(identifier: "other", password: "test")
        #expect(await store.load(session: next))
        #expect(store.canMutate && store.error == nil)
        await first.finishFirst()
        await pending.value
        #expect(store.error == nil && store.poll?.planningPhase == "COLLECTING")
        #expect(await second.writes.isEmpty)
    }

    @Test("Retry after changing accounts reloads instead of resubmitting the previous person's draft")
    @MainActor
    func staleRetryAfterAccountChange() async throws {
        let transport = PollSaveTransport(firstStatus: 503)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [0, 1]
        let submission = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted()
        await transport.finishFirst()
        await submission.value
        #expect(store.submissionFailed && store.error != nil)
        await session.login(identifier: "other", password: "test")
        await store.retry(session: session)
        #expect(!store.submissionFailed && store.error == nil && store.selected.isEmpty)
        #expect(store.poll?.planningPhase == "COLLECTING")
        #expect(await transport.writes == [[0, 1]])
    }

    @Test("No free time is a valid explicit response")
    @MainActor
    func manualEmptyResponse() async throws {
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.chooseNoFreeTime()
        let submit = Task { await store.submit(session: session) }
        await transport.waitUntilFirstStarted(); await transport.finishFirst(); await submit.value
        #expect(store.saved && store.poll?.didRespond == true && store.selected.isEmpty)
        #expect(await transport.writes == [[]])
    }

    @Test("Retrying a failed refresh never submits private availability")
    @MainActor
    func refreshRetryDoesNotSubmit() async throws {
        let transport = PollSaveTransport(readStatus: 503)
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [0, 1]
        await store.load(session: session)
        #expect(store.error != nil && !store.submissionFailed)
        await store.retry(session: session)
        #expect(await transport.writes.isEmpty)
        #expect(store.selected == [0, 1] && store.hasChanges && store.error != nil)
    }

    @Test("Pre-send refresh reports fresh success or failure without submitting private availability")
    @MainActor
    func refreshResultKeepsPrivateDraft() async throws {
        for status in [200, 503] {
            let transport = PollSaveTransport(initialSlots: [0, 1], readStatus: status)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                       credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
            store.selected = [4, 5]; store.displayName = "Unsubmitted availability"
            let refreshed = await store.load(session: session)
            #expect(refreshed == (status == 200))
            #expect(store.selected == [4, 5] && store.displayName == "Unsubmitted availability" && store.hasChanges)
            #expect(await transport.writes.isEmpty)
            if status == 200 {
                #expect(store.poll?.mySlotIds == [0, 1] && store.poll?.didRespond == true && store.error == nil)
            } else {
                #expect(store.poll?.mySlotIds == [] && store.poll?.didRespond == false && store.error != nil)
            }
        }
    }

    @Test("Drafts restore per account and plan without publishing")
    @MainActor
    func localDraftRecovery() async throws {
        let suite = "sideseat-draft-test-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let first = TimePollStore(token: "poll", draftDefaults: defaults)
        await first.load(session: session)
        first.selected = [0, 1]; first.displayName = "My draft"
        let reopened = TimePollStore(token: "poll", draftDefaults: defaults)
        await reopened.load(session: session)
        #expect(reopened.selected == [0, 1] && reopened.displayName == "My draft")
        #expect(reopened.restoredDraft && reopened.hasChanges && !reopened.saved)
        let otherPlan = TimePollStore(token: "other-plan", draftDefaults: defaults)
        await otherPlan.load(session: session)
        #expect(otherPlan.selected.isEmpty && !otherPlan.restoredDraft)
        await session.login(identifier: "other", password: "test")
        await reopened.load(session: session)
        #expect(reopened.selected.isEmpty && !reopened.restoredDraft && reopened.displayName == "Ming")
        #expect(await transport.writes.isEmpty)
    }

    @Test("Old acknowledgements and failures keep the newer durable draft")
    @MainActor
    func durableDraftDuringSubmission() async throws {
        for status in [200, 503] {
            let suite = "sideseat-draft-test-" + UUID().uuidString
            let defaults = UserDefaults(suiteName: suite)!
            defer { defaults.removePersistentDomain(forName: suite) }
            let transport = PollSaveTransport(firstStatus: status, initialSlots: [])
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", draftDefaults: defaults)
            await store.load(session: session); store.selected = [0, 1]
            let submit = Task { await store.submit(session: session) }
            await transport.waitUntilFirstStarted(); store.selected = []
            let during = TimePollStore(token: "poll", draftDefaults: defaults)
            await during.load(session: session)
            #expect(during.selected.isEmpty && during.restoredDraft && during.hasChanges)
            await transport.finishFirst(); await submit.value
            let reopened = TimePollStore(token: "poll", draftDefaults: defaults)
            await reopened.load(session: session)
            #expect(reopened.selected.isEmpty && reopened.restoredDraft && reopened.hasChanges)
            await reopened.submit(session: session)
            #expect(reopened.saved && !reopened.restoredDraft)
            let after = TimePollStore(token: "poll", draftDefaults: defaults)
            await after.load(session: session)
            #expect(after.saved && !after.restoredDraft && !after.hasChanges)
        }
    }

    private func creationRequest(_ title: String = "Dinner", location: String = "Campus",
                                 dates: [String] = ["2099-10-16", "2099-10-17"]) -> CreateTimePollRequest {
        .collection(title: title, location: location, timeZone: "Europe/Berlin",
                    dates: dates, startMinute: 540, endMinute: 720, chooseActivityTogether: false)
    }

    @MainActor private func creationSession(_ api: PollCreationTransport) -> SessionStore {
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: api),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        return session
    }

    @Test("Unconfirmed A, B and restored A keep separate keys across sheets and use the latest receipt")
    @MainActor
    func creationRetryAcrossSheets() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let first = TimePollCreationStore(session: session)
        let a = creationRequest("Dinner|A", location: "B")
        let b = creationRequest("Dinner", location: "A|B")
        let restored = creationRequest(" Dinner|A ", location: "B ", dates: ["2099-10-17", "2099-10-16"])
        #expect(a == restored && a != b)
        #expect(await first.submit(a, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        #expect(await first.submit(b, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        let reopened = TimePollCreationStore(session: session)
        #expect(reopened.step(for: restored) == .retry)
        await api.respond(201)
        let result = await reopened.submit(restored, shown: .retry, deadline: .distantFuture, session: session)
        #expect(result?.title == "Updated dinner" && result?.planningPhase == "CONFIRMED")
        #expect(reopened.completed && reopened.step(for: b) == .retry)
        #expect(await reopened.submit(a, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        let next = TimePollCreationStore(session: session)
        #expect(next.step(for: a) == .fresh)
        await api.respond(201)
        #expect(await next.submit(a, shown: .fresh, deadline: .distantFuture, session: session) != nil)
        let keys = await api.keys
        try #require(keys.count == 4)
        #expect(keys[0] == keys[2] && Set(keys).count == 3)
        #expect(await api.replayHeaders == [nil, nil, "true", nil])
        let bodies = await api.bodies
        let original = try JSONSerialization.jsonObject(with: bodies[0]) as! NSDictionary
        let repeated = try JSONSerialization.jsonObject(with: bodies[2]) as! NSDictionary
        #expect(original.isEqual(repeated))
        #expect(original["title"] as? String == "Dinner|A")
        #expect(original["dates"] as? [String] == ["2099-10-16", "2099-10-17"])
    }

    @Test("A deleted receipt cannot silently create another plan on a queued retry")
    @MainActor
    func creationDeletedReceipt() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let store = TimePollCreationStore(session: session)
        let request = creationRequest()
        #expect(await store.submit(request, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        await api.respond(404)
        #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session) == nil)
        #expect(store.step(for: request) == .unavailable && !store.completed)
        #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session) == nil)
        #expect(await store.submit(request, shown: .unavailable, deadline: .distantFuture, session: session) == nil)
        #expect(await api.keys.count == 2)
        let approval = try #require(store.expiredConfirmation(for: request, session: session))
        await api.respond(201)
        #expect(await store.submit(request, shown: .unavailable, deadline: .distantFuture, session: session, confirmation: approval) != nil)
        let keys = await api.keys
        try #require(keys.count == 3)
        #expect(keys[0] == keys[1] && keys[2] != keys[1])
        #expect(await api.replayHeaders == [nil, "true", nil])
    }

    @Test("A missing receipt races on its original key until expiry and a late confirmation requires a new review")
    @MainActor
    func creationMissingReceipt() async throws {
        for late in [false, true] {
            let api = PollCreationTransport()
            let session = creationSession(api)
            let store = TimePollCreationStore(session: session)
            let request = creationRequest()
            let now = Date(), expiry = now.addingTimeInterval(86_400)
            #expect(await store.submit(request, shown: .fresh, deadline: .distantFuture, session: session, at: now) == nil)
            await api.respond(404, body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":"Idempotency-Key","retryable":false}}"#)
            let before = expiry.addingTimeInterval(-1)
            #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session, at: before) == nil)
            #expect(store.step(for: request, at: before) == .missing)
            #expect(await store.submit(request, shown: .missing, deadline: .distantFuture, session: session, at: before) == nil)
            let initial = try #require(store.expiredConfirmation(for: request, session: session, at: before))
            let confirmedAt = late ? expiry : before
            if late {
                #expect(await store.submit(request, shown: .missing, deadline: .distantFuture, session: session,
                                           confirmation: initial, at: expiry) == nil)
                #expect(await store.submit(request, shown: .expired, deadline: .distantFuture, session: session,
                                           confirmation: initial, at: expiry) == nil)
            }
            let approved = try #require(store.expiredConfirmation(for: request, session: session, at: confirmedAt))
            await api.respond(201)
            let result = await store.submit(request, shown: late ? .expired : .missing, deadline: .distantFuture,
                                            session: session, confirmation: approved, at: confirmedAt)
            #expect(result != nil)
            let keys = await api.keys
            try #require(keys.count == 3)
            #expect(keys[0] == keys[1] && (keys[1] != keys[2]) == late)
            #expect(await api.replayHeaders == [nil, "true", nil])
        }
    }

    @Test("A refresh 404 and untrusted or temporary failures preserve the original read-only retry before and after refresh")
    @MainActor
    func creationRetryAfterRefresh() async throws {
        let api = PollCreationTransport()
        let credentials = EphemeralCredentialStore()
        await credentials.save(refreshToken: "synthetic-refresh")
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: api),
                                   credentialStore: credentials, device: .current)
        session.installUITestingSession()
        let store = TimePollCreationStore(session: session)
        let request = creationRequest()
        let now = Date(), expiry = now.addingTimeInterval(86_400)
        #expect(await store.submit(request, shown: .fresh, deadline: .distantFuture, session: session, at: now) == nil)
        for (status, body) in [
            (404, "<html>Not found</html>"),
            (404, #"{"error":"Not found","code":"NOT_FOUND"}"#),
            (404, #"{"error":{"code":"NOT_FOUND","message":"Retry","retryable":true}}"#),
            (404, #"{"error":{"code":"NOT_FOUND","message":"Other field","field":"title","retryable":false}}"#),
            (404, #"{"error":{"code":"OTHER","message":"Other","retryable":false}}"#),
            (403, #"{"error":{"code":"FORBIDDEN","message":"Temporary","retryable":false}}"#),
        ] {
            await api.respond(status, body: body)
            #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session) == nil)
            #expect(store.step(for: request) == .retry && store.retryDeadline(for: request) == expiry)
        }
        await api.respond(401)
        await api.respond(404) // A structured NOT_FOUND from the login refresh, not from creation.
        #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session) == nil)
        #expect(store.step(for: request) == .retry && store.retryDeadline(for: request) == expiry)
        await api.respond(200) // restore login after the previous refresh failed
        await api.respond(401)
        await api.respond(200)
        await api.respond(201)
        #expect(await store.submit(request, shown: .retry, deadline: .distantFuture, session: session) != nil)
        let headers = await api.replayHeaders
        let keys = await api.keys
        #expect(headers.count == 10 && headers[0] == nil && headers.dropFirst().allSatisfy { $0 == "true" })
        #expect(Set(keys).count == 1)
        #expect(await api.refreshHeaders == [nil, nil, nil])
    }

    @Test("The recovery picker keeps separate civil dates and zones across midnight but never across logins")
    @MainActor
    func creationPendingCivilDates() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let first = TimePollCreationStore(session: session)
        let original = CreateTimePollRequest.collection(title: "Late dinner", location: "Campus", timeZone: "America/New_York",
            dates: ["2030-10-16"], startMinute: 1380, endMinute: 1425, chooseActivityTogether: true)
        let other = creationRequest("Lecture")
        let deadline = try #require(ISO8601DateFormatter().date(from: "2030-10-17T03:45:00Z"))
        #expect(await first.submit(original, shown: .fresh, deadline: deadline, session: session, at: deadline.addingTimeInterval(-60)) == nil)
        #expect(await first.submit(other, shown: .fresh, deadline: .distantFuture, session: session, at: deadline) == nil)
        let reopened = TimePollCreationStore(session: session)
        let pending = reopened.pending(session: session)
        #expect(pending.map(\.request) == [other, original])
        let selected = try #require(pending.last)
        #expect(selected.deadline == deadline && selected.request.timeZone == "America/New_York")
        let later = deadline.addingTimeInterval(3600)
        await api.respond(201)
        let result = await reopened.submit(selected.request, shown: .retry, deadline: selected.deadline, session: session, at: later)
        #expect(result != nil && reopened.pending(session: session).map(\.request) == [other])
        let bodies = await api.bodies
        try #require(bodies.count == 3)
        let restored = try JSONSerialization.jsonObject(with: bodies[2]) as! [String: Any]
        #expect(restored["dates"] as? [String] == ["2030-10-16"])
        #expect(restored["chooseActivityTogether"] as? Bool == true)
        #expect(restored["timeZone"] as? String == "America/New_York")
        #expect(await api.replayHeaders == [nil, nil, "true"])
        #expect(first.pending(session: creationSession(PollCreationTransport())).isEmpty)
        session.installUITestingSession()
        #expect(first.pending(session: session).isEmpty)
        #expect(TimePollCreationStore(session: session).pending(session: session).isEmpty)
    }

    @Test("Only a pending receipt can be read after the survey closes, never a fresh creation")
    @MainActor
    func creationSurveyDeadline() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let store = TimePollCreationStore(session: session)
        let request = creationRequest()
        let end = Date()
        #expect(await store.submit(request, shown: .fresh, deadline: end, session: session, at: end) == nil)
        #expect(await api.keys.isEmpty)
        #expect(await store.submit(request, shown: .fresh, deadline: end, session: session, at: end.addingTimeInterval(-1)) == nil)
        await api.respond(201)
        #expect(await store.submit(request, shown: .retry, deadline: end, session: session, at: end) != nil)
        let keys = await api.keys
        #expect(keys.count == 2 && Set(keys).count == 1)
    }

    @Test("Expired recovery requires a second approval bound to the same login, form and prior receipt")
    @MainActor
    func creationExpiredConfirmation() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let store = TimePollCreationStore(session: session)
        let a = creationRequest(), b = creationRequest("Lunch")
        let start = Date(), expiry = start.addingTimeInterval(86_400)
        for request in [a, b] {
            #expect(await store.submit(request, shown: .fresh, deadline: .distantFuture, session: session, at: start) == nil)
        }
        #expect(store.step(for: a, at: expiry.addingTimeInterval(-1)) == .retry)
        #expect(store.step(for: a, at: expiry) == .expired)
        let approval = try #require(store.expiredConfirmation(for: a, session: session, at: expiry))
        #expect(await store.submit(a, shown: .expired, deadline: .distantFuture, session: session, at: expiry) == nil)
        #expect(await store.submit(b, shown: .expired, deadline: .distantFuture, session: session, confirmation: approval, at: expiry) == nil)
        #expect(await store.submit(a, shown: .expired, deadline: expiry, session: session, confirmation: approval, at: expiry) == nil)
        #expect(await api.keys.count == 2)
        #expect(await store.submit(a, shown: .expired, deadline: .distantFuture, session: session, confirmation: approval, at: expiry) == nil)
        let later = expiry.addingTimeInterval(86_400)
        #expect(await store.submit(a, shown: .expired, deadline: .distantFuture, session: session, confirmation: approval, at: later) == nil)
        let stale = try #require(store.expiredConfirmation(for: a, session: session, at: later))
        session.installUITestingSession()
        let reopened = TimePollCreationStore(session: session)
        #expect(reopened.step(for: a, at: later) == .fresh && reopened.step(for: b, at: later) == .fresh)
        #expect(await store.submit(a, shown: .expired, deadline: .distantFuture, session: session, confirmation: stale, at: later) == nil)
        let keys = await api.keys
        #expect(keys.count == 3 && Set(keys).count == 3)
    }

    @Test("Double taps across sheets cannot duplicate a creation or open an old receipt after login replacement")
    @MainActor
    func creationDoubleTapAndLogin() async throws {
        let api = PollCreationTransport()
        let session = creationSession(api)
        let first = TimePollCreationStore(session: session), second = TimePollCreationStore(session: session)
        let request = creationRequest()
        await api.respond(201, hold: true)
        let pending = Task { await first.submit(request, shown: .fresh, deadline: .distantFuture, session: session) }
        try await api.waitForHold()
        #expect(first.creating)
        #expect(await first.submit(request, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        #expect(await second.submit(request, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        session.installUITestingSession()
        #expect(await second.submit(request, shown: .fresh, deadline: .distantFuture, session: session) == nil)
        await api.release()
        #expect(await pending.value == nil)
        #expect(!first.completed && !first.creating)
        #expect(await api.keys.count == 1)
    }

    @Test("Creation hands its unsubmitted availability to the existing durable draft")
    @MainActor
    func creationAvailabilityDraft() async throws {
        let name = "creation-availability-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let transport = PollSaveTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let created = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: defaults)
        created.setAvailabilityDraft([2, 3], session: session)
        let reopened = TimePollStore(token: "poll", draftDefaults: defaults)
        await reopened.load(session: session)
        #expect(reopened.selected == [2, 3] && reopened.restoredDraft && reopened.hasChanges)
        #expect(reopened.poll?.didRespond == false)
        #expect(await transport.writes.isEmpty)
    }

    @Test("Organizer invitation does not submit or discard an availability draft")
    @MainActor
    func invitationWithDraft() async throws {
        let transport = PollRefreshRaceTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [2, 3]; store.displayName = "Local nickname"
        #expect(store.canMutate)
        await store.mutate("invitations", body: SendPollInvitationsRequest(start: "2030-10-16T07:00:00Z", end: "2030-10-16T08:00:00Z", attendeeIds: [], version: 0, linkParticipantCount: 2), session: session)
        #expect(store.poll?.planningPhase == "INVITING")
        #expect(store.selected == [2, 3] && store.displayName == "Local nickname" && store.hasChanges)
        #expect(await transport.writes.isEmpty)
    }

    @Test("Invitation failure and duplicate taps keep private availability for explicit retry")
    @MainActor
    func invitationFailureAndDuplicateGuard() async throws {
        let transport = PollInvitationTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport),
                                   credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        store.selected = [4, 5]; store.displayName = "Private availability"
        let request = SendPollInvitationsRequest(start: "2030-10-16T07:00:00Z", end: "2030-10-16T08:00:00Z",
                                                 attendeeIds: ["friend"], version: 0)
        let sending = Task { await store.mutate("invitations", body: request, session: session) }
        await transport.waitUntilFirstStarted()
        #expect(store.acting && !store.canMutate)
        await store.mutate("invitations", body: request, session: session)
        #expect(await transport.paths.count == 1)
        await transport.finishFirst(); await sending.value
        #expect(store.error != nil && store.canMutate)
        #expect(store.poll?.planningPhase == "COLLECTING")
        #expect(store.selected == [4, 5] && store.displayName == "Private availability" && store.hasChanges)
        await store.mutate("invitations", body: request, session: session)
        #expect(store.error == nil && store.poll?.planningPhase == "INVITING")
        #expect(store.selected == [4, 5] && store.displayName == "Private availability" && store.hasChanges)
        #expect(await transport.paths == ["/api/v1/time-polls/poll/invitations", "/api/v1/time-polls/poll/invitations"])
    }

    @Test("Dirty availability keeps refreshing peers and formal invitation phases")
    @MainActor
    func refreshWithDraft() async throws {
        for phase in ["COLLECTING", "INVITING"] {
            let transport = PollRefreshRaceTransport(initialPhase: phase, includePeer: true)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
            store.selected = [2, 3]; store.displayName = "Draft name"
            let refresh = Task { await store.load(session: session) }
            await transport.waitForRefresh(); await transport.releaseRefresh(); _ = await refresh.value
            #expect(store.selected == [2, 3] && store.displayName == "Draft name" && store.hasChanges)
            #expect(store.poll?.participants.first?.displayName == "Friend")
            #expect(store.poll?.planningPhase == phase)
            if phase == "INVITING" { #expect(store.canMutate) }
            #expect(await transport.writes.isEmpty)
        }
    }

    @Test("A delayed refresh cannot undo an acknowledged save or report an old refresh error")
    @MainActor
    func refreshAfterSave() async throws {
        for status in [200, 503] {
            let transport = PollRefreshRaceTransport(refreshStatus: status)
            let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
            session.installUITestingSession()
            let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
            let refresh = Task { await store.load(session: session) }
            await transport.waitForRefresh()
            store.selected = [2, 3]; await store.submit(session: session)
            while store.saving { await Task.yield() }
            await transport.releaseRefresh(); _ = await refresh.value
            #expect(store.selected == [2, 3] && store.poll?.mySlotIds == [2, 3])
            #expect(store.saved && store.error == nil)
            store.selected.insert(4); await store.submit(session: session)
            while store.saving { await Task.yield() }
            #expect(await transport.writes == [[2, 3], [2, 3, 4]])
        }
    }

    @Test("A refresh started before cancellation cannot restore the confirmed state")
    @MainActor
    func refreshAfterMutation() async throws {
        let transport = PollRefreshRaceTransport(initialPhase: "CONFIRMED")
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", draftDefaults: nil)
        let refresh = Task { await store.load(session: session) }
        await transport.waitForRefresh()
        await store.mutate("cancel", body: CancelPollPlanRequest(version: 1), session: session)
        await transport.releaseRefresh(); _ = await refresh.value
        #expect(store.poll?.planningPhase == "CANCELLED" && store.error == nil)
    }

    @Test("A refresh already in flight cannot replace a nickname being edited")
    @MainActor
    func refreshDuringNameEdit() async throws {
        let transport = PollRefreshRaceTransport()
        let session = SessionStore(apiClient: APIClient(environment: .developmentFallback, transport: transport), credentialStore: EphemeralCredentialStore(), device: .current)
        session.installUITestingSession()
        let store = TimePollStore(token: "poll", poll: try collectingPoll(), draftDefaults: nil)
        let refresh = Task { await store.load(session: session) }
        await transport.waitForRefresh()
        store.displayName = "New nickname"
        await transport.releaseRefresh(); _ = await refresh.value
        #expect(store.displayName == "New nickname")
    }
}

private actor PollRefreshRaceTransport: APITransport {
    private var gate: CheckedContinuation<Void, Never>?
    private var started: CheckedContinuation<Void, Never>?
    private var refreshing = false
    private let refreshStatus: Int
    private let initialPhase: String
    private let includePeer: Bool
    private(set) var writes: [[Int]] = []
    init(refreshStatus: Int = 200, initialPhase: String = "COLLECTING", includePeer: Bool = false) {
        self.refreshStatus = refreshStatus; self.initialPhase = initialPhase; self.includePeer = includePeer
    }
    func waitForRefresh() async {
        if !refreshing { await withCheckedContinuation { started = $0 } }
    }
    func releaseRefresh() { gate?.resume(); gate = nil }
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        var slots = [Int](), phase = initialPhase, status = 200
        if request.httpMethod == "GET" {
            refreshing = true
            await withCheckedContinuation { gate = $0; started?.resume(); started = nil }
            status = refreshStatus
        } else if request.url!.path.hasSuffix("/cancel") { phase = "CANCELLED" }
        else if request.url!.path.hasSuffix("/invitations") { phase = "INVITING" }
        else {
            let body = try JSONDecoder().decode(SaveTimePollRequest.self, from: request.httpBody!)
            slots = body.slotIds; writes.append(slots)
        }
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["mySlotIds"] = slots; object["didRespond"] = true; object["phase"] = phase
        if includePeer { object["participants"] = [["id": "friend", "displayName": "Friend", "slotIds": [0, 1], "isMe": false]] }
        // Use APIClient's wire date representation, not JSONEncoder's default numeric dates.
        object["updatedAt"] = "2030-10-16T07:00:00Z"
        let data = status == 200 ? try JSONSerialization.data(withJSONObject: ["data": object])
            : Data(#"{"error":{"code":"UNAVAILABLE","message":"Old refresh failed","retryable":true}}"#.utf8)
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

private func collectingPollData() -> Data {
    let start = ISO8601DateFormatter().date(from: "2030-10-16T07:00:00Z")!
    let formatter = ISO8601DateFormatter()
    var slots = [[String: Any]]()
    for id in 0..<12 {
        let from = formatter.string(from: start.addingTimeInterval(Double(id * 900)))
        let until = formatter.string(from: start.addingTimeInterval(Double((id + 1) * 900)))
        slots.append(["id": id, "date": "2030-10-16", "row": String(id), "label": String(id), "start": from, "end": until])
    }
    return try! JSONSerialization.data(withJSONObject: [
        "token": "poll", "title": "Dinner", "timeZone": "Europe/Berlin", "dates": ["2030-10-16"], "startMinute": 540, "endMinute": 720,
        "slots": slots, "participants": [], "mySlotIds": [], "myDisplayName": "Ming", "didRespond": false, "isOwner": true,
        "updatedAt": "2030-10-16T07:00:00Z", "shareUrl": "https://www.sideseat.de/time-polls/poll",
        "summary": ["counts": [], "participantCount": 0, "maximum": 0, "common": false, "windows": []],
    ])
}

private func collectingPoll() throws -> NativeTimePoll {
    let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(NativeTimePoll.self, from: collectingPollData())
}

private func invitationPoll(responses: [[String: Any]], candidates: [[String: Any]]) throws -> NativeTimePoll {
    var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
    object["participants"] = responses; object["invitees"] = candidates
    let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: object))
}

private func replyPoll(owner: Bool = false, phase: String = "INVITING", version: Int? = 7, token: String = "poll",
                       chosenStart: String = "2099-10-16T07:00:00Z",
                       status: String = "ACCEPTED", revision: String? = "2030-10-12T12:30:00.000Z") throws -> NativeTimePoll {
    var poll = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
    poll["token"] = token
    poll["phase"] = phase
    poll["invitationVersion"] = version
    poll["isOwner"] = owner
    poll["linkJoinOpen"] = true
    poll["chosenStart"] = chosenStart
    poll["chosenEnd"] = "2099-10-16T08:00:00Z"
    poll["myReplyRevision"] = revision
    poll["invitations"] = [["id": "viewer", "displayName": "Ming", "isMe": true,
                            "selected": status != "DECLINED", "status": status]]
    let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(NativeTimePoll.self, from: JSONSerialization.data(withJSONObject: poll))
}

private func contactReceipt(_ peers: [String], version: Int = 0, owner: Bool = true, token: String = "poll") throws -> Data {
    var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
    object["isOwner"] = owner
    object["token"] = token
    object["sharedWithUserIds"] = peers
    object["invitationVersion"] = version
    object["updatedAt"] = "2030-10-16T08:00:00Z"
    if version > 0 {
        object["phase"] = "INVITING"
        object["chosenStart"] = "2099-10-16T07:00:00Z"
        object["chosenEnd"] = "2099-10-16T08:00:00Z"
    }
    return try JSONSerialization.data(withJSONObject: ["poll": object])
}

private actor PollCreationTransport: APITransport {
    private var replies: [(status: Int, body: String?, hold: Bool)] = []
    private var held: CheckedContinuation<Void, Never>?
    private(set) var keys: [String] = []
    private(set) var bodies: [Data] = []
    private(set) var replayHeaders: [String?] = []
    private(set) var refreshHeaders: [String?] = []

    func respond(_ status: Int, body: String? = nil, hold: Bool = false) { replies.append((status, body, hold)) }
    func release() { held?.resume(); held = nil }
    func waitForHold() async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while held == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url, request.httpMethod == "POST" else { throw URLError(.unsupportedURL) }
        let header = request.value(forHTTPHeaderField: "Idempotency-Replay-Only")
        if url.path == "/api/v1/auth/refresh" {
            refreshHeaders.append(header)
        } else {
            guard url.path == "/api/v1/time-polls",
                  let key = request.value(forHTTPHeaderField: "Idempotency-Key"), let body = request.httpBody
            else { throw URLError(.unsupportedURL) }
            keys.append(key); bodies.append(body); replayHeaders.append(header)
        }
        guard !replies.isEmpty else { throw URLError(.networkConnectionLost) }
        let (status, payload, hold) = replies.removeFirst()
        if hold {
            await withCheckedContinuation { held = $0 }
        }
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["title"] = "Updated dinner"; object["phase"] = "CONFIRMED"
        object["chosenStart"] = "2099-10-16T07:00:00Z"; object["chosenEnd"] = "2099-10-16T08:00:00Z"
        let data: Data
        if let payload { data = Data(payload.utf8) }
        else if status == 201 { data = try JSONSerialization.data(withJSONObject: ["data": object]) }
        else if status == 200 {
            data = Data(#"{"data":{"user":{"id":"ui-test-user","username":"test_001","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"synthetic-access","accessExpiresIn":900,"refreshToken":"synthetic-refresh","refreshExpiresAt":"2099-10-17T00:00:00Z"}}}"#.utf8)
        } else {
            data = Data(#"{"error":{"code":"NOT_FOUND","message":"Plan unavailable","retryable":false}}"#.utf8)
        }
        return (data, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

private actor PollContactTransport: APITransport {
    private var next: Data?
    private var nextStatus = 200
    private var holdNext = false
    private var held: CheckedContinuation<Void, Never>?
    private(set) var keys: [String] = []
    private(set) var targets: [[String]] = []
    private(set) var versions: [Int] = []
    private(set) var postedBodies: [Data] = []

    func respond(_ body: Data, hold: Bool = false) { next = body; holdNext = hold; nextStatus = 200 }
    func refuse(_ status: Int, hold: Bool = false) {
        next = Data(#"{"error":{"code":"UNAVAILABLE","message":"Plan unavailable","retryable":false}}"#.utf8)
        nextStatus = status
        holdNext = hold
    }
    func release() { held?.resume(); held = nil }
    func waitForHold() async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while held == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        if request.httpMethod == "POST" {
            guard url.path == "/api/v1/time-polls/poll/contacts",
                  let key = request.value(forHTTPHeaderField: "Idempotency-Key"),
                  let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any],
                  let ids = body["connectionIds"] as? [String], let version = body["version"] as? Int else {
                throw URLError(.unsupportedURL)
            }
            keys.append(key); targets.append(ids); versions.append(version)
            postedBodies.append(request.httpBody ?? Data())
        }
        guard let data = next else { throw URLError(.networkConnectionLost) }
        let status = nextStatus
        next = nil
        if holdNext {
            holdNext = false
            await withCheckedContinuation { held = $0 }
        }
        let envelope = Data(("{\"data\":" + String(decoding: data, as: UTF8.self) + "}").utf8)
        return (status == 200 ? envelope : data, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

private actor PollReplyConflictTransport: APITransport {
    private(set) var methods: [String] = []
    private(set) var sent = Data()
    private(set) var writePath: String?
    private let ownerRefreshPhase: String?
    init(ownerRefreshPhase: String? = nil) { self.ownerRefreshPhase = ownerRefreshPhase }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        methods.append(request.httpMethod ?? "")
        if request.httpMethod != "GET" {
            sent = request.httpBody ?? Data()
            writePath = request.url?.path
            if ownerRefreshPhase == "CANCELLED" { throw URLError(.networkConnectionLost) }
            return (Data(#"{"error":{"code":"STATE_CONFLICT","message":"Reply changed","retryable":false}}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        }
        var poll = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        poll["phase"] = ownerRefreshPhase ?? "INVITING"; poll["invitationVersion"] = 7; poll["isOwner"] = ownerRefreshPhase != nil
        poll["linkJoinOpen"] = true
        poll["chosenStart"] = "2099-10-16T07:00:00Z"; poll["chosenEnd"] = "2099-10-16T08:00:00Z"
        poll["myReplyRevision"] = "2030-10-12T12:30:00.001Z"
        poll["invitations"] = [["id": "viewer", "displayName": "Ming", "isMe": true, "selected": false, "status": "DECLINED"]]
        return (try JSONSerialization.data(withJSONObject: ["data": poll]),
                HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

private actor PollInvitationTransport: APITransport {
    private(set) var paths: [String] = []
    private var started: CheckedContinuation<Void, Never>?
    private var pending: CheckedContinuation<Void, Never>?
    func waitUntilFirstStarted() async {
        if paths.isEmpty { await withCheckedContinuation { started = $0 } }
    }
    func finishFirst() { pending?.resume(); pending = nil }
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        paths.append(request.url!.path)
        if paths.count == 1 {
            await withCheckedContinuation { continuation in
                pending = continuation; started?.resume(); started = nil
            }
            return (Data(#"{"error":{"code":"UNAVAILABLE","message":"Invitation failed","retryable":false}}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!)
        }
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["phase"] = "INVITING"; object["invitationVersion"] = 1
        let data = try JSONSerialization.data(withJSONObject: ["data": object])
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

private actor PollSaveTransport: APITransport {
    private(set) var detailWrites = 0
    private(set) var pollReads = 0
    private(set) var writes: [[Int]] = []
    private var firstStarted: CheckedContinuation<Void, Never>?
    private var firstPending: CheckedContinuation<Void, Never>?
    private let firstStatus: Int
    private(set) var refreshCount = 0
    private let readStatus: Int
    private var acknowledged: [Int]?
    private var acknowledgedName = "Ming"
    private let loseFirstReceipt: Bool
    init(firstStatus: Int = 200, initialSlots: [Int]? = nil, readStatus: Int = 200, loseFirstReceipt: Bool = false) {
        self.firstStatus = firstStatus
        acknowledged = initialSlots
        self.readStatus = readStatus
        self.loseFirstReceipt = loseFirstReceipt
    }
    func rename(_ name: String) { acknowledgedName = name }
    private func response(_ request: URLRequest) throws -> (Data, URLResponse) {
        var object = try JSONSerialization.jsonObject(with: collectingPollData()) as! [String: Any]
        object["mySlotIds"] = acknowledged ?? []; object["myDisplayName"] = acknowledgedName; object["didRespond"] = acknowledged != nil
        return (try JSONSerialization.data(withJSONObject: ["data": object]), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func waitUntilFirstStarted() async {
        if writes.isEmpty { await withCheckedContinuation { firstStarted = $0 } }
    }
    func finishFirst() { firstPending?.resume(); firstPending = nil }
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if request.url?.path == "/api/v1/auth/login" || request.url?.path == "/api/v1/auth/refresh" {
            if request.url?.path == "/api/v1/auth/refresh" { refreshCount += 1 }
            let body = #"{"data":{"user":{"id":"other-user","username":"other","nickname":"Other","gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"other-access","accessExpiresIn":900,"refreshToken":"other-refresh","refreshExpiresAt":"2026-10-17T00:00:00Z"}}}"#
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        if request.httpMethod == "PATCH", request.url?.lastPathComponent == "details" {
            detailWrites += 1
            if detailWrites == 1 { throw URLError(.timedOut) }
            return try response(request)
        }
        if request.httpMethod == "GET" {
            pollReads += 1
            if readStatus != 200 {
                return (Data(#"{"error":{"code":"UNAVAILABLE","message":"Refresh failed","retryable":false}}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: readStatus, httpVersion: nil, headerFields: nil)!)
            }
            return try response(request)
        }
        let input = try JSONDecoder().decode(SaveTimePollRequest.self, from: request.httpBody!)
        writes.append(input.slotIds)
        if writes.count == 1 {
            await withCheckedContinuation { continuation in
                firstPending = continuation; firstStarted?.resume(); firstStarted = nil
            }
            if firstStatus != 200 {
                let body = #"{"error":{"code":"UNAVAILABLE","message":"Save failed","retryable":false}}"#
                return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: firstStatus, httpVersion: nil, headerFields: nil)!)
            }
        }
        if input.preserveDisplayName != true || acknowledged == nil { acknowledgedName = input.displayName }
        acknowledged = input.slotIds
        if loseFirstReceipt && writes.count == 1 { throw URLError(.networkConnectionLost) }
        return try response(request)
    }
}
