import SwiftUI

struct ChatReportSheet: View {
    var title = AppLocalization.string("Report")
    let onSubmit: (NativeReportReason, String) async -> String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var reason: NativeReportReason = .harassment
    @State private var details = ""
    @State private var isSubmitting = false
    @State private var issue: String?
    @FocusState private var isDetailsFocused: Bool

    // The report API limits JavaScript string length (UTF-16 units).
    private var hasValidDetails: Bool { details.utf16.count <= 500 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    reasonControl
                        .accessibilityIdentifier("chat-report-reason")

                    TextField("Details (optional)", text: $details, axis: .vertical)
                        .lineLimit(3...6)
                        .focused($isDetailsFocused)
                        .accessibilityIdentifier("chat-report-details")
                }

                if let issue {
                    Section {
                        Text(issue)
                            .foregroundStyle(SideSeatTheme.danger)
                            .font(.footnote)
                            .accessibilityIdentifier("chat-report-issue")
                    }
                }
            }
            .onChange(of: details) { _, _ in issue = nil }
            .onChange(of: reason) { _, _ in issue = nil }
            .scrollDismissesKeyboard(.interactively)
            .disabled(isSubmitting)
            .safeAreaInset(edge: .top, spacing: 0) {
                if !hasValidDetails {
                    Text("Use up to 500 characters.")
                        .font(.footnote)
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, SideSeatTheme.spaceLG)
                        .padding(.vertical, SideSeatTheme.spaceSM)
                        .background(SideSeatTheme.bgGrouped)
                        .accessibilityIdentifier("chat-report-details-guidance")
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.ssToolbarAction()
                        .disabled(isSubmitting)
                        .accessibilityIdentifier("chat-report-cancel")
                }.ssStandaloneAction()
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        isDetailsFocused = false
                        Task { await submit() }
                    } label: {
                        if isSubmitting { ProgressView() }
                        else { Text("Send") }
                    }
                    .disabled(isSubmitting || !hasValidDetails)
                    .ssConfirmationActionStyle()
                    .accessibilityLabel("Send")
                    .accessibilityIdentifier("chat-report-send")
                }
            }
        }
        .interactiveDismissDisabled(isSubmitting)
        .accessibilityIdentifier("chat-report-sheet")
    }

    private var reasonPicker: some View {
        Picker("Reason", selection: $reason) {
            ForEach(NativeReportReason.allCases) { value in
                Text(value.title).tag(value)
            }
        }
    }

    @ViewBuilder
    private var reasonControl: some View {
        if dynamicTypeSize.isAccessibilitySize {
            // The default form picker puts two large labels on one row,
            // clipping long German reasons above the details field.
            Menu {
                reasonPicker.pickerStyle(.inline)
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Reason").font(.footnote).foregroundStyle(.secondary)
                    HStack {
                        Text(reason.title)
                            .fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.up.chevron.down").font(.footnote)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityLabel("Reason")
            .accessibilityValue(Text(reason.title))
        } else {
            reasonPicker
        }
    }

    private func submit() async {
        guard !isSubmitting, hasValidDetails else { return }
        isSubmitting = true
        issue = nil
        defer { isSubmitting = false }

        if let failure = await onSubmit(reason, details) {
            issue = failure
            return
        }
        dismiss()
    }
}
