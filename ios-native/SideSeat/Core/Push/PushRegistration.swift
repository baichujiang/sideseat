import CryptoKit
import Foundation
import Network
import UIKit
import UserNotifications

@MainActor
enum PushBadgeController {
    static func update(_ count: Int) {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif
        let normalized = max(0, count)
        Task {
            try? await UNUserNotificationCenter.current().setBadgeCount(normalized)
        }
    }
}

enum PushDeviceTokenStore {
    private static let key = "sideseat.apns-device-token"

    static var currentToken: String? {
        UserDefaults.standard.string(forKey: key)?.nilIfEmpty
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }

    static func remember(_ token: String) {
        guard !token.isEmpty else { return }
        UserDefaults.standard.set(token, forKey: key)
    }
}

enum NativeAPNsEnvironment: String, Encodable, Sendable {
    case sandbox
    case production

    static var current: Self {
        #if DEBUG
        return .sandbox
        #else
        return .production
        #endif
    }
}

/// Registers for remote notifications and syncs the APNs device token to `/api/v1/push/devices`.
@MainActor
enum PushRegistration {
    private static let currentKey = "sideseat.push.registration"
    private static let installationKey = "sideseat.push.installation"
    private static let pendingKey = "sideseat.push.removals"
    private static var inFlight: [String: UInt64] = [:]
    private static var resync = Set<String>()
    private static var clearing = false
    private static var permissionRevision: UInt64 = 0
    private static var tokenCallback: UInt64 = 0

    // Independent of the signed-in user and of the login device ID. This
    // counter survives sign-out, token rotation, account switches and launches.
    private struct Installation: Codable {
        let id: UUID
        let generation: Int

        @MainActor static func advance() -> Installation {
            let previous = UserDefaults.standard.data(forKey: installationKey)
                .flatMap { try? JSONDecoder().decode(Self.self, from: $0) }
            let next: Installation
            if let previous, previous.generation < Int(Int32.max) {
                next = Self(id: previous.id, generation: previous.generation + 1)
            } else {
                next = Self(id: UUID(), generation: 1)
            }
            UserDefaults.standard.set(try? JSONEncoder().encode(next), forKey: installationKey)
            return next
        }
    }

    // A signed-out device needs only the exact revocation capability, never
    // the account ID, refresh token or access token.
    private struct Removal: Codable, Equatable {
        let token: String
        let revocationKey: UUID
        let installationId: UUID?
        let generation: Int?
    }

    private struct Registration: Codable, Equatable {
        let user: String
        let token: String
        let revocationKey: UUID
        // Optional for restoring registrations created by older clients.
        let installationId: UUID?
        let generation: Int?
        var renewedAt: Date?
    }

    static func needsRenewal(since date: Date?, now: Date = Date()) -> Bool {
        guard let date else { return true }
        let age = now.timeIntervalSince(date)
        return age < 0 || age >= 86_400
    }

    // APNs carries only this opaque binding tag, never the removal key.
    // The local check also applies to a notification tapped after sign-out.
    static func acceptsRemoteNotification(tag: String?) -> Bool {
        guard let entry = registration else { return false }
        guard entry.installationId != nil else { return tag == nil }
        let hash = SHA256.hash(data: Data(entry.revocationKey.uuidString.utf8))
        let digest = hash.map { String(format: "%02x", $0) }.joined()
        let expected = SHA256.hash(data: Data(("notice:" + digest).utf8))
            .prefix(16).map { String(format: "%02x", $0) }.joined()
        return tag == expected
    }

    private static var registration: Registration? {
        get { UserDefaults.standard.data(forKey: currentKey).flatMap { try? JSONDecoder().decode(Registration.self, from: $0) } }
        set { UserDefaults.standard.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: currentKey) }
    }
    private static var pending: [Removal] {
        get { UserDefaults.standard.data(forKey: pendingKey).flatMap { try? JSONDecoder().decode([Removal].self, from: $0) } ?? [] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: pendingKey) }
    }

    private static func queueRemoval(_ entry: Registration) {
        let removal = Removal(token: entry.token, revocationKey: entry.revocationKey,
                              installationId: entry.installationId, generation: entry.generation)
        if !pending.contains(removal) { pending.append(removal) }
    }

    static func signOut() {
        permissionRevision &+= 1
        endRegistration()
        PushDeviceTokenStore.clear()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        if UIApplication.shared.isRegisteredForRemoteNotifications {
            UIApplication.shared.unregisterForRemoteNotifications()
        }
    }

    private static func endRegistration() {
        if let prior = registration { queueRemoval(prior) }
        registration = nil
    }

    /// Keep monitoring while signed out, including the login screen after offline logout.
    static func monitorCleanup(using session: SessionStore) async {
        let monitor = NWPathMonitor()
        let (paths, sender) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(2))
        monitor.pathUpdateHandler = { path in sender.yield(path.status == .satisfied) }
        monitor.start(queue: DispatchQueue(label: "app.sideseat.push.cleanup"))
        defer {
            monitor.cancel()
            sender.finish()
        }
        var online: Bool?
        for await connected in paths {
            guard !Task.isCancelled else { break }
            if connected, online != true {
                await session.retryPushCleanup()
                // Initial registration belongs to the sign-in/foreground flow.
                // A later network recovery can repair a failed attempt silently.
                if online == false, session.canMakeAuthenticatedRequests, !session.pushIsSynced {
                    await requestAndRegister(using: session, prompt: false, recovering: true)
                }
            }
            online = connected
        }
    }

    static func clearRevoked(using client: APIClient) async {
        guard !clearing else { return }
        clearing = true
        defer { clearing = false }
        // Preserve ordering against old servers too. A terminated process or
        // a lost reply can still reorder requests, so the server guards both.
        while let entry = pending.first(where: { inFlight[$0.token] == nil }) {
            do {
                let _: APIEnvelope<NativePushDeviceRemoveResult> = try await client.send(
                    "api/v1/push/devices", method: .delete,
                    body: NativePushDeviceUnregisterRequest(
                        token: entry.token, revocationKey: entry.revocationKey,
                        installationId: entry.installationId, generation: entry.generation
                    )
                )
                pending.removeAll { $0 == entry }
            } catch { return }
        }
    }

    static func requestAndRegister(
        using session: SessionStore, prompt: Bool = true, recovering: Bool = false,
        authorization: @MainActor () async -> UNAuthorizationStatus = {
            await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        },
        requestPermission: @MainActor () async -> Void = {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])
        }
    ) async {
        guard session.canPresentAppShell else { return }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif

        let epoch = session.authorizationGeneration
        let revision = permissionRevision
        // A cached account can manage local alerts while offline. Binding a
        // remote device below still requires an authenticated connection.
        var permission = await authorization()
        guard session.canPresentAppShell, epoch == session.authorizationGeneration,
              revision == permissionRevision else { return }
        if permission == .notDetermined, prompt {
            await requestPermission()
            permission = await authorization()
        }
        guard session.canPresentAppShell, epoch == session.authorizationGeneration,
              revision == permissionRevision else { return }
        guard accepts(permission, using: session) else {
            if permission == .denied { await session.retryPushCleanup() }
            return
        }

        guard let userID = session.currentUser?.id else { return }
        await CalendarReminderScheduler.shared.rescheduleLatest(for: userID)
        guard session.canMakeAuthenticatedRequests, epoch == session.authorizationGeneration,
              revision == permissionRevision else { return }

        #if DEBUG && targetEnvironment(simulator)
        // Test a real system permission round trip without contacting APNs.
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-notification-permissions") { return }
        #endif

        if let token = PushDeviceTokenStore.currentToken,
           !session.pushIsSynced || needsRenewal(since: registration?.renewedAt) {
            if recovering, inFlight[token] != nil { resync.insert(token) }
            await syncToken(token, using: session)
        }

        guard session.canMakeAuthenticatedRequests, epoch == session.authorizationGeneration,
              revision == permissionRevision else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    private static func accepts(_ permission: UNAuthorizationStatus, using session: SessionStore) -> Bool {
        switch permission {
        case .authorized, .provisional, .ephemeral:
            return true
        case .denied:
            permissionRevision &+= 1
            // Invalidate queued retries and late receipts before the first network wait.
            endRegistration()
            PushDeviceTokenStore.clear()
            session.pushIsSynced = false
            return false
        default:
            return false
        }
    }

    static func syncDeviceToken(
        _ deviceToken: Data, using session: SessionStore,
        authorization: @MainActor () async -> UNAuthorizationStatus = {
            await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        }
    ) async {
        guard session.canMakeAuthenticatedRequests, !deviceToken.isEmpty else { return }
        let epoch = session.authorizationGeneration
        let revision = permissionRevision
        tokenCallback &+= 1
        let callback = tokenCallback
        // APNs may issue a token even after notification permission was revoked.
        let permission = await authorization()
        guard callback == tokenCallback, revision == permissionRevision,
              session.canMakeAuthenticatedRequests, epoch == session.authorizationGeneration else { return }
        guard accepts(permission, using: session) else {
            if permission == .denied { await session.retryPushCleanup() }
            return
        }
        let token = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        PushDeviceTokenStore.remember(token)
        await syncToken(token, using: session)
    }

    private static func syncToken(_ token: String, using session: SessionStore) async {
        guard session.canMakeAuthenticatedRequests, let user = session.currentUser?.id else { return }
        let epoch = session.authorizationGeneration
        let existing = registration
        if session.pushIsSynced, existing?.user == user, existing?.token == token,
           !needsRenewal(since: existing?.renewedAt) { return }
        // Serialize account switches on the same APNs token. A late old
        // response must never replace a newer owner's successful registration.
        if let priorEpoch = inFlight[token] {
            if priorEpoch != epoch || existing?.user != user || existing?.token != token {
                resync.insert(token)
            }
            return
        }
        if existing?.user != user || existing?.token != token || existing?.installationId == nil || existing?.generation == nil {
            endRegistration()
            let next = Installation.advance()
            registration = Registration(user: user, token: token, revocationKey: UUID(),
                                        installationId: next.id, generation: next.generation)
        }
        guard let entry = registration else { return }
        inFlight[token] = epoch
        session.pushIsSynced = false
        do {
            let _: APIEnvelope<NativePushDeviceSaveResult> = try await session.sendAuthorized(
                "api/v1/push/devices",
                method: .post,
                body: NativePushDeviceRegisterRequest(
                    token: token,
                    platform: "ios",
                    environment: NativeAPNsEnvironment.current,
                    deviceId: session.pushDeviceID, revocationKey: entry.revocationKey,
                    installationId: entry.installationId, generation: entry.generation
                )
            )
            if registration == entry && session.authorizationGeneration == epoch {
                registration?.renewedAt = Date()
                session.pushIsSynced = true
            }
        } catch let error as APIClientError where error.statusCode == 409 {
            if registration == entry, session.authorizationGeneration == epoch {
                endRegistration()
            }
        } catch {
            // A lost response cannot prove that the server did not commit.
        }
        inFlight[token] = nil
        if registration?.revocationKey != entry.revocationKey { queueRemoval(entry) }
        let retry = resync.remove(token) != nil
        await session.retryPushCleanup()
        if retry, session.canMakeAuthenticatedRequests, PushDeviceTokenStore.currentToken == token {
            await syncToken(token, using: session)
        }
    }

    static func unregisterDeviceToken(_ deviceToken: Data, using session: SessionStore) async {
        let token = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        guard !token.isEmpty else { return }
        if registration?.token == token {
            endRegistration()
            session.pushIsSynced = false
            await session.retryPushCleanup()
            return
        }
        do {
            let _: APIEnvelope<NativePushDeviceRemoveResult> = try await session.sendAuthorized(
                "api/v1/push/devices",
                method: .delete,
                body: NativePushDeviceUnregisterRequest(token: token)
            )
        } catch {
            print("Push token unregister failed: \(error.localizedDescription)")
        }
    }
}

struct CalendarReminderCandidate: Hashable, Sendable {
    let identifier: String
    let title: String
    let location: String?
    let eventStart: Date
    let fireDate: Date
    let isAllDay: Bool

    var priority: (Date, String) { (fireDate, identifier) }

    var notificationBody: String {
        let text = isAllDay
            ? AppLocalization.string("All day today")
            : AppLocalization.string("Starts in 15 minutes")
        return location.map { "\(text) · \($0)" } ?? text
    }

    /// A one-time trigger represents an instant. Local components alone lose
    /// the distinction between the first and second 02:30 in October.
    var triggerComponents: DateComponents {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = WallClock.utc
        return calendar.dateComponents([.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second], from: fireDate)
    }
}

enum CalendarReminderPlanner {
    static let notificationPrefix = "sideseat.calendar."
    static let leadTime: TimeInterval = 15 * 60
    static let maximumPendingCount = 48
    static let horizonDays = 45

    static func accountPrefix(for userID: String) -> String {
        let digest = SHA256.hash(data: Data(("calendar:" + userID).utf8))
        return notificationPrefix + digest.prefix(16).map { String(format: "%02x", $0) }.joined() + "."
    }

    static func eventCandidate(
        for entry: NativeHomeStudyEntry, start: Date, end: Date, prefix: String, now: Date, calendar: Calendar
    ) -> CalendarReminderCandidate? {
        candidate(
            prefix: prefix + (entry.id.hasPrefix("icsfeed:") ? "subscription." : "event."),
            identity: entry.id,
            title: entry.title,
            location: entry.location,
            start: start,
            now: now,
            allDay: CalendarAllDayStyle.contains(start: start, end: end, on: start, calendar: calendar),
            calendar: calendar
        )
    }

    static func candidates(
        for schedule: NativeHomeSchedule,
        userID: String,
        now: Date = Date(),
        calendar: Calendar = .sideSeatBerlin,
        limit: Int = maximumPendingCount
    ) -> [CalendarReminderCandidate] {
        guard limit > 0,
              let horizon = calendar.date(byAdding: .day, value: horizonDays, to: now)
        else { return [] }

        let prefix = accountPrefix(for: userID)
        var candidates: [CalendarReminderCandidate] = schedule.studyEntries.compactMap { entry in
            guard let start = parseISO8601(entry.startISO),
                  let end = parseISO8601(entry.endISO),
                  start <= horizon
            else { return nil }
            return eventCandidate(for: entry, start: start, end: end, prefix: prefix, now: now, calendar: calendar)
        }

        var day = calendar.startOfDay(for: now)
        let lastDay = calendar.startOfDay(for: horizon)
        while day <= lastDay {
            let weekday = HomeWeekday(calendar.component(.weekday, from: day)).rawValue
            for block in schedule.classBlocks where block.weekday == weekday {
                guard let start = block.interval(on: day, calendar: calendar)?.start, start <= horizon else { continue }
                let title = block.courseCode.map { "\($0) · \(block.courseName)" } ?? block.courseName
                if let reminder = candidate(
                    prefix: prefix + "course.", identity: block.courseId,
                    title: title,
                    location: block.location,
                    start: start,
                    now: now,
                    allDay: false,
                    calendar: calendar
                ) {
                    candidates.append(reminder)
                }
            }
            guard let nextDay = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            day = nextDay
        }

        var seen = Set<String>()
        return candidates
            .sorted { $0.priority < $1.priority }
            .filter { seen.insert($0.identifier).inserted }
            .prefix(limit)
            .map { $0 }
    }

    /// The API only returns events overlapping the page just loaded. Entries
    /// absent from another month are not cancellations. Keep those requests,
    /// sharing the same nearest-first budget with the refreshed page.
    static func changes(for schedule: NativeHomeSchedule, userID: String, pending: [String: Date],
                        now: Date = Date(), limit: Int = maximumPendingCount,
                        matchesContent: (CalendarReminderCandidate) -> Bool? = { _ in nil })
        -> (remove: [String], add: [CalendarReminderCandidate]) {
        let desired = candidates(for: schedule, userID: userID, now: now, limit: limit)
        let existing = pending.filter { $0.key.hasPrefix(notificationPrefix) }
        var times = Dictionary(uniqueKeysWithValues: desired.map { ($0.identifier, $0.fireDate) })
        if let from = parseISO8601(schedule.window.start), let to = parseISO8601(schedule.window.end), from < to {
            // The store supplies the full class list and retained subscriptions.
            // Only ordinary events need the out-of-window preservation rule.
            let prefix = accountPrefix(for: userID) + "event."
            let replaced = Set(schedule.studyEntries.map { stableHash($0.id) })
            for (id, fireDate) in existing where id.hasPrefix(prefix) && fireDate > now && times[id] == nil {
                let parts = id.dropFirst(prefix.count).split(separator: ".", omittingEmptySubsequences: false)
                guard parts.count == 2, !replaced.contains(String(parts[0])),
                      let epoch = Int(parts[1]) else { continue }
                let start = Date(timeIntervalSince1970: TimeInterval(epoch))
                if start < from || start >= to { times[id] = fireDate }
            }
        }
        let keep = Set(times.sorted {
            $0.value == $1.value ? $0.key < $1.key : $0.value < $1.value
        }.prefix(max(0, limit)).map(\.key))
        var remove = existing.keys.filter { !keep.contains($0) }
        let add = desired.filter { candidate in
            guard keep.contains(candidate.identifier) else { return false }
            guard let fireDate = existing[candidate.identifier] else { return true }
            // An unchanged start does not imply the same trigger (all-day vs.
            // timed), title or room. Retire stale alerts even if adding is denied.
            let matches = matchesContent(candidate)
            if fireDate != candidate.fireDate || matches == false {
                remove.append(candidate.identifier)
                return true
            }
            return matches == nil
        }
        return (remove, add)
    }

    private static func candidate(
        prefix: String,
        identity: String,
        title: String,
        location: String?,
        start: Date,
        now: Date,
        allDay: Bool,
        calendar: Calendar
    ) -> CalendarReminderCandidate? {
        let fireDate: Date
        if allDay {
            guard let morning = calendar.date(
                bySettingHour: 9,
                minute: 0,
                second: 0,
                of: start
            ) else { return nil }
            fireDate = morning
        } else {
            fireDate = start.addingTimeInterval(-leadTime)
        }
        // The system trigger carries whole seconds. A fractional remainder
        // cannot make an elapsed second schedulable or occupy a budget slot.
        let triggerDate = Date(timeIntervalSince1970: fireDate.timeIntervalSince1970.rounded(.down))
        guard triggerDate > now else { return nil }
        let occurrence = String(Int(start.timeIntervalSince1970))
        return CalendarReminderCandidate(
            identifier: "\(prefix)\(stableHash(identity)).\(occurrence)",
            title: title,
            location: location?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            eventStart: start,
            fireDate: triggerDate,
            isAllDay: allDay
        )
    }

    private static func parseISO8601(_ raw: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }

    /// Stable FNV-1a keeps notification identifiers short without using process-randomized `hashValue`.
    private static func stableHash(_ value: String) -> String {
        var hash: UInt64 = 14_695_981_039_346_656_037
        for byte in value.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        return String(hash, radix: 16)
    }
}

/// Main-actor isolation does not serialize calls across the notification
/// center's suspension points. A sign-out must run after any in-flight add.
@MainActor
final class CalendarReminderUpdates {
    private var tail: Task<Void, Never>?

    func perform(_ operation: @escaping @MainActor () async -> Void) async {
        let previous = tail
        let update = Task {
            await previous?.value
            await operation()
        }
        tail = update
        await update.value
    }
}

@MainActor
final class CalendarReminderScheduler {
    static let shared = CalendarReminderScheduler()

    private let center: UNUserNotificationCenter
    private var ownerID: String?
    private var latestSchedule: NativeHomeSchedule?
    private let updates = CalendarReminderUpdates()
    private var generation: UInt64 = 0

    init(center: UNUserNotificationCenter = .current()) {
        self.center = center
    }

    private func bind(to userID: String?) {
        guard ownerID != userID else { return }
        generation &+= 1
        latestSchedule = nil
        ownerID = userID
    }

    func synchronize(with schedule: NativeHomeSchedule, for userID: String) async {
        bind(to: userID)
        latestSchedule = schedule
        await rescheduleLatest(for: userID)
    }

    func rescheduleLatest(for userID: String) async {
        bind(to: userID)
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif

        let epoch = generation
        let schedule = latestSchedule
        await updates.perform {
            guard epoch == self.generation else { return }
            await self.apply(schedule, userID: userID, epoch: epoch)
        }
    }

    private func apply(_ schedule: NativeHomeSchedule?, userID: String, epoch: UInt64) async {
        let existing = await center.pendingNotificationRequests()
        guard epoch == generation else { return }
        // Purge unknown and previous owners even before the first calendar
        // response, including when notification permissions are off.
        let prefix = CalendarReminderPlanner.accountPrefix(for: userID)
        let foreign = existing.map(\.identifier).filter {
            $0.hasPrefix(CalendarReminderPlanner.notificationPrefix) && !$0.hasPrefix(prefix)
        }
        if !foreign.isEmpty { center.removePendingNotificationRequests(withIdentifiers: foreign) }
        guard let schedule else { return }
        let requests = Dictionary(uniqueKeysWithValues: existing.filter {
            $0.identifier.hasPrefix(prefix)
        }.map { ($0.identifier, $0) })
        let pending = requests.mapValues { request in
            (request.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate() ?? .distantPast
        }
        let changes = CalendarReminderPlanner.changes(for: schedule, userID: userID, pending: pending) { candidate in
            guard let content = requests[candidate.identifier]?.content else { return false }
            return content.title == candidate.title && content.body == candidate.notificationBody
        }
        let additions = await Self.authorizedAdditions(
            for: changes,
            remove: { center.removePendingNotificationRequests(withIdentifiers: $0) },
            authorization: { await center.notificationSettings().authorizationStatus }
        )

        for candidate in additions {
            guard epoch == generation else { return }
            guard candidate.fireDate > Date() else { continue }
            let content = UNMutableNotificationContent()
            content.title = candidate.title
            content.body = candidate.notificationBody
            content.sound = .default
            content.threadIdentifier = "calendar"
            content.userInfo = ["url": "/home"]

            let trigger = UNCalendarNotificationTrigger(dateMatching: candidate.triggerComponents, repeats: false)
            let request = UNNotificationRequest(
                identifier: candidate.identifier,
                content: content,
                trigger: trigger
            )
            do {
                try await center.add(request)
            } catch {
                print("Calendar reminder scheduling failed: \(error.localizedDescription)")
            }
        }
    }

    func clear() async {
        bind(to: nil)
        await updates.perform {
            let existing = await self.center.pendingNotificationRequests()
            let identifiers = existing
                .map(\.identifier)
                .filter { $0.hasPrefix(CalendarReminderPlanner.notificationPrefix) }
            if !identifiers.isEmpty {
                self.center.removePendingNotificationRequests(withIdentifiers: identifiers)
            }
        }
    }

    /// Removal is independent of permission to deliver new alerts. Reconcile
    /// cancellations before the settings read can suspend or return denied.
    static func authorizedAdditions(
        for changes: (remove: [String], add: [CalendarReminderCandidate]),
        remove: ([String]) -> Void,
        authorization: () async -> UNAuthorizationStatus
    ) async -> [CalendarReminderCandidate] {
        if !changes.remove.isEmpty { remove(changes.remove) }
        guard !changes.add.isEmpty else { return [] }
        return canDeliverNotifications(await authorization()) ? changes.add : []
    }

    private static func canDeliverNotifications(_ status: UNAuthorizationStatus) -> Bool {
        switch status {
        case .authorized, .provisional, .ephemeral:
            return true
        default:
            return false
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

struct NativePushDeviceRegisterRequest: Encodable, Sendable {
    let token: String
    let platform: String
    let environment: NativeAPNsEnvironment
    let deviceId: String
    let revocationKey: UUID
    var installationId: UUID? = nil
    var generation: Int? = nil
}

struct NativePushDeviceUnregisterRequest: Encodable, Sendable {
    let token: String
    var revocationKey: UUID? = nil
    var installationId: UUID? = nil
    var generation: Int? = nil
}

struct NativePushDeviceSaveResult: Decodable, Sendable {
    let saved: Bool
}

struct NativePushDeviceRemoveResult: Decodable, Sendable {
    let removed: Bool
}
