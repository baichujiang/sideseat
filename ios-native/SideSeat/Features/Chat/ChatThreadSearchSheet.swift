import SwiftUI

struct ChatThreadSearchSheet: View {
    let title: String
    let rows: [ChatThreadSearchRow]
    var directStore: DirectChatStore? = nil
    var onSelect: ((String) -> Void)?
    @Environment(SessionStore.self) private var session
    @State private var query = ""
    @State private var searchIsPresented = false
    @Environment(\.dismiss) private var dismiss

    private var filtered: [ChatThreadSearchRow] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let loaded = directStore?.messages.map(ChatThreadSearchRow.from) ?? rows
        guard !needle.isEmpty else { return loaded }
        return loaded.filter { $0.matches(query: needle) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let store = directStore, store.hasMoreOlder {
                    if store.isLoadingOlder {
                        ProgressView().frame(maxWidth: .infinity)
                    } else {
                        Button("Load earlier messages") {
                            Task { await store.loadOlder(using: session) }
                        }
                        .accessibilityIdentifier("thread-search-load-earlier")
                    }
                    if let issue = store.olderIssue {
                        Text(issue).font(.footnote).foregroundStyle(SideSeatTheme.danger)
                    }
                }
                if filtered.isEmpty {
                    SSEmptyState(
                        title: "No matches",
                        systemImage: "magnifyingglass",
                        description: directStore?.hasMoreOlder == true
                            ? "Only loaded messages were searched. Load earlier messages to keep looking."
                            : "Try a different word from the conversation."
                    )
                    .ssListPageStateRow()
                    .accessibilityIdentifier("thread-search-empty")
                } else {
                    ForEach(filtered) { row in
                        Button {
                            if let onSelect {
                                onSelect(row.id)
                            } else {
                                dismiss()
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(row.senderName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.primary)
                                    Spacer()
                                    if let date = row.createdAt {
                                        Text(InboxActivityFormatting.label(for: date))
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Text(row.preview)
                                    .font(.body)
                                    .foregroundStyle(.primary)
                                    .multilineTextAlignment(.leading)
                            }
                            .padding(.vertical, 2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(SSPressButtonStyle())
                        .accessibilityIdentifier("thread-search-row-\(row.id)")
                    }
                }
            }
            .listStyle(.plain)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, isPresented: $searchIsPresented,
                placement: .navigationBarDrawer(displayMode: .always), prompt: "Search loaded messages")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.ssToolbarAction()
                        .accessibilityIdentifier("thread-search-done")
                }.ssStandaloneAction()
            }
            .accessibilityIdentifier("thread-search-sheet")
        }
        .task {
            await Task.yield()
            searchIsPresented = true
        }
    }
}

struct ChatThreadSearchRow: Identifiable, Hashable, Sendable {
    let id: String
    let senderName: String
    let preview: String
    let createdAt: Date?
    let haystack: String

    func matches(query: String) -> Bool {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if needle.isEmpty { return true }
        return haystack.contains(needle)
    }

    static func from(_ message: NativeDirectMessage) -> ChatThreadSearchRow {
        let preview: String
        if message.isDeleted {
            preview = AppLocalization.string( "Message deleted")
        } else {
            switch message.type {
            case "IMAGE": preview = message.body?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? AppLocalization.string( "Photo")
            case "LOCATION": preview = message.location?.name?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? AppLocalization.string( "Location")
            case "SCHEDULE_SHARE_CARD": preview = AppLocalization.string("Shared availability")
            case "AVAILABILITY_CARD": preview = AppLocalization.string( "Shared availability")
            case "PLAN_REQUEST_CARD", "PLAN_CONFIRMED_CARD":
                let label = message.type == "PLAN_REQUEST_CARD" ? AppLocalization.string("Plan invite") : AppLocalization.string("Plan confirmed")
                preview = message.planRequest?.title.nilIfEmpty.map { "\(label) · \($0)" } ?? label
            default: preview = message.body?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? AppLocalization.string( "Message")
            }
        }
        var parts = [message.sender.displayName, message.sender.username, preview]
        if !message.isDeleted, let body = message.body { parts.append(body) }
        return ChatThreadSearchRow(
            id: message.id,
            senderName: message.sender.displayName,
            preview: preview,
            createdAt: message.createdDate,
            haystack: parts.joined(separator: " ").lowercased()
        )
    }

    static func from(_ message: NativeCommunityMessage) -> ChatThreadSearchRow {
        let preview = message.isDeleted
            ? AppLocalization.string( "Message deleted")
            : (message.body?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? AppLocalization.string( "Message"))
        var parts = [message.sender.displayName, message.sender.username, preview]
        if !message.isDeleted, let body = message.body { parts.append(body) }
        return ChatThreadSearchRow(
            id: message.id,
            senderName: message.sender.displayName,
            preview: preview,
            createdAt: message.createdDate,
            haystack: parts.joined(separator: " ").lowercased()
        )
    }
}

private extension String {
    var nilIfEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
