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
    private static let pendingKey = "sideseat.push.removals"
    private static var inFlight: [String: UInt64] = [:]
    private static var resync = Set<String>()
    private static var clearing = false

    // A signed-out device needs only the exact revocation capability, never
    // the account ID, refresh token or access token.
    private struct Removal: Codable, Equatable {
        let token: String
        let revocationKey: UUID
    }

    private struct Registration: Codable, Equatable {
        let user: String
        let token: String
        let revocationKey: UUID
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
        let removal = Removal(token: entry.token, revocationKey: entry.revocationKey)
        if !pending.contains(removal) { pending.append(removal) }
    }

    static func endRegistration() {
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
        // A DELETE before the matching POST settles could remove nothing,
        // report success and leave an orphaned registration.
        while let entry = pending.first(where: { inFlight[$0.token] == nil }) {
            do {
                let _: APIEnvelope<NativePushDeviceRemoveResult> = try await client.send(
                    "api/v1/push/devices", method: .delete,
                    body: NativePushDeviceUnregisterRequest(token: entry.token, revocationKey: entry.revocationKey)
                )
                pending.removeAll { $0 == entry }
            } catch { return }
        }
    }

    static func requestAndRegister(using session: SessionStore, prompt: Bool = true, recovering: Bool = false) async {
        guard session.phase == .signedIn else { return }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif

        let epoch = session.authorizationGeneration
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        let granted: Bool
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            granted = true
        case .notDetermined where prompt:
            granted = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
        default:
            granted = false
        }
        guard session.canMakeAuthenticatedRequests, epoch == session.authorizationGeneration else { return }
        guard granted else {
            if settings.authorizationStatus == .denied {
                endRegistration()
                session.pushIsSynced = false
                await session.retryPushCleanup()
            }
            return
        }

        await CalendarReminderScheduler.shared.rescheduleLatest()
        guard epoch == session.authorizationGeneration else { return }

        if let token = PushDeviceTokenStore.currentToken, !session.pushIsSynced {
            if recovering, inFlight[token] != nil { resync.insert(token) }
            await syncToken(token, using: session)
        }

        await MainActor.run {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    static func syncDeviceToken(_ deviceToken: Data, using session: SessionStore) async {
        guard session.phase == .signedIn else { return }
        let token = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        guard !token.isEmpty else { return }
        PushDeviceTokenStore.remember(token)
        await syncToken(token, using: session)
    }

    private static func syncToken(_ token: String, using session: SessionStore) async {
        guard session.canMakeAuthenticatedRequests, let user = session.currentUser?.id else { return }
        let epoch = session.authorizationGeneration
        let existing = registration
        if session.pushIsSynced, existing?.user == user, existing?.token == token { return }
        // Serialize account switches on the same APNs token. A late old
        // response must never replace a newer owner's successful registration.
        if let priorEpoch = inFlight[token] {
            if priorEpoch != epoch || existing?.user != user || existing?.token != token {
                resync.insert(token)
            }
            return
        }
        if existing?.user != user || existing?.token != token {
            endRegistration()
            registration = Registration(user: user, token: token, revocationKey: UUID())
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
                    deviceId: session.pushDeviceID, revocationKey: entry.revocationKey
                )
            )
            if registration == entry && session.authorizationGeneration == epoch {
                session.pushIsSynced = true
            }
        } catch {
            // A lost response cannot prove that the server did not commit.
        }
        inFlight[token] = nil
        if registration != entry { queueRemoval(entry) }
        let retry = resync.remove(token) != nil
        await session.retryPushCleanup()
        if retry, session.canMakeAuthenticatedRequests, PushDeviceTokenStore.currentToken == token {
            await syncToken(token, using: session)
        }
    }

    static func unregisterDeviceToken(_ deviceToken: Data, using session: SessionStore) async {
        let token = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        guard !token.isEmpty else { return }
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
}

enum CalendarReminderPlanner {
    static let notificationPrefix = "sideseat.calendar."
    static let leadTime: TimeInterval = 15 * 60
    static let maximumPendingCount = 48
    static let horizonDays = 45

    static func candidates(
        for schedule: NativeHomeSchedule,
        now: Date = Date(),
        calendar: Calendar = .sideSeatBerlin,
        limit: Int = maximumPendingCount
    ) -> [CalendarReminderCandidate] {
        guard limit > 0,
              let horizon = calendar.date(byAdding: .day, value: horizonDays, to: now)
        else { return [] }

        var candidates: [CalendarReminderCandidate] = schedule.studyEntries.compactMap { entry in
            guard let start = parseISO8601(entry.startISO),
                  let end = parseISO8601(entry.endISO),
                  start <= horizon
            else { return nil }
            let isAllDay = CalendarAllDayStyle.contains(
                start: start,
                end: end,
                on: start,
                calendar: calendar
            )
            return candidate(
                identity: "event:\(entry.id)",
                title: entry.title,
                location: entry.location,
                start: start,
                now: now,
                allDay: isAllDay,
                calendar: calendar
            )
        }

        var day = calendar.startOfDay(for: now)
        let lastDay = calendar.startOfDay(for: horizon)
        while day <= lastDay {
            let weekday = HomeWeekday(calendar.component(.weekday, from: day)).rawValue
            for block in schedule.classBlocks where block.weekday == weekday {
                guard let start = calendar.date(byAdding: .minute, value: block.startMinute, to: day) else {
                    continue
                }
                let title = block.courseCode.map { "\($0) · \(block.courseName)" } ?? block.courseName
                if let reminder = candidate(
                    identity: "course:\(block.courseId)",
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
            .sorted {
                if $0.fireDate == $1.fireDate { return $0.identifier < $1.identifier }
                return $0.fireDate < $1.fireDate
            }
            .filter { seen.insert($0.identifier).inserted }
            .prefix(limit)
            .map { $0 }
    }

    private static func candidate(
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
        guard fireDate > now else { return nil }
        let occurrence = String(Int(start.timeIntervalSince1970))
        return CalendarReminderCandidate(
            identifier: "\(notificationPrefix)\(stableHash(identity)).\(occurrence)",
            title: title,
            location: location?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            eventStart: start,
            fireDate: fireDate,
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

@MainActor
final class CalendarReminderScheduler {
    static let shared = CalendarReminderScheduler()

    private let center: UNUserNotificationCenter
    private var latestSchedule: NativeHomeSchedule?

    init(center: UNUserNotificationCenter = .current()) {
        self.center = center
    }

    func synchronize(with schedule: NativeHomeSchedule) async {
        latestSchedule = schedule
        await rescheduleLatest()
    }

    func rescheduleLatest() async {
        guard let latestSchedule else { return }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-testing-authenticated") {
            return
        }
        #endif

        let settings = await center.notificationSettings()
        guard Self.canDeliverNotifications(settings.authorizationStatus) else { return }

        let desired = CalendarReminderPlanner.candidates(for: latestSchedule)
        let desiredIDs = Set(desired.map(\.identifier))
        let existing = await center.pendingNotificationRequests()
        let staleIDs = existing
            .map(\.identifier)
            .filter {
                $0.hasPrefix(CalendarReminderPlanner.notificationPrefix) && !desiredIDs.contains($0)
            }
        if !staleIDs.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: staleIDs)
        }

        for candidate in desired {
            let content = UNMutableNotificationContent()
            content.title = candidate.title
            let reminderText = candidate.isAllDay
                ? AppLocalization.string( "All day today")
                : AppLocalization.string( "Starts in 15 minutes")
            content.body = candidate.location.map { "\(reminderText) · \($0)" } ?? reminderText
            content.sound = .default
            content.threadIdentifier = "calendar"
            content.userInfo = ["url": "/home"]

            var components = Calendar.sideSeatBerlin.dateComponents(
                [.year, .month, .day, .hour, .minute, .second],
                from: candidate.fireDate
            )
            components.timeZone = Calendar.sideSeatBerlin.timeZone
            let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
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
        latestSchedule = nil
        let existing = await center.pendingNotificationRequests()
        let identifiers = existing
            .map(\.identifier)
            .filter { $0.hasPrefix(CalendarReminderPlanner.notificationPrefix) }
        if !identifiers.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: identifiers)
        }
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
}

struct NativePushDeviceUnregisterRequest: Encodable, Sendable {
    let token: String
    var revocationKey: UUID? = nil
}

struct NativePushDeviceSaveResult: Decodable, Sendable {
    let saved: Bool
}

struct NativePushDeviceRemoveResult: Decodable, Sendable {
    let removed: Bool
}
