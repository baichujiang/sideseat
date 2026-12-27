# SideSeat Privacy

**Status** Candidate disclosures for SideSeat 1.0.0 (261). The signed archive includes the app and Sentry privacy manifests. Check the Xcode privacy report and actual production data flows before submitting.

**Last updated** 2026-12-27

**Governing release procedure** [Release](./RELEASE.md)

**Scope** Production iPhone data categories, enabled providers and disclosure consistency

The table combines the purposes declared by the app and Sentry. The app declares 17 categories. Sentry adds Other Diagnostic Data and an additional purpose for Crash Data and Performance Data. The resulting 18 categories have no declared tracking. The three diagnostics categories are unlinked.

| Apple category | Linked to user | Purpose | SideSeat use |
| --- | --- | --- | --- |
| Name | Yes | App Functionality | Display name and profile identity |
| Email Address | Yes | App Functionality | Optional sign-in, verification and recovery |
| Phone Number | Yes | App Functionality | Optional sign-in and recovery |
| Other User Contact Info | Yes | App Functionality | Contact details a user chooses to exchange |
| Precise Location | Yes | App Functionality | Location explicitly shared in a chat |
| Coarse Location | Yes | App Functionality | Approximate location explicitly shared in a chat |
| Photos or Videos | Yes | App Functionality | Avatar, life photos, legacy posts and chat attachments |
| Contacts | Yes | App Functionality, Product Personalization | SideSeat connections used to coordinate and check repeat eligibility. No phone address book import. |
| Emails or Text Messages | Yes | App Functionality | In-app text messages, the sender and recipient |
| Other User Content | Yes | App Functionality, Product Personalization | Plans, calendar data, Weekly Intents, declared availability, private weekly templates, activity preferences and optional verification documents |
| Customer Support | Yes | App Functionality | Feedback and reports submitted by the user |
| User ID | Yes | App Functionality, Analytics, Product Personalization | Identity, ownership, the random StoreKit purchase binding, account-specific activity suggestions and first-party deduplication |
| Device ID | Yes | App Functionality | APNs token and device registration |
| Purchase History | Yes | App Functionality, Analytics | Verified subscription purchases, renewals, restores, refunds, expiry, sales review, and historical optional tips |
| Product Interaction | Yes | App Functionality, Analytics, Product Personalization | Actions such as expressing interest, replying, confirming, planning again and repeat eligibility |
| Crash Data | No | App Functionality, Analytics | Sentry crash investigation and app stability analysis |
| Performance Data | No | App Functionality, Analytics | Sentry performance troubleshooting and sampled performance analysis |
| Other Diagnostic Data | No | App Functionality | Additional diagnostics declared by the embedded Sentry SDK |

### Verifying a signed archive

From the repository root, set `APP` to the archive's `Products/Applications/SideSeat.app` directory and run

```sh
node --import tsx docs/releases/2026-12-26-store-review/verify.mjs --app "$APP"
```

The check reads the app and embedded SDK manifests, compares the main bundle to source and checks the combined purposes against this table. It rejects unexpected manifests, categories, linkage, purposes, tracking or required reason declarations. Without `--app`, it checks source and the expected Sentry declarations only. Use a test event without personal information to verify the fields sent by the enabled SDK.

## On-device processing

- Calendar voice transcription uses Apple's on-device speech recognition; audio is
  not sent to SideSeat or DashScope.
- Timetable screenshot recognition uses Apple Vision on device. The image is sent
  only if the user separately uploads/publishes it through an enabled flow.
- Smart calendar image input also uses Apple Vision on device. A selected image
  and its preview remain in memory for the current sheet and are not uploaded or
  stored by SideSeat. Recognized text is appended to an editable field. Preview
  prompts for a choice each time. **Allow once** permits forwarding that text
  through SideSeat to DashScope. **Use basic preview** sends text to SideSeat
  only. Missing or false `allowDashScope` has the same limit. **Cancel** sends
  nothing. Saving calendar events requires a separate confirmation.
- Keychain credentials and local preferences remain on device except when an auth
  credential is presented to the API.

## Provider mapping

| Provider | Role | Release check |
| --- | --- | --- |
| Vercel | Web/API hosting and request processing | Region, DPA, access and deployed environment |
| Neon | Product database | Retention and restore drill |
| Vercel Blob | Private uploaded-object storage | Access and cleanup policy |
| Resend | Verification/recovery email | Domain and retention terms |
| Twilio or replacement | Phone OTP when enabled | Disclose only when production-enabled |
| Alibaba DashScope | Optional calendar extraction | Require per-request consent and verify provider region and retention. Never send the calendar corpus. |
| Apple APNs | Device token and notification delivery | Minimize lock-screen payload |
| Apple StoreKit | Subscription payment and verified transaction updates | Separate sandbox and production. Confirm the account binding, restore, renewal and revocation tests. |
| Sentry | Unlinked crash, performance and other diagnostic data | Disable automatic HTTP and interaction capture, accessibility identifiers and installation sessions, logs and metrics. Strip user, request, breadcrumbs, extra context and the device-specific app hash before sending. Verify using synthetic events. |

## Weekly plans, payments and deletion

- Enable a weekly schedule only for its organizer. The private preparation uses
  the source activity, location and local time options. An explicit confirmation
  creates a distinct poll. Guest identities, links, past responses, invitations
  and attendance are excluded. Pausing drafts and cancelling the subscription
  are separate actions.
- The StoreKit ledger holds the random account token, transaction and original
  transaction IDs, product, environment, dates and available price, currency
  and storefront. No payment card number is received. Never include a JWS,
  account token, private share URL, recovery credential or Apple key in logs,
  screenshots, support requests or release evidence.
- Account removal cascades to the linked Plus and weekly records. Apple billing
  remains separate. Verify cancellation instructions before deletion and test
  how late notifications behave after the binding disappears.
- Mutation retries can store the original response, including profile fields,
  chat content or shared location. The retry window lasts 24 hours. Remove
  owner-linked results on deletion. Check cleanup of expired receipts from
  before the owner migration and the deletion confirmation via the daily job.
  Another person's request is subject to its own retention window.
- Retention of account records differs from the rolling window for
  `ProductFunnelEvent`. Confirm actual provider and backup retention, support
  mailbox handling and recurring cleanup with the operator before publication.
- Compare [the candidate submission checklist](releases/2026-12-26-store-review/README.md)
  with the signed archive, privacy report and actual App Store Connect responses.
  The manifest alone does not establish approval or legal compliance.

## First-party event rules

### Native time polls — 2026-10-15

Preview 99 replaces the embedded provider page with SwiftUI and first-party
API/PostgreSQL storage. Poll-specific display names and selected free-time cells
are linked to the Sideseat account for response ownership. Holders
of the invite link may view the shared names, selected slots and attendance results.
Blocked creators/participants follow the existing visibility restrictions. The
owner-approved guest web entry (2026-10-15) uses a poll-scoped nickname and hashed
browser credential, with the raw credential in an HttpOnly cookie. Guests can
edit only their own answer and confirm on the web; they do not become accounts
or gain access to personal Calendar data. The shared link is an access capability
and should be shared only with intended participants.

No When2meet service, advertising or separate provider password is used by new
polls. Sideseat stores created/responded polls for reopening until the creator
removes them or the corresponding account deletion cascades through them. No
Calendar, contact list, chat message or location is automatically read or sent.
The existing Name, Other User Content and User ID categories and Vercel/Neon
providers cover this feature. Historical provider records are not imported and
remain subject to that provider's deletion and retention rules.

- Never include message/post bodies, precise location or private Calendar content.
- Use stable UUID/idempotency to avoid duplicate business-state events.
- Retain product funnel events for at most 180 days.
- Delete or irreversibly detach linked analytics when the account is deleted.
- Impression requires the defined visibility threshold; server-owned state changes
  are recorded by the authoritative service.

## Consistency rules

1. Compare the combined app and SDK manifests with this document and App Store Connect
   for the same production build.
2. If diagnostics become linked to identity, change both configuration and Store
   disclosure before release.
3. If recognition moves server-side, disclose uploaded audio/image and provider.
4. Re-audit after adding analytics, matching inputs, SDKs, providers or retention.
5. SideSeat currently declares no tracking domains or cross-company tracking.

Reference: [Apple — App privacy details on the App Store](https://developer.apple.com/app-store/app-privacy-details/).

### Smart time coordination (2026-10-02, simplified)

The Plan editor shortcut reads only the signed-in user's free intervals through the
existing authenticated owner-preview endpoint and computes suggestions on device.
It creates no schedule share or bearer link, does not read the peer's private
calendar and does not send anything when opened, browsed or dismissed. Only the
chosen interval and user-confirmed Plan details are sent when **Send plan** is
pressed. The peer still needs to accept the Plan.

No model provider receives calendar information through this free-window shortcut. Calendar data that has not
synchronized, including an external feed that failed to refresh, may be absent;
the UI labels the suggestions as based on synchronized data. System-calendar read
permissions are not added. Historical schedule-share cards retain their existing,
separate sharing and expiry rules; the new shortcut does not navigate to them.
