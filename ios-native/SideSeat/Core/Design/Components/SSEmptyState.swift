import SwiftUI

/// Shared empty state: icon + copy + optional product-surface CTA.
struct SSEmptyState: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: LocalizedStringKey
    var systemImage: String = "tray"
    var description: LocalizedStringKey? = nil
    /// Product-surface adaptive ink/chalk CTA (optional).
    var actionTitle: String? = nil
    var actionAccessibilityID: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        if dynamicTypeSize.isAccessibilitySize {
            // ContentUnavailableView constrains actions to a narrow column on iOS 17.
            VStack(spacing: SideSeatTheme.spaceMD) {
                Image(systemName: systemImage)
                    .font(.largeTitle)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                if let description {
                    Text(description)
                        .foregroundStyle(SideSeatTheme.textSecondaryStrong)
                }
                if let actionTitle, let action {
                    SSPrimaryButton(
                        title: actionTitle,
                        fill: .product,
                        height: 48,
                        accessibilityID: actionAccessibilityID,
                        action: action
                    )
                }
            }
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, SideSeatTheme.spaceMD)
        } else {
            standardLayout
        }
    }

    private var standardLayout: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            if let description {
                Text(description)
                    .foregroundStyle(SideSeatTheme.textSecondaryStrong)
            }
        } actions: {
            if let actionTitle, let action {
                SSPrimaryButton(
                    title: actionTitle,
                    fill: .product,
                    height: 48,
                    accessibilityID: actionAccessibilityID,
                    action: action
                )
                // Intrinsic width + label padding; avoid a skinny pill around short CJK labels.
                .frame(minWidth: 168, maxWidth: 280)
            }
        }
    }
}
