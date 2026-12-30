import CoreGraphics
import Foundation
import Observation
import Testing
import UIKit
@testable import SideSeat

@Test("Greeting display and submit use the same trimmed UTF-16 limit")
func greetingLengthMatchesServer() {
    let emoji = String(repeating: "🙂", count: 250)
    let boundary = GreetingText(" \n" + emoji + " ")
    #expect(boundary.value == emoji)
    #expect(boundary.length == 500)
    #expect(boundary.canSubmit)
    #expect(!GreetingText(emoji + "a").canSubmit)
    #expect(!GreetingText("   \n").canSubmit)
    #expect(GreetingText("👩‍🎓").length == 5)
}

@Suite("Meet Again private state")
struct MeetAgainPrivateStateTests {
    private func plan(available: Bool? = true) -> NativePlanRequest {
        NativePlanRequest(
            id: "local-plan", connectionId: "local-connection", status: "ACCEPTED",
            planType: "CUSTOM", title: "Coffee", location: nil, message: nil,
            startTime: "2026-01-01T10:00:00Z", endTime: "2026-01-01T11:00:00Z",
            proposer: NativePlanAuthor(id: "a", username: "a", nickname: nil, avatarUrl: nil),
            receiver: NativePlanAuthor(id: "b", username: "b", nickname: nil, avatarUrl: nil),
            counterOfId: nil, availabilityShareId: nil, scheduleShareLinkId: nil,
            meetAgainAvailable: available,
            createdAt: "2026-01-01T09:00:00Z", updatedAt: "2026-01-01T09:00:00Z"
        )
    }

    @Test("Search finds both plan titles and drops deleted content")
    func visiblePlanTitles() {
        let author = NativeChatAuthor(id: "p", username: "peer", nickname: "Peer", avatarUrl: nil)
        for type in ["PLAN_REQUEST_CARD", "PLAN_CONFIRMED_CARD"] {
            func card(deleted: Bool) -> ChatThreadSearchRow {
                ChatThreadSearchRow.from(NativeDirectMessage(
                    id: "m", connectionId: "c", sender: author, type: type, body: "old note",
                    createdAt: "2026-07-17T12:00:00Z", planRequest: plan(),
                    deletedAt: deleted ? "2026-07-17T12:05:00Z" : nil
                ))
            }
            #expect(card(deleted: false).matches(query: "coffee"))
            #expect(card(deleted: false).preview.contains("Coffee"))
            #expect(!card(deleted: true).matches(query: "coffee"))
            #expect(!card(deleted: true).matches(query: "old note"))
        }
    }

    @Test("Only the viewer's own occurred answer opens the private prompt")
    func ownOutcomeAndPermission() {
        let original = plan()
        #expect(!original.showsMeetAgain)
        let occurred = original.replacingViewerOutcome(with: "OCCURRED")
        #expect(occurred.showsMeetAgain)
        let permission = occurred.replacingViewerMeetAgain(with: "YES")
        #expect(permission.viewerOutcome == "OCCURRED")
        #expect(permission.viewerMeetAgain == "YES")
        let withdrawn = permission.replacingViewerMeetAgain(with: "WITHDRAWN")
        #expect(withdrawn.viewerOutcome == "OCCURRED")
        let corrected = permission.replacingViewerOutcome(with: "DID_NOT_OCCUR")
        #expect(!corrected.showsMeetAgain)
        #expect(corrected.viewerMeetAgain == "WITHDRAWN")
    }

    @Test("Older servers hide the feature; existing permission remains withdrawable during a kill switch")
    func rollingClientAndKillSwitch() throws {
        let old = plan(available: nil).replacingViewerOutcome(with: "OCCURRED")
        #expect(!old.showsMeetAgain)
        let disabled = plan(available: false).replacingViewerOutcome(with: "OCCURRED")
        #expect(!disabled.showsMeetAgain)
        #expect(disabled.replacingViewerMeetAgain(with: "YES").showsMeetAgain)
        let data = try JSONEncoder().encode(old)
        let decoded = try JSONDecoder().decode(NativePlanRequest.self, from: data)
        #expect(decoded.viewerMeetAgain == nil)
        #expect(decoded.meetAgainAvailable == nil)
    }
}

@Suite("Inbox previews")
struct InboxPreviewTests {
    @Test("Plan previews retain the plan title")
    func planPreviewTitle() {
        let peer = NativeChatAuthor(id: "peer", username: "peer", nickname: "Peer", avatarUrl: nil)
        let row = NativeInboxConversation(
            kind: .direct,
            id: "connection",
            displayName: "Peer",
            avatarUrl: nil,
            participantAvatars: [],
            unreadCount: 1,
            pinned: false,
            lastActivityAt: "2026-08-10T12:00:00Z",
            peer: peer,
            isSelfNotes: false,
            course: nil,
            group: nil,
            lastMessage: NativeInboxLastMessage(
                id: "plan-message",
                sender: peer,
                type: "PLAN_REQUEST_CARD",
                body: "Coffee after class",
                imageUrl: nil,
                deletedAt: nil,
                createdAt: "2026-08-10T12:00:00Z"
            )
        )

        #expect(row.previewText.contains("Coffee after class"))
    }
}

@Suite("Chat initial viewport")
struct ChatInitialViewportPolicyTests {
    @Test("Reveals a bottom-anchored cache immediately and waits when no cache exists")
    func cacheAwareReveal() {
        #expect(!ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: true,
            hasCompletedInitialLoad: false,
            hasCachedSnapshot: false,
            isVisible: false
        ))
        #expect(ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: true,
            hasCompletedInitialLoad: false,
            hasCachedSnapshot: true,
            isVisible: false
        ))
        #expect(ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: true,
            hasCompletedInitialLoad: true,
            hasCachedSnapshot: false,
            isVisible: false
        ))
        #expect(!ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: true,
            hasCompletedInitialLoad: true,
            hasCachedSnapshot: true,
            isVisible: true
        ))
        #expect(!ChatInitialViewportPolicy.canReveal(
            hasPreparedViewport: true,
            hasCompletedInitialLoad: true,
            hasCachedSnapshot: false,
            isVisible: false,
            hasPositionedInitialTarget: false
        ))
    }
}

@Suite("Direct chat plan focus")
struct DirectChatPlanFocusTests {
    @Test("Uses the newest message card matching the requested plan")
    func newestMatchingCard() {
        let sender = NativeChatAuthor(
            id: "peer",
            username: "peer",
            nickname: "Peer",
            avatarUrl: nil
        )
        let messages = [
            NativeDirectMessage(
                id: "plan-request",
                connectionId: "connection",
                sender: sender,
                type: "PLAN_REQUEST_CARD",
                body: nil,
                createdAt: "2026-08-20T10:00:00.000Z",
                planRequestId: "plan-1"
            ),
            NativeDirectMessage(
                id: "unrelated",
                connectionId: "connection",
                sender: sender,
                type: "TEXT",
                body: "Later message",
                createdAt: "2026-08-20T10:01:00.000Z"
            ),
            NativeDirectMessage(
                id: "plan-confirmed",
                connectionId: "connection",
                sender: sender,
                type: "PLAN_CONFIRMED_CARD",
                body: nil,
                createdAt: "2026-08-20T10:02:00.000Z",
                planRequestId: "plan-1"
            ),
            NativeDirectMessage(
                id: "action-context",
                connectionId: "connection",
                sender: sender,
                type: "ACTION_INTEREST_CARD",
                body: nil,
                createdAt: "2026-08-20T10:03:00.000Z",
                actionInterestId: "interest-1"
            ),
        ]

        #expect(
            DirectChatStore.messageID(forPlanID: "plan-1", in: messages)
                == "plan-confirmed"
        )
        #expect(DirectChatStore.messageID(forPlanID: "missing", in: messages) == nil)
        #expect(
            DirectChatStore.messageID(forActionInterestID: "interest-1", in: messages)
                == "action-context"
        )
    }
}

@Suite("Action context message attribution")
struct ActionContextMessageAttributionTests {
    @Test("All direct message request types encode the exact Action Context")
    func requestEncoding() throws {
        func encodedContextID<Request: Encodable>(_ request: Request) throws -> String? {
            let data = try JSONEncoder().encode(request)
            let object = try #require(
                JSONSerialization.jsonObject(with: data) as? [String: Any]
            )
            return object["actionContextId"] as? String
        }

        #expect(try encodedContextID(
            NativeDirectTextMessageRequest(
                body: "Hello",
                actionContextId: "context-1"
            )
        ) == "context-1")
        #expect(try encodedContextID(
            NativeDirectImageMessageRequest(
                imageUrl: "https://example.com/photo.jpg",
                actionContextId: "context-1"
            )
        ) == "context-1")
        #expect(try encodedContextID(
            NativeDirectLocationMessageRequest(
                locationLat: 48.137,
                locationLng: 11.575,
                actionContextId: "context-1"
            )
        ) == "context-1")
    }

    @Test("Plan and message focus retain their source Action Context")
    func focusResolution() {
        let sender = NativeChatAuthor(
            id: "peer",
            username: "peer",
            nickname: "Peer",
            avatarUrl: nil
        )
        let messages = [
            NativeDirectMessage(
                id: "source",
                connectionId: "connection",
                sender: sender,
                type: "ACTION_INTEREST_CARD",
                body: nil,
                createdAt: "2026-08-20T10:00:00.000Z",
                actionInterestId: "interest-1",
                actionContextId: "context-1"
            ),
            NativeDirectMessage(
                id: "plan",
                connectionId: "connection",
                sender: sender,
                type: "PLAN_REQUEST_CARD",
                body: nil,
                createdAt: "2026-08-20T10:01:00.000Z",
                planRequestId: "revision-1",
                actionContextId: "context-1"
            ),
            NativeDirectMessage(
                id: "reply",
                connectionId: "connection",
                sender: sender,
                type: "TEXT",
                body: "Works for me",
                createdAt: "2026-08-20T10:02:00.000Z",
                actionContextId: "context-1"
            ),
            NativeDirectMessage(
                id: "plan-latest",
                connectionId: "connection",
                sender: sender,
                type: "PLAN_CONFIRMED_CARD",
                body: nil,
                createdAt: "2026-08-20T10:03:00.000Z",
                planRequestId: "revision-1",
                actionContextId: "context-1"
            ),
            NativeDirectMessage(
                id: "commitment-latest",
                connectionId: "connection",
                sender: sender,
                type: "PLAN_REQUEST_CARD",
                body: nil,
                createdAt: "2026-08-20T10:04:00.000Z",
                planRequestId: "revision-2",
                planRequest: NativePlanRequest(
                    id: "revision-2",
                    connectionId: "connection",
                    commitmentId: "commitment-1",
                    originContextId: "context-1",
                    status: "PENDING",
                    planType: "STUDY",
                    title: "Review",
                    location: nil,
                    message: nil,
                    startTime: "2026-08-21T10:00:00.000Z",
                    endTime: "2026-08-21T11:00:00.000Z",
                    proposer: NativePlanAuthor(id: "peer", username: "peer", nickname: nil, avatarUrl: nil),
                    receiver: NativePlanAuthor(id: "viewer", username: "viewer", nickname: nil, avatarUrl: nil),
                    counterOfId: nil,
                    availabilityShareId: nil,
                    scheduleShareLinkId: nil,
                    createdAt: "2026-08-20T10:04:00.000Z",
                    updatedAt: "2026-08-20T10:04:00.000Z"
                ),
                actionContextId: "context-1"
            ),
        ]

        #expect(DirectChatStore.actionContextID(
            for: .actionContext(id: "context-1"),
            in: messages
        ) == "context-1")
        #expect(DirectChatStore.actionContextID(
            for: .actionInterest(id: "interest-1"),
            in: messages
        ) == "context-1")
        #expect(DirectChatStore.actionContextID(
            for: .plan(commitmentID: "commitment-1", revisionID: "revision-1"),
            in: messages
        ) == "context-1")
        #expect(DirectChatStore.actionContextID(
            for: .message(id: "reply"),
            in: messages
        ) == "context-1")
        #expect(DirectChatStore.messageID(
            forPlanCommitmentID: "commitment-1",
            revisionID: "revision-1",
            in: messages
        ) == "plan-latest")
        #expect(DirectChatStore.messageID(forPlanID: "revision-1", in: messages) == "plan-latest")
        #expect(DirectChatStore.messageID(
            forPlanCommitmentID: "commitment-1",
            revisionID: nil,
            in: messages
        ) == "commitment-latest")
        #expect(
            DirectChatStore.presentationMessages(from: messages)
                .filter { $0.planRequestId == "revision-1" }
                .map(\.id) == ["plan-latest"]
        )
    }
}

@Suite("Flexible intention timing")
struct FlexibleIntentTimingTests {
    @Test("Publishing and resuming encode explicit automatic matching; legacy requests omit it")
    func publicationConsent() throws {
        var input = NativeWeeklyIntentCreateRequest(topic: .coffee, activityText: "Coffee", sportTag: nil,
            sportOtherNote: nil, togetherMode: .sameActivity, studyGoal: nil, courseId: nil,
            timeWindows: [], timeZone: "Europe/Berlin", note: nil, timePreference: NativeIntentTimePreference(kind: "UNDECIDED"))
        let legacy = try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as! [String: Any]
        #expect(legacy["automaticMatching"] == nil)
        input.automaticMatching = true
        let published = try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as! [String: Any]
        #expect(published["automaticMatching"] as? Bool == true)
        let resume = NativeWeeklyIntentStateRequest(action: "RESUME", expectedVersion: 2, automaticMatching: true)
        let resumed = try JSONSerialization.jsonObject(with: JSONEncoder().encode(resume)) as! [String: Any]
        #expect(resumed["automaticMatching"] as? Bool == true)
    }
    @Test("Undecided intentions encode without fake exact windows")
    func encodesUndecided() throws {
        let input = NativeWeeklyIntentCreateRequest(topic: .coffee, activityText: "Coffee", sportTag: nil,
            sportOtherNote: nil, togetherMode: .sameActivity, studyGoal: nil, courseId: nil,
            timeWindows: [], timeZone: "Europe/Berlin", note: nil,
            timePreference: NativeIntentTimePreference(kind: "UNDECIDED"))
        let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any])
        #expect((json["timeWindows"] as? [Any])?.isEmpty == true)
        let timing = try #require(json["timePreference"] as? [String: String])
        #expect(timing == ["kind": "UNDECIDED"])
    }

    @Test("Nullable opportunity timing and unknown score components decode")
    func decodesUndatedOpportunity() throws {
        var json: [String: Any] = ["id": "opportunity", "policyVersion": "MUTUAL_OPPORTUNITY_V1", "state": "NEEDS_DECISION",
            "topic": "COFFEE", "expiresAt": "2026-09-10T10:00:00Z", "version": 1,
            "peer": ["displayName": "Peer", "verifiedStudent": true, "sharedLanguages": ["ENGLISH"]]]
        json["startsAt"] = NSNull()
        json["endsAt"] = NSNull()
        json["timeContext"] = ["kind": "UNDECIDED", "period": "ANY", "timeZone": "Europe/Berlin"]
        json["matchFit"] = ["policyVersion": "ACTIVITY_FIT_V2", "basis": "EXACT_ACTIVITY", "score": 100,
            "activityPoints": 50, "timePoints": NSNull(), "languagePoints": 10, "schoolPoints": 10,
            "overlapMinutes": NSNull(), "viewerActivityText": "Coffee", "peerActivityText": "Coffee"]
        let value = try JSONDecoder().decode(NativeMutualOpportunity.self, from: JSONSerialization.data(withJSONObject: json))
        #expect(value.startDate == nil)
        #expect(value.endDate == nil)
        #expect(value.matchFit?.timePoints == nil)
        #expect(value.matchFit?.overlapMinutes == nil)
        #expect(value.timeContext?.summary == AppLocalization.string("Time to discuss"))
    }

    @Test("Undated chat context requires an explicit time selection before proposing")
    func requiresTimeSelection() {
        let draft = NativePlanDraft(title: "Coffee", startTime: nil, endTime: nil, location: nil,
            planType: "CUSTOM", origin: NativePlanOriginReference(kind: "MUTUAL_OPPORTUNITY", id: "opportunity"))
        #expect(draft.needsTimeSelection)
        #expect(draft.startTime == nil)
        let timed = NativePlanDraft(title: "Coffee", startTime: "2026-09-10T10:00:00Z", endTime: "2026-09-10T11:00:00Z", location: nil,
            planType: "CUSTOM", origin: draft.origin)
        #expect(!timed.needsTimeSelection)
    }
}

@Suite("Action-to-Plan inheritance")
struct ActionToPlanInheritanceTests {
    @Test("Shared visitor timing prefills a proposal, requires confirmation, and expires without inventing a replacement")
    func sharedTimeSuggestion() throws {
        let start = Date().addingTimeInterval(7200).ISO8601Format()
        let end = Date().addingTimeInterval(10800).ISO8601Format()
        let data = Data("""
        {"id":"opportunity","policyVersion":"MUTUAL_OPPORTUNITY_V1","topic":"COFFEE",
         "context":{"version":1,"sourceKind":"MUTUAL_OPPORTUNITY","sourceId":"opportunity","title":"Coffee",
          "startsAt":"\(start)","endsAt":"\(end)","location":null,"planType":"CUSTOM",
          "participantIds":["a","b"],"author":{"id":"a","displayName":"QA"},"course":null,
          "sharedTimeSelection":{"intentVersion":1,"startAt":"\(start)","endAt":"\(end)"}}}
        """.utf8)
        let source = try JSONDecoder().decode(NativeMutualOpportunitySource.self, from: data)
        #expect(source.planDraft.startTime == start)
        #expect(source.planDraft.endTime == end)
        #expect(source.planDraft.needsTimeSelection)
        #expect(!source.planDraft.sharedTimeExpired)
        let expiredData = Data(String(decoding: data, as: UTF8.self).replacingOccurrences(of: start, with: "2020-01-01T12:00:00Z").utf8)
        let expired = try JSONDecoder().decode(NativeMutualOpportunitySource.self, from: expiredData).planDraft
        #expect(expired.startTime == nil)
        #expect(expired.endTime == nil)
        #expect(expired.sharedTimeExpired)
        #expect(expired.needsTimeSelection)
    }

    @Test("Generated opportunity titles localize without changing authored or saved titles")
    func localizesGeneratedOpportunityTitle() throws {
        let data = Data("""
        {
          "id":"opportunity", "policyVersion":"MUTUAL_OPPORTUNITY_V1", "topic":"EXPLORE",
          "context": {
            "version":1, "sourceKind":"MUTUAL_OPPORTUNITY", "sourceId":"opportunity",
            "title":"Explore together", "startsAt":"2026-09-09T10:00:00Z",
            "endsAt":"2026-09-09T10:30:00Z", "location":null, "planType":"CUSTOM",
            "participantIds":["a","b"], "author":{"id":"a","displayName":"QA"}, "course":null,
            "activityText":null, "sportTag":null, "sportOtherNote":null
          }
        }
        """.utf8)
        let source = try JSONDecoder().decode(NativeMutualOpportunitySource.self, from: data)
        #expect(source.context.localizedTitle == AppLocalization.string("Explore together"))
        #expect(source.planDraft.title == source.context.localizedTitle)
        #expect(source.planDraft.origin == NativePlanOriginReference(kind: "MUTUAL_OPPORTUNITY", id: "opportunity"))
        #expect(source.planDraft.startTime == source.context.startsAt)
        #expect(source.planDraft.endTime == source.context.endsAt)
        #expect(source.planDraft.participantIds == ["a", "b"])
        #expect(source.context.title == "Explore together")

        // Exact authored text may coincide with a translation key.
        let authoredData = Data(String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\"activityText\":null", with: "\"activityText\":\"Explore together\"").utf8)
        let authored = try JSONDecoder().decode(NativeMutualOpportunitySource.self, from: authoredData)
        #expect(authored.context.activityText == "Explore together")
        #expect(authored.context.localizedTitle == "Explore together")
        #expect(authored.planDraft.title == "Explore together")

        let buddyData = Data(String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\"sourceKind\":\"MUTUAL_OPPORTUNITY\"", with: "\"sourceKind\":\"BUDDY_POST\"").utf8)
        let buddy = try JSONDecoder().decode(NativeMutualOpportunitySource.self, from: buddyData)
        #expect(buddy.context.localizedTitle == "Explore together")
    }

    @Test("Every generated title has Chinese and German copy, including neutral related titles")
    func generatedOpportunityTitleTranslations() {
        let titles = [
            "Coffee together", "Study together", "Study side by side", "Do sports together",
            "Explore together", "Eat together", "Go to an event together", "Play basketball together",
            "Play badminton together", "Play table tennis together", "Play football together",
            "Play volleyball together", "Play tennis together", "Work out together", "Go running together",
            "Go hiking together", "Go cycling together", "Go swimming together", "Go skiing together",
            "Go climbing together", "Do yoga together", "%@ together",
        ]
        for language in [AppLanguage.simplifiedChinese, .german, .english] {
            let bundle = AppLocalization.localizationBundle(for: language)
            for title in titles {
                let value = bundle.localizedString(forKey: title, value: nil, table: nil)
                #expect(!value.isEmpty)
                if language == .english { #expect(value == title) }
                else { #expect(value != title) }
            }
        }
        #expect(AppLocalization.localizationBundle(for: .simplifiedChinese)
            .localizedString(forKey: "Explore together", value: nil, table: nil) == "一起探索")
    }

    @Test("Plan draft inherits all available action fields and trusted origin reference")
    func inheritsActionContext() {
        let context = NativeActionContext(
            version: 1,
            sourceKind: "COURSE_ACTION",
            sourceId: "post-1",
            title: "Review algorithms",
            startsAt: "2026-09-01T16:00:00.000Z",
            endsAt: "2026-09-01T17:30:00.000Z",
            location: "Main library",
            planType: "STUDY",
            participantIds: ["viewer", "author"],
            author: NativeActionContextAuthor(id: "author", displayName: "Mina"),
            course: NativeActionContextCourse(id: "course-1", code: "IN0001", name: "Algorithms")
        )
        let draft = NativePlanDraft(context: context, interestID: "interest-1")

        #expect(draft.title == context.title)
        #expect(draft.startTime == context.startsAt)
        #expect(draft.endTime == context.endsAt)
        #expect(draft.location == context.location)
        #expect(draft.planType == "STUDY")
        #expect(draft.origin == NativePlanOriginReference(kind: "ACTION_INTEREST", id: "interest-1"))
    }
}

@Suite("Chat composer return key")
struct ChatMessageGroupingTests {
    @Test("Consecutive messages from one sender join within two minutes")
    func continuationWindow() {
        let first = Date(timeIntervalSince1970: 1_000)

        #expect(ChatMessageGrouping.isContinuation(
            previousSenderID: "peer",
            previousDate: first,
            senderID: "peer",
            date: first.addingTimeInterval(90)
        ))
        #expect(!ChatMessageGrouping.isContinuation(
            previousSenderID: "peer",
            previousDate: first,
            senderID: "me",
            date: first.addingTimeInterval(30)
        ))
        #expect(!ChatMessageGrouping.isContinuation(
            previousSenderID: "peer",
            previousDate: first,
            senderID: "peer",
            date: first.addingTimeInterval(121)
        ))
    }

    @Test("Timeline timestamps appear only after meaningful gaps")
    func timestampWindow() {
        let first = Date(timeIntervalSince1970: 10_000)

        #expect(ChatMessageGrouping.shouldShowTimestamp(previousDate: nil, date: first))
        #expect(!ChatMessageGrouping.shouldShowTimestamp(
            previousDate: first,
            date: first.addingTimeInterval(14 * 60)
        ))
        #expect(ChatMessageGrouping.shouldShowTimestamp(
            previousDate: first,
            date: first.addingTimeInterval(15 * 60)
        ))
    }
}

struct ChatComposerReturnKeyTests {
    @Test("Detects Return inserted at the end or cursor position")
    func detectsSingleInsertedReturn() {
        #expect(
            ChatComposerReturnKey.textBeforeInsertedReturn(
                previous: "Meet at six",
                current: "Meet at six\n"
            ) == "Meet at six"
        )
        #expect(
            ChatComposerReturnKey.textBeforeInsertedReturn(
                previous: "Meet six",
                current: "Meet\n six"
            ) == "Meet six"
        )
    }

    @Test("Does not treat IME commits or multiline paste as Return")
    func ignoresNonReturnTextChanges() {
        #expect(
            ChatComposerReturnKey.textBeforeInsertedReturn(
                previous: "ni",
                current: "你"
            ) == nil
        )
        #expect(
            ChatComposerReturnKey.textBeforeInsertedReturn(
                previous: "",
                current: "Line one\nLine two"
            ) == nil
        )
    }
}

@MainActor
@Suite("Chat composer draft")
struct ChatComposerDraftTests {
    @Test("Tracks native text without treating whitespace as sendable")
    func tracksNativeTextState() {
        let draft = ChatComposerDraft()

        draft.updateText("   ")
        #expect(draft.text == "   ")
        #expect(!draft.isEmpty)
        #expect(!draft.canSend)

        draft.updateText("  hello")
        #expect(draft.text == "  hello")
        #expect(draft.canSend)
        #expect(draft.trimmedText == "hello")
    }

    @Test("Clearing resets the native text and presentation state")
    func clearsDraftState() {
        let draft = ChatComposerDraft()
        draft.updateText("连续发送")
        let initialResetVersion = draft.resetVersion

        draft.clear()

        #expect(draft.text.isEmpty)
        #expect(draft.isEmpty)
        #expect(!draft.canSend)
        #expect(draft.resetVersion == initialResetVersion + 1)
    }

    @Test("Continuous typing does not invalidate the SwiftUI presentation state")
    func continuousTypingAvoidsPresentationInvalidation() async {
        let draft = ChatComposerDraft()
        draft.updateText("a")

        await confirmation("No presentation invalidation", expectedCount: 0) { invalidated in
            withObservationTracking {
                _ = draft.isEmpty
                _ = draft.canSend
            } onChange: {
                invalidated()
            }

            draft.updateText("ab")
            draft.updateText("abc")
            await Task.yield()
        }

        #expect(draft.text == "abc")
        #expect(draft.canSend)
    }
}

@MainActor
@Suite("Chat composer handoff")
struct ChatComposerSubmissionTests {
    @Test("Deleting back to the last rendered string sends exactly what the native editor shows")
    func nativeEditReturnsToRenderedValue() async throws {
        let draft = ChatComposerDraft()
        draft.updateText("a")
        let focus = ChatComposerFocusController()
        let view = UITextView()
        focus.attach(view)
        let coordinator = ChatComposerUIKitTextView(
            draft: draft, resetVersion: draft.resetVersion, isBlocked: false,
            accessibilityLabel: "Message", focusController: focus, onHeightChange: { _ in }, onSend: { _ in }
        ).makeCoordinator()
        // All three edits remain sendable, so SwiftUI need not update the coordinator.
        for value in ["ab", "abc", "a"] {
            view.text = value
            coordinator.textViewDidChange(view)
        }
        #expect(draft.text == view.text)
        let submission = draft.submit(using: focus) { body, accepted in
            #expect(body == "a")
            accepted()
        }
        try await #require(submission).value
        #expect(draft.isEmpty)
        #expect(view.text == "")
    }

    @Test("Return keeps the native text and the draft when the reply is refused")
    func refusedReturnPreservesDraft() {
        let draft = ChatComposerDraft()
        let focus = ChatComposerFocusController()
        let view = UITextView()
        focus.attach(view)
        let overLimit = String(repeating: "🙂", count: 250) + "a"
        var refused = false
        let coordinator = ChatComposerUIKitTextView(
            draft: draft, resetVersion: draft.resetVersion, isBlocked: false,
            accessibilityLabel: "Reply", focusController: focus, onHeightChange: { _ in },
            onSend: { refused = GreetingText($0).exceedsLimit }
        ).makeCoordinator()
        view.text = overLimit
        coordinator.textViewDidChange(view)
        let end = NSRange(location: overLimit.utf16.count, length: 0)
        #expect(!coordinator.textView(view, shouldChangeTextIn: end, replacementText: "\n"))
        #expect(refused)
        #expect(view.text == overLimit)
        #expect(draft.text == overLimit)
    }

    @Test("A refused handoff can retry and an old acceptance cannot erase a retyped draft")
    func retryAndRetypedDraft() async throws {
        let draft = ChatComposerDraft()
        let focus = ChatComposerFocusController()
        draft.updateText("First")
        let refused = draft.submit(using: focus) { _, _ in }
        try await #require(refused).value
        #expect(draft.text == "First")
        let retry = draft.submit(using: focus) { body, accepted in
            #expect(body == "First")
            accepted()
        }
        let duplicate = draft.submit(using: focus) { _, _ in Issue.record("Duplicate handoff") }
        #expect(duplicate == nil)
        draft.updateText("Second")
        draft.updateText("First")
        try await #require(retry).value
        #expect(draft.text == "First")
        #expect(draft.resetVersion == 0)
    }

    @Test("An unquoted send never consumes a newly selected reply or the next draft")
    func queuedTextKeepsNewReply() async throws {
        let transport = ChatTestTransport(holdTextSends: true)
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        let nextQuote = try #require(store.messages.first)
        let draft = ChatComposerDraft()
        draft.updateText("First")
        let submission = draft.submit(using: ChatComposerFocusController()) { body, accepted in
            _ = await store.sendText(body, replyTo: nil, useCurrentReply: false, onEnqueued: accepted, using: session)
        }
        store.beginReply(to: nextQuote)
        defer { Task { await transport.releaseTextSends() } }
        for _ in 0..<400 where await transport.pendingTextSendCount < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.pendingTextSendCount == 1)
        #expect(draft.isEmpty)
        #expect(store.replyTarget?.id == nextQuote.id)
        #expect(await transport.lastReplyToId == nil)
        draft.updateText("Second")
        await transport.releaseTextSends()
        try await #require(submission).value
        #expect(draft.text == "Second")
        #expect(store.replyTarget?.id == nextQuote.id)
        #expect(await transport.sentBodies == ["First"])
    }
}

@Suite("Direct chat retraction projection")
struct DirectChatRetractionProjectionTests {
    private let removedAt = "2026-07-17T12:05:00Z"
    private let author = NativeChatAuthor(id: "peer", username: "peer", nickname: nil, avatarUrl: nil)

    private func row(
        _ id: String, connection: String = "conversation", type: String = "TEXT",
        quote: NativeDirectMessageReply? = nil, deletedAt: String? = nil
    ) -> NativeDirectMessage {
        NativeDirectMessage(
            id: id, connectionId: connection, sender: author, type: type, body: "Same text",
            createdAt: "2026-07-17T12:00:00Z",
            imageUrl: type == "IMAGE" ? "https://example.test/old.jpg" : nil,
            location: type == "LOCATION" ? .init(latitude: 48, longitude: 11, name: "Library") : nil,
            actionContextId: "context", replyTo: quote, deletedAt: deletedAt
        )
    }

    @Test("An original retraction redacts every matching quote, never the reply's own text or media")
    func retractedOriginalRedactsQuotes() {
        let original = row("source")
        let reference = original.asReplyReference()
        let first = row("first", type: "IMAGE", quote: reference)
        let second = row("second", type: "LOCATION", quote: reference)
        let deleted = row("source", deletedAt: removedAt)
        let expected = NativeDirectMessageReply(id: "source", sender: author, type: "TEXT",
                                               body: nil, deletedAt: removedAt)
        let projected = NativeDirectMessage.honoringRetractions([first, deleted, second])
        #expect(projected == [
            row("first", type: "IMAGE", quote: expected),
            original.tombstoned(at: removedAt),
            row("second", type: "LOCATION", quote: expected)
        ])
        #expect(NativeDirectMessage.honoringRetractions(projected) == projected)
        #expect(NativeDirectMessage.honoringRetractions([first], known: [deleted]) == [projected[0]])
    }

    @Test("A retracted quote on another page protects a stale original and all its references",
          arguments: ["TEXT", "IMAGE", "LOCATION"])
    func retractedQuoteProtectsOlderPage(_ type: String) throws {
        let original = row("source", type: type)
        let staleReply = row("reply", quote: original.asReplyReference())
        let evidence = NativeDirectMessageReply(id: original.id, sender: author, type: type,
                                               body: "Stale preview", deletedAt: removedAt)
        let newer = row("newer", quote: evidence)
        let older = NativeDirectMessage.honoringRetractions([original, staleReply], known: [newer])
        try #require(older.count == 2)
        #expect(older[0].id == original.id && older[0].type == type)
        #expect(older[0].createdAt == original.createdAt && older[0].actionContextId == "context")
        #expect(older[0].deletedAt == removedAt)
        #expect(older[0].body == nil && older[0].imageUrl == nil && older[0].location == nil)
        #expect(older[1].replyTo == older[0].asReplyReference())
        #expect(older[1].body == staleReply.body && !older[1].isDeleted)
        let quoteOnly = NativeDirectMessage.honoringRetractions([newer, staleReply])
        #expect(quoteOnly.map(\.replyTo) == [older[0].asReplyReference(), older[0].asReplyReference()])
    }

    @Test("The same text or message ID in a different conversation does not transfer a retraction")
    func scopedByConversationAndMessageID() {
        let original = row("source")
        let otherID = row("different")
        let otherConnection = row("source", connection: "other")
        let unaffected = [
            otherID,
            otherConnection,
            row("reply", quote: otherID.asReplyReference()),
            row("reply", connection: "other", quote: otherConnection.asReplyReference())
        ]
        let known = [original.tombstoned(at: removedAt)]
        #expect(NativeDirectMessage.honoringRetractions(unaffected, known: known) == unaffected)
    }
}

@Suite("Chat date parsing")
struct ChatDateParsingTests {
    @Test("Parses fractional and standard ISO 8601 timestamps")
    func parsesSupportedTimestamps() {
        #expect(Date.sideSeatChatISO8601("2026-08-07T13:30:45.123Z") != nil)
        #expect(Date.sideSeatChatISO8601("2026-08-07T13:30:45Z") != nil)
        #expect(Date.sideSeatChatISO8601("not-a-date") == nil)
    }

    @Test("Dense chat fixture contains a parseable multi-day history")
    func denseFixtureIsComplete() {
        let page = UITestingChatFixtures.denseDirectPage()

        #expect(page.messages.count == 960)
        #expect(page.messages.first?.id == "ui-dense-0000")
        #expect(page.messages.last?.id == "ui-dense-0959")
        #expect(page.messages.allSatisfy { $0.createdDate != nil })
        #expect(page.messages.contains { $0.replyTo != nil })
    }
}

@Suite("Chat scroll policy")
struct ChatScrollPolicyTests {
    private let me = NativeChatAuthor(id: "me", username: "me", nickname: "Me", avatarUrl: nil)
    private let peer = NativeChatAuthor(id: "peer", username: "peer", nickname: "Peer", avatarUrl: nil)

    @Test("Own message always scrolls to bottom")
    func ownMessageScrolls() {
        let previous = Set(["1"])
        let next = [
            message(id: "1", sender: peer),
            message(id: "2", sender: me)
        ]
        let decision = ChatScrollPolicy.decision(
            previousIDs: previous,
            nextMessages: next,
            currentUserID: me.id,
            isNearBottom: false
        )
        #expect(decision == .scrollToBottom(animated: true))
    }

    @Test("Remote message near bottom scrolls without animation")
    func remoteNearBottomScrolls() {
        let previous = Set(["1"])
        let next = [
            message(id: "1", sender: me),
            message(id: "2", sender: peer)
        ]
        let decision = ChatScrollPolicy.decision(
            previousIDs: previous,
            nextMessages: next,
            currentUserID: me.id,
            isNearBottom: true
        )
        #expect(decision == .scrollToBottom(animated: false))
    }

    @Test("Remote message while scrolled up retains position")
    func remoteWhileScrolledUpRetains() {
        let previous = Set(["1"])
        let next = [
            message(id: "1", sender: me),
            message(id: "2", sender: peer),
            message(id: "3", sender: peer)
        ]
        let decision = ChatScrollPolicy.decision(
            previousIDs: previous,
            nextMessages: next,
            currentUserID: me.id,
            isNearBottom: false
        )
        #expect(decision == .retainPosition(newRemoteCount: 2))
    }

    @Test("Pagination ignore helper returns none")
    func paginationIgnored() {
        #expect(ChatScrollPolicy.decisionIgnoringPagination() == .none)
    }

    @Test("Keyboard presentation keeps a bottom thread pinned")
    func keyboardPresentationKeepsBottomPinned() {
        var state = ChatKeyboardBottomAnchorState()

        let focusShouldPin = state.composerFocusChanged(isFocused: true, isNearBottom: true)
        state.nearBottomChanged(false)
        let keyboardShouldPin = state.keyboardVisibilityChanged(
            isVisible: true,
            isNearBottom: false
        )

        #expect(focusShouldPin)
        #expect(state.isPinned)
        #expect(keyboardShouldPin == true)
    }

    @Test("A user scroll after keyboard presentation releases the bottom pin")
    func userScrollAfterKeyboardPresentationReleasesPin() {
        var state = ChatKeyboardBottomAnchorState()

        _ = state.composerFocusChanged(isFocused: true, isNearBottom: true)
        _ = state.keyboardVisibilityChanged(isVisible: true, isNearBottom: true)
        state.userScrollBegan()

        let dismissShouldPin = state.composerFocusChanged(isFocused: false, isNearBottom: false)

        #expect(!state.isPinned)
        #expect(!dismissShouldPin)
    }

    @Test("Focusing the composer while reading history preserves position")
    func composerFocusWhileReadingHistoryPreservesPosition() {
        var state = ChatKeyboardBottomAnchorState()

        state.userScrollBegan()
        state.nearBottomChanged(false)
        let focusShouldPin = state.composerFocusChanged(isFocused: true, isNearBottom: false)
        let keyboardShouldPin = state.keyboardVisibilityChanged(
            isVisible: true,
            isNearBottom: false
        )

        #expect(!focusShouldPin)
        #expect(keyboardShouldPin == false)
    }

    @Test("Keyboard presentation does not break the next composer focus")
    func keyboardPresentationKeepsNextFocusPinned() {
        var state = ChatKeyboardBottomAnchorState()

        _ = state.composerFocusChanged(isFocused: true, isNearBottom: true)
        _ = state.keyboardVisibilityChanged(isVisible: true, isNearBottom: false)
        state.nearBottomChanged(false)
        let dismissShouldPin = state.composerFocusChanged(isFocused: false, isNearBottom: false)
        let secondFocusShouldPin = state.composerFocusChanged(isFocused: true, isNearBottom: false)

        #expect(state.isPinned)
        #expect(dismissShouldPin)
        #expect(secondFocusShouldPin)
    }

    @Test("Keyboard candidate-bar changes do not request another bottom scroll")
    func keyboardCandidateBarChangeIsIgnored() {
        var state = ChatKeyboardBottomAnchorState()

        let presentation = state.keyboardVisibilityChanged(isVisible: true, isNearBottom: true)
        let candidateBarChange = state.keyboardVisibilityChanged(isVisible: true, isNearBottom: false)

        #expect(presentation == true)
        #expect(candidateBarChange == nil)
        #expect(state.isKeyboardVisible)
    }

    @Test("Keyboard frame visibility uses its intersection with the iPhone screen")
    func keyboardFrameVisibility() {
        let screen = CGRect(x: 0, y: 0, width: 390, height: 844)

        #expect(ChatKeyboardTransition.isVisible(
            endFrame: CGRect(x: 0, y: 500, width: 390, height: 344),
            screenBounds: screen
        ))
        #expect(!ChatKeyboardTransition.isVisible(
            endFrame: CGRect(x: 0, y: 844, width: 390, height: 344),
            screenBounds: screen
        ))
    }

    @Test("Unread jump shows only when unread exceeds one screen")
    func unreadJumpThreshold() {
        #expect(ChatUnreadJumpPolicy.shouldShowJump(unreadCount: 8) == false)
        #expect(ChatUnreadJumpPolicy.shouldShowJump(unreadCount: 9) == true)
    }

    @Test("Unread jump targets oldest among latest unread from others")
    func unreadJumpFirstMessage() {
        let messages = [
            (id: "1", senderID: peer.id),
            (id: "2", senderID: me.id),
            (id: "3", senderID: peer.id),
            (id: "4", senderID: peer.id),
            (id: "5", senderID: peer.id)
        ]
        let first = ChatUnreadJumpPolicy.firstUnreadMessageID(
            messages: messages,
            unreadCount: 2,
            currentUserID: me.id
        )
        #expect(first == "4")
    }

    @Test("Inbox activity labels prefer relative day cues")
    func inboxActivityLabels() throws {
        let calendar = Calendar(identifier: .gregorian)
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 7, day: 18, hour: 15))
        )
        let earlierToday = try #require(calendar.date(byAdding: .hour, value: -2, to: now))
        let yesterday = try #require(calendar.date(byAdding: .day, value: -1, to: now))
        let lastWeek = try #require(calendar.date(byAdding: .day, value: -3, to: now))
        let older = try #require(calendar.date(byAdding: .day, value: -20, to: now))

        #expect(InboxActivityFormatting.label(for: earlierToday, now: now, calendar: calendar).contains(":"))
        #expect(["Yesterday", "昨天"].contains(InboxActivityFormatting.label(for: yesterday, now: now, calendar: calendar)))
        #expect(!InboxActivityFormatting.label(for: lastWeek, now: now, calendar: calendar).contains(":"))
        #expect(InboxActivityFormatting.label(for: older, now: now, calendar: calendar).contains("2026")
            || InboxActivityFormatting.label(for: older, now: now, calendar: calendar).contains("Jun")
            || InboxActivityFormatting.label(for: older, now: now, calendar: calendar).contains("6"))
    }

    private func message(id: String, sender: NativeChatAuthor) -> NativeDirectMessage {
        NativeDirectMessage(
            id: id,
            connectionId: "c1",
            sender: sender,
            type: "TEXT",
            body: "hi",
            createdAt: "2026-07-17T12:00:00.000Z"
        )
    }
}

@Suite("Schedule share composition")
struct ScheduleShareCompositionTests {
    @Test("Default selection starts tomorrow and spans three days")
    func defaultDateSelection() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let now = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 3, hour: 12))
        )

        let selected = ScheduleShareDateSelection.nextDays(3, from: now, calendar: calendar)

        #expect(selected == Set(["2026-08-04", "2026-08-05", "2026-08-06"]))
        let range = try #require(ScheduleShareDateSelection.range(for: selected, calendar: calendar))
        #expect(ScheduleShareDateSelection.dateKey(for: range.start, calendar: calendar) == "2026-08-04")
        #expect(ScheduleShareDateSelection.dateKey(for: range.end, calendar: calendar) == "2026-08-06")
    }

    @Test("Week preview always returns a stable Monday through Sunday grid")
    func fixedWeekPreviewDates() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let thursday = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 6, hour: 12))
        )

        let currentWeek = ScheduleShareDateSelection.weekDays(
            containing: thursday,
            calendar: calendar
        )
        let nextWeek = ScheduleShareDateSelection.weekDays(
            containing: thursday,
            offset: 1,
            calendar: calendar
        )

        #expect(currentWeek.map { ScheduleShareDateSelection.dateKey(for: $0, calendar: calendar) } == [
            "2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06",
            "2026-08-07", "2026-08-08", "2026-08-09",
        ])
        #expect(nextWeek.first.map { ScheduleShareDateSelection.dateKey(for: $0, calendar: calendar) } == "2026-08-10")
        #expect(nextWeek.count == 7)
    }

    @Test("A skipped day keeps its place inside the shared date range")
    func sharedRangeKeepsExcludedDayColumn() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let start = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 3, hour: 0))
        )
        let end = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 9, hour: 23, minute: 59))
        )
        let included = Set([
            "2026-08-03", "2026-08-04", "2026-08-05",
            "2026-08-07", "2026-08-08", "2026-08-09",
        ])

        let displayKeys = ScheduleShareDateSelection.dates(
            from: start,
            through: end,
            limit: 7,
            calendar: calendar
        ).map { ScheduleShareDateSelection.dateKey(for: $0, calendar: calendar) }

        #expect(displayKeys.count == 7)
        #expect(displayKeys[3] == "2026-08-06")
        #expect(!included.contains(displayKeys[3]))
    }

    @Test("Hide-all privacy is encoded explicitly")
    func hideAllPrivacyEncoding() throws {
        let request = NativeScheduleShareCreateRequest(
            rangeStart: "2026-08-04T00:00:00.000Z",
            rangeEnd: "2026-08-06T23:59:59.999Z",
            revealConfig: NativeScheduleShareRevealConfigRequest(
                categoryIds: [],
                presetKeys: [],
                hideAllDetails: true,
                includedDates: ["2026-08-04", "2026-08-05", "2026-08-06"],
                availabilityStartMinutes: 9 * 60,
                availabilityEndMinutes: 21 * 60
            ),
            allowGuestProposals: true,
            usageLimit: "SINGLE_USE",
            expiresAt: "2026-08-17T23:59:59.999Z"
        )

        let object = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
        )
        let reveal = try #require(object["revealConfig"] as? [String: Any])
        #expect(reveal["hideAllDetails"] as? Bool == true)
        #expect((reveal["includedDates"] as? [String])?.count == 3)
        #expect(reveal["availabilityStartMinutes"] as? Int == 540)
        #expect(reveal["availabilityEndMinutes"] as? Int == 1260)
    }

    @Test("Detail labels use live categories and real schedule sources")
    func revealOptionsExcludeGhostPresets() {
        let categories = [
            NativeCalendarCategory(
                id: "project-id",
                name: "Project",
                color: "#2563EB",
                sortOrder: 0,
                presetKey: nil,
                icsSubscriptionUrl: nil
            ),
            NativeCalendarCategory(
                id: "unused-id",
                name: "Unused",
                color: "#16A34A",
                sortOrder: 1,
                presetKey: nil,
                icsSubscriptionUrl: nil
            ),
        ]
        let blocks = [
            scheduleBlock(categoryID: "project-id", presetKey: nil),
            scheduleBlock(categoryID: nil, presetKey: "course"),
            scheduleBlock(categoryID: nil, presetKey: "none"),
            scheduleBlock(categoryID: nil, presetKey: "work"),
        ]

        let options = ScheduleShareRevealSelection.options(categories: categories, blocks: blocks)

        #expect(options.map(\.id) == [
            "project-id",
            ScheduleShareRevealOption.courseSourceID,
            ScheduleShareRevealOption.uncategorizedID,
        ])
        #expect(!options.contains { $0.name == "Work" || $0.name == "Unused" })
    }

    @Test("Share requests use live category IDs and only virtual source presets")
    func revealRequestUsesLiveCategoryIDs() {
        let categories = [
            NativeCalendarCategory(
                id: "personal-id",
                name: "Personal",
                color: "#EA580C",
                sortOrder: 0,
                presetKey: "personal",
                icsSubscriptionUrl: nil
            ),
            NativeCalendarCategory(
                id: "project-id",
                name: "Project",
                color: "#2563EB",
                sortOrder: 1,
                presetKey: nil,
                icsSubscriptionUrl: nil
            ),
        ]
        let blocks = [
            scheduleBlock(categoryID: "personal-id", presetKey: "personal"),
            scheduleBlock(categoryID: "project-id", presetKey: nil),
            scheduleBlock(categoryID: nil, presetKey: "course"),
            scheduleBlock(categoryID: nil, presetKey: "none"),
        ]
        let options = ScheduleShareRevealSelection.options(categories: categories, blocks: blocks)

        let selection = ScheduleShareRevealSelection.requestSelection(
            options: options,
            selectedOptionIDs: Set(options.map(\.id))
        )

        #expect(selection.categoryIDs == ["personal-id", "project-id"])
        #expect(selection.presetKeys == ["course", "none"])
    }

    private func scheduleBlock(categoryID: String?, presetKey: String?) -> NativeScheduleShareBlock {
        NativeScheduleShareBlock(
            kind: "busy_detail",
            start: "2026-08-04T10:00:00.000Z",
            end: "2026-08-04T11:00:00.000Z",
            title: "Event",
            location: nil,
            categoryId: categoryID,
            categoryPresetKey: presetKey,
            categoryName: nil,
            categoryColor: nil
        )
    }
}

@Suite("Unreplied direct message limit")
struct UnrepliedDirectMessageLimitTests {
    private let me = NativeChatAuthor(id: "me", username: "me", nickname: "Me", avatarUrl: nil)
    private let peer = NativeChatAuthor(id: "peer", username: "peer", nickname: "Peer", avatarUrl: nil)

    @Test("Counts consecutive unreplied viewer messages")
    func countsUnrepliedStreak() {
        let newestFirst = [
            message(id: "3", sender: me),
            message(id: "2", sender: me),
        ]
        #expect(
            DirectChatStore.countUnrepliedStreak(
                messagesNewestFirst: newestFirst,
                viewerID: me.id,
                peerID: peer.id
            ) == 2
        )
    }

    @Test("Unlocks permanently after a mutual reply")
    func unlocksAfterMutualReply() {
        let newestFirst = [
            message(id: "3", sender: me),
            message(id: "2", sender: peer),
            message(id: "1", sender: me),
        ]
        #expect(
            DirectChatStore.countUnrepliedStreak(
                messagesNewestFirst: newestFirst,
                viewerID: me.id,
                peerID: peer.id
            ) == 0
        )
        #expect(
            DirectChatStore.hasMutualExchange(
                messages: newestFirst,
                viewerID: me.id,
                peerID: peer.id
            )
        )
    }

    @Test("A peer source card neither counts as a message nor unlocks the gate")
    func sourceCardDoesNotUnlock() {
        let sourceCard = NativeDirectMessage(
            id: "source",
            connectionId: "c1",
            sender: peer,
            type: "ACTION_INTEREST_CARD",
            body: nil,
            createdAt: "2026-07-17T12:01:00.000Z",
            actionContextId: "context-1"
        )
        let messages = [message(id: "mine", sender: me), sourceCard]
        #expect(!DirectChatStore.hasMutualExchange(
            messages: messages,
            viewerID: me.id,
            peerID: peer.id
        ))
        #expect(DirectChatStore.countUnrepliedStreak(
            messagesNewestFirst: Array(messages.reversed()),
            viewerID: me.id,
            peerID: peer.id
        ) == 1)
        #expect(DirectChatStore.messageID(forActionContextID: "context-1", in: messages) == "source")
    }

    private func message(id: String, sender: NativeChatAuthor) -> NativeDirectMessage {
        NativeDirectMessage(
            id: id,
            connectionId: "c1",
            sender: sender,
            type: "TEXT",
            body: "hi",
            createdAt: "2026-07-17T12:00:00.000Z"
        )
    }
}

@Suite("Chat SSE client")
struct ChatSSEClientTests {
    @Test("Byte stream keeps blank event separators and complete Unicode across CRLF lines")
    func byteStreamPreservesBoundaries() {
        var decoder = ChatSSEClient.ByteDecoder()
        let prefix = ": heartbeat\r\n\r\nid: first\r\nevent: message\r\ndata: 你好 Mia\r\ndata: café\r\n"
        for byte in prefix.utf8 { #expect(decoder.append(byte).isEmpty) }
        #expect(decoder.append(13).isEmpty)
        let first = decoder.append(10)
        #expect(first.count == 1)
        #expect(first.first?.id == "first")
        #expect(first.first?.data == "你好 Mia\ncafé")
        let next = "id: second\ndata: next\n\n".utf8.flatMap { decoder.append($0) }
        #expect(next.count == 1)
        #expect(next.first?.id == "second")
        #expect(next.first?.data == "next")
    }

    @Test("Parses multi-line SSE blocks across chunks")
    func parsesAcrossChunks() {
        var partial = ""
        let first = ChatSSEClient.parse("id: cursor-1\nevent: message\ndata: {\"ok\":true", carrying: &partial)
        #expect(first.isEmpty)
        let second = ChatSSEClient.parse("}\n\n", carrying: &partial)
        #expect(second.count == 1)
        #expect(second[0].id == "cursor-1")
        #expect(second[0].event == "message")
        #expect(second[0].data == #"{"ok":true}"#)
        #expect(partial.isEmpty)
    }
}

@Suite("Inbox store")
struct InboxStoreTests {
    @Test("An inbox retraction clears a fresh cached original and its pending quote without refetching")
    @MainActor
    func inboxRetractionUpdatesFreshChat() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let peer = NativeChatAuthor(id: "peer-1", username: "test_002", nickname: "Mina", avatarUrl: nil)
        let conversation = NativeDirectConversation(id: "connection-1", isSelfNotes: false,
            replyLimitUnlocked: true, displayName: "Mina", peer: peer)
        let original = NativeDirectMessage(id: "msg-1", connectionId: conversation.id, sender: peer,
            type: "IMAGE", body: "Private caption", createdAt: "2026-07-17T12:00:00Z",
            imageUrl: "https://example.test/old.jpg", actionContextId: "context")
        let local = NativeDirectMessage(id: "local-1", connectionId: conversation.id,
            sender: NativeChatAuthor(id: "user-1", username: "me", nickname: nil, avatarUrl: nil),
            type: "TEXT", body: "Keep my reply", createdAt: "2026-07-17T12:01:00Z",
            replyTo: original.asReplyReference())
        let savedAt = Date().addingTimeInterval(-15)
        await cache.save(accountID: "user-1", connectionID: conversation.id, snapshot: .init(
            conversation: conversation, messages: [original, local], sendStatuses: [local.id: .failed],
            hasMoreOlder: true, nextCursor: "older", realtimeCursor: "stream", savedAt: savedAt))
        let deleted = original.tombstoned(at: "2026-07-17T12:02:00Z")
        // A later stale inbox response must not restore the already removed caption.
        for preview in [deleted, original] {
            let row = NativeInboxConversation(kind: .direct, id: conversation.id, displayName: "Mina",
                avatarUrl: nil, participantAvatars: [], unreadCount: 0, pinned: false, lastActivityAt: original.createdAt,
                peer: peer, isSelfNotes: false, course: nil, group: nil, lastMessage: preview.asInboxLastMessage())
            await DirectChatPreloader.primeAndPrefetch(payload: .init(
                conversations: [row], unreadTotal: 0, plansNeedingYourAction: 0), using: session, cache: cache)
            let saved = try #require(await cache.load(accountID: "user-1", connectionID: conversation.id))
            #expect(saved.messages.map(\.id) == [original.id, local.id])
            #expect(saved.messages.first == deleted)
            #expect(saved.messages.last?.replyTo == deleted.asReplyReference())
            #expect(saved.messages.last?.body == local.body && saved.sendStatuses[local.id] == .failed)
            #expect(saved.hasMoreOlder && saved.nextCursor == "older" && saved.realtimeCursor == "stream")
            #expect(saved.conversation.replyLimitUnlocked == true)
            #expect(saved.savedAt == savedAt)
        }
        await cache.save(accountID: "user-1", connectionID: conversation.id, snapshot: .init(
            conversation: conversation, messages: [original, local], sendStatuses: [local.id: .failed],
            hasMoreOlder: true, nextCursor: "older", realtimeCursor: "stream", savedAt: Date()))
        let flushed = try #require(await cache.load(accountID: "user-1", connectionID: conversation.id))
        #expect(flushed.messages.first == deleted)
        #expect(flushed.messages.last?.replyTo == deleted.asReplyReference())
        #expect(await transport.directHistoryRequestCount == 0)
    }

    @Test("A prefetch stops before the next conversation if the login changes during the first GET",
          arguments: ["user-2", "user-1"])
    @MainActor
    func directPrefetchStopsAtLoginChange(_ nextUserID: String) async throws {
        let transport = SuspendedPrefetchTransport(nextUserID: nextUserID)
        let session = SessionStore(
            apiClient: APIClient(environment: AppEnvironment(deployment: .development,
                apiBaseURL: URL(string: "https://api.sideseat.test")!, bundleIdentifier: "app.sideseat.mobile.tests",
                appVersion: "1.0.0", buildNumber: "1"), transport: transport),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(id: "chat-device", name: "Chat iPhone", appVersion: "1", platformVersion: "26.5"))
        await session.login(identifier: "test_001", password: "Password123")
        let initialLogin = PlanLogin(session)
        try #require(initialLogin.userID == "user-1")
        let cache = DirectChatCache(inMemoryOnly: true)
        let payload = NativeInboxPayload.uiTestingFixture
        let direct = payload.conversations.filter { $0.kind == .direct }
        try #require(direct.count >= 2)
        let prefetch = Task {
            await DirectChatPreloader.primeAndPrefetch(payload: payload, using: session, cache: cache)
        }
        defer { Task { await transport.release() } }
        for _ in 0..<400 where await transport.historyPaths.isEmpty {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.historyPaths.count == 1)
        await session.login(identifier: "next", password: "Password123")
        try #require(session.currentUser?.id == nextUserID && initialLogin != PlanLogin(session))
        await transport.release()
        await prefetch.value
        #expect(await transport.historyPaths == ["/api/v1/connections/\(direct[0].id)/messages"])
        #expect(await cache.load(accountID: "user-2", connectionID: direct[1].id) == nil)
    }

    private actor SuspendedPrefetchTransport: APITransport {
        private let nextUserID: String
        private var loginCount = 0
        private var pending: CheckedContinuation<Void, Never>?
        private(set) var historyPaths: [String] = []

        init(nextUserID: String) { self.nextUserID = nextUserID }

        func release() {
            pending?.resume()
            pending = nil
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let path = request.url?.path ?? ""
            if path == "/api/v1/auth/login" {
                loginCount += 1
                return try await ChatTestTransport(loginUserID: loginCount == 1 ? "user-1" : nextUserID).data(for: request)
            }
            guard path.hasSuffix("/messages") else { throw APIClientError.invalidResponse }
            historyPaths.append(path)
            if historyPaths.count == 1 { await withCheckedContinuation { pending = $0 } }
            throw URLError(.notConnectedToInternet)
        }
    }

    @Test("A mismatched prefetch page or row cannot replace another conversation's cache")
    func rejectsMismatchedDirectPrefetch() async {
        let cache = DirectChatCache(inMemoryOnly: true)
        let peer = NativeChatAuthor(id: "peer-1", username: "test_002", nickname: nil, avatarUrl: nil)
        for (pageID, rowID) in [("other", "other"), ("expected", "other")] {
            let connection = NativeDirectConversation(id: pageID, isSelfNotes: false, displayName: "Mina", peer: peer)
            let message = NativeDirectMessage(id: "remote", connectionId: rowID, sender: peer, type: "TEXT",
                body: "Wrong conversation", createdAt: "2026-07-17T12:00:00Z")
            await cache.merge(accountID: "user-1", connectionID: "expected", page: .init(
                data: .init(connection: connection, messages: [message]),
                meta: .init(hasMore: false, nextCursor: nil, realtimeCursor: "stream")))
            #expect(await cache.load(accountID: "user-1", connectionID: "expected") == nil)
        }
    }

    @Test("The same visible message retries on connection recovery without another incoming message")
    @MainActor
    func visibleReceiptRecovery() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        await transport.setReadFailures([0, 503])
        let (paths, sender) = AsyncStream<Bool>.makeStream()
        sender.yield(false)
        sender.yield(true)
        sender.finish()
        let recovered = await store.markVisibleMessageRead("msg-1", using: session,
                                                           retryDelay: .zero, recoveryPaths: paths)
        #expect(recovered)
        #expect(await transport.readRequestCount == 3)
        #expect(await transport.lastReadMessageID == "msg-1")
        #expect(await store.markVisibleMessageRead("msg-1", using: session))
        #expect(await transport.readRequestCount == 3)
    }

    @Test("Repeated online signals, upgrade requirements and permanent rejections do not loop")
    @MainActor
    func visibleReceiptRetryBoundaries() async throws {
        let url = try #require(URL(string: "https://api.sideseat.test"))
        for status in [503, 422, 404] {
            let transport = ChatTestTransport()
            let session = try await chatSession(transport: transport)
            let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
            await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
            await transport.setReadFailures(Array(repeating: status, count: 6))
            let (paths, sender) = AsyncStream<Bool>.makeStream()
            for online in [false, true, true, true, false, true] { sender.yield(online) }
            sender.finish()
            let success = await store.markVisibleMessageRead("msg-1", using: session,
                                                             retryDelay: .zero, recoveryPaths: paths)
            #expect(!success)
            if status != 503 {
                let repeated = await store.markVisibleMessageRead("msg-1", using: session,
                                                                  retryDelay: .zero, recoveryPaths: paths)
                #expect(!repeated)
            }
            #expect(await transport.readRequestCount == (status == 503 ? 4 : 1))
            #expect(await transport.readMarked == false)
        }
    }

    @Test("A pending read recovery stops on disappearance, cancellation or an account switch")
    @MainActor
    func visibleReceiptCancellation() async throws {
        let url = try #require(URL(string: "https://api.sideseat.test"))
        for action in ["leave", "cancel", "switch"] {
            let transport = ChatTestTransport()
            let session = try await chatSession(transport: transport)
            let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
            await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
            await transport.setReadFailures([0, 0])
            let (paths, sender) = AsyncStream<Bool>.makeStream()
            sender.yield(false)
            let pending = Task {
                await store.markVisibleMessageRead("msg-1", using: session, retryDelay: .zero, recoveryPaths: paths)
            }
            for _ in 0..<100 where await transport.readRequestCount < 2 {
                try await Task.sleep(for: .milliseconds(5))
            }
            #expect(await transport.readRequestCount == 2)
            switch action {
            case "leave": store.stop()
            case "cancel": pending.cancel()
            default:
                let other = try await chatSession(transport: ChatTestTransport(loginUserID: "user-2"))
                await store.load(connectionID: "connection-1", using: other, apiBaseURL: url, enableRealtime: false)
            }
            sender.yield(true)
            sender.finish()
            #expect(await pending.value == false)
            #expect(await transport.readRequestCount == 2)
            #expect(await transport.readMarked == false)
        }
    }

    @Test("An outbound preview is temporary, isolated by account and never used as the server read cursor")
    @MainActor
    func outboundPreviewIsolation() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let other = try await chatSession(transport: ChatTestTransport(loginUserID: "user-2"))
        let cache = InboxCache(inMemoryOnly: true)
        let store = InboxStore(cache: cache)
        let at = "2026-07-17T12:01:00.000Z"
        func preview(_ id: String) -> Notification {
            Notification(name: .sideSeatInboxConversationUpdated, userInfo: [
                "conversationID": "connection-1", "lastMessageID": id, "type": "TEXT",
                "senderID": "user-1", "senderUsername": "test_001", "createdAt": at, "body": "Outgoing"
            ])
        }
        await store.load(using: session)
        store.applyOutboundPreview(from: preview("local-never-sent"))
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-1")
        store.applyOutboundPreview(from: preview("msg-2"))
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-2")
        #expect(!store.applyDirectReceipt(conversationID: "connection-1", messageID: "msg-2", account: "user-1"))
        await store.load(using: session)
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-2")
        let saved = try #require(await cache.load(accountID: "user-1"))
        #expect(saved.payload.conversations.first { $0.id == "connection-1" }?.lastMessage?.id == "msg-1")
        let row = try #require(store.visibleConversations.first)
        #expect(await store.toggleUnread(row, using: session))
        #expect(await transport.lastReadMessageID == "msg-1")

        await transport.setInboxMessage(id: "msg-2", at: at, unread: 0)
        await store.load(using: session)
        #expect(store.visibleConversations.first?.lastMessage?.body == "See you?")
        store.applyOutboundPreview(from: preview("msg-3"))
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-3")
        await transport.setInboxMessage(id: "msg-4", at: at, unread: 1)
        await store.load(using: session)
        store.applyOutboundPreview(from: preview("msg-3"))
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-4")
        #expect(!store.applyDirectReceipt(conversationID: "connection-1", messageID: "msg-3", account: "user-1"))
        #expect(store.messageBadgeLabel == "1")

        store.applyOutboundPreview(from: preview("msg-5"))
        await store.load(using: other)
        store.applyOutboundPreview(from: preview("msg-6"))
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-1")
        store.reset()
        await store.load(using: session)
        #expect(store.visibleConversations.first?.lastMessage?.id == "msg-4")
    }

    @Test("A lost text acknowledgement reuses its key after restart and cannot be retried by another account")
    @MainActor
    func lostTextAcknowledgement() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let other = try await chatSession(transport: ChatTestTransport(loginUserID: "user-2"))
        let cache = DirectChatCache(inMemoryOnly: true)
        let url = try #require(URL(string: "https://api.sideseat.test"))
        let store = DirectChatStore(cache: cache)
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        await transport.dropNextTextAcknowledgement()
        #expect(await store.sendText("Already saved", using: session) == false)
        let failed = try #require(store.messages.first { $0.body == "Already saved" })
        #expect(await store.retryFailedSend(failed.id, using: other) == false)
        for _ in 0..<100 {
            let snapshot = await cache.load(accountID: "user-1", connectionID: "connection-1")
            if snapshot?.sendStatuses[failed.id] == .failed { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let reopened = DirectChatStore(cache: cache)
        await reopened.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        #expect(reopened.sendStatuses[failed.id] == .failed)
        #expect(await reopened.retryFailedSend(failed.id, using: session))
        #expect(await transport.writeKeys == [failed.id, failed.id])
        #expect(await transport.sentBodies == ["Already saved"])
        #expect(reopened.messages.filter { $0.body == "Already saved" }.count == 1)
        #expect(await reopened.sendText("Already saved", using: session))
        #expect(await transport.writeKeys.last != failed.id)
        #expect(await transport.sentBodies == ["Already saved", "Already saved"])
    }

    @Test("A delayed send cannot update a different account in the same conversation")
    @MainActor
    func previousAccountSend() async throws {
        let transport = ChatTestTransport(holdTextSends: true)
        let session = try await chatSession(transport: transport)
        let other = try await chatSession(transport: ChatTestTransport(loginUserID: "user-2"))
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        let send = Task { await store.sendText("Old account", using: session) }
        for _ in 0..<100 where await transport.pendingTextSendCount < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await transport.pendingTextSendCount == 1)
        await store.load(connectionID: "connection-1", using: other, apiBaseURL: url, enableRealtime: false)
        #expect(!store.messages.contains { $0.body == "Old account" })
        await transport.releaseTextSends()
        #expect(await send.value == false)
        #expect(!store.messages.contains { $0.body == "Old account" })
    }

    @Test("Manual unread survives refresh and restart without rewinding the server read cursor")
    @MainActor
    func manualUnreadPersistence() async throws {
        let suite = "inbox-unread-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true), defaults: defaults)
        await store.load(using: session)
        let row = try #require(store.visibleConversations.first)

        #expect(!store.applyDirectReceipt(conversationID: row.id, messageID: "older", account: "user-1"))
        #expect(!store.applyDirectReceipt(conversationID: row.id, messageID: "msg-1", account: "another-user"))
        #expect(store.messageBadgeLabel == "1")
        #expect(await store.toggleUnread(row, using: session))
        #expect(await transport.lastReadMessageID == "msg-1")
        #expect(await transport.readRequestCount == 1)
        #expect(store.messageBadgeLabel == nil)
        #expect(await store.toggleUnread(row, using: session))
        #expect(store.manuallyUnreadIDs.contains(row.id))
        #expect(store.applyDirectReceipt(conversationID: row.id, messageID: "msg-1", account: "user-1"))
        #expect(store.manuallyUnreadIDs.contains(row.id))
        #expect(store.messageBadgeLabel == "1")
        await store.load(using: session)
        #expect(store.visibleConversations.first?.unreadCount == 0)
        #expect(store.messageBadgeLabel == "1")
        #expect(await transport.readRequestCount == 1)

        let restored = InboxStore(cache: InboxCache(inMemoryOnly: true), defaults: defaults)
        await restored.load(using: session)
        #expect(restored.manuallyUnreadIDs.contains(row.id))
        #expect(restored.messageBadgeLabel == "1")
        await transport.setInboxUnreadCount(2)
        await restored.load(using: session)
        #expect(restored.messageBadgeLabel == "2")
        #expect(await restored.toggleUnread(row, using: session))
        #expect(restored.manuallyUnreadIDs.isEmpty)
        #expect(restored.messageBadgeLabel == nil)

        #expect(await restored.toggleUnread(row, using: session))
        restored.clearUnread(conversationID: row.id)
        let opened = InboxStore(cache: InboxCache(inMemoryOnly: true), defaults: defaults)
        await opened.load(using: session)
        #expect(opened.manuallyUnreadIDs.isEmpty)
    }

    @Test("Manual unread reminders remain isolated across sign-out and account changes")
    @MainActor
    func manualUnreadAccountIsolation() async throws {
        let suite = "inbox-accounts-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let session = try await chatSession(transport: ChatTestTransport())
        let other = try await chatSession(transport: ChatTestTransport(loginUserID: "user-2"))
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true), defaults: defaults)
        await store.load(using: session)
        let row = try #require(store.visibleConversations.first)
        #expect(await store.toggleUnread(row, using: session))
        #expect(await store.toggleUnread(row, using: session))
        store.reset()
        #expect(store.manuallyUnreadIDs.isEmpty)
        await store.load(using: other)
        #expect(store.manuallyUnreadIDs.isEmpty)
        await store.load(using: session)
        #expect(store.manuallyUnreadIDs.contains(row.id))
    }

    @Test("A failed mark-read request keeps the unread badge")
    @MainActor
    func markReadFailurePreservesUnread() async throws {
        let suite = "inbox-read-failure-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let session = try await chatSession(transport: ChatTestTransport(failDirectRead: true))
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true), defaults: defaults)
        await store.load(using: session)
        let row = try #require(store.visibleConversations.first)
        #expect(await store.toggleUnread(row, using: session) == false)
        #expect(store.messageBadgeLabel == "1")
        #expect(store.issue != nil)
    }

    @Test("Formats tab badges from 1 through 99+")
    func formatsAttentionBadge() {
        #expect(InboxStore.badgeLabel(for: 0) == nil)
        #expect(InboxStore.badgeLabel(for: 1) == "1")
        #expect(InboxStore.badgeLabel(for: 99) == "99")
        #expect(InboxStore.badgeLabel(for: 100) == "99+")
    }

    @Test("Counts only actionable Plan decisions as Plans attention")
    func countsPlanResponsesInPlansBadge() {
        let payload = NativeInboxPayload(
            conversations: [],
            unreadTotal: 0,
            plansNeedingYourAction: 2,
            planOutcomesNeedingYourResponse: 3
        )

        #expect(InboxStore.planAttentionCount(in: payload) == 2)
        #expect(InboxStore.badgeLabel(for: InboxStore.planAttentionCount(in: payload)) == "2")
        #expect(InboxStore.attentionCount(in: payload) == 2)
    }

    @Test("Clears the Chats tab badge immediately after reading")
    @MainActor
    func clearsUnreadBadgeImmediately() async throws {
        let session = try await chatSession(transport: ChatTestTransport())
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true))
        await store.load(using: session)

        #expect(store.messageBadgeLabel == "1")
        #expect(store.planBadgeLabel == nil)
        store.clearUnread(conversationID: "connection-1")
        #expect(store.messageBadgeLabel == nil)
        #expect(store.payload?.unreadTotal == 0)
    }

    @Test("Loads merged payload while surfacing only MVP direct conversations")
    @MainActor
    func loadsInbox() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = InboxStore(cache: InboxCache(inMemoryOnly: true))
        await store.load(using: session)
        #expect(store.payload?.conversations.count == 3)
        #expect(store.pinned.count == 1)
        #expect(store.pinned.first?.displayName == "Mina")
        #expect(store.pinned.first?.route == .directChat(connectionID: "connection-1"))
        #expect(store.recent.isEmpty)
    }

    @Test("Filters conversations with client search")
    @MainActor
    func filtersSearch() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true))
        await store.load(using: session)

        store.searchQuery = "algorithms"
        #expect(store.filteredConversations.isEmpty)
        #expect(store.hasNoSearchMatches)

        store.searchQuery = "zzzz-no-match"
        #expect(store.filteredConversations.isEmpty)
        #expect(store.hasNoSearchMatches)
    }

    @Test("Shows only direct conversations in the primary MVP inbox")
    @MainActor
    func unifiedConversationKinds() async throws {
        let session = try await chatSession(transport: ChatTestTransport())
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true))
        await store.load(using: session)

        #expect(
            Set(store.filteredConversations.map(\.id))
                == Set(["connection-1"])
        )
    }

    @Test("Toggles pin and hides course rows")
    @MainActor
    func pinAndHide() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let store = InboxStore(cache: InboxCache(inMemoryOnly: true))
        await store.load(using: session)

        let direct = try #require(store.payload?.conversations.first { $0.id == "connection-1" })
        let pinned = await store.togglePin(direct, using: session)
        #expect(pinned)
        #expect(store.payload?.conversations.first { $0.id == "connection-1" }?.pinned == false)
        #expect(await transport.pinnedPaths.contains("/api/v1/connections/connection-1/pin"))

        let course = try #require(store.payload?.conversations.first { $0.id == "course-1" })
        let hidden = await store.hide(course, using: session)
        #expect(hidden)
        #expect(store.payload?.conversations.contains(where: { $0.id == "course-1" }) == false)
        #expect(await transport.hiddenPaths.contains("/api/v1/courses/course-1/inbox-hide"))
    }

    @Test("Restores the inbox snapshot while offline")
    @MainActor
    func restoresCachedInboxOffline() async throws {
        let cache = InboxCache(inMemoryOnly: true)
        await cache.save(
            accountID: "user-1",
            snapshot: InboxCacheSnapshot(payload: .uiTestingFixture)
        )
        let transport = ChatTestTransport(failInbox: true)
        let session = try await chatSession(transport: transport)
        let store = InboxStore(cache: cache)

        await store.load(using: session)

        #expect(store.payload?.conversations.isEmpty == false)
        #expect(store.isLoading == false)
        #expect(store.issue != nil)
    }

    @Test("Keeps inbox snapshots isolated by account")
    func cacheIsolation() async {
        let cache = InboxCache(inMemoryOnly: true)
        await cache.save(
            accountID: "user-1",
            snapshot: InboxCacheSnapshot(payload: .uiTestingFixture)
        )
        #expect(await cache.load(accountID: "user-1") != nil)
        #expect(await cache.load(accountID: "user-2") == nil)
    }
}

@MainActor
private func chatSession(transport: ChatTestTransport) async throws -> SessionStore {
    let session = SessionStore(
        apiClient: APIClient(
            environment: AppEnvironment(
                deployment: .development,
                apiBaseURL: URL(string: "https://api.sideseat.test")!,
                bundleIdentifier: "app.sideseat.mobile.tests",
                appVersion: "1.0.0",
                buildNumber: "1"
            ),
            transport: transport
        ),
        credentialStore: ChatMemoryCredentialStore(),
        device: NativeDevice(
            id: "chat-device",
            name: "Chat iPhone",
            appVersion: "1.0.0",
            platformVersion: "26.5"
        )
    )
    await session.login(identifier: "test_001", password: "Password123")
    return session
}

@Suite("Inbox chat search")
struct InboxChatSearchTests {
    @Test("Matches course code and peer nickname")
    func matchesHaystack() {
        let course = NativeInboxPayload.uiTestingFixture.conversations.first { $0.kind == .course }!
        #expect(InboxChatSearch.matches(course, query: "IN0007"))
        #expect(InboxChatSearch.matches(course, query: "  算法 "))
        let direct = NativeInboxPayload.uiTestingFixture.conversations.first { $0.id == "ui-connection" }!
        #expect(InboxChatSearch.matches(direct, query: "test_002"))
        #expect(!InboxChatSearch.matches(direct, query: "nope"))
    }
}

@Suite("Chat thread search rows")
struct ChatThreadSearchRowTests {
    @Test("Builds searchable rows for card message types")
    func cardRows() {
        let peer = NativeChatAuthor(id: "p", username: "peer", nickname: "Peer", avatarUrl: nil)
        let schedule = NativeDirectMessage(
            id: "m1",
            connectionId: "c1",
            sender: peer,
            type: "SCHEDULE_SHARE_CARD",
            body: "https://example.test/s/token",
            createdAt: "2026-07-17T12:00:00.000Z"
        )
        let row = ChatThreadSearchRow.from(schedule)
        #expect(
            ["Shared availability", "共享空闲时间", "Geteilte Verfügbarkeit"]
                .contains(row.preview)
        )
        #expect(row.matches(query: row.preview))
        #expect(row.matches(query: "token"))
        #expect(!row.matches(query: "zzzz"))
    }
}

@Suite("Contact remark request contract")
struct ContactRemarkRequestContractTests {
    @Test("Clearing a remark sends the required key with an explicit null")
    func clearRemark() throws {
        let data = try JSONEncoder().encode(NativeConnectionRemarkPatch(remark: nil))
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object["remark"] is NSNull)
    }

    @Test("Saving a remark preserves its full text")
    func saveRemark() throws {
        let remark = "朋友 ☕️"
        let data = try JSONEncoder().encode(NativeConnectionRemarkPatch(remark: remark))
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object["remark"] as? String == remark)
    }
}

@Suite("Contact exchange presentation state")
struct ContactExchangePresentationStateTests {
    @Test("Requester cancellation immediately becomes available")
    func canceledIsAvailable() {
        let state = NativeConnectionExchangeState(
            status: "CANCELED",
            role: "requester",
            cooldownUntil: nil
        )

        #expect(state.phase == .available)
    }

    @Test("Pending direction remains explicit")
    func pendingDirection() {
        let outgoing = NativeConnectionExchangeState(
            status: "PENDING",
            role: "requester",
            cooldownUntil: nil
        )
        let incoming = NativeConnectionExchangeState(
            status: "PENDING",
            role: "responder",
            cooldownUntil: nil
        )

        #expect(outgoing.phase == .outgoingPending)
        #expect(incoming.phase == .incomingPending)
    }

    @Test("A declined request preserves its cooldown")
    func declinedHasCooldown() {
        let cooldownUntil = "2026-08-12T10:00:00.000Z"
        let state = NativeConnectionExchangeState(
            status: "DECLINED",
            role: "requester",
            cooldownUntil: cooldownUntil
        )

        #expect(state.phase == .declined(cooldownUntil: cooldownUntil))
    }
}

@Suite("Direct chat store")
struct DirectChatStoreTests {
    @Test("Local cache keeps message state isolated by account")
    func cacheIsolation() async throws {
        let cache = DirectChatCache(inMemoryOnly: true)
        let peer = NativeChatAuthor(
            id: "peer-1",
            username: "test_002",
            nickname: "Mina",
            avatarUrl: nil
        )
        let pending = NativeDirectMessage(
            id: "local-pending",
            connectionId: "connection-1",
            sender: NativeChatAuthor(
                id: "user-1",
                username: "test_001",
                nickname: "Test User",
                avatarUrl: nil
            ),
            type: "TEXT",
            body: "Cached hello",
            createdAt: "2026-08-04T12:00:00.000Z"
        )
        let staleServerMessage = NativeDirectMessage(
            id: "stale-server-message",
            connectionId: "connection-1",
            sender: peer,
            type: "PLAN_REQUEST_CARD",
            body: "Deleted plan",
            createdAt: "2026-08-04T12:00:30.000Z"
        )
        await cache.save(
            accountID: "user-1",
            connectionID: "connection-1",
            snapshot: DirectChatCacheSnapshot(
                conversation: NativeDirectConversation(
                    id: "connection-1",
                    isSelfNotes: false,
                    displayName: "Mina",
                    peer: peer
                ),
                messages: [pending, staleServerMessage],
                sendStatuses: [pending.id: .failed],
                hasMoreOlder: true,
                nextCursor: "older-cursor",
                realtimeCursor: "realtime-cursor"
            )
        )

        let restored = try #require(
            await cache.load(accountID: "user-1", connectionID: "connection-1")
        )
        #expect(restored.messages == [pending, staleServerMessage])
        #expect(restored.sendStatuses[pending.id] == .failed)
        #expect(
            await cache.load(accountID: "user-2", connectionID: "connection-1") == nil
        )

        let remote = NativeDirectMessage(
            id: "remote-2",
            connectionId: "connection-1",
            sender: peer,
            type: "TEXT",
            body: "Server update",
            createdAt: "2026-08-04T12:01:00.000Z"
        )
        await cache.merge(
            accountID: "user-1",
            connectionID: "connection-1",
            page: NativeDirectMessagePageResponse(
                data: NativeDirectMessagePageData(
                    connection: restored.conversation,
                    messages: [remote]
                ),
                meta: NativeDirectMessagePageMeta(
                    hasMore: false,
                    nextCursor: nil,
                    realtimeCursor: "realtime-cursor-2"
                )
            )
        )
        let merged = try #require(
            await cache.load(accountID: "user-1", connectionID: "connection-1")
        )
        #expect(merged.messages.contains(pending))
        #expect(merged.messages.contains(remote))
        #expect(!merged.messages.contains(staleServerMessage))
        #expect(merged.sendStatuses[pending.id] == .failed)

        await cache.removeAccount("user-1")
        #expect(
            await cache.load(accountID: "user-1", connectionID: "connection-1") == nil
        )
    }

    @Test("Cached conversation opens when history sync is offline")
    @MainActor
    func cachedConversationSurvivesOfflineSync() async throws {
        let cache = DirectChatCache(inMemoryOnly: true)
        let peer = NativeChatAuthor(
            id: "peer-1",
            username: "test_002",
            nickname: "Mina",
            avatarUrl: nil
        )
        let cachedMessage = NativeDirectMessage(
            id: "cached-1",
            connectionId: "connection-1",
            sender: peer,
            type: "TEXT",
            body: "Available offline",
            createdAt: "2026-08-04T12:00:00.000Z"
        )
        await cache.save(
            accountID: "user-1",
            connectionID: "connection-1",
            snapshot: DirectChatCacheSnapshot(
                conversation: NativeDirectConversation(
                    id: "connection-1",
                    isSelfNotes: false,
                    displayName: "Mina",
                    peer: peer
                ),
                messages: [cachedMessage],
                hasMoreOlder: true,
                nextCursor: "older-cursor",
                realtimeCursor: "realtime-cursor"
            )
        )

        let transport = ChatTestTransport(failDirectHistory: true)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: cache)
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(store.isLoading == false)
        #expect(store.hasCachedSnapshot)
        #expect(store.conversation?.displayName == "Mina")
        #expect(store.messages == [cachedMessage])
    }

    @Test("Authoritative restricted history purges sensitive cached conversation")
    @MainActor
    func restrictedHistoryPurgesCachedConversation() async {
        let cache = DirectChatCache(inMemoryOnly: true)
        let peer = NativeChatAuthor(
            id: "peer-1",
            username: "test_002",
            nickname: "Mina",
            avatarUrl: nil
        )
        await cache.save(
            accountID: "user-1",
            connectionID: "connection-1",
            snapshot: DirectChatCacheSnapshot(
                conversation: NativeDirectConversation(
                    id: "connection-1",
                    isSelfNotes: false,
                    displayName: "Mina",
                    peer: peer
                ),
                messages: [
                    NativeDirectMessage(
                        id: "cached-action-context",
                        connectionId: "connection-1",
                        sender: peer,
                        type: "ACTION_INTEREST_CARD",
                        body: "Private study location",
                        createdAt: "2026-08-04T12:00:00.000Z"
                    ),
                ],
                hasMoreOlder: false,
                nextCursor: nil,
                realtimeCursor: "realtime-cursor"
            )
        )

        let transport = ChatTestTransport(directHistoryStatus: 404)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: cache)
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(store.conversation == nil)
        #expect(store.messages.isEmpty)
        #expect(store.hasCachedSnapshot == false)
        #expect(
            await cache.load(accountID: "user-1", connectionID: "connection-1") == nil
        )
    }

    @Test("Loads history and sends optimistic text")
    @MainActor
    func loadsAndSends() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(store.conversation?.displayName == "Mina")
        #expect(store.messages.count == 1)
        await store.waitForInitialSideEffects()
        #expect(await transport.readMarked == false)
        #expect(await store.markVisibleMessageRead("local-draft", using: session) == false)
        #expect(await store.markVisibleMessageRead("different-conversation", using: session) == false)
        #expect(await transport.readRequestCount == 0)
        #expect(await store.markVisibleMessageRead("msg-1", using: session))
        #expect(await store.markVisibleMessageRead("msg-1", using: session))
        #expect(await transport.readRequestCount == 1)
        #expect(await transport.readMarked)
        #expect(await transport.lastReadMessageID == "msg-1")

        let ok = await store.sendText("Hello Mina", using: session)
        #expect(ok)
        #expect(store.messages.contains(where: { $0.body == "Hello Mina" && !$0.id.hasPrefix("local-") }))
        #expect(await transport.sentBodies.contains("Hello Mina"))
        #expect(await transport.writeKeys.count == 1)
    }

    @Test("Loads earlier pages until the requested plan card is available")
    @MainActor
    func loadsEarlierPagesForPlanFocus() async throws {
        let transport = ChatTestTransport(paginatePlanHistory: true)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(store.messages.map(\.id) == ["latest-message"])
        let messageID = await store.messageID(
            forPlanID: "older-plan",
            loadingOlderUsing: session
        )

        #expect(messageID == "older-plan-message")
        #expect(store.messages.first?.id == "older-plan-message")
        #expect(!store.hasMoreOlder)
        #expect(await transport.directHistoryRequestCount == 2)
    }

    @Test("Overlapping history retracts a selected message even with no new IDs")
    @MainActor
    func overlappingHistoryRetractsQuote() async throws {
        let transport = ChatTestTransport(paginatePlanHistory: true)
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let store = DirectChatStore(cache: cache)
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        let original = try #require(store.messages.first { $0.id == "latest-message" })
        store.beginReply(to: original)
        try #require(store.replyTarget != nil && store.hasMoreOlder)
        await transport.retractOverlappingHistory()
        await store.loadOlder(using: session)
        #expect(store.replyTarget == nil)
        #expect(store.messages.count == 1 && store.messages.first?.isDeleted == true)
        #expect(store.messages.first?.body == nil)
        #expect(!store.hasMoreOlder)
        #expect(store.enqueueText("Do not send", replyTo: original, using: session) == nil)
        for _ in 0..<200 {
            if await cache.load(accountID: "user-1", connectionID: "connection-1")?.hasMoreOlder == false { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        let saved = try #require(await cache.load(accountID: "user-1", connectionID: "connection-1"))
        #expect(saved.messages == store.messages)
        #expect(!saved.hasMoreOlder && saved.nextCursor == nil)
    }

    @Test("Return hands off the first draft before the next character in the same event")
    @MainActor
    func immediateTypingDoesNotAppendToSubmittedBody() async throws {
        let transport = ChatTestTransport()
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        let focus = ChatComposerFocusController()
        let draft = ChatComposerDraft()
        let field = UITextView()
        focus.attach(field)
        var delivery: Task<Bool, Never>?
        let coordinator = ChatComposerUIKitTextView(
            draft: draft, resetVersion: draft.resetVersion, isBlocked: false,
            accessibilityLabel: "Message", focusController: focus, onHeightChange: { _ in },
            onSend: { text in
                delivery = store.enqueueText(text, onEnqueued: {
                    draft.clear()
                    focus.clearSubmittedText()
                }, using: session)
            }
        ).makeCoordinator()
        field.text = "71829"
        coordinator.textViewDidChange(field)
        let end = NSRange(location: 5, length: 0)
        #expect(!coordinator.textView(field, shouldChangeTextIn: end, replacementText: "\n"))
        #expect(field.text.isEmpty && draft.isEmpty)
        field.text += "71829"
        coordinator.textViewDidChange(field)
        #expect(try await #require(delivery).value)
        #expect(draft.text == "71829" && field.text == "71829")
        #expect(await transport.sentBodies == ["71829"])
    }

    @Test("A receipt for the first of two identical messages leaves the second in flight")
    @MainActor
    func identicalTextReceiptsRetireOnlyTheirOwnRow() async throws {
        let transport = ChatTestTransport(holdTextSends: true)
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = URL(string: "https://api.sideseat.test")!
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        let first = Task { await store.sendText("Same", using: session) }
        defer { Task { await transport.releaseTextSends() } }
        for _ in 0..<400 where await transport.pendingTextSendCount < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.pendingTextSendCount == 1)
        let firstID = try #require(store.messages.first { $0.id.hasPrefix("local-") }?.id)
        let second = Task { await store.sendText("Same", using: session) }
        for _ in 0..<400 where await transport.pendingTextSendCount < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.pendingTextSendCount == 2)
        let nextID = try #require(store.messages.first { $0.id.hasPrefix("local-") && $0.id != firstID }?.id)
        await transport.releaseFirstTextSend()
        #expect(await first.value)
        #expect(store.sendStatuses[firstID] == nil)
        #expect(store.sendStatuses[nextID] == .sending)
        #expect(store.messages.contains { $0.id == nextID })
        #expect(store.messages.filter { $0.body == "Same" }.count == 2)
        await transport.releaseTextSends()
        #expect(await second.value)
        let delivered = store.messages.filter { $0.body == "Same" }
        #expect(Set(delivered.map(\.id)).count == 2)
        #expect(delivered.allSatisfy { !$0.id.hasPrefix("local-") && store.sendStatuses[$0.id] == .sent })
    }

    @Test("A refreshing history page cannot erase a send confirmed after the request started")
    @MainActor
    func postReceiptSurvivesEarlierHistory() async throws {
        let transport = ChatTestTransport()
        await transport.showPrivateAnswerCard()
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let store = DirectChatStore(cache: cache)
        let url = URL(string: "https://api.sideseat.test")!
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        await transport.holdPrivateHistory()
        let refresh = Task {
            await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        }
        defer { Task { await transport.releasePrivateHistory() } }
        for _ in 0..<400 where await transport.directHistoryRequestCount < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.directHistoryRequestCount == 2)
        try #require(await store.sendText("After refresh started", using: session))
        let sent = try #require(store.messages.first { $0.body == "After refresh started" })
        await transport.releasePrivateHistory()
        await refresh.value
        let expected = Set(["feedback-card", "arriving-message", sent.id])
        #expect(Set(store.messages.map(\.id)) == expected)
        #expect(store.sendStatuses[sent.id] == .sent)
        let latest = try #require(await cache.load(accountID: "user-1", connectionID: "connection-1"))
        #expect(Set(latest.messages.map(\.id)) == expected)
        await cache.save(accountID: "user-1", connectionID: "connection-1", snapshot: DirectChatCacheSnapshot(
            conversation: latest.conversation, messages: [], hasMoreOlder: false, nextCursor: nil,
            realtimeCursor: nil, savedAt: latest.savedAt.addingTimeInterval(-1)
        ))
        let preserved = try #require(await cache.load(accountID: "user-1", connectionID: "connection-1"))
        #expect(preserved.messages == latest.messages)
    }

    @Test("Logging in again as the same user isolates a late receipt and preserves the retry key")
    @MainActor
    func lateReceiptCannotCrossLogin() async throws {
        let oldTransport = ChatTestTransport(holdTextSends: true)
        let oldSession = try await chatSession(transport: oldTransport)
        let newSession = try await chatSession(transport: ChatTestTransport())
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = URL(string: "https://api.sideseat.test")!
        await store.load(connectionID: "connection-1", using: oldSession, apiBaseURL: url, enableRealtime: false)
        let send = Task { await store.sendText("Previous login", using: oldSession) }
        defer { Task { await oldTransport.releaseTextSends() } }
        for _ in 0..<400 where await oldTransport.pendingTextSendCount < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await oldTransport.pendingTextSendCount == 1)
        let local = try #require(store.messages.first { $0.id.hasPrefix("local-") })
        await store.load(connectionID: "connection-1", using: newSession, apiBaseURL: url, enableRealtime: false)
        await oldTransport.releaseTextSends()
        #expect(await send.value == false)
        #expect(store.sendStatuses[local.id] == .failed)
        #expect(store.messages.filter { $0.body == "Previous login" } == [local])
        var enqueued = false
        let accepted = await store.sendText("Stale session", onEnqueued: { enqueued = true }, using: oldSession)
        #expect(!accepted && !enqueued)
        #expect(await oldTransport.sentBodies == ["Previous login"])
    }

    @Test("An identical history row confirms neither the unsent draft nor a different failed send")
    func identicalHistoryCannotDetermineReceiptIdentity() {
        func row(_ id: String, _ author: String) -> NativeDirectMessage {
            NativeDirectMessage(
                id: id, connectionId: "connection-1",
                sender: NativeChatAuthor(id: author, username: "test", nickname: nil, avatarUrl: nil),
                type: "TEXT", body: "Same", createdAt: "2026-08-04T12:01:00.000Z"
            )
        }
        let merged = DirectChatPageReconciler.reconcile(
            cached: [row("local-a", "user-1"), row("local-b", "user-1"), row("local-c", "user-2")],
            sendStatuses: ["local-a": .sending, "local-b": .failed, "local-c": .failed],
            remote: [row("remote", "user-1")], hasMore: false, accountID: "user-1"
        )
        #expect(merged.messages.map(\.id) == ["local-a", "local-b", "remote"])
        #expect(merged.sendStatuses == ["local-a": .sending, "local-b": .failed, "remote": .sent])
    }

    @Test("Keeps consecutive text sends responsive on a slow connection")
    @MainActor
    func consecutiveSendsStayOptimistic() async throws {
        let transport = ChatTestTransport(holdTextSends: true)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        let initialIDs = Set(store.messages.map(\.id))
        let first = Task { await store.sendText("First message", using: session) }
        let second = Task { await store.sendText("Second message", using: session) }

        for _ in 0..<100 where await transport.pendingTextSendCount < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await transport.pendingTextSendCount == 2)

        let optimisticBodies = Set(
            store.messages
                .filter { $0.id.hasPrefix("local-") }
                .compactMap(\.body)
        )
        #expect(optimisticBodies == ["First message", "Second message"])
        #expect(store.isSending == false)
        #expect(
            store.consumeScrollDecision(previousIDs: initialIDs, isNearBottom: true)
                == .scrollToBottom(animated: true)
        )
        let optimisticIDs = Set(store.messages.map(\.id))

        await transport.releaseTextSends()
        #expect(await first.value)
        #expect(await second.value)
        #expect(Set(await transport.sentBodies) == ["First message", "Second message"])
        #expect(store.messages.allSatisfy { !$0.id.hasPrefix("local-") })
        #expect(
            store.consumeScrollDecision(previousIDs: optimisticIDs, isNearBottom: true)
                == .none
        )
    }

    @Test("A delayed send cannot clear a newer reply target")
    @MainActor
    func delayedSendPreservesNewReply() async throws {
        let transport = ChatTestTransport(holdTextSends: true)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )
        let originalReply = try #require(store.messages.first)
        let newerReply = NativeDirectMessage(
            id: "msg-newer-reply",
            connectionId: "connection-1",
            sender: originalReply.sender,
            type: "TEXT",
            body: "A newer question",
            createdAt: "2026-07-17T12:02:00.000Z"
        )

        store.beginReply(to: originalReply)
        let send = Task {
            await store.sendText("First reply", replyTo: originalReply, using: session)
        }
        for _ in 0..<100 where await transport.pendingTextSendCount < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await transport.pendingTextSendCount == 1)

        store.beginReply(to: newerReply)
        #expect(store.replyTarget?.id == newerReply.id)

        await transport.releaseTextSends()
        #expect(await send.value)
        #expect(store.replyTarget?.id == newerReply.id)
    }

    @Test("A failed optimistic text remains retryable without duplication")
    @MainActor
    func failedTextRetriesInPlace() async throws {
        let transport = ChatTestTransport(textSendFailures: 1)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(await store.sendText("Retry me", using: session) == false)
        let failed = try #require(store.messages.first(where: { $0.body == "Retry me" }))
        #expect(failed.id.hasPrefix("local-"))
        #expect(store.sendStatuses[failed.id] == .failed)

        #expect(await store.retryFailedSend(failed.id, using: session))
        #expect(store.messages.filter { $0.body == "Retry me" }.count == 1)
        #expect(store.messages.allSatisfy { !$0.id.hasPrefix("local-") })
        #expect(await transport.sentBodies == ["Retry me"])
        #expect(await transport.writeKeys == [failed.id, failed.id])
    }

    @Test("Sends a reply with replyToId and soft-deletes own messages")
    @MainActor
    func repliesAndDeletes() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        let peerMessage = try #require(store.messages.first)
        store.beginReply(to: peerMessage)
        #expect(store.replyTarget?.id == "msg-1")

        let replied = await store.sendText("Sounds good", using: session)
        #expect(replied)
        #expect(store.replyTarget == nil)
        #expect(await transport.lastReplyToId == "msg-1")
        #expect(store.messages.contains(where: { $0.body == "Sounds good" && $0.replyTo?.id == "msg-1" }))

        let own = try #require(store.messages.first(where: { $0.body == "Sounds good" }))
        let deleted = await store.deleteMessage(own.id, using: session)
        #expect(deleted)
        #expect(await transport.deletedMessageID == own.id)
        #expect(store.messages.contains(where: { $0.id == own.id && $0.isDeleted }))
    }

    @MainActor
    private func attachmentSession(_ transport: DirectAttachmentTransport) async throws -> SessionStore {
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(deployment: .development, apiBaseURL: URL(string: "https://api.sideseat.test")!,
                                            bundleIdentifier: "app.sideseat.mobile.tests", appVersion: "1", buildNumber: "1"),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(id: "chat-attachments", name: "Test", appVersion: "1", platformVersion: "17")
        )
        await session.login(identifier: "test_001", password: "fixture")
        try #require(session.currentUser != nil)
        return session
    }

    @Test("A photo upload finishing after deletion cannot restore the removed quote in a failed draft")
    @MainActor
    func uploadRespectsRetractionWhileSuspended() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        try #require(await store.sendImage(data: Data([1]), mimeType: "image/jpeg", fileName: "first.jpg",
                                           caption: "Removed", using: session))
        let first = try #require(store.messages.first { $0.body == "Removed" })
        store.beginReply(to: first)
        await api.holdNext(.upload)
        await api.dropNext(.message)
        let send = Task {
            await store.sendImage(data: Data([2]), mimeType: "image/jpeg", fileName: "second.jpg",
                                  caption: "Keep", using: session)
        }
        defer { Task { await api.release() } }
        try await api.waitUntilHeld()
        try #require(await store.deleteMessage(first.id, using: session))
        await api.release()
        #expect(await send.value == false)
        let failed = try #require(store.messages.first { $0.body == "Keep" })
        #expect(store.sendStatuses[failed.id] == .failed && failed.imageUrl != nil)
        #expect(failed.replyTo?.id == first.id && failed.replyTo?.deletedAt != nil)
        #expect(failed.replyTo?.body == nil)
    }

    @Test("A photo retries only its unfinished stage and keeps the original reply and key across restart")
    @MainActor
    func imageRetriesUploadThenPost() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let cache = DirectChatCache(inMemoryOnly: true)
        let url = try #require(URL(string: "https://api.sideseat.test"))
        let store = DirectChatStore(cache: cache)
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        store.beginReply(to: try #require(store.messages.first))
        await api.dropNext(.upload)
        let sent = await store.sendImage(data: Data([1, 2, 3]), mimeType: "image/jpeg", fileName: "photo.jpg",
                                         caption: "Original", actionContextID: "context-A", using: session)
        #expect(!sent)
        let draft = try #require(store.messages.first { $0.type == "IMAGE" })
        #expect(draft.imageUrl == nil && store.canRetryAttachment(draft, using: session))
        #expect(await api.posts.isEmpty)
        await api.dropNext(.message)
        #expect(await store.retryFailedSend(draft.id, using: session) == false)
        let uploaded = try #require(store.messages.first { $0.id == draft.id })
        #expect(uploaded.imageUrl != nil && store.canRetryAttachment(uploaded, using: session))
        for _ in 0..<150 {
            let snapshot = await cache.load(accountID: "user-1", connectionID: "connection-1")
            if snapshot?.sendStatuses[draft.id] == .failed,
               snapshot?.messages.first(where: { $0.id == draft.id })?.imageUrl != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let reopened = DirectChatStore(cache: cache)
        await reopened.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        #expect(await reopened.retryFailedSend(draft.id, using: session))
        #expect(await reopened.retryFailedSend(draft.id, using: session) == false)
        let uploads = await api.uploadKeys
        let posts = await api.posts
        #expect(uploads.count == 2 && Set(uploads).count == 1 && uploads.first != draft.id)
        #expect(await api.postKeys == [draft.id, draft.id])
        #expect(await api.receiptCount == 1)
        #expect(posts.count == 2 && posts.first == posts.last)
        #expect(posts.first?.body == "Original" && posts.first?.imageUrl == uploaded.imageUrl)
        #expect(posts.first?.replyToId == "msg-1" && posts.first?.actionContextId == "context-A")
        #expect(reopened.messages.filter { $0.type == "IMAGE" }.count == 1)
        #expect(reopened.sendStatuses[draft.id] == nil)
    }

    @Test("A photo upload finishing after changing conversations never posts to the next chat")
    @MainActor
    func uploadCannotFollowConversationSwitch() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        await api.holdNext(.upload)
        let sending = Task {
            await store.sendImage(data: Data([42]), mimeType: "image/jpeg", fileName: "photo.jpg", using: session)
        }
        try await api.waitUntilHeld()
        await store.load(connectionID: "connection-2", using: session, apiBaseURL: url, enableRealtime: false)
        await api.release()
        #expect(await sending.value == false)
        #expect(await api.posts.isEmpty)
        #expect(store.conversation?.id == "connection-2" && store.sendIssue == nil)
        #expect(!store.messages.contains { $0.type == "IMAGE" })
    }

    @Test("A late upload error after signing in again cannot label the new login's draft as failed")
    @MainActor
    func uploadFailureBelongsToOriginalLogin() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        await api.holdNext(.upload)
        await api.dropNext(.upload)
        let sending = Task {
            await store.sendImage(data: Data([42]), mimeType: "image/jpeg", fileName: "photo.jpg", using: session)
        }
        try await api.waitUntilHeld()
        await session.login(identifier: "test_001", password: "fixture")
        await api.release()
        #expect(await sending.value == false)
        #expect(store.sendIssue == nil)
        #expect(await store.sendLocation(latitude: 50, longitude: 11, using: session) == false)
        #expect(await api.posts.isEmpty)
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        if let orphaned = store.messages.first(where: { $0.type == "IMAGE" }) {
            #expect(orphaned.imageUrl == nil)
            #expect(!store.canRetryAttachment(orphaned, using: session))
            #expect(await store.retryFailedSend(orphaned.id, using: session) == false)
        }
    }

    @Test("A pin retry retains the same coordinates, reply and context despite a newer draft")
    @MainActor
    func locationRetryIsInPlace() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: url, enableRealtime: false)
        let peer = try #require(store.messages.first)
        store.beginReply(to: peer)
        await api.dropNext(.message)
        let sent = await store.sendLocation(latitude: 48.137, longitude: 11.575, name: "Library",
                                            actionContextID: "context-A", using: session)
        #expect(!sent)
        let failed = try #require(store.messages.first { $0.type == "LOCATION" })
        #expect(store.canRetryAttachment(failed, using: session))
        store.beginReply(to: peer)
        await api.holdNext(.message)
        let retry = Task { await store.retryFailedSend(failed.id, using: session) }
        try await api.waitUntilHeld()
        #expect(await store.retryFailedSend(failed.id, using: session) == false)
        await api.release()
        #expect(await retry.value)
        let posts = await api.posts
        #expect(posts.count == 2 && posts.first == posts.last)
        #expect(posts.first?.locationLat == 48.137 && posts.first?.locationLng == 11.575)
        #expect(posts.first?.locationName == "Library" && posts.first?.replyToId == peer.id)
        #expect(posts.first?.actionContextId == "context-A")
        #expect(await api.postKeys == [failed.id, failed.id])
        #expect(await api.receiptCount == 1)
        #expect(store.replyTarget?.id == peer.id)
        #expect(store.messages.filter { $0.type == "LOCATION" }.count == 1)
        #expect(store.sendIssue == nil && !store.isSending)
    }

    @Test("Two delivered pins block new messages but allow reconciliation of the second pin's lost receipt")
    @MainActor
    func locationRetryAtReplyLimit() async throws {
        let api = DirectAttachmentTransport()
        let session = try await attachmentSession(api)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-2", using: session, apiBaseURL: url, enableRealtime: false)
        #expect(await store.sendLocation(latitude: 49, longitude: 11, name: "First", using: session))
        await api.dropNext(.message)
        #expect(await store.sendLocation(latitude: 50, longitude: 12, name: "Second", using: session) == false)
        let failed = try #require(store.messages.first { store.sendStatuses[$0.id] == .failed })
        await store.refreshMessages(using: session)
        #expect(store.isUnrepliedSendBlocked)
        #expect(await store.sendLocation(latitude: 51, longitude: 13, using: session) == false)
        #expect(await store.retryFailedSend(failed.id, using: session))
        let keys = await api.postKeys
        #expect(keys.count == 3 && Array(keys.suffix(2)) == [failed.id, failed.id])
        #expect(await api.receiptCount == 2)
        #expect(store.messages.filter { $0.type == "LOCATION" }.count == 2)
        #expect(store.sendStatuses[failed.id] == nil && store.isUnrepliedSendBlocked)
    }

    @Test("A delayed pin retry cannot unlock or alter another account's in-flight pin")
    @MainActor
    func previousLoginCannotFinishLocationRetry() async throws {
        let oldAPI = DirectAttachmentTransport()
        let newAPI = DirectAttachmentTransport(userID: "user-2")
        let first = try await attachmentSession(oldAPI)
        let second = try await attachmentSession(newAPI)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        let url = try #require(URL(string: "https://api.sideseat.test"))
        await store.load(connectionID: "connection-1", using: first, apiBaseURL: url, enableRealtime: false)
        await oldAPI.dropNext(.message)
        _ = await store.sendLocation(latitude: 48, longitude: 11, name: "First", using: first)
        let failed = try #require(store.messages.first { $0.type == "LOCATION" })
        #expect(await store.retryFailedSend(failed.id, using: second) == false)
        await oldAPI.holdNext(.message)
        let retry = Task { await store.retryFailedSend(failed.id, using: first) }
        try await oldAPI.waitUntilHeld()
        await store.load(connectionID: "connection-1", using: second, apiBaseURL: url, enableRealtime: false)
        await newAPI.holdNext(.message)
        let pin = Task { await store.sendLocation(latitude: 50, longitude: 12, name: "Second", using: second) }
        try await newAPI.waitUntilHeld()
        await oldAPI.release()
        #expect(await retry.value == false)
        #expect(store.isSending && store.sendIssue == nil)
        #expect(!store.messages.contains { $0.location?.name == "First" })
        await newAPI.release()
        #expect(await pin.value)
        #expect(store.messages.compactMap { $0.location?.name } == ["Second"])
        #expect(await newAPI.receiptCount == 1)
    }

    @Test("Sends a location pin and reports a peer message")
    @MainActor
    func locationAndReport() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        let sent = await store.sendLocation(
            latitude: 48.137,
            longitude: 11.575,
            name: "Marienplatz, Munich",
            using: session
        )
        #expect(sent)
        #expect(await transport.lastLocationLat == 48.137)
        #expect(await transport.lastLocationLng == 11.575)
        #expect(await transport.lastLocationName == "Marienplatz, Munich")
        #expect(store.messages.contains(where: {
            $0.type == "LOCATION"
                && $0.location?.latitude == 48.137
                && $0.location?.name == "Marienplatz, Munich"
        }))

        let peer = try #require(store.messages.first(where: { $0.sender.id == "peer-1" }))
        let failure = await store.reportMessage(
            peer,
            reason: .spam,
            details: "Looks like spam",
            using: session
        )
        #expect(failure == nil)
        #expect(await transport.lastReportMessageID == "msg-1")
        #expect(await transport.lastReportReason == "SPAM")
    }

    @Test("Accepting a plan invalidates calendar, plans, and inbox state")
    @MainActor
    func acceptingPlanPublishesRefreshes() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        let probe = ChatNotificationProbe()
        let names: [Notification.Name] = [
            .sideSeatCalendarNeedsRefresh,
            .sideSeatPlansNeedsRefresh,
            .sideSeatInboxNeedsRefresh,
        ]
        let observers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { notification in
                probe.record(notification.name)
            }
        }
        defer {
            observers.forEach(NotificationCenter.default.removeObserver)
        }

        #expect(await store.acceptPlan("plan-accepted", using: session))
        #expect(await transport.acceptedPlanIDs == ["plan-accepted"])
        #expect(probe.received(.sideSeatCalendarNeedsRefresh))
        #expect(probe.received(.sideSeatPlansNeedsRefresh))
        #expect(probe.received(.sideSeatInboxNeedsRefresh))
    }

    @Test("Blocking immediately clears chat and refreshes plan-backed surfaces")
    @MainActor
    func blockingClearsChatAndRefreshesPlanSurfaces() async {
        let cache = DirectChatCache(inMemoryOnly: true)
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = DirectChatStore(cache: cache)
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )
        #expect(store.conversation != nil)
        #expect(
            await cache.load(accountID: "user-1", connectionID: "connection-1") != nil
        )

        let probe = ChatNotificationProbe()
        let names: [Notification.Name] = [
            .sideSeatCalendarNeedsRefresh,
            .sideSeatPlansNeedsRefresh,
            .sideSeatInboxNeedsRefresh,
        ]
        let observers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { notification in
                probe.record(notification.name)
            }
        }
        defer { observers.forEach(NotificationCenter.default.removeObserver) }

        #expect(await store.blockPeer(using: session))
        #expect(store.conversation == nil)
        #expect(store.messages.isEmpty)
        #expect(
            await cache.load(accountID: "user-1", connectionID: "connection-1") == nil
        )
        #expect(probe.received(.sideSeatCalendarNeedsRefresh))
        #expect(probe.received(.sideSeatPlansNeedsRefresh))
        #expect(probe.received(.sideSeatInboxNeedsRefresh))
    }

    @Test("Plan mutations select v2 only from the authoritative coordination policy")
    @MainActor
    func planMutationNetworkRouting() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        let v2 = planFixture(
            id: "revision-v2",
            commitmentID: "commitment-v2",
            contextID: "context-v2",
            coordinationPolicy: "CREATOR_GATED_V2"
        )
        _ = await store.acceptPlan(v2, using: session)
        _ = await store.declinePlan(v2, using: session)
        _ = await store.withdrawPlan(v2, using: session)

        // DB-05 may backfill these stable identifiers on a DIRECT_V1 Plan.
        // They must never be treated as proof that the v2 routes own it.
        let legacy = planFixture(
            id: "revision-legacy",
            commitmentID: "legacy-commitment",
            contextID: "legacy-context",
            coordinationPolicy: "DIRECT_CONVERSATION_V1"
        )
        _ = await store.acceptPlan(legacy, using: session)
        _ = await store.declinePlan(legacy, using: session)

        #expect(await transport.planMutationRequests == [
            "POST /api/v1/action-coordination/v2/plans/revision-v2/accept",
            "POST /api/v1/action-coordination/v2/plans/revision-v2/decline",
            "DELETE /api/v1/action-coordination/v2/plans/revision-v2",
            "POST /api/v1/plans/revision-legacy/accept",
            "POST /api/v1/plans/revision-legacy/decline",
        ])
    }

    @Test("Counter target requires both identifiers and the creator-gated policy")
    func counterTargetRouting() {
        let v2 = planFixture(
            id: "revision-v2",
            commitmentID: "commitment-v2",
            contextID: "context-v2",
            coordinationPolicy: "CREATOR_GATED_V2"
        )
        #expect(PlanSubmissionTarget.counter(for: v2) == .actionCounter(
            revisionID: "revision-v2",
            commitmentID: "commitment-v2",
            contextID: "context-v2"
        ))
        #expect(
            PlanSubmissionTarget.counter(for: planFixture(
                id: "revision-legacy",
                commitmentID: "legacy-commitment",
                contextID: "legacy-context",
                coordinationPolicy: "DIRECT_CONVERSATION_V1"
            )) == .legacyCounter(planID: "revision-legacy")
        )
    }

    @Test("Plan recovery can focus a commitment without a revision")
    func commitmentOnlySubmissionFocus() {
        let result = PlanSubmissionResult(
            connectionID: "connection-winning",
            commitmentID: "commitment-winning",
            revisionID: nil,
            contextID: nil
        )
        #expect(
            result.focus == .plan(
                commitmentID: "commitment-winning",
                revisionID: nil
            )
        )
    }

    @Test("Structured workflow cards cannot use generic message deletion")
    func structuredCardsAreNotUserDeletable() {
        let sender = NativeChatAuthor(
            id: "user-1",
            username: "viewer",
            nickname: "Viewer",
            avatarUrl: nil
        )
        let structuredTypes = [
            "AVAILABILITY_CARD",
            "SCHEDULE_SHARE_CARD",
            "ACTION_INTEREST_CARD",
            "PLAN_REQUEST_CARD",
            "PLAN_CONFIRMED_CARD",
            "SYSTEM",
        ]

        for type in structuredTypes {
            let message = NativeDirectMessage(
                id: "message-\(type)",
                connectionId: "connection-1",
                sender: sender,
                type: type,
                body: nil,
                createdAt: "2026-08-31T12:00:00.000Z"
            )
            #expect(message.supportsUserDeletion == false)
        }

        for type in ["TEXT", "IMAGE", "LOCATION"] {
            let message = NativeDirectMessage(
                id: "message-\(type)",
                connectionId: "connection-1",
                sender: sender,
                type: type,
                body: nil,
                createdAt: "2026-08-31T12:00:00.000Z"
            )
            #expect(message.supportsUserDeletion)
        }
    }

    @Test("A private plan reply stays on its older chat page and only retries the latest choice",
          arguments: ["outcome", "meet-again"])
    @MainActor
    func privateAnswerKeepsHistory(_ kind: String) async throws {
        let transport = ChatTestTransport(paginatePlanHistory: true)
        await transport.showPrivateAnswerCard()
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        #expect(store.messages.map(\.id) == ["latest-message"])
        await store.loadOlder(using: session)
        let rows = ["feedback-card", "latest-message"]
        #expect(store.messages.map(\.id) == rows)
        let initialReads = await transport.directHistoryRequestCount
        let outcome = kind == "outcome"
        let choiceA = outcome ? "DID_NOT_OCCUR" : "YES"
        let choiceB = outcome ? "PREFER_NOT_TO_SAY" : "NO"
        func send(_ value: String) async throws -> Bool {
            let card = try #require(store.messages.first?.planRequest)
            if outcome { return await store.recordOutcome(value, for: card, using: session) }
            return await store.recordMeetAgain(value, for: card, using: session)
        }
        func answer() -> String? {
            let card = store.messages.first?.planRequest
            return outcome ? card?.viewerOutcome : card?.viewerMeetAgain
        }

        #expect(try await !send(choiceA))
        let cardID = try #require(store.messages.first?.planRequest?.id)
        let firstError = store.outcomeFeedback[cardID]
        #expect((firstError?.issue != nil) == outcome)
        #expect(try await !send(choiceA))
        if outcome { #expect(store.outcomeFeedback[cardID]?.id != firstError?.id) }
        #expect(answer() == (outcome ? "OCCURRED" : nil))
        #expect(try await send(choiceB))
        #expect(answer() == choiceB)
        #expect(try await send(choiceA))
        #expect(answer() == choiceA)
        // A replay can reflect a more recent answer from another device.
        #expect(try await send(choiceB))
        #expect(answer() == (outcome ? "OCCURRED" : "WITHDRAWN"))
        if outcome {
            let confirmation = try #require(store.outcomeFeedback[cardID])
            #expect(confirmation.issue == nil)
        }
        #expect(store.messages.map(\.id) == rows)
        #expect(await transport.directHistoryRequestCount == initialReads)
        let keys = await transport.planMutationIdempotencyKeys
        try #require(keys.count == 5)
        #expect(keys[0] == keys[1])
        #expect(Set(keys).count == 4)
        #expect(store.planIssue == nil)
    }

    @Test("An earlier chat refresh preserves a confirmed private answer and still delivers other messages",
          arguments: ["outcome", "meet-again"])
    @MainActor
    func privateAnswerSurvivesEarlierRefresh(_ kind: String) async throws {
        let transport = ChatTestTransport()
        await transport.showPrivateAnswerCard()
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let store = DirectChatStore(cache: cache)
        let baseURL = URL(string: "https://api.sideseat.test")!
        let outcome = kind == "outcome"
        let choice = outcome ? "DID_NOT_OCCUR" : "YES"
        func answer(_ rows: [NativeDirectMessage]) -> String? {
            let plan = rows.first?.planRequest
            return outcome ? plan?.viewerOutcome : plan?.viewerMeetAgain
        }

        await store.load(connectionID: "connection-1", using: session, apiBaseURL: baseURL, enableRealtime: false)
        let original = answer(store.messages)
        #expect(store.messages.map(\.id) == ["feedback-card"])
        await transport.holdPrivateHistory()
        let refresh = Task {
            await store.load(connectionID: "connection-1", using: session, apiBaseURL: baseURL, enableRealtime: false)
        }
        defer { Task { await transport.releasePrivateHistory() } }
        for _ in 0..<400 where await transport.directHistoryRequestCount < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await transport.directHistoryRequestCount == 2)
        #expect(store.hasCachedSnapshot && !store.isLoading)
        if let plan = store.messages.first?.planRequest {
            if outcome {
                #expect(await store.recordOutcome(choice, for: plan, using: session))
            } else {
                #expect(await store.recordMeetAgain(choice, for: plan, using: session))
            }
        } else {
            Issue.record("The cached Plan was missing during the refresh")
        }
        #expect(answer(store.messages) == choice)
        await transport.releasePrivateHistory()
        await refresh.value
        let ids = ["feedback-card", "arriving-message"]
        #expect(store.messages.map(\.id) == ids)
        #expect(answer(store.messages) == choice)
        // Include any deferred cache write scheduled by the earlier receipt.
        try await Task.sleep(for: .milliseconds(180))
        let cached = await cache.load(accountID: "user-1", connectionID: "connection-1")
        #expect(cached?.messages.map(\.id) == ids)
        #expect(answer(cached?.messages ?? []) == choice)

        // A read started after this save can reflect a subsequent change on another device.
        await store.load(connectionID: "connection-1", using: session, apiBaseURL: baseURL, enableRealtime: false)
        #expect(store.messages.map(\.id) == ids)
        #expect(answer(store.messages) == original)
    }

    @Test("A cancellation updates all cards without discarding the older page or reloading chat")
    @MainActor
    func cancellationPreservesPagedHistory() async throws {
        let transport = ChatTestTransport(paginatePlanHistory: true)
        await transport.showOutgoingProposal(accepted: true)
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let store = DirectChatStore(cache: cache)
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        #expect(store.hasMoreOlder)
        await store.loadOlder(using: session)
        let ids = ["older-text", "outgoing-card", "confirmed-card"]
        #expect(store.messages.map(\.id) == ids)
        #expect(store.messages.compactMap { $0.planRequest?.status } == ["ACCEPTED", "ACCEPTED"])
        let plan = try #require(store.messages.last?.planRequest)
        #expect(await store.cancelPlan(plan, reasonCode: nil, note: "Later", using: session))
        #expect(await transport.directHistoryRequestCount == 2)
        #expect(store.messages.map(\.id) == ids)
        #expect(!store.hasMoreOlder)
        #expect(store.messages.compactMap { $0.planRequest?.status } == ["CANCELED", "CANCELED"])
        #expect(store.planIssue == nil)
        for _ in 0..<200 {
            let saved = await cache.load(accountID: "user-1", connectionID: "connection-1")
            if saved?.messages.last?.planRequest?.status == "CANCELED" { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        let cached = try #require(await cache.load(accountID: "user-1", connectionID: "connection-1"))
        #expect(cached.messages == store.messages)
        #expect(!cached.hasMoreOlder)
    }

    @Test("A chat refresh started before cancellation keeps the receipt and delivers arriving text")
    @MainActor
    func cancellationSurvivesEarlierRefresh() async throws {
        let transport = ChatTestTransport()
        await transport.showOutgoingProposal(accepted: true)
        let session = try await chatSession(transport: transport)
        let cache = DirectChatCache(inMemoryOnly: true)
        let store = DirectChatStore(cache: cache)
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        let plan = try #require(store.messages.last?.planRequest)
        #expect(plan.status == "ACCEPTED")
        await transport.holdPrivateHistory()
        let refresh = Task { await store.refreshMessages(using: session) }
        defer { Task { await transport.releasePrivateHistory() } }
        for _ in 0..<400 where await transport.directHistoryRequestCount < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        try #require(await transport.directHistoryRequestCount == 2)
        #expect(await store.cancelPlan(plan, reasonCode: nil, note: "Later", using: session))
        #expect(await transport.directHistoryRequestCount == 2)
        #expect(store.messages.first?.planRequest?.status == "CANCELED")
        await transport.releasePrivateHistory()
        await refresh.value
        #expect(store.messages.map(\.id) == ["outgoing-card", "arriving-message"])
        #expect(store.messages.first?.planRequest?.status == "CANCELED")
        for _ in 0..<200 {
            let saved = await cache.load(accountID: "user-1", connectionID: "connection-1")
            if saved?.messages.last?.id == "arriving-message" { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        let cached = try #require(await cache.load(accountID: "user-1", connectionID: "connection-1"))
        #expect(cached.messages == store.messages)
    }

    @Test("A cancellation receipt for a different plan cannot change the visible chat card")
    @MainActor
    func cancellationRejectsMismatchedReceipt() async throws {
        let transport = ChatTestTransport()
        await transport.showOutgoingProposal(accepted: true, mismatchedReceipt: true)
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(connectionID: "connection-1", using: session,
                         apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false)
        let original = store.messages
        let plan = try #require(original.last?.planRequest)
        #expect(await store.cancelPlan(plan, reasonCode: nil, note: "Later", using: session) == false)
        #expect(await transport.cancellationInputs == [["expectedStatus": "ACCEPTED", "note": "Later"]])
        #expect(store.messages == original)
        #expect(store.planIssue != nil)
        #expect(!store.isActingOnPlan)
    }

    @Test("A pending withdrawal cannot silently cancel a plan accepted by the peer")
    @MainActor
    func staleWithdrawalRequiresConfirmedCancellation() async throws {
        let transport = ChatTestTransport()
        await transport.showOutgoingProposal()
        let session = try await chatSession(transport: transport)
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1", using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!, enableRealtime: false
        )
        let pending = try #require(store.messages.last?.planRequest)
        #expect(pending.proposer.id == "user-1")
        #expect(pending.status == "PENDING")
        let path = "POST /api/v1/plans/\(pending.id)/cancel"
        let initialReads = await transport.directHistoryRequestCount

        // The peer accepts between presentation and the first POST. A 409 must
        // reload the card and wait for an explicit, newly informed decision.
        #expect(await store.cancelPlan(pending, reasonCode: nil, note: " Later ", using: session) == false)
        #expect(await transport.directHistoryRequestCount == initialReads + 1)
        let accepted = try #require(store.messages.last?.planRequest)
        #expect(accepted.id == pending.id)
        #expect(accepted.status == "ACCEPTED")
        #expect(store.planIssue == AppLocalization.string("This plan changed. Review it before cancelling."))
        #expect(!store.isActingOnPlan)
        #expect(await transport.planMutationRequests == [path])
        #expect(await transport.cancellationInputs == [["expectedStatus": "PENDING", "note": "Later"]])

        // Even another tap in the old sheet cannot submit the changed state.
        #expect(await store.cancelPlan(pending, reasonCode: nil, note: "Later", using: session) == false)
        #expect(await transport.planMutationRequests == [path])
        #expect(await store.cancelPlan(accepted, reasonCode: nil, note: "Later", using: session) == true)
        #expect(await transport.planMutationRequests == [path, path])
        #expect(await transport.cancellationInputs == [
            ["expectedStatus": "PENDING", "note": "Later"],
            ["expectedStatus": "ACCEPTED", "note": "Later"],
        ])
        let keys = await transport.planMutationIdempotencyKeys
        #expect(keys.count == 2 && Set(keys).count == 2 && !keys.contains(""))
        #expect(store.messages.last?.planRequest?.status == "CANCELED")
        #expect(store.planIssue == nil)
    }

    @Test("Retryable Plan conflicts preserve the original idempotency key")
    @MainActor
    func retryablePlanConflictKeepsIdempotencyKey() async {
        let transport = ChatTestTransport(planMutationRetryableConflicts: 1)
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")
        let store = DirectChatStore(cache: DirectChatCache(inMemoryOnly: true))
        await store.load(
            connectionID: "connection-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )
        let plan = planFixture(
            id: "revision-v2",
            commitmentID: "commitment-v2",
            contextID: "context-v2",
            coordinationPolicy: "CREATOR_GATED_V2"
        )

        #expect(await store.acceptPlan(plan, using: session) == false)
        #expect(await store.acceptPlan(plan, using: session) == true)
        let keys = await transport.planMutationIdempotencyKeys
        #expect(keys.count == 2)
        #expect(keys.first == keys.last)
    }

    private func planFixture(
        id: String,
        commitmentID: String?,
        contextID: String?,
        coordinationPolicy: String?
    ) -> NativePlanRequest {
        NativePlanRequest(
            id: id,
            connectionId: "connection-1",
            commitmentId: commitmentID,
            originContextId: contextID,
            coordinationPolicy: coordinationPolicy,
            status: "PENDING",
            planType: "STUDY",
            title: "Review",
            location: nil,
            message: nil,
            startTime: "2026-09-01T10:00:00.000Z",
            endTime: "2026-09-01T11:00:00.000Z",
            proposer: NativePlanAuthor(id: "peer-1", username: "peer", nickname: nil, avatarUrl: nil),
            receiver: NativePlanAuthor(id: "user-1", username: "viewer", nickname: nil, avatarUrl: nil),
            counterOfId: nil,
            availabilityShareId: nil,
            scheduleShareLinkId: nil,
            createdAt: "2026-08-31T10:00:00.000Z",
            updatedAt: "2026-08-31T10:00:00.000Z"
        )
    }
}

@Suite("Community chat store")
struct CommunityChatStoreTests {
    @Test("Loads course history, replies, and soft-deletes")
    @MainActor
    func courseChatFlow() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = CommunityChatStore(cache: CommunityChatCache(inMemoryOnly: true))
        await store.load(
            kind: .course,
            conversationID: "course-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )
        await store.waitForInitialSideEffects()
        #expect(store.conversation?.displayName == "Algorithms")
        #expect(store.messages.count == 1)
        #expect(await transport.courseReadMarked)

        let peer = try #require(store.messages.first)
        store.beginReply(to: peer)
        let sent = await store.sendText("Count me in", using: session)
        #expect(sent)
        #expect(await transport.lastReplyToId == "course-msg-1")
        let own = try #require(store.messages.first(where: { $0.body == "Count me in" }))
        #expect(await store.deleteMessage(own.id, using: session))
        #expect(await transport.deletedCourseMessageID == own.id)
        #expect(store.messages.contains(where: { $0.id == own.id && $0.isDeleted }))

        let peerAgain = try #require(store.messages.first(where: { $0.id == "course-msg-1" }))
        let failure = await store.reportMessage(
            peerAgain,
            reason: .harassment,
            details: "",
            using: session
        )
        #expect(failure == nil)
        #expect(await transport.lastReportCourseMessageID == "course-msg-1")
        #expect(await transport.lastReportReason == "HARASSMENT")
    }

    @Test("Loads group history and supports reply, delete, and report")
    @MainActor
    func groupChatFlow() async throws {
        let transport = ChatTestTransport()
        let session = SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
        await session.login(identifier: "test_001", password: "Password123")

        let store = CommunityChatStore(cache: CommunityChatCache(inMemoryOnly: true))
        await store.load(
            kind: .group,
            conversationID: "group-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )
        await store.waitForInitialSideEffects()
        #expect(store.conversation?.displayName == "Study crew")
        let peer = try #require(store.messages.first)
        store.beginReply(to: peer)
        #expect(store.replyTarget?.id == "group-msg-1")

        let sent = await store.sendText("See you there", using: session)
        #expect(sent)
        #expect(await transport.lastReplyToId == "group-msg-1")
        #expect(store.messages.contains(where: { $0.body == "See you there" }))
        #expect(await transport.groupReadMarked)

        let own = try #require(store.messages.first(where: { $0.body == "See you there" }))
        #expect(await store.deleteMessage(own.id, using: session))
        #expect(await transport.deletedGroupMessageID == own.id)
        #expect(store.messages.contains(where: { $0.id == own.id && $0.isDeleted }))

        let failure = await store.reportMessage(
            peer,
            reason: .harassment,
            details: "",
            using: session
        )
        #expect(failure == nil)
        #expect(await transport.lastReportGroupMessageID == "group-msg-1")
        #expect(await transport.lastReportReason == "HARASSMENT")
    }

    @Test("Restores cached course history while offline")
    @MainActor
    func cachedCourseHistoryWorksOffline() async throws {
        let cache = CommunityChatCache(inMemoryOnly: true)
        let conversation = NativeCommunityConversation(
            kind: NativeCommunityChatKind.course.rawValue,
            id: "course-1",
            name: "Algorithms",
            code: "IN0007",
            school: "TUM",
            semesterLabel: "SS26",
            memberCount: 12,
            title: nil,
            customTitle: nil,
            participants: nil
        )
        let cachedMessage = NativeCommunityMessage(
            id: "cached-course-message",
            conversationId: "course-1",
            sender: NativeChatAuthor(
                id: "peer-1",
                username: "test_002",
                nickname: "Mina",
                avatarUrl: nil
            ),
            body: "Cached tutorial note",
            createdAt: "2026-07-17T13:00:00.000Z"
        )
        await cache.save(
            accountID: "user-1",
            kind: .course,
            conversationID: "course-1",
            snapshot: CommunityChatCacheSnapshot(
                conversation: conversation,
                messages: [cachedMessage],
                hasMoreOlder: false,
                nextCursor: nil,
                realtimeCursor: "cached-cursor"
            )
        )

        let transport = ChatTestTransport(failCommunityHistory: true)
        let session = makeChatSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")

        let store = CommunityChatStore(cache: cache)
        await store.load(
            kind: .course,
            conversationID: "course-1",
            using: session,
            apiBaseURL: URL(string: "https://api.sideseat.test")!,
            enableRealtime: false
        )

        #expect(store.isLoading == false)
        #expect(store.conversation?.displayName == "Algorithms")
        #expect(store.messages.map(\.id) == ["cached-course-message"])
        #expect(store.issue != nil)
    }

    @Test("Separates community cache by account and chat kind")
    @MainActor
    func communityCacheIsolation() async {
        let cache = CommunityChatCache(inMemoryOnly: true)
        let course = NativeCommunityConversation(
            kind: NativeCommunityChatKind.course.rawValue,
            id: "shared-id",
            name: "Course room",
            code: nil,
            school: "TUM",
            semesterLabel: nil,
            memberCount: nil,
            title: nil,
            customTitle: nil,
            participants: nil
        )
        await cache.save(
            accountID: "user-a",
            kind: .course,
            conversationID: "shared-id",
            snapshot: CommunityChatCacheSnapshot(
                conversation: course,
                messages: [],
                hasMoreOlder: false,
                nextCursor: nil,
                realtimeCursor: nil
            )
        )

        #expect(await cache.load(accountID: "user-a", kind: .course, conversationID: "shared-id") != nil)
        #expect(await cache.load(accountID: "user-a", kind: .group, conversationID: "shared-id") == nil)
        #expect(await cache.load(accountID: "user-b", kind: .course, conversationID: "shared-id") == nil)
    }

    @MainActor
    private func makeChatSession(transport: ChatTestTransport) -> SessionStore {
        SessionStore(
            apiClient: APIClient(
                environment: AppEnvironment(
                    deployment: .development,
                    apiBaseURL: URL(string: "https://api.sideseat.test")!,
                    bundleIdentifier: "app.sideseat.mobile.tests",
                    appVersion: "1.0.0",
                    buildNumber: "1"
                ),
                transport: transport
            ),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(
                id: "chat-device",
                name: "Chat iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
    }
}

private actor ChatMemoryCredentialStore: CredentialStore {
    private var token: String?
    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private final class ChatNotificationProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var names = Set<Notification.Name>()

    func record(_ name: Notification.Name) {
        lock.lock()
        names.insert(name)
        lock.unlock()
    }

    func received(_ name: Notification.Name) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return names.contains(name)
    }
}

/// Synthetic private uploads and message receipts. Each reply can be dropped
/// after commit or released after switching to a new conversation.
private actor DirectAttachmentTransport: APITransport {
    enum Step { case upload, message }

    struct Post: Decodable, Equatable, Sendable {
        let type: String
        let imageUrl: String?
        let body: String?
        let replyToId: String?
        let actionContextId: String?
        let locationLat: Double?
        let locationLng: Double?
        let locationName: String?
    }

    private let userID: String
    private let base: ChatTestTransport
    private var hold: Step?
    private var drop: Step?
    private var held: CheckedContinuation<Void, Never>?
    private var receipts: [String: Data] = [:]
    private(set) var uploadKeys: [String] = []
    private(set) var postKeys: [String] = []
    private(set) var posts: [Post] = []
    var receiptCount: Int { receipts.count }

    init(userID: String = "user-1") {
        self.userID = userID
        base = ChatTestTransport(loginUserID: userID)
    }

    func holdNext(_ step: Step) { hold = step }
    func dropNext(_ step: Step) { drop = step }
    func release() { held?.resume(); held = nil }
    func waitUntilHeld() async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while held == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        if request.httpMethod == "GET", url.path == "/api/v1/connections/connection-2/messages" {
            let saved = try receipts.values.compactMap {
                try JSONDecoder().decode([String: NativeDirectMessage].self, from: $0)["data"]
            }.filter { $0.connectionId == "connection-2" }.sorted { $0.id < $1.id }
            let messages = String(decoding: try JSONEncoder().encode(saved), as: UTF8.self)
            let page = #"{"data":{"connection":{"id":"connection-2","isSelfNotes":false,"displayName":"Peer","peer":{"id":"other","username":"other"}},"messages":\#(messages)},"meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"second"}}"#
            return (Data(page.utf8), response)
        }
        guard request.httpMethod == "POST", url.path.hasSuffix("/chat-images") || url.path.hasSuffix("/messages"),
              let key = request.value(forHTTPHeaderField: "Idempotency-Key") else {
            return try await base.data(for: request)
        }
        let step: Step = url.path.hasSuffix("/chat-images") ? .upload : .message
        let data: Data
        if step == .upload {
            uploadKeys.append(key)
            data = Data(#"{"data":{"url":"https://media.sideseat.test/chat/fixture.jpg"}}"#.utf8)
        } else {
            let post = try JSONDecoder().decode(Post.self, from: request.httpBody ?? Data())
            posts.append(post)
            postKeys.append(key)
            let pin: NativeChatLocation?
            if let lat = post.locationLat, let lng = post.locationLng {
                pin = NativeChatLocation(latitude: lat, longitude: lng, name: post.locationName)
            } else {
                pin = nil
            }
            let message = NativeDirectMessage(
                id: "server-\(key)", connectionId: String(url.path.split(separator: "/")[3]),
                sender: NativeChatAuthor(id: userID, username: "test", nickname: nil, avatarUrl: nil),
                type: post.type, body: post.body, createdAt: "2026-07-17T12:01:00Z",
                imageUrl: post.imageUrl, location: pin, actionContextId: post.actionContextId
            )
            if receipts[key] == nil { receipts[key] = try JSONEncoder().encode(["data": message]) }
            data = receipts[key]!
        }
        let loseResponse = drop == step
        if loseResponse { drop = nil }
        if hold == step {
            hold = nil
            await withCheckedContinuation { held = $0 }
        }
        if loseResponse { throw URLError(.networkConnectionLost) }
        return (data, response)
    }
}

private actor ChatTestTransport: APITransport {
    private let loginUserID: String
    private let failDirectRead: Bool
    private var readFailures: [Int] = []
    func setReadFailures(_ statuses: [Int]) { readFailures = statuses }
    private var inboxUnreadCount = 1
    private var inboxMessageID = "msg-1"
    private var inboxMessageDate = "2026-07-17T12:00:00.000Z"
    private var loseTextResponse = false
    private var savedTextResponses: [String: String] = [:]
    func dropNextTextAcknowledgement() { loseTextResponse = true }
    func setInboxMessage(id: String, at date: String, unread: Int) {
        inboxMessageID = id
        inboxMessageDate = date
        inboxUnreadCount = unread
    }
    private(set) var readRequestCount = 0
    private(set) var lastReadMessageID: String?

    func setInboxUnreadCount(_ count: Int) { inboxUnreadCount = count }

    private let failDirectHistory: Bool
    private let directHistoryStatus: Int?
    private let failCommunityHistory: Bool
    private let failInbox: Bool
    private let holdTextSends: Bool
    private let paginatePlanHistory: Bool
    private var remainingTextSendFailures: Int
    private var textSendWaiters: [CheckedContinuation<Void, Never>] = []
    private(set) var pendingTextSendCount = 0
    private(set) var readMarked = false
    private(set) var courseReadMarked = false
    private(set) var groupReadMarked = false
    private(set) var sentBodies: [String] = []
    private(set) var writeKeys: [String] = []
    private(set) var lastReplyToId: String?
    private(set) var lastLocationLat: Double?
    private(set) var lastLocationLng: Double?
    private(set) var lastLocationName: String?
    private(set) var lastReportMessageID: String?
    private(set) var lastReportCourseMessageID: String?
    private(set) var lastReportGroupMessageID: String?
    private(set) var lastReportReason: String?
    private(set) var deletedMessageID: String?
    private(set) var deletedCourseMessageID: String?
    private(set) var deletedGroupMessageID: String?
    private(set) var pinnedPaths: [String] = []
    private(set) var hiddenPaths: [String] = []
    private(set) var acceptedPlanIDs: [String] = []
    private(set) var planMutationRequests: [String] = []
    private(set) var planMutationIdempotencyKeys: [String] = []
    private(set) var cancellationInputs: [[String: String]] = []
    private var cancellationStatus: String?

    private var mismatchedCancellationReceipt = false
    func showOutgoingProposal(accepted: Bool = false, mismatchedReceipt: Bool = false) {
        cancellationStatus = accepted ? "ACCEPTED" : "PENDING"
        mismatchedCancellationReceipt = mismatchedReceipt
    }
    private var hasPrivateAnswerCard = false
    func showPrivateAnswerCard() { hasPrivateAnswerCard = true }
    private var delayPrivateHistory = false
    private var waitingHistory: CheckedContinuation<Void, Never>?
    private var overlappingRetraction = false
    func retractOverlappingHistory() { overlappingRetraction = true }
    func holdPrivateHistory() { delayPrivateHistory = true }
    func releasePrivateHistory() {
        delayPrivateHistory = false
        waitingHistory?.resume()
        waitingHistory = nil
    }

    private func cancellationPlan(_ status: String, id: String = "outgoing-plan") -> String {
        #"""
        {"id":"\#(id)","connectionId":"connection-1","status":"\#(status)",
        "planType":"STUDY","title":"Review","startTime":"2099-09-01T10:00:00Z","endTime":"2099-09-01T11:00:00Z",
        "proposer":{"id":"user-1","username":"viewer"},"receiver":{"id":"peer-1","username":"peer"},
        "createdAt":"2026-08-31T10:00:00Z","updatedAt":"2026-08-31T10:00:00Z"}
        """#
    }

    private(set) var directHistoryRequestCount = 0
    private var messageCounter = 2
    private var courseMessageCounter = 1
    private var groupMessageCounter = 1
    private var directPinned = true
    private var remainingPlanMutationRetryableConflicts: Int

    init(
        loginUserID: String = "user-1",
        failDirectRead: Bool = false,
        failDirectHistory: Bool = false,
        directHistoryStatus: Int? = nil,
        failCommunityHistory: Bool = false,
        failInbox: Bool = false,
        holdTextSends: Bool = false,
        textSendFailures: Int = 0,
        paginatePlanHistory: Bool = false,
        planMutationRetryableConflicts: Int = 0
    ) {
        self.loginUserID = loginUserID
        self.failDirectRead = failDirectRead
        self.failDirectHistory = failDirectHistory
        self.directHistoryStatus = directHistoryStatus
        self.failCommunityHistory = failCommunityHistory
        self.failInbox = failInbox
        self.holdTextSends = holdTextSends
        remainingTextSendFailures = textSendFailures
        self.paginatePlanHistory = paginatePlanHistory
        remainingPlanMutationRetryableConflicts = planMutationRetryableConflicts
    }

    func releaseFirstTextSend() {
        if !textSendWaiters.isEmpty { textSendWaiters.removeFirst().resume() }
    }

    func releaseTextSends() {
        let waiters = textSendWaiters
        textSendWaiters.removeAll()
        waiters.forEach { $0.resume() }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let path = request.url?.path ?? ""
        let isLegacyMutation = path == "/api/v1/plans/revision-legacy/accept"
            || path == "/api/v1/plans/revision-legacy/decline"
        let isCancellation = path == "/api/v1/plans/outgoing-plan/cancel" && cancellationStatus != nil
        if hasPrivateAnswerCard, path == "/api/v1/plans/previous/outcome" || path == "/api/v1/plans/previous/meet-again" {
            let body = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
            guard let key = request.value(forHTTPHeaderField: "Idempotency-Key"), let value = body["value"] else {
                throw APIClientError.invalidResponse
            }
            planMutationIdempotencyKeys.append(key)
            if paginatePlanHistory && planMutationIdempotencyKeys.count <= 2 { throw URLError(.networkConnectionLost) }
            let isOutcome = path.hasSuffix("/outcome")
            let field = isOutcome ? "outcome" : "meetAgain"
            let answer = planMutationIdempotencyKeys.count == 5 ? (isOutcome ? "OCCURRED" : "WITHDRAWN") : value
            return response(request, 200, #"""
            {"data":{"\#(field)":{"planId":"previous","value":"\#(answer)","updatedAt":"2026-07-17T14:00:00Z"}}}
            """#)
        }
        if path.hasPrefix("/api/v1/action-coordination/v2/plans/") || isLegacyMutation || isCancellation
        {
            planMutationRequests.append("\(request.httpMethod ?? "") \(path)")
            if let key = request.value(forHTTPHeaderField: "Idempotency-Key") {
                planMutationIdempotencyKeys.append(key)
            }
            if isCancellation {
                let input = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
                cancellationInputs.append(input)
                if cancellationStatus == "PENDING" { cancellationStatus = "ACCEPTED" }
                guard input["expectedStatus"] == cancellationStatus else {
                    return response(request, 409, #"{"error":{"code":"INVALID_REQUEST","message":"This plan changed. Review it before cancelling.","retryable":false}}"#)
                }
                if mismatchedCancellationReceipt {
                    let other = cancellationPlan("CANCELED", id: "different-plan")
                    return response(request, 200, #"{"data":{"plan":\#(other)}}"#)
                }
                cancellationStatus = "CANCELED"
                return response(request, 200, #"{"data":{"plan":\#(cancellationPlan("CANCELED"))}}"#)
            }
            if remainingPlanMutationRetryableConflicts > 0 {
                remainingPlanMutationRetryableConflicts -= 1
                return response(
                    request,
                    409,
                    #"{"error":{"code":"REQUEST_IN_PROGRESS","message":"The command is still running.","retryable":true}}"#
                )
            }
            if path.hasPrefix("/api/v1/action-coordination/v2/plans/") {
                let status = path.hasSuffix("/accept") ? "ACCEPTED" : (request.httpMethod == "DELETE" ? "CANCELED" : "DECLINED")
                return response(request, 200, #"{"plan":{"commitmentId":"commitment-v2","revisionId":"revision-v2","connectionId":"connection-1","commitmentStatus":"NEGOTIATING","revisionStatus":"\#(status)","focus":{"type":"PLAN","connectionId":"connection-1","commitmentId":"commitment-v2","revisionId":"revision-v2"}}}"#)
            }
            return response(request, 200, #"{"data":{"plan":{"id":"revision-legacy","connectionId":"connection-1","status":"ACCEPTED","planType":"STUDY","title":"Review","location":null,"message":null,"startTime":"2026-09-01T10:00:00.000Z","endTime":"2026-09-01T11:00:00.000Z","proposer":{"id":"peer-1","username":"peer","nickname":null,"avatarUrl":null},"receiver":{"id":"user-1","username":"viewer","nickname":null,"avatarUrl":null},"counterOfId":null,"availabilityShareId":null,"scheduleShareLinkId":null,"createdAt":"2026-08-31T10:00:00.000Z","updatedAt":"2026-08-31T10:00:00.000Z"}}}"#)
        }
        switch path {
        case "/api/v1/auth/login":
            return response(
                request,
                200,
                #"{"data":{"user":{"id":"\#(loginUserID)","username":"test_001","nickname":"Test User","gender":"PRIVATE","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/inbox":
            if failInbox {
                throw URLError(.notConnectedToInternet)
            }
            return response(
                request,
                200,
                #"{"data":{"conversations":[{"kind":"DIRECT","id":"connection-1","displayName":"Mina","avatarUrl":null,"participantAvatars":[],"unreadCount":\#(inboxUnreadCount),"pinned":\#(directPinned),"lastActivityAt":"\#(inboxMessageDate)","peer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"isSelfNotes":false,"course":null,"group":null,"lastMessage":{"id":"\#(inboxMessageID)","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"See you?","imageUrl":null,"deletedAt":null,"createdAt":"\#(inboxMessageDate)"}},{"kind":"COURSE","id":"course-1","displayName":"Algorithms","avatarUrl":null,"participantAvatars":[],"unreadCount":0,"pinned":false,"lastActivityAt":"2026-07-17T13:00:00.000Z","peer":null,"isSelfNotes":false,"course":{"id":"course-1","name":"Algorithms","code":"IN0007","school":"TUM","semesterLabel":"SS26"},"group":null,"lastMessage":{"id":"course-msg-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"Tutorial?","imageUrl":null,"deletedAt":null,"createdAt":"2026-07-17T13:00:00.000Z"}},{"kind":"GROUP","id":"group-1","displayName":"Study crew","avatarUrl":null,"participantAvatars":[],"unreadCount":0,"pinned":false,"lastActivityAt":"2026-07-17T14:00:00.000Z","peer":null,"isSelfNotes":false,"course":null,"group":{"id":"group-1","participantCount":2,"participants":[{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null}]},"lastMessage":{"id":"group-msg-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"Library at 4?","imageUrl":null,"deletedAt":null,"createdAt":"2026-07-17T14:00:00.000Z"}}],"unreadTotal":1,"plansNeedingYourAction":0}}"#
            )
        case "/api/v1/connections/connection-1/block":
            return response(request, 200, #"{"data":{"blocked":true}}"#)
        case "/api/v1/connections/connection-1/pin":
            pinnedPaths.append(path)
            directPinned.toggle()
            return response(
                request,
                200,
                #"{"data":{"pinned":\#(directPinned),"hidden":false}}"#
            )
        case "/api/v1/courses/course-1/inbox-hide":
            hiddenPaths.append(path)
            return response(request, 200, #"{"data":{"pinned":false,"hidden":true}}"#)
        case "/api/v1/courses/course-1/inbox-restore":
            return response(request, 200, #"{"data":{"pinned":false,"hidden":false}}"#)
        case "/api/v1/courses/course-1/inbox-pin":
            pinnedPaths.append(path)
            return response(request, 200, #"{"data":{"pinned":true,"hidden":false}}"#)
        case "/api/reports":
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
            lastReportMessageID = body?["messageId"] as? String
            lastReportCourseMessageID = body?["courseRoomMessageId"] as? String
            lastReportGroupMessageID = body?["groupChatMessageId"] as? String
            lastReportReason = body?["reason"] as? String
            return response(
                request,
                201,
                #"{"success":true,"data":{"id":"report-1","reason":"\#(lastReportReason ?? "OTHER")","status":"OPEN"}}"#
            )
        case "/api/v1/connections/connection-1/messages":
            if request.httpMethod == "POST" {
                if let key = request.value(forHTTPHeaderField: "Idempotency-Key") {
                    writeKeys.append(key)
                }
                let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                let type = body?["type"] as? String ?? "TEXT"
                let replyToId = body?["replyToId"] as? String
                lastReplyToId = replyToId
                messageCounter += 1
                let messageID = "msg-\(messageCounter)"
                let replyJSON: String
                if let replyToId {
                    replyJSON = #"{"id":"\#(replyToId)","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"See you?","deletedAt":null}"#
                } else {
                    replyJSON = "null"
                }
                if type == "LOCATION" {
                    let lat = body?["locationLat"] as? Double ?? 0
                    let lng = body?["locationLng"] as? Double ?? 0
                    let name = body?["locationName"] as? String
                    lastLocationLat = lat
                    lastLocationLng = lng
                    lastLocationName = name
                    return response(
                        request,
                        201,
                        #"{"data":{"id":"\#(messageID)","connectionId":"connection-1","sender":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"type":"LOCATION","body":null,"imageUrl":null,"location":{"latitude":\#(lat),"longitude":\#(lng),"name":"\#(name ?? "Location")"},"availabilityShareId":null,"planRequestId":null,"replyTo":\#(replyJSON),"deletedAt":null,"createdAt":"2026-07-17T12:01:00.000Z"}}"#
                    )
                }
                let text = body?["body"] as? String ?? ""
                if holdTextSends {
                    pendingTextSendCount += 1
                    await withCheckedContinuation { continuation in
                        textSendWaiters.append(continuation)
                    }
                }
                if remainingTextSendFailures > 0 {
                    remainingTextSendFailures -= 1
                    throw URLError(.networkConnectionLost)
                }
                let key = request.value(forHTTPHeaderField: "Idempotency-Key")
                if let key, let replay = savedTextResponses[key] { return response(request, 201, replay) }
                sentBodies.append(text)
                let result = #"{"data":{"id":"\#(messageID)","connectionId":"connection-1","sender":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"type":"TEXT","body":"\#(text)","imageUrl":null,"location":null,"availabilityShareId":null,"planRequestId":null,"replyTo":\#(replyJSON),"deletedAt":null,"createdAt":"2026-07-17T12:01:00.000Z"}}"#
                if let key { savedTextResponses[key] = result }
                if loseTextResponse {
                    loseTextResponse = false
                    throw URLError(.networkConnectionLost)
                }
                return response(request, 201, result)
            }
            if failDirectHistory {
                throw URLError(.notConnectedToInternet)
            }
            if let directHistoryStatus {
                return response(
                    request,
                    directHistoryStatus,
                    #"{"error":{"code":"NOT_FOUND","message":"Conversation unavailable.","retryable":false}}"#
                )
            }
            directHistoryRequestCount += 1
            if let cancellationStatus {
                let cursor = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                    .queryItems?.first(where: { $0.name == "cursor" })?.value
                if paginatePlanHistory && cursor == nil {
                    return response(request, 200, #"""
                    {"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Peer","peer":{"id":"peer-1","username":"peer"}},
                    "messages":[{"id":"confirmed-card","connectionId":"connection-1","sender":{"id":"peer-1","username":"peer"},
                    "type":"PLAN_CONFIRMED_CARD","planRequestId":"outgoing-plan","planRequest":\#(cancellationPlan(cancellationStatus)),
                    "createdAt":"2026-08-31T10:01:00Z"}]},"meta":{"hasMore":true,"nextCursor":"older-cursor-1","realtimeCursor":"cursor-1"}}
                    """#)
                }
                let older = paginatePlanHistory
                    ? #"{"id":"older-text","connectionId":"connection-1","sender":{"id":"peer-1","username":"peer"},"type":"TEXT","body":"Hi","createdAt":"2026-08-31T09:59:00Z"},"#
                    : ""
                // Snapshot the server state before suspending the GET, not when it returns.
                let arriving = delayPrivateHistory
                    ? #",{"id":"arriving-message","connectionId":"connection-1","sender":{"id":"peer-1","username":"peer"},"type":"TEXT","body":"Hi","createdAt":"2026-08-31T10:02:00Z"}"#
                    : ""
                if delayPrivateHistory {
                    delayPrivateHistory = false
                    await withCheckedContinuation { waitingHistory = $0 }
                }
                return response(request, 200, #"""
                {"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Peer","peer":{"id":"peer-1","username":"peer"}},
                "messages":[\#(older){"id":"outgoing-card","connectionId":"connection-1","sender":{"id":"user-1","username":"viewer"},
                "type":"PLAN_REQUEST_CARD","planRequestId":"outgoing-plan","planRequest":\#(cancellationPlan(cancellationStatus)),
                "createdAt":"2026-08-31T10:00:00Z"}\#(arriving)]},"meta":{"hasMore":false,"realtimeCursor":"cursor-1"}}
                """#)
            }
            if paginatePlanHistory || hasPrivateAnswerCard {
                let cursor = URLComponents(
                    url: request.url!,
                    resolvingAgainstBaseURL: false
                )?.queryItems?.first(where: { $0.name == "cursor" })?.value
                if cursor != nil, overlappingRetraction {
                    return response(request, 200, #"""
                    {"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Mina","peer":{"id":"peer-1","username":"peer"}},
                    "messages":[{"id":"latest-message","connectionId":"connection-1","sender":{"id":"peer-1","username":"peer"},
                    "type":"TEXT","createdAt":"2026-08-31T12:00:00Z","deletedAt":"2026-08-31T12:03:00Z"}]},
                    "meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"new"}}
                    """#)
                }
                if cursor == nil && paginatePlanHistory {
                    return response(
                        request,
                        200,
                        #"{"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Mina","peer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null}},"messages":[{"id":"latest-message","connectionId":"connection-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"Latest","imageUrl":null,"location":null,"availabilityShareId":null,"planRequestId":null,"planRequest":null,"replyTo":null,"deletedAt":null,"createdAt":"2026-07-17T12:10:00.000Z"}]},"meta":{"hasMore":true,"nextCursor":"older-cursor-1","realtimeCursor":"cursor-1"}}"#
                    )
                }
                if hasPrivateAnswerCard {
                    let arriving = !paginatePlanHistory && directHistoryRequestCount > 1
                        ? #",{"id":"arriving-message","connectionId":"connection-1","sender":{"id":"peer-1","username":"peer"},"type":"TEXT","body":"Hi","createdAt":"2020-07-17T12:00:00Z"}"#
                        : ""
                    if delayPrivateHistory {
                        delayPrivateHistory = false
                        await withCheckedContinuation { waitingHistory = $0 }
                    }
                    return response(request, 200, #"""
                    {"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Peer","peer":{"id":"peer-1","username":"peer"}},
                    "messages":[{"id":"feedback-card","connectionId":"connection-1","sender":{"id":"user-1","username":"viewer"},
                    "type":"PLAN_CONFIRMED_CARD","planRequestId":"previous","planRequest":{"id":"previous","connectionId":"connection-1",
                    "status":"ACCEPTED","planType":"STUDY","title":"Review","viewerOutcome":"OCCURRED","meetAgainAvailable":true,
                    "startTime":"2020-07-17T10:00:00Z","endTime":"2020-07-17T11:00:00Z",
                    "proposer":{"id":"user-1","username":"viewer"},"receiver":{"id":"peer-1","username":"peer"},
                    "createdAt":"2020-07-16T10:00:00Z","updatedAt":"2020-07-16T10:00:00Z"},
                    "createdAt":"2020-07-16T10:00:00Z"}\#(arriving)]},"meta":{"hasMore":false,"realtimeCursor":"cursor-1"}}
                    """#)
                }
                return response(
                    request,
                    200,
                    #"{"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Mina","peer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null}},"messages":[{"id":"older-plan-message","connectionId":"connection-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"PLAN_REQUEST_CARD","body":null,"imageUrl":null,"location":null,"availabilityShareId":null,"planRequestId":"older-plan","planRequest":{"id":"older-plan","connectionId":"connection-1","status":"PENDING","planType":"STUDY","title":"Library study","location":"Library","message":null,"startTime":"2026-07-18T14:00:00.000Z","endTime":"2026-07-18T15:00:00.000Z","proposer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"receiver":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"counterOfId":null,"availabilityShareId":null,"scheduleShareLinkId":null,"createdAt":"2026-07-17T12:00:00.000Z","updatedAt":"2026-07-17T12:00:00.000Z"},"replyTo":null,"deletedAt":null,"createdAt":"2026-07-17T12:00:00.000Z"}]},"meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"cursor-1"}}"#
                )
            }
            return response(
                request,
                200,
                #"{"data":{"connection":{"id":"connection-1","isSelfNotes":false,"displayName":"Mina","peer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null}},"messages":[{"id":"msg-1","connectionId":"connection-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"See you?","imageUrl":null,"location":null,"availabilityShareId":null,"planRequestId":null,"replyTo":null,"deletedAt":null,"createdAt":"2026-07-17T12:00:00.000Z"}]},"meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"cursor-1"}}"#
            )
        case "/api/v1/connections/connection-1/read":
            readRequestCount += 1
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: String]
            lastReadMessageID = body?["lastReadMessageId"]
            if failDirectRead { throw URLError(.notConnectedToInternet) }
            if !readFailures.isEmpty {
                let status = readFailures.removeFirst()
                if status == 0 { throw URLError(.notConnectedToInternet) }
                let code = status == 422 ? "CLIENT_UPDATE_REQUIRED" : status == 404 ? "NOT_FOUND" : "INTERNAL_ERROR"
                return response(request, status,
                    #"{"error":{"code":"\#(code)","message":"Read unavailable.","retryable":false}}"#)
            }
            inboxUnreadCount = 0
            readMarked = true
            return response(request, 200, #"{"data":{"readAt":"2026-07-17T12:00:30.000Z"}}"#)
        case "/api/v1/plans/plan-accepted/accept":
            acceptedPlanIDs.append("plan-accepted")
            return response(
                request,
                200,
                #"{"data":{"plan":{"id":"plan-accepted","connectionId":"connection-1","status":"ACCEPTED","planType":"CUSTOM","title":"Dinner in town","location":"Maxvorstadt","message":null,"startTime":"2026-08-07T18:00:00.000Z","endTime":"2026-08-07T19:30:00.000Z","proposer":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"receiver":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"counterOfId":null,"availabilityShareId":null,"scheduleShareLinkId":null,"createdAt":"2026-08-05T12:00:00.000Z","updatedAt":"2026-08-05T12:01:00.000Z"}}}"#
            )
        case "/api/v1/courses/course-1/messages":
            if request.httpMethod == "POST" {
                if let key = request.value(forHTTPHeaderField: "Idempotency-Key") {
                    writeKeys.append(key)
                }
                let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                let text = body?["body"] as? String ?? ""
                lastReplyToId = body?["replyToId"] as? String
                courseMessageCounter += 1
                let messageID = "course-msg-\(courseMessageCounter)"
                let replyJSON: String
                if let replyToId = lastReplyToId {
                    replyJSON = #"{"id":"\#(replyToId)","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"body":"Tutorial?","deletedAt":null}"#
                } else {
                    replyJSON = "null"
                }
                return response(
                    request,
                    201,
                    #"{"data":{"id":"\#(messageID)","conversationId":"course-1","sender":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"type":"TEXT","body":"\#(text)","replyTo":\#(replyJSON),"deletedAt":null,"createdAt":"2026-07-17T13:02:00.000Z"}}"#
                )
            }
            if failCommunityHistory {
                throw URLError(.notConnectedToInternet)
            }
            return response(
                request,
                200,
                #"{"data":{"conversation":{"kind":"COURSE","id":"course-1","name":"Algorithms","code":"IN0007","school":"TUM","semesterLabel":"SS26","memberCount":12,"inboxHidden":false},"messages":[{"id":"course-msg-1","conversationId":"course-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"Tutorial?","replyTo":null,"deletedAt":null,"createdAt":"2026-07-17T13:00:00.000Z"}]},"meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"course-cursor-1"}}"#
            )
        case "/api/v1/courses/course-1/read":
            courseReadMarked = true
            return response(request, 200, #"{"data":{"readAt":"2026-07-17T13:00:30.000Z"}}"#)
        case "/api/v1/group-chats/group-1/messages":
            if request.httpMethod == "POST" {
                if let key = request.value(forHTTPHeaderField: "Idempotency-Key") {
                    writeKeys.append(key)
                }
                let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                let text = body?["body"] as? String ?? ""
                lastReplyToId = body?["replyToId"] as? String
                groupMessageCounter += 1
                let messageID = "group-msg-\(groupMessageCounter)"
                let replyJSON: String
                if let replyToId = lastReplyToId {
                    replyJSON = #"{"id":"\#(replyToId)","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"body":"Library at 4?","deletedAt":null}"#
                } else {
                    replyJSON = "null"
                }
                return response(
                    request,
                    201,
                    #"{"data":{"id":"\#(messageID)","conversationId":"group-1","sender":{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},"type":"TEXT","body":"\#(text)","replyTo":\#(replyJSON),"deletedAt":null,"createdAt":"2026-07-17T14:01:00.000Z"}}"#
                )
            }
            if failCommunityHistory {
                throw URLError(.notConnectedToInternet)
            }
            return response(
                request,
                200,
                #"{"data":{"conversation":{"kind":"GROUP","id":"group-1","title":"Study crew","customTitle":null,"participants":[{"id":"user-1","username":"test_001","nickname":"Test User","avatarUrl":null},{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null}]},"messages":[{"id":"group-msg-1","conversationId":"group-1","sender":{"id":"peer-1","username":"test_002","nickname":"Mina","avatarUrl":null},"type":"TEXT","body":"Library at 4?","replyTo":null,"deletedAt":null,"createdAt":"2026-07-17T14:00:00.000Z"}]},"meta":{"hasMore":false,"nextCursor":null,"realtimeCursor":"group-cursor-1"}}"#
            )
        case "/api/v1/group-chats/group-1/read":
            groupReadMarked = true
            return response(request, 200, #"{"data":{"readAt":"2026-07-17T14:00:30.000Z"}}"#)
        default:
            if request.httpMethod == "DELETE" {
                if path.hasPrefix("/api/connections/connection-1/messages/") {
                    deletedMessageID = path.split(separator: "/").last.map(String.init)
                    return response(request, 200, #"{"success":true,"data":{"id":"\#(deletedMessageID ?? "")"}}"#)
                }
                if path.hasPrefix("/api/courses/course-1/chat/messages/") {
                    deletedCourseMessageID = path.split(separator: "/").last.map(String.init)
                    return response(request, 200, #"{"success":true,"data":{"id":"\#(deletedCourseMessageID ?? "")"}}"#)
                }
                if path.hasPrefix("/api/group-chats/group-1/messages/") {
                    deletedGroupMessageID = path.split(separator: "/").last.map(String.init)
                    return response(request, 200, #"{"success":true,"data":{"id":"\#(deletedGroupMessageID ?? "")"}}"#)
                }
            }
            throw URLError(.badURL)
        }
    }

    private func response(_ request: URLRequest, _ status: Int, _ body: String) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}

@Suite("Plan relative timing")
struct PlanRelativeTimeTests {
    private let calendar = Calendar.sideSeatBerlin
    private func date(_ value: String) -> Date { Date.sideSeatChatISO8601(value)! }
    private func value(_ start: String, _ end: String, now: String, status: String = "ACCEPTED") -> PlanRelativeTime? {
        PlanRelativeTime.value(status: status, start: date(start), end: date(end), now: date(now), calendar: calendar)
    }

    @Test("Calendar days take precedence over elapsed hours, including midnight and DST")
    func daysAndClockChanges() {
        #expect(value("2026-10-03T00:10:00+02:00", "2026-10-03T01:00:00+02:00", now: "2026-10-02T23:50:00+02:00") == .tomorrow)
        #expect(value("2026-10-05T14:00:00+02:00", "2026-10-05T16:00:00+02:00", now: "2026-10-02T20:00:00+02:00") == .days(3))
        #expect(value("2026-10-26T09:00:00+01:00", "2026-10-26T10:00:00+01:00", now: "2026-10-24T09:00:00+02:00") == .days(2))
    }

    @Test("Same-day hints transition from today to hours, soon, underway and ended")
    func transitions() {
        let start = "2026-10-02T16:00:00+02:00", end = "2026-10-02T18:00:00+02:00"
        #expect(value(start, end, now: "2026-10-02T08:00:00+02:00") == .today)
        #expect(value(start, end, now: "2026-10-02T13:45:00+02:00") == .hours(2))
        #expect(value(start, end, now: "2026-10-02T15:15:00+02:00") == .withinAnHour)
        #expect(value(start, end, now: "2026-10-02T15:30:00+02:00") == .startingSoon)
        #expect(value(start, end, now: start) == .inProgress)
        #expect(value(start, end, now: end) == .ended)
    }

    @Test("An unconfirmed or canceled proposal never claims to be happening")
    func proposalAndCancellationStates() {
        let start = "2026-10-02T16:00:00+02:00", end = "2026-10-02T18:00:00+02:00"
        #expect(value(start, end, now: "2026-10-02T15:40:00+02:00", status: "PENDING") == .today)
        #expect(value(start, end, now: start, status: "PENDING") == nil)
        #expect(value(start, end, now: end, status: "PENDING") == nil)
        for status in ["CANCELED", "DECLINED", "EXPIRED", "COUNTER_PROPOSED", "INVALIDATED"] {
            #expect(value(start, end, now: "2026-10-01T12:00:00+02:00", status: status) == nil)
        }
    }
}

@Suite("Cancellation notice account changes", .serialized)
struct PlanCancellationNoticeStoreTests {
    @MainActor
    private func session(_ transport: CancellationNoticeTransport) async throws -> SessionStore {
        let session = SessionStore(
            apiClient: APIClient(environment: AppEnvironment(
                deployment: .development, apiBaseURL: URL(string: "https://api.sideseat.test")!,
                bundleIdentifier: "app.sideseat.mobile.tests", appVersion: "1.0", buildNumber: "1"
            ), transport: transport),
            credentialStore: ChatMemoryCredentialStore(),
            device: NativeDevice(id: "fixture", name: "Fixture", appVersion: "1.0", platformVersion: "26.5")
        )
        await session.login(identifier: "fixture", password: "fixture")
        try #require(session.canMakeAuthenticatedRequests)
        return session
    }

    @MainActor
    @Test("Switching logins starts a new cancellation read without waiting for the old response")
    func staleNoticeCannotReplaceNewLogin() async throws {
        let suite = "notice-tests-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = PlanCancellationNoticeStore(defaults: defaults)
        let first = CancellationNoticeTransport(user: "a", hold: "GET")
        let second = CancellationNoticeTransport(user: "b")
        let a = try await session(first)
        let b = try await session(second)
        let stale = Task { await store.refresh(using: a) }
        defer { Task { await first.release() } }
        try await first.waitForHold()
        store.reset()
        await store.refresh(using: b)
        #expect(store.current?.id == "notice-b")
        await first.release()
        await stale.value
        #expect(store.visibleNotice(using: a) == nil)
        #expect(store.visibleNotice(using: b)?.plan.id == "plan-b")
        #expect(!store.acknowledge(using: a))
        #expect(!store.acknowledge(using: b, noticeID: "notice-a"))
        #expect(store.current?.id == "notice-b")
        #expect(await second.requests == ["GET"])
    }

    @MainActor
    @Test("A previous login's delayed acknowledgment cannot alter the next login's pending queue",
          arguments: [200, 404])
    func staleAcknowledgmentCannotDrainNewQueue(_ status: Int) async throws {
        let suite = "notice-tests-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        // A foreground retry of a locally acknowledged notice is still pending when A signs out.
        defaults.set(["notice-a"], forKey: "plan-cancellation-acks.a")
        let store = PlanCancellationNoticeStore(defaults: defaults)
        let first = CancellationNoticeTransport(user: "a", hold: "PATCH", patchStatus: status)
        let second = CancellationNoticeTransport(user: "b", hold: "PATCH")
        let a = try await session(first)
        let b = try await session(second)
        let stale = Task { await store.refresh(using: a) }
        defer { Task { await first.release(); await second.release() } }
        try await first.waitForHold()
        await store.refresh(using: b)
        try #require(store.current?.id == "notice-b")
        try #require(store.acknowledge(using: b))
        try await second.waitForHold()
        let key = "plan-cancellation-acks.b"
        #expect(defaults.stringArray(forKey: key) == ["notice-b"])
        await first.release()
        await stale.value
        #expect(store.current == nil)
        #expect(defaults.stringArray(forKey: key) == ["notice-b"])
        #expect(await first.requests == ["PATCH notice-a"])
        #expect(await second.requests == ["GET", "PATCH notice-b"])
        await second.release()
        for _ in 0..<400 where await second.requests.count < 3 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await second.requests == ["GET", "PATCH notice-b", "GET"])
        #expect(defaults.stringArray(forKey: key)?.isEmpty != false)
    }
}

private actor CancellationNoticeTransport: APITransport {
    private let user: String
    private let login: ChatTestTransport
    private let patchStatus: Int
    private var hold: String?
    private var waiter: CheckedContinuation<Void, Never>?
    private var acknowledged = false
    private(set) var requests: [String] = []

    init(user: String, hold: String? = nil, patchStatus: Int = 200) {
        self.user = user
        self.hold = hold
        self.patchStatus = patchStatus
        login = ChatTestTransport(loginUserID: user)
    }

    func waitForHold() async throws {
        for _ in 0..<400 {
            if waiter != nil { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw URLError(.timedOut)
    }

    func release() {
        hold = nil
        waiter?.resume()
        waiter = nil
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        let path = "/api/v1/me/plan-cancellations"
        guard url.path == path || url.path.hasPrefix(path + "/") else { return try await login.data(for: request) }
        let method = request.httpMethod ?? "GET"
        requests.append(method == "GET" ? "GET" : method + " " + url.lastPathComponent)
        if method == hold {
            hold = nil
            await withCheckedContinuation { waiter = $0 }
        }
        let status = method == "PATCH" ? patchStatus : 200
        let body: String
        if method == "PATCH" {
            acknowledged = true
            body = status == 404
                ? #"{"error":{"code":"NOT_FOUND","message":"Unavailable","retryable":false}}"#
                : #"{"data":{"acknowledged":true}}"#
        } else if acknowledged {
            body = #"{"data":{"notices":[]}}"#
        } else {
            body = #"""
            {"data":{"notices":[{"id":"notice-\#(user)","actorName":"Peer","wasConfirmed":true,
            "plan":{"id":"plan-\#(user)","connectionId":"thread-\#(user)","status":"CANCELED",
            "planType":"STUDY","title":"Review","startTime":"2030-01-01T10:00:00Z","endTime":"2030-01-01T11:00:00Z",
            "proposer":{"id":"peer","username":"peer"},"receiver":{"id":"\#(user)","username":"viewer"},
            "createdAt":"2029-12-01T10:00:00Z","updatedAt":"2029-12-02T10:00:00Z"}}]}}
            """#
        }
        return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: status,
            httpVersion: nil, headerFields: ["Content-Type": "application/json"])!)
    }
}
