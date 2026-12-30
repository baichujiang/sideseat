import Foundation
import Testing
@testable import SideSeat

@Suite("Calendar ICS transfer")
struct CalendarTransferStoreTests {
    @Test("Import sends the full calendar with an idempotency key")
    @MainActor
    func importIsIdempotent() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"

        #expect(await store.importICS(ics, using: session))
        #expect(await transport.importedICS == ics)
        #expect(await transport.importIdempotencyKey?.isEmpty == false)
        #expect(store.message?.contains("1") == true)
        #expect(store.message?.contains("2") == true)
    }

    @Test("Calendar writes retry a lost response with the original key, but only for the same intent")
    @MainActor
    func retryCalendarWrites() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let transfer = CalendarTransferStore()
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        await transport.dropNextWriteResponse()
        #expect(await transfer.importICS(ics, using: session) == false)
        let importKey = try #require(await transport.importIdempotencyKey)
        #expect(await transfer.importICS(ics, using: session))
        #expect(await transport.importIdempotencyKey == importKey)
        await transport.dropNextWriteResponse()
        #expect(await transfer.importICS(ics, using: session) == false)
        let secondKey = try #require(await transport.importIdempotencyKey)
        #expect(secondKey != importKey)
        #expect(await transfer.importICS(ics.replacingOccurrences(of: "VERSION", with: "version"), using: session))
        #expect(await transport.importIdempotencyKey != secondKey)

        let subscriptions = CalendarConnectionStore()
        await transport.dropNextWriteResponse()
        #expect(await subscriptions.create(using: session) == nil)
        let createKey = try #require(await transport.createIdempotencyKey)
        #expect(await subscriptions.create(using: session) != nil)
        #expect(await transport.createIdempotencyKey == createKey)
        let connection = try #require(subscriptions.connections.first)
        await transport.dropNextWriteResponse()
        #expect(await subscriptions.revoke(connection, using: session) == false)
        let revokeKey = try #require(await transport.revokeIdempotencyKey)
        #expect(await subscriptions.revoke(connection, using: session))
        #expect(await transport.revokeIdempotencyKey == revokeKey)
        #expect(subscriptions.connections.isEmpty)
        #expect(subscriptions.latestSubscriptionURL == nil)
        #expect(await subscriptions.create(using: session) != nil)
        #expect(await transport.createIdempotencyKey != createKey)
    }

    @Test("Unconfirmed calendar imports survive another file or reopening the sheet", arguments: [false, true])
    @MainActor
    func retryAcrossCalendarFiles(reopen: Bool) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarTransferStore()
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Seminar\r\nDTSTART:20270108T160000Z\r\nDTEND:20270108T170000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        await transport.dropNextWriteResponse()
        #expect(await first.importICS(ics, using: session) == false)
        let lost = try #require(await transport.importIdempotencyKey)
        if !reopen {
            let other = ics.replacingOccurrences(of: "Seminar", with: "Lecture")
            #expect(await first.importICS(other, using: session))
            #expect(await transport.importIdempotencyKey != lost)
        }
        let retry = reopen ? CalendarTransferStore() : first
        #expect(await retry.importICS(ics, using: session))
        #expect(await transport.importIdempotencyKey == lost)
        #expect(await transport.uniqueImportCount == (reopen ? 1 : 2))
        #expect(await transport.importLookups == (reopen ? [false, true] : [false, false, true]))
        // A successful acknowledgement completes the intent, even across views.
        #expect(await first.importICS(ics, using: session))
        #expect(await transport.importIdempotencyKey != lost)
    }

    @Test("An unconfirmed file never carries its key into the next login")
    @MainActor
    func importAfterLoginChange() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let transfer = CalendarTransferStore()
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        await transport.dropNextWriteResponse()
        #expect(await transfer.importICS(ics, using: session) == false)
        let previous = try #require(await transport.importIdempotencyKey)
        session.installUITestingSession()
        #expect(await transfer.importICS(ics, using: session))
        #expect(await transport.importIdempotencyKey != previous)
    }

    @Test("Cancelling a file picker does not report a failed transfer")
    @MainActor
    func pickerCancellationIsSilent() {
        let transfer = CalendarTransferStore()
        transfer.reportFileError(CocoaError(.userCancelled))
        #expect(transfer.message == nil)
        transfer.reportFileError(CocoaError(.fileWriteOutOfSpace))
        #expect(transfer.message?.isEmpty == false)
        transfer.clearMessage()
        #expect(transfer.message == nil)
    }

    @Test("Only an explicit receipt miss allows a reviewed import with the original key")
    @MainActor
    func reviewMissingImportReceipt() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let login = session.calendarImportRecovery
        let file = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        let store = CalendarTransferStore()
        func submit(_ confirmation: CalendarTransferStore.MissingImport? = nil, text: String? = nil) async -> Bool {
            await store.importICS(using: session, login: login, confirming: confirmation) { text ?? file }
        }
        await transport.loseBeforeWriting()
        #expect(await submit() == false)
        let first = try #require(await transport.importIdempotencyKey)
        #expect(store.missingImport == nil)
        await transport.failNextLookup()
        #expect(await submit() == false)
        #expect(store.missingImport == nil)
        #expect(await submit() == false)
        let confirmation = try #require(store.missingImport)
        #expect(store.message?.isEmpty == false)
        store.clearMessage()
        #expect(store.missingImport == nil)
        #expect(await submit(confirmation, text: file + "\n") == false)
        #expect(await submit() == false)
        let reviewed = try #require(store.missingImport)
        #expect(await transport.importLookups == [false, true, true, true])
        #expect(await transport.uniqueImportCount == 0)
        #expect(await submit(reviewed))
        #expect(await transport.importIdempotencyKey == first)
        #expect(await submit(confirmation) == false)
        #expect(await transport.importLookups == [false, true, true, true, false])
        #expect(await transport.uniqueImportCount == 1)
    }

    @Test("Reading a document serializes file transfers and cannot cross logins")
    @MainActor
    func fileReadHeldAcrossLogin() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        let owner = session.calendarImportRecovery
        let unreadable = await store.importICS(using: session, login: owner) { throw CocoaError(.fileReadNoSuchFile) }
        #expect(!unreadable && !store.isWorking)
        #expect(store.message?.isEmpty == false)
        let imported = await store.importICS(using: session, login: owner) {
            #expect(store.isWorking && store.message == nil)
            #expect(await store.prepareExport(year: 2028, using: session) == nil)
            #expect(await store.importICS("other file", using: session) == false)
            session.installUITestingSession()
            return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        }
        #expect(!imported && !store.isWorking && store.message == nil)
        let stale = await store.importICS(using: session, login: owner) {
            Issue.record("A previous login must not read the file")
            return ""
        }
        #expect(!stale)
        #expect(await transport.importLookups.isEmpty)
        #expect(await transport.exportYear == nil)
        let file = try #require(await store.prepareExport(year: 2029, using: session))
        #expect(file.filename == "sideseat-schedule-2029.ics")
        #expect(!store.isWorking && store.message == nil)
    }

    @Test("A late export cannot present the previous login's file or an obsolete error")
    @MainActor
    func staleExportAfterLoginChange() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        await transport.beforeNextExportResponse { session.installUITestingSession() }
        #expect(await store.prepareExport(year: 2028, using: session) == nil)
        #expect(store.message == nil && !store.isWorking)
        let next = try #require(await store.prepareExport(year: 2030, using: session))
        #expect(next.filename == "sideseat-schedule-2030.ics")
    }

    @Test("Only a definite rejection of the first write starts a fresh import", arguments: [422, 429])
    @MainActor
    func initialImportRejection(status: Int) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        let file = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        let rejection = status == 429
            ? #"{"error":{"code":"RATE_LIMITED","message":"Limited","retryable":true}}"#
            : #"{"error":{"code":"INVALID_REQUEST","message":"Invalid","retryable":false}}"#
        await transport.setImportReply(status, rejection)
        #expect(await store.importICS(file, using: session) == false)
        let rejected = try #require(await transport.importIdempotencyKey)
        let hint = status == 429
            ? AppLocalization.string("Too many imports. Wait a minute, then select the file again.")
            : AppLocalization.string("No events were imported. Check the file format, dates and event durations, then select the corrected file.")
        #expect(store.message == hint)
        await transport.dropNextWriteResponse()
        #expect(await store.importICS(file, using: session) == false)
        let pending = try #require(await transport.importIdempotencyKey)
        #expect(pending != rejected)
        let unknown = try #require(store.message)
        await transport.setImportReply(status, rejection)
        #expect(await store.importICS(file, using: session) == false)
        #expect(store.message == unknown)
        #expect(await transport.importIdempotencyKey == pending)
        #expect(await store.importICS(file, using: session))
        #expect(await transport.importLookups == [false, false, true, true])
        #expect(await transport.importIdempotencyKey == pending)
        #expect(await transport.uniqueImportCount == 1)
    }

    @Test("Uncertain or invalid counts cannot acknowledge an import", arguments: [
        #"{"error":{"code":"INTERNAL_ERROR","message":"Unavailable","retryable":true}}"#,
        #"{"data":{"imported":0,"skipped":1}}"#, #"{"data":{"imported":-1,"skipped":0}}"#,
        #"{"data":{"imported":201,"skipped":0}}"#, #"{"data":{"imported":1,"skipped":-1}}"#,
        #"{"data":{"imported":1}}"#,
    ])
    @MainActor
    func uncertainImportReply(body: String) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        let file = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
        await transport.setImportReply(body.contains("INTERNAL_ERROR") ? 503 : 201, body, committed: true)
        #expect(await store.importICS(file, using: session) == false)
        let pending = try #require(await transport.importIdempotencyKey)
        #expect(store.message == AppLocalization.string("The import may have succeeded. Keep the app open and stay signed in. Selecting the same file again will only check the result."))
        #expect(store.missingImport == nil)
        await transport.setImportReply(201, #"{"data":{"imported":200,"skipped":250}}"#)
        #expect(await store.importICS(file, using: session))
        #expect(await transport.importIdempotencyKey == pending)
        #expect(await transport.importLookups == [false, true])
        #expect(await transport.uniqueImportCount == 1)
    }

    @Test("A damaged or wrong-year export never reaches Files", arguments: ["year", "html", "truncated"])
    @MainActor
    func invalidAnnualExport(reason: String) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()
        let filename = reason == "year" ? "sideseat-schedule-2029.ics" : "sideseat-schedule-2028.ics"
        let ics = reason == "html" ? "<html>Error</html>" : "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
            (reason == "truncated" ? "BEGIN:VEVENT" : "END:VCALENDAR\r\n")
        let data = try JSONSerialization.data(withJSONObject: [
            "data": ["filename": filename, "mediaType": "text/calendar; charset=utf-8", "ics": ics],
        ])
        await transport.setExportReply(String(decoding: data, as: UTF8.self))
        #expect(await store.prepareExport(year: 2028, using: session) == nil)
        #expect(!store.isWorking)
        #expect(store.message?.contains("2028") == true)
        let recovered = try #require(await store.prepareExport(year: 2028, using: session))
        #expect(recovered.filename == "sideseat-schedule-2028.ics")
        #expect(store.message == nil)
    }

    @Test("Export returns a writable iCalendar document")
    @MainActor
    func exportDocument() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarTransferStore()

        let exported = try #require(await store.prepareExport(year: 2028, using: session))
        #expect(exported.filename == "sideseat-schedule-2028.ics")
        #expect(exported.mediaType == "text/calendar; charset=utf-8")
        #expect(exported.ics.contains("BEGIN:VCALENDAR"))
        #expect(CalendarICSFileDocument(ics: exported.ics).ics == exported.ics)
        #expect(await transport.exportYear == "2028")
    }

    @Test("Export years default to the Berlin Gregorian year")
    func exportYearOptions() throws {
        var calendar = Calendar(identifier: .gregorian)
        let timeZone = try #require(TimeZone(secondsFromGMT: 0))
        calendar.timeZone = timeZone
        let date = try #require(
            calendar.date(from: DateComponents(year: 2026, month: 8, day: 29))
        )

        let currentYear = CalendarExportYearOptions.currentYear(
            on: date,
            timeZone: timeZone
        )

        #expect(currentYear == 2026)
        #expect(CalendarExportYearOptions.supportedYears.lowerBound == 2000)
        #expect(CalendarExportYearOptions.supportedYears.upperBound == 2100)

        let berlinNewYear = try #require(
            calendar.date(
                from: DateComponents(
                    year: 2026,
                    month: 12,
                    day: 31,
                    hour: 23,
                    minute: 30
                )
            )
        )
        let losAngeles = try #require(TimeZone(identifier: "America/Los_Angeles"))
        #expect(CalendarExportYearOptions.currentYear(on: berlinNewYear) == 2027)
        #expect(
            CalendarExportYearOptions.currentYear(
                on: berlinNewYear,
                timeZone: losAngeles
            ) == 2026
        )
    }

    @Test("Calendar connections load, create, and revoke with idempotency keys")
    @MainActor
    func calendarConnectionsLifecycle() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()

        await store.load(using: session)
        #expect(store.connections.map(\.id) == ["connection-existing"])

        let subscriptionURL = try #require(await store.create(using: session))
        #expect(subscriptionURL.scheme == "https")
        #expect(subscriptionURL.path.hasSuffix(".ics"))
        #expect(store.connections.first?.id == "connection-new")
        #expect(await transport.createIdempotencyKey?.isEmpty == false)

        let created = try #require(store.connections.first)
        #expect(await store.revoke(created, using: session))
        #expect(!store.connections.contains { $0.id == created.id })
        #expect(await transport.revokeIdempotencyKey?.isEmpty == false)
    }

    @MainActor
    @Test("Refreshing after remote revocation removes the cached private calendar link")
    func remoteRevocationClearsCopyLink() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        _ = try #require(await store.create(using: session))
        #expect(store.latestSubscriptionURL != nil)
        await store.load(using: session)
        #expect(store.connections.map(\.id) == ["connection-existing"])
        #expect(store.latestSubscriptionURL == nil)
    }

    @MainActor
    @Test("An older calendar refresh cannot erase a newly added link or restore a revoked one")
    func overlappingSubscriptionRefresh() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        for revoking in [false, true] {
            await transport.pauseList(includesNew: revoking)
            let loading = Task { await store.load(using: session) }
            for _ in 0..<200 {
                if await transport.listWaiting { break }
                try await Task.sleep(for: .milliseconds(5))
            }
            try #require(await transport.listWaiting)
            if revoking {
                let added = try #require(store.connections.first { $0.id == "connection-new" })
                #expect(await store.revoke(added, using: session))
            } else {
                #expect(await store.create(using: session) != nil)
            }
            await transport.resumeList()
            await loading.value
            #expect(store.connections.contains { $0.id == "connection-existing" })
            #expect(store.connections.contains { $0.id == "connection-new" } == !revoking)
            #expect((store.latestSubscriptionURL != nil) == !revoking)
        }
    }

    @Test("A pending Apple Calendar link survives unrelated revocation and reopening the sheet")
    @MainActor
    func connectionRetryAfterReopen() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarConnectionStore()
        await first.load(using: session)
        let old = try #require(first.connections.first)
        await transport.dropNextWriteResponse()
        #expect(await first.create(using: session) == nil)
        #expect(first.hasPendingCreation)
        #expect(await first.revoke(old, using: session))
        let second = CalendarConnectionStore()
        await second.load(using: session)
        #expect(second.hasPendingCreation)
        let url = try #require(await second.create(using: session))
        #expect(second.canUse(url, using: session))
        #expect(!second.hasPendingCreation)
        let calls = await transport.subscriptionRequests.filter { $0.httpMethod == "POST" }
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true"])
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    @Test("Only a missing receipt allows a confirmed same-key subscription write", arguments: ["POST", "DELETE"])
    @MainActor
    func missingConnectionReceipt(method: String) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        let original = try #require(await store.create(using: session))
        let connection = try #require(store.connections.first)
        func attempt(_ key: String? = nil) async -> Bool {
            if method == "POST" { return await store.create(using: session, confirming: key) != nil }
            return await store.revoke(connection, using: session, confirming: key)
        }
        await transport.dropNextWriteResponse()
        #expect(await attempt() == false)
        #expect(!store.canUse(original, using: session))
        #expect(store.latestSubscriptionURL == nil)
        await transport.setSubscriptionReply(404,
            #"{"error":{"code":"NOT_FOUND","message":"Unknown route","retryable":false}}"#)
        #expect(await attempt() == false)
        #expect(store.missingCreationKey == nil)
        #expect(store.revocationConfirmation(connection.id) == nil)
        await transport.setSubscriptionReply(404,
            #"{"error":{"code":"NOT_FOUND","field":"Idempotency-Key","message":"Missing receipt","retryable":false}}"#)
        #expect(await attempt() == false)
        let key = try #require(method == "POST" ? store.missingCreationKey : store.revocationConfirmation(connection.id))
        #expect(await attempt(UUID().uuidString) == false)
        #expect(await attempt(key))
        #expect(await attempt(key) == false)
        let calls = Array(await transport.subscriptionRequests.dropFirst())
        #expect(calls.allSatisfy { $0.httpMethod == method && $0.value(forHTTPHeaderField: "Idempotency-Key") == key })
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true", "true", nil])
    }

    @Test("A revoked create receipt never offers the old URL and a new intent gets a fresh key")
    @MainActor
    func revokedConnectionReceipt() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        await transport.dropNextWriteResponse()
        #expect(await store.create(using: session) == nil)
        let key = try #require(await transport.createIdempotencyKey)
        await transport.setSubscriptionReply(404,
            #"{"error":{"code":"NOT_FOUND","field":"linkId","message":"Revoked","retryable":false}}"#)
        #expect(await store.create(using: session) == nil)
        #expect(!store.hasPendingCreation)
        #expect(store.latestSubscriptionURL == nil)
        #expect(store.issue != nil)
        #expect(await store.create(using: session) != nil)
        #expect(await transport.createIdempotencyKey != key)
    }

    @Test("Malformed revocation replies never confirm a removal", arguments: [false, true])
    @MainActor
    func unconfirmedConnectionRevocation(wrongID: Bool) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        let url = try #require(await store.create(using: session))
        let target = try #require(store.connections.first)
        await transport.setSubscriptionReply(200, wrongID
            ? #"{"data":{"id":"other","revoked":true}}"#
            : #"{"data":{"id":"connection-new","revoked":false}}"#)
        #expect(await store.revoke(target, using: session) == false)
        #expect(store.connections == [target])
        #expect(store.needsRevocationCheck(target.id))
        #expect(store.issue != nil)
        #expect(store.listIssue == nil)
        #expect(!store.canUse(url, using: session))
        #expect(await store.revoke(target, using: session))
        #expect(store.connections.isEmpty)
    }

    @Test("Two unconfirmed revocations keep independent keys and cannot copy a disputed URL")
    @MainActor
    func connectionRevocationsKeepTargets() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        await store.load(using: session)
        let old = try #require(store.connections.first)
        let url = try #require(await store.create(using: session))
        let latest = try #require(store.copyableConnection)
        await transport.dropNextWriteResponse()
        #expect(await store.revoke(old, using: session) == false)
        #expect(store.canUse(url, using: session))
        await transport.dropNextWriteResponse()
        #expect(await store.revoke(latest, using: session) == false)
        #expect(!store.canUse(url, using: session))
        #expect(await store.revoke(old, using: session))
        #expect(store.connections == [latest])
        #expect(await store.revoke(latest, using: session))
        let calls = await transport.subscriptionRequests.filter { $0.httpMethod == "DELETE" }
        try #require(calls.count == 4)
        let keys = calls.map { $0.value(forHTTPHeaderField: "Idempotency-Key") }
        #expect(keys[0] != keys[1])
        #expect(keys[0] == keys[2])
        #expect(keys[1] == keys[3])
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, nil, "true", "true"])
    }

    @Test("Dismissing during a slow create suppresses its result but lets the next sheet check it")
    @MainActor
    func cancelledConnectionPresentation() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarConnectionStore()
        let second = CalendarConnectionStore()
        await transport.pauseSubscriptionReply()
        let create = Task { await first.create(using: session) }
        try await transport.waitForSubscription()
        create.cancel()
        #expect(await second.create(using: session) == nil)
        await transport.resumeSubscriptionReply()
        #expect(await create.value == nil)
        #expect(first.latestSubscriptionURL == nil)
        #expect(await second.create(using: session) != nil)
        let calls = await transport.subscriptionRequests
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true"])
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    #if DEBUG
    @Test("No URL, delayed response or old revoke action survives a new login")
    @MainActor
    func connectionOwnerChanged() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarConnectionStore()
        let url = try #require(await first.create(using: session))
        let old = try #require(first.connections.first)
        await transport.pauseSubscriptionReply()
        let creating = Task { await first.create(using: session) }
        try await transport.waitForSubscription()
        session.installUITestingSession()
        await transport.resumeSubscriptionReply()
        #expect(await creating.value == nil)
        #expect(first.connections.isEmpty)
        #expect(!first.canUse(url, using: session))
        #expect(await first.revoke(old, using: session) == false)
        let current = CalendarConnectionStore()
        #expect(await current.create(using: session) != nil)
        let calls = await transport.subscriptionRequests
        #expect(calls.count == 3)
        #expect(calls.allSatisfy { $0.httpMethod == "POST" && $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") == nil })
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 3)
    }
    #endif

    @Test("Five connections block new writes but allow recovering the fifth link", arguments: [false, true])
    @MainActor
    func subscriptionLimit(pending: Bool) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()
        if pending {
            await transport.dropNextWriteResponse()
            #expect(await store.create(using: session) == nil)
        }
        let rows = ["connection-new", "other-a", "other-b", "other-c", "other-d"].map {
            #"{"id":"\#($0)","label":"Apple Calendar","createdAt":"2026-08-29T18:00:00.000Z","lastAccessedAt":null}"#
        }.joined(separator: ",")
        await transport.setSubscriptionReply(200, #"{"data":{"connections":[\#(rows)]}}"#)
        await store.load(using: session)
        #expect(store.atLimit)
        #expect(Set(store.connections.map { $0.displayLabel(in: store.connections) }).count == 5)
        let result = await store.create(using: session)
        #expect((result != nil) == pending)
        #expect(store.connections.count == 5)
        let calls = await transport.subscriptionRequests.filter { $0.httpMethod == "POST" }
        #expect(calls.count == (pending ? 2 : 0))
        if pending { #expect(calls.last?.value(forHTTPHeaderField: "Idempotency-Replay-Only") == "true") }
    }

    @Test("Apple Calendar links are validated and converted without losing their token")
    func appleCalendarLinkConversion() throws {
        let source = try #require(
            CalendarSubscriptionLink.validatedHTTPSURL(
                from: "https://www.sideseat.de/api/public/calendar-subscriptions/private-token.ics?source=ios"
            )
        )
        let appleCalendarURL = try #require(
            CalendarSubscriptionLink.appleCalendarURL(from: source)
        )

        #expect(appleCalendarURL.scheme == "webcal")
        #expect(appleCalendarURL.host == "www.sideseat.de")
        #expect(appleCalendarURL.path.hasSuffix("private-token.ics"))
        #expect(appleCalendarURL.query == "source=ios")
    }

    @Test("Calendar subscription links must be absolute secure URLs")
    func rejectsUnsafeCalendarLinks() {
        #expect(CalendarSubscriptionLink.validatedHTTPSURL(from: "private-token.ics") == nil)
        #expect(
            CalendarSubscriptionLink.validatedHTTPSURL(
                from: "http://www.sideseat.de/private-token.ics"
            ) == nil
        )
        #expect(
            CalendarSubscriptionLink.validatedHTTPSURL(
                from: "https://user:password@www.sideseat.de/private-token.ics"
            ) == nil
        )
    }

    @Test("An invalid subscription response is surfaced without adding a connection")
    @MainActor
    func invalidCalendarSubscriptionResponse() async {
        let transport = CalendarTransferTestTransport(subscriptionURL: "private-token.ics")
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let store = CalendarConnectionStore()

        #expect(await store.create(using: session) == nil)
        #expect(store.connections.isEmpty)
        #expect(store.latestSubscriptionURL == nil)
        #expect(store.issue?.isEmpty == false)
    }

    @Test("Companions use IDs across namesakes, missing contacts, duplicate rows and the eight-person limit")
    @MainActor
    func selectCompanionsByID() throws {
        let first = NativeHomeCompanionOption(id: "a", name: "Kai", avatarUrl: nil, username: "kai_first")
        let second = NativeHomeCompanionOption(id: "b", name: "Kai", avatarUrl: nil, username: "kai_second")
        var selected: Set<String> = ["lost", "1", "2", "3", "4", "5", "6", "7"]
        let choices = CalendarCompanionChoices(
            options: [first, second, first],
            previous: [NativeHomeEventParticipant(userId: "lost", name: "Former contact")],
            selected: selected
        )
        let lost = try #require(choices.rows.first { $0.id == "lost" })
        let kai = try #require(choices.rows.first { $0.id == "b" })
        #expect(choices.rows.filter(\.available).map(\.label) == ["Kai @kai_first", "Kai @kai_second"])
        #expect(lost.name == "Former contact")
        #expect(!kai.canToggle(in: selected))
        lost.toggle(in: &selected)
        lost.toggle(in: &selected)
        kai.toggle(in: &selected)
        #expect(selected == ["b", "1", "2", "3", "4", "5", "6", "7"])
        let legacy = NativeHomeCompanionOption(id: "old", name: "Kai", avatarUrl: nil)
        let cached = CalendarCompanionChoices(options: [legacy, first], previous: [], selected: [])
        #expect(cached.rows.first?.canToggle(in: []) == false)
    }

    private func eventCommand(method: String, ids: [String] = ["peer-2"]) -> CalendarEventCommand {
        let event = NativeHomeStudyEntry(
            id: "event-1", title: "Meet", location: nil, withLabel: nil, note: nil,
            repeatRule: "WEEKLY", repeatUntilISO: nil,
            eventParticipants: [NativeHomeEventParticipant(userId: "peer-1", name: "Kai")],
            startISO: "2027-01-05T10:00:00Z", endISO: "2027-01-05T11:00:00Z",
            categoryId: nil, categoryColor: nil, categoryName: nil, discoverActivityId: nil, editRevision: "revision-1"
        )
        let body = NativeCalendarEventRequest(
            title: "Meet", location: "", note: "", startAt: event.startISO, endAt: event.endISO,
            withUserIds: ids, repeatRule: "WEEKLY", repeatUntil: "", categoryId: nil
        )
        return CalendarEventCommand(
            event: method == "POST" ? nil : event, body: method == "DELETE" ? nil : body,
            scope: method == "PATCH" ? "future" : "this", detachRevision: method == "PATCH" ? "review-1" : nil
        )
    }

    @Test("Lost receipts only check the original companions, scope and revisions", arguments: ["POST", "PATCH", "DELETE"])
    @MainActor
    func checkEventReceipt(method: String) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let submission = CalendarEventSubmission()
        submission.bind(using: session)
        await transport.dropNextWriteResponse()
        let saved = try await submission.submit(eventCommand(method: method), using: session)
        #expect(!saved)
        #expect(submission.pending != nil)
        let changed = try await submission.submit(eventCommand(method: "POST", ids: []), using: session)
        #expect(!changed)
        let recovered = try await submission.submit(using: session)
        #expect(recovered)
        #expect(submission.pending == nil)
        let calls = await transport.eventRequests
        try #require(calls.count == 2)
        #expect(calls.map(\.httpMethod) == [method, method])
        #expect(calls[0].url == calls[1].url)
        if method != "POST" {
            #expect(calls[1].url?.query?.contains("editRevision=revision-1") == true)
        }
        if method == "PATCH" {
            #expect(calls[1].url?.query?.contains("revision=review-1") == true)
            #expect(calls[1].url?.query?.contains("scope=future") == true)
        }
        if method != "DELETE" {
            for call in calls {
                let body = try #require(call.httpBody)
                let decoded = try JSONSerialization.jsonObject(with: body) as? [String: Any]
                #expect(decoded?["withUserIds"] as? [String] == ["peer-2"])
            }
        }
        #expect(calls[0].value(forHTTPHeaderField: "Idempotency-Replay-Only") == nil)
        #expect(calls[1].value(forHTTPHeaderField: "Idempotency-Replay-Only") == "true")
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    @Test("Quick copy and delete verify a lost response before reporting a failure", arguments: ["POST", "DELETE"])
    @MainActor
    func quickEventLostReply(method: String) async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let submission = CalendarEventSubmission()
        submission.bind(using: session)
        await transport.failNextEventReply(committed: true)
        let saved = try await submission.submitQuick(eventCommand(method: method), using: session)
        #expect(saved)
        let calls = await transport.eventRequests
        try #require(calls.count == 2)
        #expect(calls[0].url == calls[1].url)
        if method == "DELETE" {
            #expect(calls[1].url?.query?.contains("editRevision=revision-1") == true)
        }
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true"])
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    @Test("An absent quick change receipt never authorizes an automatic second mutation")
    @MainActor
    func quickEventUncommitted() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let submission = CalendarEventSubmission()
        submission.bind(using: session)
        await transport.failNextEventReply(committed: false)
        let saved = try await submission.submitQuick(eventCommand(method: "POST"), using: session)
        #expect(!saved)
        let confirmation = try #require(submission.missingReceipt)
        #expect(await transport.eventRequests.count == 2)
        let confirmed = try await submission.submitQuick(using: session, confirming: confirmation)
        #expect(confirmed)
        let calls = await transport.eventRequests
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true", nil])
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    @Test("Reopening a draft checks its old receipt. Only explicit confirmation reuses a missing key")
    @MainActor
    func eventMissingReceipt() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let first = CalendarEventSubmission()
        first.bind(using: session)
        let command = eventCommand(method: "POST")
        await transport.dropNextWriteResponse()
        let saved = try await first.submit(command, using: session)
        #expect(!saved)
        await transport.expireEventReceipt()
        let reopened = CalendarEventSubmission()
        reopened.bind(using: session)
        let check = try await reopened.submit(command, using: session)
        #expect(!check)
        let confirmation = try #require(reopened.missingReceipt)
        let invalid = try await reopened.submit(using: session, confirming: UUID())
        #expect(!invalid)
        let retried = try await reopened.submit(using: session, confirming: confirmation)
        #expect(retried)
        let repeated = try await reopened.submit(using: session, confirming: confirmation)
        #expect(!repeated)
        let calls = await transport.eventRequests
        #expect(calls.map { $0.value(forHTTPHeaderField: "Idempotency-Replay-Only") } == [nil, "true", nil])
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    }

    #if DEBUG
    @Test("A late response and old draft cannot cross a login boundary")
    @MainActor
    func eventOwnerChanged() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let submission = CalendarEventSubmission()
        submission.bind(using: session)
        await transport.beforeEventReply { session.installUITestingSession() }
        let command = eventCommand(method: "PATCH")
        let saved = try await submission.submit(command, using: session)
        #expect(!saved)
        #expect(submission.pending == nil)
        let retried = try await submission.submit(command, using: session)
        #expect(!retried)
        #expect(await transport.eventRequests.count == 1)
    }
    #endif

    @Test("A rejected companion can be removed before the next save")
    @MainActor
    func refreshRejectedCompanion() async throws {
        let transport = CalendarTransferTestTransport()
        let session = makeSession(transport: transport)
        await session.login(identifier: "test_001", password: "Password123")
        let submission = CalendarEventSubmission()
        submission.bind(using: session)
        await transport.rejectNextCompanion()
        do {
            _ = try await submission.submit(eventCommand(method: "PATCH", ids: ["peer-1"]), using: session)
            Issue.record("Expected an unavailable companion")
        } catch APIClientError.server(let status, let payload) {
            #expect(status == 422)
            #expect(payload.field == "withUserIds")
        }
        #expect(submission.pending == nil)
        let contacts = await submission.refreshedContacts(using: session)
        #expect(contacts?.first?.handle == "@kai_second")
        let saved = try await submission.submit(eventCommand(method: "PATCH", ids: []), using: session)
        #expect(saved)
        let calls = await transport.eventRequests
        #expect(Set(calls.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 2)
    }

    @Test("A failed list refresh cannot roll back confirmed category changes or restore a replaced feed")
    @MainActor
    func categoryRefreshTimesOut() async throws {
        let transport = CategoryRefreshTimeoutTransport()
        let session = makeSession(transport: transport)
        session.installUITestingSession()
        let store = CalendarCategoryStore()
        let a = "https://example.test/a"
        let b = "https://example.test/b"
        #expect(await store.create(name: "Winter", color: "#117755", subscriptionURL: a, using: session))
        #expect(store.issue != nil)
        let initial = try #require(store.categories.first)
        #expect(initial.icsSubscriptionUrl == a)
        #expect(await store.update(initial, name: "Winter", color: initial.color, subscriptionURL: b, using: session))
        let updated = try #require(store.categories.first)
        #expect(updated.icsSubscriptionUrl == b)
        #expect(await store.update(updated, name: "Winter", color: "#228866",
                                   subscriptionURL: updated.icsSubscriptionUrl, using: session))
        #expect(await transport.patchSources == [b, b])
        #expect(store.categories.count == 1)
        #expect(await store.delete(updated, using: session))
        #expect(store.issue != nil)
        #expect(store.categories.isEmpty)
    }

    @MainActor
    private func makeSession(transport: any APITransport) -> SessionStore {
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
            credentialStore: CalendarTransferMemoryCredentialStore(),
            device: NativeDevice(
                id: "calendar-transfer-device",
                name: "Test iPhone",
                appVersion: "1.0.0",
                platformVersion: "26.5"
            )
        )
    }
}

private actor CategoryRefreshTimeoutTransport: APITransport {
    private(set) var patchSources: [String] = []

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url, url.path.hasPrefix("/api/v1/calendar/categories") else {
            throw URLError(.badURL)
        }
        let body: [String: Any]
        switch request.httpMethod {
        case "GET": throw URLError(.timedOut)
        case "DELETE": body = ["categoryId": "winter", "deleted": true, "detachedEventCount": 0]
        case "POST", "PATCH":
            guard let data = request.httpBody,
                  var input = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let source = input["icsSubscriptionUrl"] as? String else { throw URLError(.badURL) }
            if request.httpMethod == "PATCH" { patchSources.append(source) }
            input["id"] = "winter"
            input["sortOrder"] = 1
            body = input
        default: throw URLError(.badURL)
        }
        let response = HTTPURLResponse(url: url, statusCode: request.httpMethod == "POST" ? 201 : 200,
                                       httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        return (try JSONSerialization.data(withJSONObject: ["data": body]), response)
    }
}

@Suite("Schedule share proposal time")
struct ScheduleShareProposalTimeTests {
    @Test("A shared free day requires both Berlin offsets and cannot submit the prior time after a gap edit")
    func reviewsSharedAvailabilityClocks() throws {
        let zone = Calendar.sideSeatBerlin.timeZone
        let parser = ISO8601DateFormatter()
        let first = try #require(parser.date(from: "2026-10-25T00:30:00Z"))
        let second = try #require(parser.date(from: "2026-10-25T01:30:00Z"))
        let bounds = NativeScheduleShareSlot(start: "2026-10-24T22:00:00.000Z", end: "2026-10-25T23:00:00.000Z")
        let selected = NativeScheduleShareProposalSelection(bounds: bounds, start: first, end: second)
        var clock = WallClockRange()
        #expect(!selected.isReady(using: clock))
        clock.start.confirm(first)
        #expect(!selected.isReady(using: clock))
        clock.end.confirm(second)
        #expect(selected.isReady(using: clock))
        let moved = selected.editingStart(second)
        #expect(moved.start == second)
        #expect(moved.end == second)
        #expect(!moved.isReady(using: clock))
        clock.start.confirm(second)
        #expect(!moved.isReady(using: clock))
        let corrected = NativeScheduleShareProposalSelection(bounds: bounds, start: second, end: second.addingTimeInterval(3600))
        #expect(corrected.isReady(using: clock))
        let gap = try #require(parser.date(from: "2026-03-29T02:30:00Z"))
        let invalid = clock.end.edit(gap, zone: zone)
        #expect(invalid == nil)
        #expect(!corrected.isReady(using: clock))
        let outside = selected.editingStart(first.addingTimeInterval(-86_400))
        #expect(outside.start == first.addingTimeInterval(-86_400))
        #expect(!outside.isReady(using: WallClockRange()))
    }

    @Test("Selecting a free window creates a snapped 90 minute proposal")
    func createsDefaultSubrange() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-10T08:10:00.000Z",
            end: "2026-08-10T14:00:00.000Z"
        )

        let now = try #require(Date.sideSeatChatISO8601("2026-08-10T06:00:00.000Z"))
        let selection = try #require(ScheduleShareProposalTime.initialSelection(in: bounds, now: now))

        #expect(selection.start == Date.sideSeatChatISO8601("2026-08-10T08:30:00.000Z"))
        #expect(selection.end == Date.sideSeatChatISO8601("2026-08-10T10:00:00.000Z"))
        #expect(selection.bounds == bounds)
    }

    @Test("Changing the start preserves duration without leaving the free window")
    func clampsEditedRange() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-10T08:00:00.000Z",
            end: "2026-08-10T11:00:00.000Z"
        )
        let now = try #require(Date.sideSeatChatISO8601("2026-08-10T06:00:00.000Z"))
        let original = try #require(ScheduleShareProposalTime.initialSelection(in: bounds, now: now))
        let requestedStart = try #require(Date.sideSeatChatISO8601("2026-08-10T10:30:00.000Z"))

        let updated = ScheduleShareProposalTime.updatingStart(original, to: requestedStart)

        #expect(updated.start == requestedStart)
        #expect(updated.end == Date.sideSeatChatISO8601("2026-08-10T11:00:00.000Z"))
        #expect(ScheduleShareProposalTime.fits(start: updated.start, end: updated.end, in: bounds))
    }

    @Test("A proposal cannot exceed four hours")
    func rejectsOversizedRange() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-10T08:00:00.000Z",
            end: "2026-08-10T22:00:00.000Z"
        )
        let start = try #require(Date.sideSeatChatISO8601("2026-08-10T08:00:00.000Z"))
        let end = try #require(Date.sideSeatChatISO8601("2026-08-10T13:00:00.000Z"))

        #expect(ScheduleShareProposalTime.selection(in: bounds, start: start, end: end) == nil)
    }

    @Test("A proposal can cross midnight inside one continuous free window")
    func acceptsCrossMidnightRange() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-10T20:00:00.000Z",
            end: "2026-08-11T03:00:00.000Z"
        )
        let start = try #require(Date.sideSeatChatISO8601("2026-08-10T21:00:00.000Z"))
        let end = try #require(Date.sideSeatChatISO8601("2026-08-11T00:00:00.000Z"))

        let selection = ScheduleShareProposalTime.selection(in: bounds, start: start, end: end)

        #expect(selection?.start == start)
        #expect(selection?.end == end)
    }

    @Test("A full-day free window defaults to a daytime suggestion")
    func fullDayWindowUsesDaytimeDefault() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-09T22:00:00.000Z",
            end: "2026-08-10T22:00:00.000Z"
        )

        let now = try #require(Date.sideSeatChatISO8601("2026-08-09T12:00:00.000Z"))
        let selection = try #require(ScheduleShareProposalTime.initialSelection(in: bounds, now: now))

        #expect(selection.start == Date.sideSeatChatISO8601("2026-08-10T07:00:00.000Z"))
        #expect(selection.end == Date.sideSeatChatISO8601("2026-08-10T08:30:00.000Z"))
    }

    @Test("An active free window starts at the next half hour")
    func activeWindowStartsNearNow() throws {
        let bounds = NativeScheduleShareSlot(
            start: "2026-08-10T08:00:00.000Z",
            end: "2026-08-10T14:00:00.000Z"
        )
        let now = try #require(Date.sideSeatChatISO8601("2026-08-10T09:07:00.000Z"))

        let selection = try #require(ScheduleShareProposalTime.initialSelection(in: bounds, now: now))

        #expect(selection.start == Date.sideSeatChatISO8601("2026-08-10T09:30:00.000Z"))
        #expect(selection.end == Date.sideSeatChatISO8601("2026-08-10T11:00:00.000Z"))
    }
}

@Suite("Schedule share candidate recommendations")
struct ScheduleShareCandidateRecommendationTests {
    @Test("Builds concrete one-hour candidates instead of returning whole free windows")
    func buildsConcreteCandidates() throws {
        let slots = [
            NativeScheduleShareSlot(
                start: "2026-08-10T07:00:00.000Z",
                end: "2026-08-10T19:00:00.000Z"
            ),
            NativeScheduleShareSlot(
                start: "2026-08-11T07:00:00.000Z",
                end: "2026-08-11T19:00:00.000Z"
            ),
            NativeScheduleShareSlot(
                start: "2026-08-12T07:00:00.000Z",
                end: "2026-08-12T19:00:00.000Z"
            ),
        ]

        let candidates = ScheduleShareCandidateRecommendations.candidates(from: slots)

        #expect(candidates.count == 5)
        #expect(candidates.allSatisfy { $0.end.timeIntervalSince($0.start) == 3_600 })
        let grouped = Dictionary(grouping: candidates) {
            Calendar.sideSeatBerlin.startOfDay(for: $0.start)
        }
        #expect(grouped.values.allSatisfy { $0.count <= 2 })
    }

    @Test("Recommendations exclude overnight hours even for legacy full-day links")
    func excludesOvernightHours() {
        let slots = [
            NativeScheduleShareSlot(
                start: "2026-08-09T22:00:00.000Z",
                end: "2026-08-10T22:00:00.000Z"
            ),
        ]

        let candidates = ScheduleShareCandidateRecommendations.candidates(from: slots)

        #expect(!candidates.isEmpty)
        #expect(candidates.allSatisfy {
            let hour = Calendar.sideSeatBerlin.component(.hour, from: $0.start)
            return hour >= 9 && hour < 21
        })
    }
}

private actor CalendarTransferMemoryCredentialStore: CredentialStore {
    private var token: String?

    func refreshToken() -> String? { token }
    func save(refreshToken: String) { token = refreshToken }
    func clear() { token = nil }
}

private actor CalendarTransferTestTransport: APITransport {
    private(set) var eventRequests: [URLRequest] = []
    private var eventKeys: Set<String> = []
    private var eventHook: (@MainActor @Sendable () -> Void)?
    private var committedOnFailure: Bool?
    func failNextEventReply(committed: Bool) { committedOnFailure = committed }
    private var refuseEvent = false
    func rejectNextCompanion() { refuseEvent = true }
    func beforeEventReply(_ hook: @escaping @MainActor @Sendable () -> Void) { eventHook = hook }
    func expireEventReceipt() { eventKeys.removeAll() }

    private(set) var importedICS: String?
    private(set) var importIdempotencyKey: String?
    private(set) var importLookups: [Bool] = []
    private var loseImportRequest = false
    private var missingEndpoint = false
    func loseBeforeWriting() { loseImportRequest = true }
    func failNextLookup() { missingEndpoint = true }
    private var importReceipts: Set<String> = []
    private var importReply: (status: Int, body: String, committed: Bool)?
    private var exportReply: String?
    func setImportReply(_ status: Int, _ body: String, committed: Bool = false) {
        importReply = (status, body, committed)
    }
    func setExportReply(_ body: String) { exportReply = body }
    private var exportHook: (@MainActor @Sendable () -> Void)?
    func beforeNextExportResponse(_ hook: @escaping @MainActor @Sendable () -> Void) { exportHook = hook }
    var uniqueImportCount: Int { importReceipts.count }
    private(set) var exportYear: String?
    private(set) var subscriptionRequests: [URLRequest] = []
    private var subscriptionReply: (Int, String)?
    private var pauseNextSubscription = false
    private var subscriptionGate: CheckedContinuation<Void, Never>?
    func setSubscriptionReply(_ status: Int, _ body: String) { subscriptionReply = (status, body) }
    func pauseSubscriptionReply() { pauseNextSubscription = true }
    func waitForSubscription() async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while subscriptionGate == nil {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
    func resumeSubscriptionReply() {
        subscriptionGate?.resume()
        subscriptionGate = nil
    }
    private(set) var createIdempotencyKey: String?
    private(set) var revokeIdempotencyKey: String?
    private let subscriptionURL: String
    private var dropWriteResponse = false
    func dropNextWriteResponse() { dropWriteResponse = true }
    private func checkResponse() throws {
        if dropWriteResponse {
            dropWriteResponse = false
            throw URLError(.networkConnectionLost)
        }
    }

    private var holdList = false
    private var listsNew = false
    private(set) var listWaiting = false

    func pauseList(includesNew: Bool) {
        listsNew = includesNew
        holdList = true
    }

    func resumeList() { holdList = false }


    init(
        subscriptionURL: String = "https://www.sideseat.de/api/public/calendar-subscriptions/private-token-abcdefghijklmnopqrstuvwxyz.ics"
    ) {
        self.subscriptionURL = subscriptionURL
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if request.url?.path.hasPrefix("/api/v1/calendar/subscriptions") == true {
            subscriptionRequests.append(request)
            if pauseNextSubscription {
                pauseNextSubscription = false
                await withCheckedContinuation { subscriptionGate = $0 }
            }
            if let (status, body) = subscriptionReply {
                subscriptionReply = nil
                return response(for: request, status: status, body: body)
            }
        }
        switch request.url?.path {
        case "/api/v1/auth/login":
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"user":{"id":"user-1","username":"test_001","nickname":"Test User","gender":"UNSPECIFIED","onboardingComplete":true,"isGuest":false,"verifiedStudent":true,"studentVerificationStatus":"VERIFIED","locale":"en"},"tokens":{"accessToken":"access-token","accessExpiresIn":900,"refreshToken":"refresh-token","refreshExpiresAt":"2026-08-16T00:00:00.000Z"}}}"#
            )
        case "/api/v1/home/schedule":
            return response(for: request, status: 200,
                body: #"{"data":{"companionOptions":[{"id":"peer-2","name":"Kai","username":"kai_second"}]}}"#)
        case "/api/v1/calendar/events", "/api/v1/calendar/events/event-1":
            eventRequests.append(request)
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            let lookup = request.value(forHTTPHeaderField: "Idempotency-Replay-Only") == "true"
            if lookup && !eventKeys.contains(key) {
                return response(for: request, status: 404,
                    body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":"Idempotency-Key","retryable":false}}"#)
            }
            if refuseEvent {
                refuseEvent = false
                return response(for: request, status: 422,
                    body: #"{"error":{"code":"VALIDATION_ERROR","message":"Unavailable","field":"withUserIds","retryable":false}}"#)
            }
            if let committedOnFailure {
                self.committedOnFailure = nil
                if committedOnFailure { eventKeys.insert(key) }
                return response(for: request, status: 503,
                    body: #"{"error":{"code":"UNAVAILABLE","message":"Unavailable","retryable":true}}"#)
            }
            eventKeys.insert(key)
            let hook = eventHook
            eventHook = nil
            await hook?()
            try checkResponse()
            return response(for: request, status: 200, body: #"{"data":{"count":1,"id":"event-1","deleted":1}}"#)
        case "/api/v1/calendar/import":
            let body = try #require(request.httpBody)
            importedICS = try JSONDecoder().decode(NativeCalendarIcsImportRequest.self, from: body).ics
            importIdempotencyKey = request.value(forHTTPHeaderField: "Idempotency-Key")
            let lookup = request.value(forHTTPHeaderField: "Idempotency-Replay-Only") == "true"
            importLookups.append(lookup)
            if let reply = importReply {
                importReply = nil
                if reply.committed, let importIdempotencyKey { importReceipts.insert(importIdempotencyKey) }
                return response(for: request, status: reply.status, body: reply.body)
            }
            if loseImportRequest {
                loseImportRequest = false
                throw URLError(.networkConnectionLost)
            }
            if missingEndpoint {
                missingEndpoint = false
                return response(for: request, status: 404,
                    body: #"{"error":{"code":"NOT_FOUND","message":"Missing endpoint","retryable":false}}"#)
            }
            if lookup, let key = importIdempotencyKey, !importReceipts.contains(key) {
                return response(for: request, status: 404,
                    body: #"{"error":{"code":"NOT_FOUND","field":"Idempotency-Key","message":"Missing receipt","retryable":false}}"#)
            }
            // The import commits first. Only the response is lost.
            if let importIdempotencyKey { importReceipts.insert(importIdempotencyKey) }
            try checkResponse()
            return response(
                for: request,
                status: 201,
                body: #"{"data":{"imported":1,"skipped":2}}"#
            )
        case "/api/v1/calendar/export":
            exportYear = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                .queryItems?
                .first { $0.name == "year" }?
                .value
            let responseYear = exportYear ?? "current"
            let hook = exportHook
            exportHook = nil
            await hook?()
            if let replacement = exportReply {
                exportReply = nil
                return response(for: request, status: 200, body: replacement)
            }
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"filename":"sideseat-schedule-"#
                    + responseYear
                    + #".ics","mediaType":"text/calendar; charset=utf-8","ics":"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"}}"#
            )
        case "/api/v1/calendar/subscriptions":
            if request.httpMethod == "POST" {
                createIdempotencyKey = request.value(forHTTPHeaderField: "Idempotency-Key")
                try checkResponse()
                return response(
                    for: request,
                    status: 201,
                    body: #"{"data":{"connection":{"id":"connection-new","label":"Apple Calendar","createdAt":"2026-08-29T18:00:00.000Z","lastAccessedAt":null},"subscriptionUrl":"\#(subscriptionURL)"}}"#
                )
            }
            if holdList {
                listWaiting = true
                defer { listWaiting = false }
                while holdList { try await Task.sleep(for: .milliseconds(5)) }
            }
            if listsNew {
                return response(
                    for: request, status: 200,
                    body: #"{"data":{"connections":[{"id":"connection-new","label":"Apple Calendar","createdAt":"2026-08-29T18:00:00.000Z","lastAccessedAt":null},{"id":"connection-existing","label":"Apple Calendar","createdAt":"2026-08-28T18:00:00.000Z","lastAccessedAt":null}]}}"#
                )
            }
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"connections":[{"id":"connection-existing","label":"Apple Calendar","createdAt":"2026-08-28T18:00:00.000Z","lastAccessedAt":"2026-08-29T09:00:00.000Z"}]}}"#
            )
        case "/api/v1/calendar/subscriptions/connection-new", "/api/v1/calendar/subscriptions/connection-existing":
            let id = try #require(request.url?.lastPathComponent)
            revokeIdempotencyKey = request.value(forHTTPHeaderField: "Idempotency-Key")
            try checkResponse()
            return response(
                for: request,
                status: 200,
                body: #"{"data":{"id":"\#(id)","revoked":true}}"#
            )
        default:
            return response(
                for: request,
                status: 404,
                body: #"{"error":{"code":"NOT_FOUND","message":"Missing","field":null,"retryable":false,"requestId":"request-1"}}"#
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
