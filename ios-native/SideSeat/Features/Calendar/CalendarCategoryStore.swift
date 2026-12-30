import CryptoKit
import Foundation
import Observation

@MainActor
@Observable
final class CalendarCategoryStore {
    @MainActor final class Recovery {
        struct Attempt {
            let key: String
            var needsCheck: Bool
        }
        fileprivate var attempts: [Data: Attempt] = [:]
    }

    private weak var login: Recovery?
    private var readVersion: UInt64 = 0

    private func bind(_ session: SessionStore) {
        guard login !== session.calendarCategoryRecovery else { return }
        login = session.calendarCategoryRecovery
        readVersion &+= 1
        categories = []
        isMutating = false
        isLoading = false
        hasLoaded = false
        issue = nil
    }

    private(set) var categories: [NativeCalendarCategory] = []
    private(set) var isLoading = false
    private(set) var hasLoaded = false
    private(set) var isMutating = false
    private(set) var issue: String?

    #if DEBUG
    // Live category tests require the simulator's verified loopback schedule.
    private var usesFixture: Bool {
        let args = ProcessInfo.processInfo.arguments
        return args.contains("--ui-testing-authenticated")
            && (!args.contains("--ui-testing-calendar-categories-live") || HomeScheduleStore.usesEventFixtures)
    }
    #endif

    func clearIssue() {
        issue = nil
    }

    // Keep confirmed changes visible if the following list refresh times out.
    private func apply(_ category: NativeCalendarCategory) {
        if let index = categories.firstIndex(where: { $0.id == category.id }) {
            categories[index] = category
        } else {
            categories.append(category)
        }
    }

    func load(using session: SessionStore) async {
        bind(session)
        readVersion &+= 1
        let version = readVersion
        let owner = session.calendarCategoryRecovery
        func current() -> Bool { owner === session.calendarCategoryRecovery && owner === login && version == readVersion }
        isLoading = true
        issue = nil
        defer {
            if owner === login, version == readVersion {
                isLoading = false
                hasLoaded = current()
                if !hasLoaded { categories = [] }
            }
        }

        #if DEBUG
        if usesFixture {
            if categories.isEmpty {
                categories = NativeCalendarCategoryList.uiTestingFixture.categories
            }
            return
        }
        #endif

        do {
            let response: APIEnvelope<NativeCalendarCategoryList> = try await session.sendAuthorized(
                "api/v1/calendar/categories"
            )
            guard current(), !Task.isCancelled else { return }
            categories = response.data.categories
        } catch {
            guard current(), !Task.isCancelled else { return }
            issue = error.localizedDescription
        }
    }

    func create(
        name: String,
        color: String,
        subscriptionURL: String?,
        using session: SessionStore
    ) async -> Bool {
        await mutate(using: session) {
            #if DEBUG
            if self.usesFixture {
                self.categories.append(
                    NativeCalendarCategory(
                        id: "ui-calendar-\(UUID().uuidString)",
                        name: name,
                        color: color,
                        sortOrder: self.categories.count,
                        presetKey: nil,
                        icsSubscriptionUrl: subscriptionURL
                    )
                )
                return
            }
            #endif
            let body = NativeCalendarCategoryCreateRequest(
                name: name,
                color: color,
                icsSubscriptionUrl: subscriptionURL
            )
            // Share only the request fingerprint and key across sheets in
            // this login, never a copy of the user's subscription address.
            let owner = session.calendarCategoryRecovery
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            let digest = Data(SHA256.hash(data: try encoder.encode(body)))
            let prior = owner.attempts[digest]
            let key = prior?.key ?? UUID().uuidString
            owner.attempts[digest] = .init(key: key, needsCheck: true)
            do {
                let result: APIEnvelope<NativeCalendarCategory> = try await session.sendAuthorized(
                    "api/v1/calendar/categories", method: .post, body: body, idempotencyKey: key,
                    calendarReplayOnly: prior?.needsCheck == true
                )
                guard !result.data.id.isEmpty else { throw APIClientError.invalidResponse }
                if owner.attempts[digest]?.key == key { owner.attempts.removeValue(forKey: digest) }
                guard owner === session.calendarCategoryRecovery, self.login === owner else { return }
                self.apply(result.data)
            } catch APIClient.CalendarImportReceiptError.missing {
                if owner.attempts[digest]?.key == key { owner.attempts[digest]?.needsCheck = false }
                throw CreationIssue.missing
            } catch let APIClientError.server(status, payload)
                where status == 404 && payload.field == "categoryId" && payload.code == "NOT_FOUND" {
                if owner.attempts[digest]?.key == key { owner.attempts.removeValue(forKey: digest) }
                throw CreationIssue.removed
            } catch {
                if prior == nil, case APIClientError.server(let status, _) = error, status == 422 || status == 429 {
                    if owner.attempts[digest]?.key == key { owner.attempts.removeValue(forKey: digest) }
                    throw error
                }
                throw CreationIssue.uncertain
            }
            guard owner === session.calendarCategoryRecovery, self.login === owner else { return }
            await self.load(using: session)
        }
    }

    func update(
        _ category: NativeCalendarCategory,
        name: String,
        color: String,
        subscriptionURL: String?,
        using session: SessionStore
    ) async -> Bool {
        await mutate(using: session) {
            #if DEBUG
            if self.usesFixture {
                self.categories = self.categories.map { existing in
                    guard existing.id == category.id else { return existing }
                    return NativeCalendarCategory(
                        id: existing.id,
                        name: name,
                        color: color,
                        sortOrder: existing.sortOrder,
                        presetKey: existing.presetKey,
                        icsSubscriptionUrl: existing.isPreset ? existing.icsSubscriptionUrl : subscriptionURL
                    )
                }
                return
            }
            #endif
            let body = NativeCalendarCategoryPatchRequest(
                name: name,
                color: color,
                icsSubscriptionUrl: subscriptionURL,
                includesSubscription: !category.isPreset
            )
            let owner = session.calendarCategoryRecovery
            let result: APIEnvelope<NativeCalendarCategory> = try await session.sendAuthorized(
                "api/v1/calendar/categories/\(category.id)",
                method: .patch,
                body: body,
                idempotencyKey: UUID().uuidString
            )
            guard owner === session.calendarCategoryRecovery, self.login === owner else { return }
            guard result.data.id == category.id else { throw APIClientError.invalidResponse }
            self.apply(result.data)
            await self.load(using: session)
        }
    }

    func delete(_ category: NativeCalendarCategory, using session: SessionStore) async -> Bool {
        return await mutate(using: session) {
            #if DEBUG
            if self.usesFixture {
                self.categories.removeAll { $0.id == category.id }
                return
            }
            #endif
            let owner = session.calendarCategoryRecovery
            let result: APIEnvelope<NativeCalendarCategoryDeleteResult> = try await session.sendAuthorized(
                "api/v1/calendar/categories/\(category.id)",
                method: .delete,
                idempotencyKey: UUID().uuidString
            )
            guard owner === session.calendarCategoryRecovery, self.login === owner else { return }
            guard result.data.categoryId == category.id, result.data.deleted else { throw APIClientError.invalidResponse }
            self.categories.removeAll { $0.id == category.id }
            await self.load(using: session)
        }
    }

    private func mutate(
        using session: SessionStore,
        operation: () async throws -> Void
    ) async -> Bool {
        bind(session)
        let owner = session.calendarCategoryRecovery
        guard !isMutating else { return false }
        isMutating = true
        readVersion &+= 1
        isLoading = false
        issue = nil
        defer { if owner === login { isMutating = false } }
        do {
            try await operation()
            return owner === login && owner === session.calendarCategoryRecovery && !Task.isCancelled
        } catch {
            guard owner === login, owner === session.calendarCategoryRecovery, !Task.isCancelled else { return false }
            issue = error.localizedDescription
            return false
        }
    }

    private enum CreationIssue: LocalizedError {
        case uncertain, missing, removed

        var errorDescription: String? {
            switch self {
            case .uncertain:
                AppLocalization.string("Save could not be confirmed. Tap Save again without changes to check.")
            case .missing:
                AppLocalization.string("No receipt found. Check your calendars before tapping Save again to create this calendar.")
            case .removed:
                AppLocalization.string("This calendar was removed after it was created.")
            }
        }
    }
}
