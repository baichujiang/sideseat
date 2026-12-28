import SwiftUI

/// A DatePicker in a real zone normalizes a missing hour before the binding
/// sees it. Use a UTC picker as a carrier for the digits, never as the saved
/// instant. Round-trip each possible offset through the target time zone.
enum WallClock {
    static let utc = TimeZone(secondsFromGMT: 0)!

    #if DEBUG
    static var testingFold: Date? {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("--ui-testing-authenticated"),
              arguments.contains("--ui-testing-clock-fold") else { return nil }
        return ISO8601DateFormatter().date(from: "2099-10-25T00:30:00Z")
    }
    #endif
    static var pickerCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        return calendar
    }

    static func digits(_ instant: Date, in zone: TimeZone) -> Date {
        instant.addingTimeInterval(TimeInterval(zone.secondsFromGMT(for: instant)))
    }

    // A user resolving an overlap is choosing a single endpoint. Preserve
    // the other endpoint even if the resulting interval needs correction.
    static func sameReading(_ first: Date, _ second: Date, in zone: TimeZone) -> Bool {
        digits(first, in: zone) == digits(second, in: zone)
    }

    static func instants(_ digits: Date, in zone: TimeZone) -> [Date] {
        let offsets = Set([-172800.0, 0, 172800].map {
            zone.secondsFromGMT(for: digits.addingTimeInterval($0))
        })
        return offsets.compactMap { offset in
            let candidate = digits.addingTimeInterval(-TimeInterval(offset))
            return zone.secondsFromGMT(for: candidate) == offset ? candidate : nil
        }.sorted()
    }

    static func offset(_ date: Date, in zone: TimeZone) -> String {
        let minutes = zone.secondsFromGMT(for: date) / 60
        return String(format: "UTC%@%02d:%02d", minutes < 0 ? "−" : "+", abs(minutes) / 60, abs(minutes) % 60)
    }

    static func label(_ instant: Date, using formatter: DateFormatter) -> String {
        let zone = formatter.timeZone ?? .current
        let text = formatter.string(from: instant)
        return repeated(instant, in: zone) ? text + " (" + offset(instant, in: zone) + ")" : text
    }

    static func repeated(_ instant: Date, in zone: TimeZone) -> Bool {
        instants(digits(instant, in: zone), in: zone).count > 1
    }
}

struct WallClockChoice: Equatable, Codable {
    private(set) var pending: Date?
    private(set) var confirmed: Date?

    init(existing: Date? = nil) {
        confirmed = existing
    }

    func display(_ value: Date, zone: TimeZone) -> Date {
        pending ?? WallClock.digits(value, in: zone)
    }

    func needsChoice(_ value: Date, zone: TimeZone) -> Bool {
        pending != nil || (confirmed != value && WallClock.repeated(value, in: zone))
    }

    mutating func edit(_ digits: Date, zone: TimeZone) -> Date? {
        let options = WallClock.instants(digits, in: zone)
        guard options.count == 1, let only = options.first else {
            pending = digits
            confirmed = nil
            return nil
        }
        confirm(only)
        return only
    }

    mutating func confirm(_ value: Date) {
        pending = nil
        confirmed = value
    }
}

struct WallClockRange: Equatable, Codable {
    var start: WallClockChoice
    var end: WallClockChoice

    init(existingStart: Date? = nil, existingEnd: Date? = nil) {
        start = WallClockChoice(existing: existingStart)
        end = WallClockChoice(existing: existingEnd)
    }

    func needsChoice(_ first: Date, _ last: Date, in zone: TimeZone) -> Bool {
        start.needsChoice(first, zone: zone) || end.needsChoice(last, zone: zone)
    }
}

/// Keeps one date and time control for ordinary minutes. Repeated minutes
/// expose both offsets, even for an existing event in its second occurrence.
struct WallClockField<PickerContent: View>: View {
    @Binding var instant: Date
    @Binding var choice: WallClockChoice
    let zone: TimeZone
    let identifier: String
    @ViewBuilder var picker: (Binding<Date>) -> PickerContent

    var body: some View {
        let digits = choice.display(instant, zone: zone)
        let options = WallClock.instants(digits, in: zone)
        VStack(alignment: .leading, spacing: 6) {
            picker(Binding(
                get: { choice.display(instant, zone: zone) },
                set: { value in
                    if let resolved = choice.edit(value, zone: zone) {
                        instant = resolved
                    }
                }
            ))
            .environment(\.calendar, WallClock.pickerCalendar)
            .environment(\.timeZone, WallClock.utc)

            if options.isEmpty {
                Text("This time does not exist here. Choose a different time.")
                    .foregroundStyle(SideSeatTheme.danger)
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(identifier + "-gap")
            } else if options.count > 1 {
                Text("Clocks go back. Which time do you mean?")
                    .font(.subheadline.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(Array(options.enumerated()), id: \.element) { index, candidate in
                    let selected = choice.confirmed == candidate && instant == candidate
                    let name = AppLocalization.string(index == 0 ? "First occurrence" : "Second occurrence")
                    Button {
                        choice.confirm(candidate)
                        if instant != candidate { instant = candidate }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                .accessibilityHidden(true)
                            Text(name + " · " + WallClock.offset(candidate, in: zone))
                                .font(.subheadline)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier(identifier + "-occurrence-\(index)")
                }
            }
        }
    }
}
