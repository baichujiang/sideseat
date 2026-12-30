import SwiftUI
import StoreKit

struct MembershipView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var store: MembershipStore
    var fromWeeklyPreview = false
    @State private var code = ""
    @State private var subscription = PlusSubscription()
    @State private var showingManagement = false
    @State private var confirmDecline = false
    @FocusState private var codeFocused: Bool

    var body: some View {
        Form {
            Section {
                if let membership = store.membership {
                    Label(membership.displayName, systemImage: membership.isPlus ? "sparkles" : "person.crop.circle")
                        .font(.title2.weight(.semibold))
                        .accessibilityIdentifier(membership.isPlus ? "membership-plus" : "membership-free")
                    if let expiry = membership.expirationDate {
                        LabeledContent(membership.isPlus ? "Valid until" : "Membership expired") {
                            Text(expiry, format: .dateTime.year().month().day().hour().minute())
                        }
                        .accessibilityIdentifier("membership-expiry")
                    }
                    if membership.includesGift {
                        Text("This date includes gifted access. Check Apple subscriptions for billing and renewal dates.")
                            .font(.footnote).foregroundStyle(.secondary)
                            .accessibilityIdentifier("membership-gift")
                    }
                } else if store.isLoading {
                    ProgressView("Loading membership")
                } else {
                    Button("Try again") { Task { await refresh() } }
                }
            } header: { Text("Your membership") }

            plusSection
            #if DEVELOPMENT
            Section {
                TextField("Invitation code", text: $code, axis: .vertical)
                    .font(.body.monospaced())
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($codeFocused)
                    .accessibilityIdentifier("membership-code")
                Button {
                    codeFocused = false
                    Task {
                        if await store.redeem(code, using: session) { code = "" }
                    }
                } label: {
                    HStack {
                        Text("Redeem Plus")
                        Spacer()
                        if store.isRedeeming { ProgressView() }
                        else { Image(systemName: "arrow.right.circle.fill") }
                    }
                }
                .disabled(code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.isRedeeming || store.isLoading)
                .accessibilityIdentifier("membership-redeem")
            } header: { Text("Redeem invitation") } footer: {
                Text("Each code can be redeemed once per account. If you already have Plus, the added days extend your current membership.")
            }

            #endif
            if let confirmation = store.confirmation {
                Section {
                    Label(confirmation, systemImage: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                        .accessibilityIdentifier("membership-confirmation")
                }
            }
            if let issue = store.issue {
                Section {
                    Text(issue).foregroundStyle(SideSeatTheme.danger)
                        .accessibilityIdentifier("membership-error")
                }
            }
        }
        .navigationTitle("Membership")
        .navigationBarTitleDisplayMode(.inline)
        .manageSubscriptionsSheet(isPresented: $showingManagement)
        .task { await refresh() }
        .refreshable { await refresh() }
        .onReceive(NotificationCenter.default.publisher(for: .sideSeatSubscriptionUpdated)) { notification in
            if let event = store.receiveDelivery(notification, epoch: session.authorizationGeneration) {
                subscription.receivedDelivery(event)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && !subscription.working { Task { await refresh() } }
        }
    }

    private func refresh() async {
        await store.load(using: session)
        await subscription.refresh(store.membership?.storeKit, loadProduct: fromWeeklyPreview)
    }

    @ViewBuilder private var plusSection: some View {
        Section {
            Label("SideSeat Plus", systemImage: "calendar.badge.clock").font(.headline)
            Text("Get a private draft every week with the same activity, place and time options. Only you can share it. Friends decide again each time.")
                .fixedSize(horizontal: false, vertical: true)
            Text("Publish a plan and have someone else accept. Open that plan, choose Plan again next week, then turn on weekly drafts after subscribing.")
                .font(.subheadline).fixedSize(horizontal: false, vertical: true)
            if let offer = store.membership?.storeKit, subscription.awaitingApproval(for: offer) {
                Text("Purchase is pending approval. We’ll finish it when StoreKit confirms.")
                    .accessibilityIdentifier("plus-pending")
                Button("Check purchase status") {
                    Task {
                        await subscription.checkPendingPurchase(offer, using: session, store: store,
                                                                loadProduct: fromWeeklyPreview)
                    }
                }.accessibilityIdentifier("plus-check-status")
                Button("Request declined or withdrawn?") { confirmDecline = true }
                    .confirmationDialog("Did Apple decline or cancel this request?", isPresented: $confirmDecline, titleVisibility: .visible) {
                        Button("Yes, clear the reminder") { subscription.clearDeclinedRequest(offer) }
                    } message: {
                        Text("This only removes the reminder. It does not cancel a purchase.")
                    }
            } else if let membership = store.membership, !membership.isPlus && fromWeeklyPreview {
                if let offer = membership.storeKit, offer.acceptsNewPurchase {
                    if let product = subscription.product {
                        Button {
                            Task {
                                await subscription.purchase(offer: offer, using: session, store: store)
                            }
                        } label: {
                            Text(String(format: AppLocalization.string("Subscribe for %@ per month"), product.displayPrice))
                                .font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                        }.accessibilityIdentifier("plus-subscribe")
                        Text("Renews monthly until cancelled. Manage or cancel in your Apple Account before the next renewal.")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else if subscription.loadingProduct {
                        ProgressView()
                    } else {
                        Text("Subscriptions are currently unavailable.").foregroundStyle(.secondary)
                        Button("Try again") { Task { await refresh() } }
                    }
                } else {
                    Text("Subscriptions are currently unavailable.").foregroundStyle(.secondary)
                }
            }
            if subscription.working { ProgressView() }
            if let message = subscription.message { Text(message).font(.footnote) }
            Button("Restore purchases") {
                Task {
                    await subscription.restore(using: session, store: store)
                }
            }.accessibilityIdentifier("plus-restore")
            Button("Manage subscription") { showingManagement = true }.accessibilityIdentifier("plus-manage")
        }
        .disabled(subscription.working || store.isLoading)
        Section {
            Link("Subscription help", destination: AppLocalization.localizedSupportURL(URL(string: "https://www.sideseat.de/support")!))
            Link("Privacy policy", destination: AppLocalization.localizedSupportURL(URL(string: "https://www.sideseat.de/privacy")!))
            Link("Terms of use", destination: URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!)
        }
    }
}
