import Foundation
import Testing
import UIKit
@testable import SideSeat

@Suite("Calendar smart add")
struct CalendarSmartAddStoreTests {
    @Test("Voice transcript keeps existing event details")
    func mergesVoiceTranscript() {
        #expect(
            CalendarVoiceTranscript.merge(
                prefix: "Lunch with Lin tomorrow",
                transcript: "at twelve thirty"
            ) == "Lunch with Lin tomorrow at twelve thirty"
        )
        #expect(CalendarVoiceTranscript.merge(prefix: "", transcript: "  Friday at nine  ") == "Friday at nine")
        #expect(CalendarVoiceTranscript.merge(prefix: "Monday", transcript: "") == "Monday")
    }

    @Test("Voice startup is non-reentrant and can be cancelled while audio prepares")
    @MainActor
    func voiceStartupCanBeCancelled() async {
        let audio = CalendarVoiceTestAudioController(startDelay: .milliseconds(200))
        let input = CalendarVoiceInput(
            permissionProvider: CalendarVoiceAllowedPermissionProvider(),
            audioController: audio
        )

        let startTask = Task { @MainActor in
            await input.start(locale: Locale(identifier: "en-US"))
        }
        await waitForVoiceTestCondition { await audio.startCount == 1 }

        #expect(input.isStarting)
        await input.start(locale: Locale(identifier: "en-US"))
        #expect(await audio.startCount == 1)

        startTask.cancel()
        input.stop()
        await startTask.value
        await waitForVoiceTestCondition { await audio.stopCount > 0 }

        #expect(!input.isActive)
        #expect(await audio.stopCount > 0)
    }

    @Test("Voice recognition publishes text and closes after a final result")
    @MainActor
    func voiceRecognitionFinishesCleanly() async {
        let audio = CalendarVoiceTestAudioController()
        let input = CalendarVoiceInput(
            permissionProvider: CalendarVoiceAllowedPermissionProvider(),
            audioController: audio
        )

        await input.start(locale: Locale(identifier: "en-US"))
        #expect(input.isRecording)

        await audio.send(
            CalendarVoiceRecognitionUpdate(
                transcript: "Lunch tomorrow at twelve",
                isFinal: true,
                errorDescription: nil
            )
        )
        await waitForVoiceTestCondition { !input.isActive }

        #expect(input.transcript == "Lunch tomorrow at twelve")
        #expect(!input.isActive)
    }

    @Test("A stale voice cleanup cannot stop a newer recording")
    @MainActor
    func staleVoiceCleanupIsIgnored() async {
        let audio = CalendarVoiceTestAudioController(startDelay: .milliseconds(120))
        let input = CalendarVoiceInput(
            permissionProvider: CalendarVoiceAllowedPermissionProvider(),
            audioController: audio
        )

        let firstStart = Task { @MainActor in
            await input.start(locale: Locale(identifier: "en-US"))
        }
        await waitForVoiceTestCondition { await audio.startCount == 1 }
        input.stop()

        let secondStart = Task { @MainActor in
            await input.start(locale: Locale(identifier: "en-US"))
        }
        await waitForVoiceTestCondition { await audio.startCount == 2 }
        await firstStart.value
        await secondStart.value

        #expect(input.isRecording)
        #expect(await audio.activeSessionID != nil)
        input.stop()
    }

    @Test("Timetable OCR extracts course searches and ranks exact course codes")
    func timetableScreenshotMatching() throws {
        let lines = [
            "Tuesday 10:00 IN2346 Introduction to Deep Learning",
            "Room 01.07.023",
            "Computer Vision Thursday 14:00"
        ]
        let terms = CourseScreenshotText.searchTerms(from: lines)
        #expect(terms.contains("IN2346"))
        #expect(terms.contains(where: { $0.localizedCaseInsensitiveContains("Introduction to Deep Learning") }))
        #expect(terms.contains(where: { $0.localizedCaseInsensitiveContains("Computer Vision") }))

        let course = NativeCourseSummary(
            id: "course-1",
            code: "IN2346",
            name: "Introduction to Deep Learning",
            instructorSummary: nil,
            school: "TUM",
            semesterLabel: "SS 2026",
            memberCount: 0,
            viewer: NativeCourseViewerState(enrolled: false, saved: false),
            sessions: []
        )
        let result = CourseScreenshotText.score(course: course, lines: lines)
        #expect(result.score == 1)
        #expect(result.evidence == lines[0])
    }

    @Test("Timetable OCR punctuation cannot create an empty exact match")
    func timetableScreenshotRejectsEmptyNormalizedEvidence() {
        let course = NativeCourseSummary(
            id: "course-noisy",
            code: "---",
            name: "Introduction to Deep Learning",
            instructorSummary: nil,
            school: "TUM",
            semesterLabel: "SS 2026",
            memberCount: 0,
            viewer: NativeCourseViewerState(enrolled: false, saved: false),
            sessions: []
        )

        let result = CourseScreenshotText.score(
            course: course,
            lines: ["---", "•••", "10:00"]
        )

        #expect(result.score == 0)
    }

    @Test("Parses drafts, updates their calendar and saves one idempotent batch")
    @MainActor
    func parseAndSave() async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()

        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        let draft = try #require(store.drafts.first)
        #expect(await transport.parseText == "Tomorrow at 3")
        #expect(await transport.parseLocale == "en")
        #expect(await transport.allowedCloudParsing == false)
        #expect(draft.title == "Library study")
        #expect(store.originalText == "Tomorrow at 3")
        #expect(await transport.savedTitles.isEmpty)

        var editedDraft = draft
        editedDraft.title = "Updated library study"
        editedDraft.endAt = "2026-07-18T15:20:00.000Z"
        editedDraft.location = "Quiet room"
        editedDraft.note = "Bring notes"
        editedDraft.repeatRule = "WEEKLY"
        editedDraft.repeatUntil = "2026-09-18T16:00:00.000Z"
        editedDraft.categoryId = "category-2"
        store.updateDraft(editedDraft)
        #expect(store.drafts.first?.categoryId == "category-2")
        #expect(store.drafts.first?.title == "Updated library study")
        #expect(store.drafts.first?.repeatRule == "WEEKLY")
        #expect(await store.save(using: session))
        #expect(await transport.savedTitles == ["Updated library study"])
        #expect(await transport.savedEnds == ["2026-07-18T15:20:00.000Z"], "EX-13: explicit edits outrank defaults")
        #expect(await transport.savedCategoryIDs == ["category-2"])
        #expect(await transport.idempotencyKey?.isEmpty == false)

        store.removeDraft(withID: draft.id)
        #expect(store.drafts.isEmpty)
    }

    @Test("SI-08: offline parse yields a basic editable draft; failed save preserves it and the full input")
    @MainActor
    func offlineDraftAndFailedSave() async throws {
        let transport = CalendarSmartAddTestTransport(parseUnavailable: true, saveUnavailable: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        let now = try #require(ISO8601DateFormatter().date(from: "2026-10-03T12:12:00Z"))
        let source = String(repeating: "办事", count: 100)
        await store.parse(text: source, locale: "zh-CN", using: session, referenceTime: now)
        let draft = try #require(store.drafts.first)
        #expect(store.issue == nil)
        #expect(store.originalText == source)
        #expect(draft.title.utf16.count == 120)
        #expect(draft.startAt == "2026-10-03T12:30:00Z")
        #expect(draft.endAt == "2026-10-03T13:00:00Z")
        #expect(draft.location.isEmpty && draft.note.isEmpty)
        #expect(await transport.savedTitles.isEmpty)
        #expect(await store.save(using: session) == false)
        #expect(store.issue != nil)
        #expect(store.drafts.first?.id == draft.id)
        #expect(store.originalText == source)
    }

    @Test("UC07.5: retry a committed batch with a lost response only once, then retire its key")
    @MainActor
    func retryLostBatchResponse() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        let first = try #require(await transport.idempotencyKey)
        #expect(await store.save(using: session))
        #expect(await transport.batchKeys == [first, first])
        #expect(await transport.replayChecks == [false, true])
        #expect(await transport.committedKeys.count == 1)
        #expect(await store.save(using: session))
        #expect(await transport.committedKeys.count == 2)
    }

    @Test("UC07.5: edits and re-parses stay locked until the original batch is confirmed")
    @MainActor
    func changedBatchAfterLostResponse() async throws {
        for change in ["edit", "parse", "session"] {
            let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
            var session = makeSession(transport: transport)
            await session.login(identifier: "test_001", password: "Password123")
            let store = CalendarSmartAddStore()
            await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
            #expect(await store.save(using: session) == false)
            switch change {
            case "edit":
                var draft = try #require(store.drafts.first)
                draft.note = "Revised details"
                store.updateDraft(draft)
            case "parse":
                await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
            default:
                session = makeSession(transport: transport)
                await session.login(identifier: "test_001", password: "Password123")
            }
            let saved = await store.save(using: session)
            #expect(saved == (change != "session"))
            #expect(await transport.committedKeys.count == 1)
            if change != "session" {
                #expect(await transport.replayChecks == [false, true])
                #expect(store.drafts.first?.note == "")
                #expect(!store.previewLocked)
                if change == "edit" {
                    var updated = try #require(store.drafts.first)
                    updated.note = "Revised details"
                    store.updateDraft(updated)
                    #expect(await store.save(using: session))
                    #expect(await transport.committedKeys.count == 2)
                    #expect(await transport.replayChecks == [false, true, false])
                }
            } else {
                #expect(await transport.batchKeys.count == 1)
            }
        }
    }

    @Test("UC07.5: an uncertain pair cannot be edited twice, recategorized, removed or re-parsed into duplicate writes")
    @MainActor
    func unresolvedPairStaysLocked() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await transport.useTwoEvents()
        await store.parse(text: "Original pair", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        let key = try #require(await transport.idempotencyKey)
        let warning = try #require(store.issue)
        try #require(store.previewLocked)
        var first = try #require(store.drafts.first)
        let last = try #require(store.drafts.last)
        for edit in ["First change", "Second change"] {
            first.title = edit
            store.updateDraft(first)
            #expect(store.issue == warning)
        }
        store.setCategory("another", for: last.id)
        store.removeDraft(withID: first.id)
        await store.parse(text: "Only B", locale: "en", using: session)
        #expect(await transport.parseText == "Original pair")
        #expect(store.originalText == "Original pair")
        #expect(store.drafts.map(\.title) == ["Library study", "Lunch"])
        #expect(store.drafts.last?.categoryId == nil)
        #expect(store.issue == warning)
        #expect(await store.save(using: session))
        #expect(await transport.replayChecks == [false, true])
        #expect(await transport.batchKeys == [key, key])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: another sheet receiving the receipt cannot turn a read-only check back into a write")
    @MainActor
    func concurrentReceiptChecks() async {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        let other = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        await other.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(other.previewLocked)
        #expect(await store.save(using: session))
        await transport.expireReceipt()
        #expect(await other.save(using: session) == false)
        #expect(other.missingReceipt != nil)
        #expect(await transport.replayChecks == [false, true, true])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: an autumn overlap can recover only its exact confirmed UTC batch")
    @MainActor
    func repeatedClockReceiptRecovery() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarSmartAddStore()
        await first.parse(text: "Overnight study", locale: "en", using: session)
        var confirmed = try #require(first.drafts.first)
        confirmed.startAt = "2026-10-25T01:15:00Z"
        confirmed.endAt = "2026-10-25T02:15:00Z"
        confirmed.confirmedClock = true
        first.updateDraft(confirmed)
        #expect(await first.save(using: session) == false)
        let key = try #require(await transport.idempotencyKey)

        let restored = CalendarSmartAddStore()
        await restored.parse(text: "Overnight study", locale: "en", using: session)
        var draft = try #require(restored.drafts.first)
        draft.startAt = "2026-10-25T00:15:00Z"
        draft.endAt = confirmed.endAt
        restored.updateDraft(draft)
        #expect(!restored.previewLocked)
        #expect(restored.drafts.first?.needsClockReview == true)
        #expect(restored.drafts.first?.previewLabel.contains("UTC+02:00") == true)
        #expect(await restored.save(using: session) == false)
        #expect(await transport.batchKeys == [key])

        draft.startAt = confirmed.startAt
        restored.updateDraft(draft)
        #expect(restored.previewLocked)
        #expect(restored.drafts.first?.needsClockReview == false)
        #expect(restored.drafts.first?.validationIssue == nil)
        #expect(restored.drafts.first?.previewLabel.contains("UTC+01:00") == true)
        #expect(await restored.save(using: session))
        #expect(await transport.batchKeys == [key, key])
        #expect(await transport.replayChecks == [false, true])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: recurring rows and accessibility expose the same Berlin end date or no end date")
    @MainActor
    func recurrencePreview() async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        var draft = try #require(store.drafts.first)
        #expect(draft.recurrenceSummary == nil)
        #expect(draft.previewLabel == draft.title)
        for rule in NativeCalendarRepeatRule.allCases where rule != .none {
            draft.repeatRule = rule.rawValue
            draft.repeatUntil = ""
            let forever = try #require(draft.recurrenceSummary)
            #expect(forever.contains(rule.localizedLabel))
            #expect(forever.contains(AppLocalization.string("No end date")))
            #expect(draft.previewLabel.contains(forever))
            draft.repeatUntil = "2026-12-31T23:30:00Z"
            let through = try #require(draft.recurrenceSummary)
            #expect(through.contains(rule.localizedLabel))
            #expect(through.contains("2027"))
            #expect(draft.previewLabel.contains(through))
        }
    }

    @Test("UC07.5: reopening an uncertain preview checks the old receipt even after it expires")
    @MainActor
    func missingReceiptNeverWritesOnRetry() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarSmartAddStore()
        await first.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await first.save(using: session) == false)
        let key = try #require(await transport.idempotencyKey)
        await transport.expireReceipt()

        let reopened = CalendarSmartAddStore()
        await reopened.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await reopened.save(using: session) == false)
        #expect(reopened.issue != nil)
        #expect(reopened.drafts.count == 1)
        #expect(await reopened.save(using: session) == false)
        #expect(await transport.batchKeys == [key, key, key])
        #expect(await transport.replayChecks == [false, true, true])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: a cold launch restores the digest and key, never the draft", arguments: [false, true])
    @MainActor
    func smartReceiptSurvivesRestart(damaged: Bool) async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let first = makeSession(transport: transport, directory: directory)
        await first.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "My private text", locale: "en", using: first)
        #expect(await store.save(using: first) == false)
        let accounts = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        let account = try #require(accounts.first)
        #expect(account.lastPathComponent.count == 64)
        let records = try FileManager.default.contentsOfDirectory(at: account, includingPropertiesForKeys: nil)
        let record = try #require(records.first)
        #expect(records.count == 1)
        #expect(record.lastPathComponent.count == 64)
        let json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: record)) as? [String: Any])
        #expect(json.keys.sorted() == ["created", "key"])
        if damaged { try Data("invalid".utf8).write(to: record) }

        let restored = makeSession(transport: transport, directory: directory)
        await restored.login(identifier: "test_001", password: "Password123")
        let reopened = CalendarSmartAddStore()
        await reopened.parse(text: "My private text", locale: "en", using: restored)
        #expect(reopened.checkingReceipt)
        let success = await reopened.save(using: restored)
        #expect(success == !damaged)
        #expect(await transport.replayChecks == [false, true])
        #expect(await transport.createdBatches == 1)
        if damaged {
            #expect(reopened.missingReceipt != nil)
        } else {
            #expect(!FileManager.default.fileExists(atPath: record.path))
        }
    }

    #if DEBUG
    @Test("UC07.5: an offline refresh retains the record, switching accounts removes only the old account")
    @MainActor
    func smartReceiptAccountCleanup() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport, directory: directory)
        session.installUITestingSession()
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        let accounts = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        let account = try #require(accounts.first)
        let otherTransport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let other = makeSession(transport: otherTransport, directory: directory)
        await other.login(identifier: "test_001", password: "Password123")
        let otherPreview = CalendarSmartAddStore()
        await otherPreview.parse(text: "Tomorrow at 3", locale: "en", using: other)
        #expect(!otherPreview.checkingReceipt)
        #expect(await otherPreview.save(using: other) == false)

        session.installUITestingOfflineCachedLaunchState()
        #expect(FileManager.default.fileExists(atPath: account.path))
        session.installUITestingSession()
        let reopened = CalendarSmartAddStore()
        await reopened.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(reopened.checkingReceipt)

        await session.login(identifier: "test_001", password: "Password123")
        #expect(!FileManager.default.fileExists(atPath: account.path))
        let switched = CalendarSmartAddStore()
        await switched.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(switched.checkingReceipt)
        #expect(await otherPreview.save(using: other))
        #expect(await otherTransport.replayChecks == [false, true])
    }
    #endif

    @Test("UC07.5: only explicit confirmation after a precise missing receipt can retry the original write")
    @MainActor
    func confirmMissingBatch() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        let key = try #require(await transport.idempotencyKey)
        #expect(store.missingReceipt == nil)
        await transport.expireReceipt()
        #expect(await store.save(using: session) == false)
        let confirmation = try #require(store.missingReceipt)
        #expect(await store.save(using: session, confirming: confirmation))
        #expect(await transport.batchKeys == [key, key, key])
        #expect(await transport.replayChecks == [false, true, false])
        #expect(!store.checkingReceipt)
        #expect(store.missingReceipt == nil)
        #expect(await store.save(using: session, confirming: confirmation) == false)
        #expect(await transport.batchKeys.count == 3)
    }

    @Test("UC07.5: a lookup error is never a missing-receipt confirmation", arguments: [404, 422, 429, 503])
    @MainActor
    func failedReceiptCheckKeepsKey(status: Int) async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        let key = try #require(await transport.idempotencyKey)
        await transport.failNextBatch(status)
        #expect(await store.save(using: session) == false)
        #expect(store.missingReceipt == nil)
        #expect(store.checkingReceipt)
        #expect(await store.save(using: session))
        #expect(await transport.batchKeys == [key, key, key])
        #expect(await transport.replayChecks == [false, true, true])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: explicit first rejection lets the user correct a draft or retry after rate limiting", arguments: [422, 429])
    @MainActor
    func clearRejectedBatch(status: Int) async {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        await transport.failNextBatch(status)
        #expect(await store.save(using: session) == false)
        #expect(store.issue != nil)
        #expect(!store.checkingReceipt)
        #expect(await store.save(using: session))
        #expect(await transport.replayChecks == [false, false])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: a missing-receipt prompt cannot submit subsequent edits")
    @MainActor
    func staleBatchConfirmation() async throws {
        let transport = CalendarSmartAddTestTransport(loseFirstBatchResponse: true)
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(await store.save(using: session) == false)
        await transport.expireReceipt()
        #expect(await store.save(using: session) == false)
        let confirmation = try #require(store.missingReceipt)
        var draft = try #require(store.drafts.first)
        draft.note = "Revised details"
        store.updateDraft(draft)
        #expect(store.previewLocked)
        #expect(store.drafts.first?.note == "")
        #expect(store.missingReceipt == confirmation)
        store.abandonMissingBatch(confirmation)
        #expect(store.drafts.isEmpty)
        #expect(store.missingReceipt == nil)
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        #expect(store.checkingReceipt)
        #expect(await store.save(using: session, confirming: confirmation) == false)
        #expect(await transport.batchKeys.count == 2)
    }

    @Test("UC07.5: incorrect batch counts never close the preview or forget its receipt", arguments: ["zero", "missing", "extra"])
    @MainActor
    func invalidBatchCount(mode: String) async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await transport.useTwoEvents()
        await store.parse(text: "Two appointments", locale: "en", using: session)
        try #require(store.drafts.count == 2)
        await transport.corruptNextReceipt(mode)
        #expect(await store.save(using: session) == false)
        #expect(store.drafts.count == 2)
        #expect(store.issue != nil)
        #expect(await store.save(using: session))
        #expect(await transport.replayChecks == [false, true])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: an invalid second event stops the whole batch before the network", arguments: [
        "end", "title", "location", "note", "repeat", "autumn", "bad-date"
    ])
    @MainActor
    func invalidSecondDraft(field: String) async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await transport.useTwoEvents()
        await store.parse(text: "Two appointments", locale: "en", using: session)
        let original = try #require(store.drafts.last)
        var draft = original
        switch field {
        case "end": draft.endAt = draft.startAt
        case "title": draft.title = String(repeating: "📅", count: 61)
        case "location": draft.location = String(repeating: "a", count: 121)
        case "note": draft.note = String(repeating: "b", count: 501)
        case "repeat":
            draft.repeatRule = "WEEKLY"
            draft.repeatUntil = "2026-07-14T01:00:00Z"
        case "autumn":
            draft.startAt = "2026-10-25T01:15:00Z"
            draft.endAt = "2026-10-25T02:15:00Z"
        default:
            draft.startAt = "not-a-date"
            draft.confirmedClock = true
        }
        store.updateDraft(draft)
        #expect(await store.save(using: session) == false)
        #expect(store.issue != nil)
        #expect(await transport.batchKeys.isEmpty)
        store.updateDraft(original)
        #expect(await store.save(using: session))
        #expect(await transport.savedTitles == ["Library study", "Lunch"])
        #expect(await transport.createdBatches == 1)
    }

    @Test("UC07.5: saving locks all draft edits, removal, parsing and duplicate submission")
    @MainActor
    func lockDraftsDuringBatch() async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await store.parse(text: "Tomorrow at 3", locale: "en", using: session)
        var draft = try #require(store.drafts.first)
        await transport.holdNextResponse()
        let save = Task { await store.save(using: session) }
        try await transport.waitForHeldResponse()
        draft.title = "Cannot edit while saving"
        store.updateDraft(draft)
        store.setCategory("another", for: draft.id)
        #expect(store.drafts.first?.title == "Library study")
        #expect(store.drafts.first?.categoryId == "category-1")
        store.removeDraft(withID: draft.id)
        #expect(store.drafts.count == 1)
        #expect(await store.save(using: session) == false)
        await store.parse(text: "Another event", locale: "en", using: session)
        #expect(store.originalText == "Tomorrow at 3")
        await transport.releaseResponse()
        #expect(await save.value)
        #expect(await transport.createdBatches == 1)
    }

    #if DEBUG
    @Test("UC07.5: switching users before or after a parse blocks the old account's draft", arguments: [false, true])
    @MainActor
    func smartDraftLoginChange(whileParsing: Bool) async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        if whileParsing { await transport.holdNextResponse() }
        let parse = Task { await store.parse(text: "Tomorrow at 3", locale: "en", using: session) }
        if whileParsing { try await transport.waitForHeldResponse() } else { await parse.value }
        session.installUITestingSession()
        await transport.releaseResponse()
        await parse.value
        #expect(await store.save(using: session) == false)
        #expect(store.drafts.isEmpty)
        #expect(store.originalText.isEmpty)
        #expect(await transport.batchKeys.isEmpty)
    }
    #endif

    @Test("UC07.5: cancelling an in-flight parse cannot publish a late preview")
    @MainActor
    func cancelledParseCannotPresentDrafts() async throws {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        await transport.holdNextResponse()
        let parse = Task { await store.parse(text: "Tomorrow at 3", locale: "en", using: session) }
        try await transport.waitForHeldResponse()
        parse.cancel()
        await transport.releaseResponse()
        await parse.value
        #expect(store.drafts.isEmpty)
        #expect(!store.isParsing)
    }

    @Test("SI-04/SI-05: shared fallback durations and strict next boundary")
    func sharedFallbackPolicy() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-10-03T21:50:00Z"))
        for (text, minutes) in [("取充电线", 15), ("开会", 60), ("学习", 60), ("办事", 30)] {
            let draft = CalendarSmartInputDefaults.shared.basicDraft(text: text, referenceTime: now)
            #expect(draft.startAt == "2026-10-03T22:00:00Z")
            let start = try #require(ISO8601DateFormatter().date(from: draft.startAt))
            let end = try #require(ISO8601DateFormatter().date(from: draft.endAt))
            #expect(end.timeIntervalSince(start) == Double(minutes * 60))
        }
        let boundary = try #require(ISO8601DateFormatter().date(from: "2026-10-03T12:30:00Z"))
        #expect(CalendarSmartInputDefaults.shared.basicDraft(text: "办事", referenceTime: boundary).startAt == "2026-10-03T13:00:00Z")
    }

    @Test("Image OCR preserves event titles and times, and only reviewed text reaches parsing")
    @MainActor
    func imageTextFlowsThroughExistingParser() async throws {
        let image = makeTextImage("Library study\nOctober 9, 2026 14:00-16:00\nMain Library\nYoga\nOctober 10, 2026 18:00-19:00")
        let result = try await CalendarImageInput.recognize(in: image)
        #expect(result.text.contains("Library study"))
        #expect(result.text.contains("14:00"))
        #expect(result.text.contains("Yoga"))
        #expect(result.text.contains("18:00"))
        #expect(UIImage(data: result.previewData) != nil)
        let combined = CalendarImageInput.appending(result.text, to: "Bring my notes")
        #expect(combined.hasPrefix("Bring my notes\n\n"))

        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        #expect(await transport.parseText == nil, "Recognizing an image does not call the model")
        await store.parse(text: combined, locale: "en", using: session, allowDashScope: true)
        #expect(await transport.parseText == combined)
        #expect(await transport.allowedCloudParsing == true)
        #expect(await transport.parseBodyKeys == ["allowDashScope", "locale", "text"], "The source image never leaves the device")
        #expect(store.drafts.count == 1)
        #expect(await transport.savedTitles.isEmpty)
        #expect(await store.save(using: session))
        #expect(await transport.savedTitles == ["Library study"])
    }

    @Test("Blank and invalid images cannot silently become event text")
    @MainActor
    func imageWithoutText() async {
        for data in [makeTextImage(""), Data("not an image".utf8)] {
            do {
                _ = try await CalendarImageInput.recognize(in: data)
                Issue.record("Invalid or blank image should not produce text")
            } catch {
                #expect(error is CalendarImageInputError)
            }
        }
    }

    @Test("Oversized recognized input is preserved but cannot spend an AI request")
    @MainActor
    func longImageTextDoesNotCallParser() async {
        let transport = CalendarSmartAddTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarSmartAddStore()
        let text = CalendarImageInput.appending(String(repeating: "📅", count: 1_001), to: "My original text")
        #expect(text.hasPrefix("My original text"))
        await store.parse(text: text, locale: "en", using: session)
        #expect(store.issue != nil)
        #expect(store.drafts.isEmpty)
        #expect(await transport.parseText == nil)
    }

    @MainActor
    private func makeTextImage(_ text: String) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 1_200, height: 900), format: format).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1_200, height: 900))
            (text as NSString).draw(in: CGRect(x: 60, y: 60, width: 1_080, height: 780), withAttributes: [
                .font: UIFont.systemFont(ofSize: 46), .foregroundColor: UIColor.black,
            ])
        }
    }

    @MainActor
    private func makeSession(transport: CalendarSmartAddTestTransport, directory: URL? = nil) -> SessionStore {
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
            credentialStore: CalendarSmartAddMemoryCredentialStore(),
            device: NativeDevice(
                id: "calendar-smart-add-device",
                name: "Test iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            ),
            calendarBatchRecovery: .init(directory: directory, scope: "synthetic")
        )
    }
}

private struct CalendarVoiceAllowedPermissionProvider: CalendarVoicePermissionProviding {
    func requestSpeechPermission() async -> Bool { true }
    func requestMicrophonePermission() async -> Bool { true }
}

private actor CalendarVoiceTestAudioController: CalendarVoiceAudioControlling {
    private let startDelay: Duration
    private var onUpdate: (@Sendable (CalendarVoiceRecognitionUpdate) -> Void)?
    private(set) var startCount = 0
    private(set) var stopCount = 0
    private(set) var activeSessionID: UUID?

    init(startDelay: Duration = .zero) {
        self.startDelay = startDelay
    }

    func start(
        sessionID: UUID,
        locale: Locale,
        onUpdate: @escaping @Sendable (CalendarVoiceRecognitionUpdate) -> Void
    ) async throws {
        _ = locale
        startCount += 1
        activeSessionID = sessionID
        self.onUpdate = onUpdate
        if startDelay > .zero {
            try await Task.sleep(for: startDelay)
        }
    }

    func stop(sessionID: UUID, cancelTask: Bool) async {
        _ = cancelTask
        guard activeSessionID == sessionID else { return }
        activeSessionID = nil
        stopCount += 1
    }

    func send(_ update: CalendarVoiceRecognitionUpdate) {
        onUpdate?(update)
    }
}

@MainActor
private func waitForVoiceTestCondition(
    _ condition: @escaping @MainActor () async -> Bool
) async {
    for _ in 0..<100 {
        if await condition() { return }
        try? await Task.sleep(for: .milliseconds(5))
    }
}

private actor CalendarSmartAddMemoryCredentialStore: CredentialStore {
    private var token: String?

    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private actor CalendarSmartAddTestTransport: APITransport {
    private(set) var parseText: String?
    private(set) var parseLocale: String?
    private(set) var allowedCloudParsing: Bool?
    private(set) var parseBodyKeys: [String] = []
    private(set) var savedTitles: [String] = []
    private(set) var savedCategoryIDs: [String?] = []
    private(set) var savedEnds: [String] = []
    private let parseUnavailable: Bool
    private let saveUnavailable: Bool

    private let loseFirstBatchResponse: Bool
    private(set) var batchKeys: [String] = []
    private(set) var committedKeys: Set<String> = []
    private(set) var replayChecks: [Bool] = []
    private(set) var createdBatches = 0
    private var twoEvents = false
    private var badReceipt: String?
    private var batchFailure: Int?
    func failNextBatch(_ status: Int) { batchFailure = status }
    private var holdResponse = false
    private var heldResponse: CheckedContinuation<Void, Never>?

    func expireReceipt() { committedKeys.removeAll() }
    func useTwoEvents() { twoEvents = true }
    func corruptNextReceipt(_ mode: String) { badReceipt = mode }
    func holdNextResponse() { holdResponse = true }

    private func pauseIfNeeded() async {
        guard holdResponse else { return }
        holdResponse = false
        await withCheckedContinuation { heldResponse = $0 }
    }

    func waitForHeldResponse() async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while heldResponse == nil {
            if ContinuousClock.now >= deadline {
                holdResponse = false
                throw URLError(.timedOut)
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    func releaseResponse() {
        heldResponse?.resume()
        heldResponse = nil
    }


    init(parseUnavailable: Bool = false, saveUnavailable: Bool = false, loseFirstBatchResponse: Bool = false) {
        self.loseFirstBatchResponse = loseFirstBatchResponse
        self.parseUnavailable = parseUnavailable
        self.saveUnavailable = saveUnavailable
    }
    private(set) var idempotencyKey: String?

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        switch request.url?.path {
        case "/api/v1/auth/login":
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"user":{"id":"user-1","username":"test_001","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/calendar/parse-natural":
            if parseUnavailable { throw URLError(.notConnectedToInternet) }
            let body = try #require(request.httpBody)
            let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            allowedCloudParsing = json["allowDashScope"] as? Bool
            parseBodyKeys = json.keys.sorted()
            parseText = json["text"] as? String
            parseLocale = json["locale"] as? String
            await pauseIfNeeded()
            let next = twoEvents ? #",{"title":"Lunch","location":"","note":"","startAt":"2026-07-19T10:00:00Z","endAt":"2026-07-19T11:00:00Z","repeat":"NONE","repeatUntil":"","categoryId":null,"categoryPreset":"personal"}"# : ""
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"events":[{"title":"Library study","location":"Main Library","note":"","startAt":"2026-07-18T15:00:00.000Z","endAt":"2026-07-18T16:00:00.000Z","repeat":"NONE","repeatUntil":"","categoryId":"category-1","categoryPreset":"study"}\#(next)],"warnings":["Check time"]}}"#
            )
        case "/api/v1/calendar/events/batch":
            if saveUnavailable { throw URLError(.notConnectedToInternet) }
            let body = try #require(request.httpBody)
            let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            let events = try #require(json["events"] as? [[String: Any]])
            savedTitles = events.compactMap { $0["title"] as? String }
            savedEnds = events.compactMap { $0["endAt"] as? String }
            savedCategoryIDs = events.map { $0["categoryId"] as? String }
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            idempotencyKey = key
            batchKeys.append(key)
            let replay = request.value(forHTTPHeaderField: "Idempotency-Replay-Only") == "true"
            replayChecks.append(replay)
            if let status = batchFailure {
                batchFailure = nil
                let code = status == 404 ? "NOT_FOUND" : "INVALID_REQUEST"
                return response(for: request, status: status, body: #"{"error":{"code":"\#(code)","message":"Rejected","field":"events.categoryId","retryable":false,"requestId":"check"}}"#)
            }
            if replay && !committedKeys.contains(key) {
                return response(for: request, status: 404, body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":"Idempotency-Key","retryable":false,"requestId":"check"}}"#)
            }
            if committedKeys.insert(key).inserted { createdBatches += 1 }
            await pauseIfNeeded()
            if loseFirstBatchResponse && batchKeys.count == 1 { throw URLError(.networkConnectionLost) }
            let count = badReceipt == "zero" ? 0 : (badReceipt == "extra" ? events.count + 1 : events.count)
            let accepted = badReceipt == "missing" ? events.count - 1 : events.count
            badReceipt = nil
            return response(
                for: request,
                status: 201,
                body: #"{"data":{"count":\#(count),"events":\#(accepted)}}"#
            )
        default:
            return response(
                for: request,
                status: 404,
                body: #"{"error":{"code":"NOT_FOUND","message":"Missing","retryable":false,"requestId":"request-1"}}"#
            )
        }
    }

    private func response(
        for request: URLRequest,
        status: Int,
        body: String
    ) -> (Data, URLResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (Data(body.utf8), response)
    }
}
